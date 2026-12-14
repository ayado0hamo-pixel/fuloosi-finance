const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),{webcrypto}=require('node:crypto');
function device(storage=new Map()){
 const nodes=new Map();const document={hidden:false,getElementById(id){if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',innerHTML:'',addEventListener(){},classList:{add(){},remove(){},toggle(){}}});return nodes.get(id);},querySelectorAll(){return[];},addEventListener(){}};
 const context={document,crypto:webcrypto,Intl,Date,JSON,Number,Set,Map,Object,Array,String,Error,console,structuredClone,URL,Blob,atob,location:{origin:'https://example.github.io',pathname:'/fuloosi/'},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},alert(){},confirm:()=>true,setTimeout(){},setInterval(){},addEventListener(){},scrollTo(){}};
 context.window=context;vm.createContext(context);vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'core.js'),'utf8'),context);vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'app.js'),'utf8'),context);
 return {context,storage,nodes,run:s=>vm.runInContext(s,context)};
}
test('new installs are empty; local expense and balance survive restart',async()=>{
 const d=device();assert.equal(d.run('state.accounts.length'),0);
 await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'Test',currency:'JOD',opening_balance:50})");
 await d.run("insertRow('entries',{id:'22222222-2222-4222-8222-222222222222',account_id:state.accounts[0].id,amount:7.25,kind:'expense',category:'food',note:'',occurred_on:'2026-11-10',created_at:'2026-11-10T00:00:00Z'})");
 assert.equal(d.run('bal(state.accounts[0])'),42.75);
 const restarted=device(d.storage);assert.equal(restarted.run('bal(state.accounts[0])'),42.75);
});

test('editing an old dated linked expense replaces it once and recalculates balances and monthly stats', async () => {
  const d = device();
  const field = id => d.context.document.getElementById(id);
  await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'Iraqi cash',currency:'IQD',opening_balance:100000})");
  d.run('render()');
  field('entryAccount').value = d.run('state.accounts[0].id');
  d.run('updateEntryAccount()');
  field('amount').value = '8.6';
  field('kind').value = 'expense';
  field('category').value = '🍔 أكل وشرب';
  field('date').value = '2026-10-05';
  await d.run('saveEntry()');

  assert.equal(d.run('state.entries.length'), 1);
  assert.equal(d.run('bal(state.accounts[0])'), 99991.4);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-10').total_spent_jod"), 8.6 / 1679 * 0.709);

  d.run('editEntry(state.entries[0].id)');
  field('amount').value = '10.25';
  field('date').value = '2026-11-23';
  field('category').value = '🏃🏻 طلعات';
  await d.run('saveEntry()');

  assert.equal(d.run('state.entries.length'), 1);
  assert.equal(d.run('state.entries[0].amount'), 10.25);
  assert.equal(d.run('state.entries[0].occurred_on'), '2026-11-23');
  assert.equal(d.run('bal(state.accounts[0])'), 99989.75);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-10').total_spent_jod"), 0);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-11').total_spent_jod"), 10.25 / 1679 * 0.709);
  assert.equal(device(d.storage).run('state.entries.length'), 1);
});

test('editing an old dated unlinked expense never changes wallet balances or duplicates the row', async () => {
  const d = device();
  const field = id => d.context.document.getElementById(id);
  await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'JKB',currency:'JOD',opening_balance:50})");
  d.run('render()');
  field('entryAccount').value = '';
  d.run('updateEntryAccount()');
  field('entryCurrency').value = 'JOD';
  field('amount').value = '8.6';
  field('category').value = '🏃🏻 طلعات';
  field('date').value = '2026-10-05';
  await d.run('saveEntry()');

  const id = d.run('state.entries[0].id');
  assert.equal(d.run('bal(state.accounts[0])'), 50);
  d.run('editEntry(state.entries[0].id)');
  field('date').value = '2026-11-23';
  await d.run('saveEntry()');

  assert.equal(d.run('state.entries.length'), 1);
  assert.equal(d.run('state.entries[0].id'), id);
  assert.equal(d.run('state.entries[0].account_id'), null);
  assert.equal(d.run('bal(state.accounts[0])'), 50);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-10').total_spent_jod"), 0);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-11').total_spent_jod"), 8.6);
});

test('cloud edit of an old dated expense updates the same revisioned row and reloads the new balance', async () => {
  const d = device();
  const field = id => d.context.document.getElementById(id);
  const snapshot = {
    accounts: [{ id: 'account', name: 'Cash', currency: 'JOD', opening_balance: 100, revision: 1 }],
    entries: [{
      id: 'entry', account_id: 'account', currency: 'JOD', kind: 'expense', amount: 8.6,
      category: '🏃🏻 طلعات', note: '', occurred_on: '2026-10-05',
      created_at: '2026-11-23T02:49:54.605Z', revision: 1
    }]
  };
  let updates = 0;
  d.context.mockClient = {
    async rpc() { return { data: structuredClone(snapshot), error: null }; },
    from(table) {
      assert.equal(table, 'entries');
      let next;
      const filters = [];
      return {
        update(object) { next = object; return this; },
        eq(column, value) { filters.push([column, value]); return this; },
        async select() {
          assert.deepEqual(filters, [['id', 'entry'], ['revision', 1]]);
          snapshot.entries[0] = { ...snapshot.entries[0], ...next, revision: 2 };
          updates++;
          return { data: [{ id: 'entry' }], error: null };
        }
      };
    }
  };

  await d.run("client=mockClient;activate({user:{id:'user',email:'test@example.com'}})");
  d.run('editEntry(state.entries[0].id)');
  field('amount').value = '10.25';
  field('date').value = '2026-11-23';
  await d.run('saveEntry()');

  assert.equal(updates, 1);
  assert.equal(d.run('state.entries.length'), 1);
  assert.equal(d.run('state.entries[0].revision'), 2);
  assert.equal(d.run('bal(state.accounts[0])'), 89.75);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-10').total_spent_jod"), 0);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-11').total_spent_jod"), 10.25);
});
test('corrupt local data is preserved; another tab cannot silently overwrite',async()=>{
 const storage=new Map([['fuloosi-v3','broken original']]);const bad=device(storage);await assert.rejects(bad.run("insertRow('accounts',{id:'x'})"));assert.equal(storage.get('fuloosi-v3'),'broken original');
 const d=device();d.storage.set('fuloosi-v3','changed elsewhere');await assert.rejects(d.run("insertRow('accounts',{id:'x'})"));assert.equal(d.storage.get('fuloosi-v3'),'changed elsewhere');
});
test('two independent devices read shared snapshots and preserve negative balances (mock transport)',async()=>{
 const a=device(),b=device();const snapshot={accounts:[{id:'a',name:'Shared',currency:'USD',opening_balance:10}],entries:[],settings:null};
 for(const d of [a,b]){d.context.mockClient={rpc:async()=>({data:structuredClone(snapshot),error:null})};await d.run("client=mockClient;activate({user:{id:'user-a',email:'a@example.com'}})");}
 snapshot.entries.push({id:'e',account_id:'a',kind:'expense',amount:15});
 await a.run('reload()');await b.run('reload()');assert.equal(a.run('bal(state.accounts[0])'),-5);assert.equal(b.run('bal(state.accounts[0])'),-5);
 await b.run('activate(null)');assert.equal(b.run('state.accounts.length'),0);
});
test('failed sync prevents writes; stale update reports a conflict (mock transport)',async()=>{
 const d=device();d.context.mockClient={rpc:async()=>({data:null,error:Error('offline')})};await assert.rejects(d.run("client=mockClient;activate({user:{id:'u',email:'a@b.com'}})"));await assert.rejects(d.run("insertRow('accounts',{id:'x'})"));
 d.context.mockClient={from(){return {update(){return this;},eq(){return this;},select:async()=>({data:[],error:null})};}};
 await assert.rejects(d.run("client=mockClient;cloudReady=true;updateRow('accounts','x',{id:'x'},1)"),/تغير السجل/);
});
test('late response from an old session cannot display another user data (mock transport)',async()=>{
 const d=device();let finish;d.context.mockClient={rpc:()=>new Promise(resolve=>finish=resolve)};
 const pending=d.run("client=mockClient;activate({user:{id:'a',email:'a@b.com'}})");
 await d.run('activate(null)');finish({data:{accounts:[{id:'private'}],entries:[],settings:null},error:null});await pending;
 assert.equal(d.run('state.accounts.length'),0);
});
test('budgets and debt names survive local restart',async()=>{
 const d=device();
 await d.run("insertRow('debt_people',{id:'33333333-3333-4333-8333-333333333333',name:'Ali',created_at:'2026-11-11T00:00:00Z'})");
 await d.run("insertRow('debt_entries',{id:'44444444-4444-4444-8444-444444444444',person_id:'33333333-3333-4333-8333-333333333333',direction:'owed_to_me',amount:12,currency:'JOD',note:'',occurred_on:'2026-11-11',created_at:'2026-11-11T00:00:00Z'})");
 assert.equal(d.run("FuloosiCore.debtNet(state.debt_people[0].id,state.debt_entries).JOD"),12);
 const restarted=device(d.storage);assert.equal(restarted.run('state.debt_people[0].name'),'Ali');
});
test('local transfer changes both balances and survives restart',async()=>{
 const d=device();
 await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'From',currency:'JOD',opening_balance:50})");
 await d.run("insertRow('accounts',{id:'55555555-5555-4555-8555-555555555555',name:'To',currency:'JOD',opening_balance:0})");
 await d.run("insertRow('transfers',{id:'66666666-6666-4666-8666-666666666666',from_account_id:'11111111-1111-4111-8111-111111111111',to_account_id:'55555555-5555-4555-8555-555555555555',from_amount:12,to_amount:12,note:'',occurred_on:'2026-11-11',created_at:'2026-11-11T00:00:00Z'})");
 assert.equal(d.run('bal(state.accounts[0])'),38);
 assert.equal(d.run('bal(state.accounts[1])'),12);
 const restarted=device(d.storage);assert.equal(restarted.run('state.transfers.length'),1);
});

test('tapping a balance reconciles increases and decreases without counting them as spending', async () => {
  const d = device();
  await d.run(`
    insertRow('accounts', {
      id: '11111111-1111-4111-8111-111111111111', name: 'Test', currency: 'JOD', opening_balance: 104.76
    });
  `);
  await d.run(`
    insertRow('entries', {
      id: '22222222-2222-4222-8222-222222222222', account_id: state.accounts[0].id,
      amount: 7.25, kind: 'expense', category: 'food', note: '', occurred_on: today()
    });
  `);
  d.run('render(); showAccountForm(state.accounts[0].id)');
  assert.match(d.nodes.get('accountList').innerHTML, /showBalanceForm.*97\.51/);
  assert.equal(d.nodes.get('abalance').disabled, true);
  d.run('showBalanceForm()');
  assert.equal(d.nodes.get('newBalance').value, 97.51);
  d.nodes.get('newBalance').value = '110';
  await d.run('saveAccountBalance()');
  assert.equal(d.run('bal(state.accounts[0])'), 110);
  assert.equal(d.run('state.entries[1].amount'), 12.49);

  d.run('showBalanceForm(state.accounts[0].id)');
  d.nodes.get('newBalance').value = '-5.125';
  await d.run('saveAccountBalance()');
  assert.equal(d.run('state.accounts[0].opening_balance'), 104.76);
  assert.equal(d.run('state.entries[2].amount'), 115.125);
  assert.equal(d.run('FuloosiCore.monthStats(state, thisMonth()).total_spent_jod'), 7.25);
  assert.match(d.nodes.get('expenseSummary').textContent, /7\.25 JOD/);
  assert.match(d.nodes.get('entryList').innerHTML, /تسوية رصيد/);
  assert.equal(device(d.storage).run('bal(state.accounts[0])'), -5.125);
});

test('a deleted cloud account name can be reused despite a stale snapshot', async () => {
  const d = device();
  const old = { id: '11111111-1111-4111-8111-111111111111', name: 'Test Cash', currency: 'USD', opening_balance: 20, revision: 1 };
  let accounts = [old];
  let staleReload;
  let releaseStale;
  let pauseSnapshot = false;
  let alert;
  d.context.alert = text => { alert = text; };
  d.context.mockClient = {
    async rpc() {
      const response = { data: { accounts: structuredClone(accounts) }, error: null };
      if (!pauseSnapshot) return response;
      pauseSnapshot = false;
      return new Promise(resolve => { releaseStale = () => resolve(response); });
    },
    from(table) {
      assert.equal(table, 'accounts');
      return {
        delete() { return this; },
        eq() { return this; },
        async select() {
          pauseSnapshot = true;
          staleReload = d.run('reload()');
          accounts = [];
          return { data: [{ id: old.id }], error: null };
        },
        insert(account) {
          if (accounts.some(row => row.name === account.name && row.currency === account.currency)) {
            return { select: async () => ({ error: { code: '23505' } }) };
          }
          accounts.push({ ...account, revision: 1 });
          return { select: async () => ({ data: [account], error: null }) };
        }
      };
    }
  };
  await d.run("client = mockClient; activate({ user: { id: 'user', email: 'test@example.com' } })");
  await d.run('deleteAccount(state.accounts[0].id)');
  assert.equal(d.run('state.accounts.length'), 0);
  releaseStale();
  await staleReload;
  assert.equal(d.run('state.accounts.length'), 0);

  const addCash = async amount => {
    d.run('showAccountForm()');
    d.nodes.get('aname').value = old.name;
    d.nodes.get('acurrency').value = 'USD';
    d.nodes.get('abalance').value = String(amount);
    await d.run('saveAccount()');
  };
  await addCash(35);
  assert.equal(d.run('state.accounts[0].opening_balance'), 35);
  assert.notEqual(d.run('state.accounts[0].id'), old.id);
  await addCash(50);
  assert.match(alert, /هذا الاسم موجود.*USD/);
  assert.equal(accounts.length, 1);

  accounts = []; // A different device deleted the account while this form was open.
  await d.run('saveAccount()');
  assert.equal(d.run('state.accounts[0].opening_balance'), 50);
});

test('debt forms add both directions, edit, delete, and reuse a person name', async () => {
  const d = device();
  let alert;
  d.context.alert = text => { alert = text; };
  const addPerson = async name => {
    d.run('showPersonForm()');
    d.nodes.get('personName').value = name;
    await d.run('savePerson()');
  };
  const addDebt = async (direction, amount, currency) => {
    d.context.document.getElementById('debtDirection').value = direction;
    d.context.document.getElementById('debtAmount').value = amount;
    d.context.document.getElementById('debtCurrency').value = currency;
    await d.run('saveDebtEntry()');
  };
  await addPerson('Friend A');
  await addPerson('Friend B');
  const person = d.run('state.debt_people[1]');
  assert.equal(d.nodes.get('debtPerson').value, person.id);
  await addDebt('owed_to_me', '0.1', 'JOD');
  await addDebt('owed_to_me', '0.2', 'JOD');
  await addDebt('i_owe', '0.3', 'JOD');
  await addDebt('i_owe', '12.125', 'USD');
  assert.equal(d.run('FuloosiCore.debtNet(null, state.debt_entries).JOD'), 0);
  assert.match(d.nodes.get('personList').innerHTML, /عليك 12\.125 USD/);
  assert.match(d.nodes.get('debtList').innerHTML, /هو مدين إلي/);
  assert.match(d.nodes.get('debtList').innerHTML, /أنا مدين إله/);

  d.run('showPersonForm(state.debt_people[1].id)');
  d.nodes.get('personName').value = 'Friend Renamed';
  await d.run('savePerson()');
  d.run('editDebtEntry(state.debt_entries[3].id)');
  d.nodes.get('debtDirection').value = 'owed_to_me';
  d.nodes.get('debtAmount').value = '10.50';
  d.nodes.get('debtNote').value = 'Updated note';
  await d.run('saveDebtEntry()');
  assert.match(d.nodes.get('personList').innerHTML, /إلك 10\.50 USD/);
  assert.match(d.nodes.get('debtList').innerHTML, /Updated note/);
  assert.equal(device(d.storage).run('state.debt_people[1].name'), 'Friend Renamed');

  await d.run('deletePerson(state.debt_people[1].id)');
  assert.match(alert, /عنده حركات ديون/);
  await d.run('deleteDebtEntry(state.debt_entries[2].id)');
  assert.equal(d.run('FuloosiCore.debtNet(null, state.debt_entries).JOD'), 0.3);
  for (const id of d.run('state.debt_entries.map(entry => entry.id)')) {
    await d.run(`deleteDebtEntry(${JSON.stringify(id)})`);
  }
  await d.run('deletePerson(state.debt_people[1].id)');
  await addPerson('Friend Renamed');
  assert.notEqual(d.run('state.debt_people[1].id'), person.id);
  assert.equal(device(d.storage).run('state.debt_entries.length'), 0);
});

test('partial receipt and full payment update cash and debt together', async () => {
  const d = device();
  const accountId = '11111111-1111-4111-8111-111111111111';
  const personId = '33333333-3333-4333-8333-333333333333';
  d.context.fixture = {
    accounts: [
      { id: accountId, name: 'Cash', currency: 'JOD', opening_balance: 50 },
      { id: '55555555-5555-4555-8555-555555555555', name: 'Dollars', currency: 'USD', opening_balance: 5 }
    ],
    entries: [],
    debt_people: [{ id: personId, name: 'Ali' }],
    debt_entries: [
      { id: '44444444-4444-0444-4444-444444444444', person_id: personId, currency: 'JOD', direction: 'owed_to_me', amount: 12, note: '', occurred_on: '2026-11-11' },
      { id: '66666666-6666-4666-8666-666666666666', person_id: personId, currency: 'USD', direction: 'i_owe', amount: 2, note: '', occurred_on: '2026-11-11' }
    ]
  };
  d.run('localMutation(next => Object.assign(next, fixture)); render()');
  const netTotal = d.nodes.get('net-JOD').textContent;
  const initialCash = d.nodes.get('wallet-JOD').textContent;
  assert.notEqual(netTotal, initialCash);
  assert.match(d.nodes.get('personList').innerHTML, /تسديد JOD/);
  d.run("showSettlementForm(fixture.debt_people[0].id, 'JOD')");
  assert.equal(d.nodes.get('settlementAmount').value, 12);
  assert.doesNotMatch(d.nodes.get('settlementAccount').innerHTML, /Dollars/);

  d.nodes.get('settlementAmount').value = '12.001';
  await d.run('saveDebtSettlement()');
  assert.match(d.nodes.get('message').textContent, /أكبر من الرصيد/);
  d.nodes.get('settlementAccount').value = d.context.fixture.accounts[1].id;
  await d.run('saveDebtSettlement()');
  assert.match(d.nodes.get('message').textContent, /بنفس عملة الدين/);
  d.nodes.get('settlementAccount').value = accountId;
  d.nodes.get('settlementAmount').value = '4.25';
  await d.run('saveDebtSettlement()');
  assert.equal(d.run('bal(state.accounts[0])'), 54.25);
  assert.equal(d.run('FuloosiCore.debtNet(null, state.debt_entries).JOD'), 7.75);
  assert.notEqual(d.nodes.get('wallet-JOD').textContent, initialCash);
  assert.equal(d.nodes.get('net-JOD').textContent, netTotal);
  assert.match(d.nodes.get('entryList').innerHTML, /استلام تسديد دين/);

  d.run("showSettlementForm(fixture.debt_people[0].id, 'USD')");
  await d.run('saveDebtSettlement()');
  assert.equal(d.run('bal(state.accounts[1])'), 3);
  assert.equal(d.run('FuloosiCore.debtNet(null, state.debt_entries).USD'), 0);
  assert.doesNotMatch(d.nodes.get('personList').innerHTML, /تسديد USD/);
  assert.equal(d.nodes.get('net-USD').textContent, '3.00 USD');
  assert.equal(d.run('FuloosiCore.monthStats(state, thisMonth()).total_spent_jod'), 0);

  const restarted = device(d.storage);
  assert.equal(restarted.run('bal(state.accounts[1])'), 3);
  await restarted.run('deleteDebtEntry(state.debt_entries[3].id)');
  assert.equal(restarted.run('bal(state.accounts[1])'), 5);
  assert.equal(restarted.run('FuloosiCore.debtNet(null, state.debt_entries).USD'), -2);
  assert.equal(restarted.nodes.get('net-USD').textContent, '3.00 USD');
  await restarted.run('deleteAccount(state.accounts[0].id)');
  assert.match(restarted.nodes.get('message').textContent, /مرتبط بتسديد/);
});

test('debt history shows running balances for each person and currency, including settled debts', async () => {
  const d = device();
  const debt = (id, person_id, currency, direction, amount, occurred_on, created_at, note, settlement_account_id) => ({
    id, person_id, currency, direction, amount, occurred_on, created_at, note, settlement_account_id
  });
  d.context.fixture = {
    accounts: [{ id: 'cash', name: 'كاش أردني', currency: 'JOD', opening_balance: 0 }],
    debt_people: [{ id: 'ali', name: 'علي' }, { id: 'ibrahim', name: 'إبراهيم' }, { id: 'hakam', name: 'حكم' }],
    debt_entries: [
      debt('paid', 'ali', 'JOD', 'i_owe', '0.30', '2026-11-12', '2026-11-12T09:00:01Z', '', 'cash'),
      debt('usd', 'ali', 'USD', 'i_owe', 7, '2026-11-12', '2026-11-12T08:00:00Z', 'دولار علي'),
      debt('other', 'ibrahim', 'JOD', 'owed_to_me', 80, '2026-11-12', '2026-11-12T08:00:00Z', 'دين إبراهيم'),
      debt('later', 'ali', 'JOD', 'owed_to_me', 0.20, '2026-11-12', '2026-11-12T09:00:00Z', 'الحركة الثانية'),
      debt('earliest', 'ali', 'JOD', 'owed_to_me', 0.10, '2026-11-10', '2026-11-13T09:00:00Z', '<الحركة الأولى>')
    ]
  };
  d.context.mockClient = { async rpc() { return { data: structuredClone(d.context.fixture) }; } };
  await d.run("client=mockClient;activate({user:{id:'user',email:'test@example.com'}})");
  assert.match(d.nodes.get('personList').innerHTML, /كشف الحركات/);
  assert.match(d.nodes.get('debtList').innerHTML, /دين إبراهيم/);

  d.run("showDebtHistory('ali')");
  const list = d.nodes.get('debtList');
  assert.doesNotMatch(list.innerHTML, /إبراهيم/);
  assert.match(list.innerHTML, /دولار علي[\s\S]*?عليك.*7\.00 USD/);
  d.nodes.get('debtHistoryCurrency').value = 'JOD';
  d.run('renderDebtHistory()');
  const rows = list.innerHTML.split('class="item debt-history-row"').slice(1);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /استلمت تسديد دين[\s\S]*كاش أردني[\s\S]*مسدّد.*0\.00 JOD/);
  assert.match(rows[1], /الحركة الثانية[\s\S]*إلك.*0\.30 JOD/);
  assert.match(rows[2], /&lt;الحركة الأولى&gt;[\s\S]*إلك.*0\.10 JOD/);

  d.context.fixture.debt_entries[3].amount = 0.35;
  await d.run('reload()');
  assert.equal(d.nodes.get('debtHistoryPerson').value, 'ali');
  assert.equal(d.nodes.get('debtHistoryCurrency').value, 'JOD');
  assert.match(list.innerHTML, /استلمت تسديد دين[\s\S]*?إلك.*0\.15 JOD/);
  d.run("showDebtHistory('hakam')");
  assert.match(list.innerHTML, /ماكو حركات بهذا الاختيار/);
  await d.run('activate(null)');
  assert.equal(d.nodes.get('debtHistoryPerson').value, '');
  assert.match(list.innerHTML, /ماكو حركات ديون بعد/);
});

test('where my money lists each friend under the matching currency and opens only that person debt history', async () => {
  const d = device();
  d.context.fixture = {
    accounts: [{ id: 'cash', name: 'كاش أردني', currency: 'JOD', opening_balance: 25 }],
    debt_people: [{ id: 'ali', name: 'علي' }, { id: 'hakam', name: 'حكم' }],
    debt_entries: [
      { id: 'jod-debt', person_id: 'ali', currency: 'JOD', direction: 'owed_to_me', amount: 12.5, occurred_on: '2026-11-28', note: 'دين أردني' },
      { id: 'iqd-debt', person_id: 'hakam', currency: 'IQD', direction: 'i_owe', amount: 30000, occurred_on: '2026-11-28', note: 'دين عراقي' }
    ]
  };
  d.context.mockClient = { async rpc() { return { data: structuredClone(d.context.fixture) }; } };
  await d.run("client=mockClient;activate({user:{id:'user',email:'test@example.com'}})");

  const wallet = d.nodes.get('accountList').innerHTML;
  assert.equal((wallet.match(/class="item debt-wallet-row/g) || []).length, 2);
  assert.doesNotMatch(wallet, /🤝 ديون الشباب/);
  assert.match(wallet, /🤝 علي[\s\S]*JOD · إلك[\s\S]*12\.50 JOD/);
  assert.match(wallet, /🤝 حكم[\s\S]*IQD · عليك[\s\S]*30,000 IQD/);

  d.run("showDebtPersonCurrency('ali', 'JOD')");
  assert.equal(d.nodes.get('debtHistoryPerson').value, 'ali');
  assert.equal(d.nodes.get('debtHistoryCurrency').value, 'JOD');
  assert.match(d.nodes.get('debtList').innerHTML, /دين أردني/);
  assert.doesNotMatch(d.nodes.get('debtList').innerHTML, /دين عراقي/);
});

test('cloud settlement retries use the same ID and refresh the wallet snapshot', async () => {
  const d = device();
  const date = '2026-11-11';
  const snapshot = {
    accounts: [{ id: 'wallet', name: 'Cash', currency: 'JOD', opening_balance: 10 }],
    debt_people: [{ id: 'person', name: 'Ali' }],
    debt_entries: [{ id: 'debt', person_id: 'person', currency: 'JOD', direction: 'owed_to_me', amount: 5, occurred_on: date }]
  };
  const calls = [];
  d.context.mockClient = {
    async rpc(name, params) {
      if (name === 'fuloosi_snapshot') return { data: structuredClone(snapshot), error: null };
      assert.equal(name, 'fuloosi_settle_debt');
      calls.push(params);
      if (calls.length === 1) return { error: Error('response lost') };
      snapshot.debt_entries.push({
        id: params.p_id, person_id: params.p_person_id, settlement_account_id: params.p_account_id,
        currency: params.p_currency, direction: params.p_direction, amount: params.p_amount, occurred_on: params.p_occurred_on
      });
      return { error: null };
    }
  };
  await d.run("client=mockClient;activate({user:{id:'user-a',email:'a@example.com'}})");
  d.run("showSettlementForm('person', 'JOD')");
  d.nodes.get('settlementDate').value = date;
  await d.run('saveDebtSettlement()');
  assert.match(d.nodes.get('message').textContent, /response lost/);
  await d.run('saveDebtSettlement()');
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(d.run('bal(state.accounts[0])'), 15);
  assert.equal(d.run('FuloosiCore.debtNet(null, state.debt_entries).JOD'), 0);
  assert.equal(d.run('settlementDraft'), null);
});

test('report actions download the chosen format, use a fresh snapshot and leave JSON available', async () => {
  const d = device();
  const formats = require('./reports.js');
  const snapshot = {
    accounts: [{ id: 'wallet', name: 'كاش', currency: 'JOD', opening_balance: 50 }],
    entries: [
      { id: 'older', account_id: 'wallet', kind: 'expense', amount: 1, category: 'أكل', occurred_on: '2026-10-31' },
      { id: 'recent', account_id: 'wallet', kind: 'expense', amount: 2, category: 'أكل', occurred_on: '2026-11-01' }
    ]
  };
  let syncs = 0;
  const renderedPeriods = [];
  d.context.mockClient = { async rpc() { syncs++; return { data: structuredClone(snapshot) }; } };
  d.context.FULOOSI_CONFIG = { requireAuth: true };
  d.context.FuloosiReports = {
    ...formats,
    async excel(report, library) {
      renderedPeriods.push(report.period);
      return formats.excel(report, library);
    },
    async pdf(report) {
      renderedPeriods.push(report.period);
      return new Uint8Array([37, 80, 68, 70]);
    }
  };
  d.context.ExcelJS = require('./exceljs-4.4.0.min.js');
  d.context.PDFLib = {};
  const files = [];
  d.context.URL = { createObjectURL(blob) { files.push(blob); return 'blob:' + files.length; }, revokeObjectURL() {} };
  const link = d.context.document.getElementById('reportDownload');
  const downloads = [];
  link.click = () => downloads.push(link.download);
  link.removeAttribute = key => delete link[key];
  d.context.document.createElement = () => ({ click() { downloads.push(this.download); } });

  await d.run("exportReport('xlsx')");
  assert.match(d.nodes.get('reportStatus').textContent, /سجّل الدخول/);
  assert.equal(files.length, 0);
  await d.run("client=mockClient;activate({user:{id:'user-a',email:'a@example.com'}})");
  d.context.document.getElementById('reportPeriod').value = 'month';
  d.run('updateReportPeriod()');
  assert.match(d.nodes.get('reportMonth').value, /^\d{4}-\d{2}$/);
  d.nodes.get('reportMonth').value = '2026-11';
  await d.run("exportReport('xlsx')");
  assert.equal(files[0].type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(downloads[0], /^fuloosi-2026-11-.+\.xlsx$/);
  const workbook = new d.context.ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await files[0].arrayBuffer()));
  assert.equal(workbook.getWorksheet('العمليات').rowCount, 2);

  d.nodes.get('reportPeriod').value = 'all';
  await d.run("exportReport('pdf')");
  assert.equal(files[1].type, 'application/pdf');
  assert.match(downloads[1], /^fuloosi-all-.+\.pdf$/);
  assert.deepEqual(renderedPeriods, ['2026-11', 'كل السجل']);
  assert.equal(syncs, 3);

  d.run('exportData()');
  assert.match(downloads[2], /^fuloosi-backup-.+\.json$/);
  const json = JSON.parse(await files[2].text());
  assert.equal(json.format, 'fuloosi-v4');
  assert.equal(json.entries.length, 2);
  await d.run('activate(null)');
  assert.equal(link.href, undefined);
});

test('wallet, receivable, payable and net amounts stay separate for every currency', async () => {
  const d = device();
  const snapshot = {
    accounts: [
      { id: 'usd', currency: 'USD', opening_balance: 10.125 },
      { id: 'jod', currency: 'JOD', opening_balance: 0.709 },
      { id: 'iqd', currency: 'IQD', opening_balance: 1 }
    ],
    debt_people: [{ id: 'friend', name: 'Friend' }, { id: 'borrower', name: 'Borrower' }],
    debt_entries: [
      { id: 'debt', person_id: 'friend', direction: 'i_owe', currency: 'USD', amount: 12, occurred_on: '2026-11-11' },
      { id: 'receivable', person_id: 'borrower', direction: 'owed_to_me', currency: 'JOD', amount: 3, occurred_on: '2026-11-11' },
      { id: 'payable', person_id: 'friend', direction: 'i_owe', currency: 'JOD', amount: 1, occurred_on: '2026-11-11' }
    ],
    settings: { iqd_per_usd: 1685, jod_per_usd: 0.709, monthly_budget_jod: 600 }
  };
  d.context.mockClient = { async rpc() { return { data: structuredClone(snapshot) }; } };
  await d.run("client=mockClient;activate({user:{id:'user-a',email:'a@example.com'}})");

  assert.equal(d.nodes.get('wallet-IQD').textContent, '1');
  assert.equal(d.nodes.get('wallet-JOD').textContent, '0.709');
  assert.equal(d.nodes.get('wallet-USD').textContent, '10.125');
  assert.equal(d.nodes.get('receivable-USD').textContent, '0.00');
  assert.equal(d.nodes.get('payable-USD').textContent, '-12.00');
  assert.equal(d.nodes.get('net-USD').textContent, '-1.875 USD');
  assert.equal(d.nodes.get('receivable-JOD').textContent, '+3.00');
  assert.equal(d.nodes.get('payable-JOD').textContent, '-1.00');
  assert.equal(d.nodes.get('net-JOD').textContent, '2.709 JOD');
  assert.equal(d.nodes.get('total').textContent, '11.126 USD');
  assert.equal(d.nodes.get('totalAfterDebts').textContent, '1.946 USD');

  snapshot.settings.iqd_per_usd = 1700;
  await d.run('reload()');
  assert.equal(d.nodes.get('net-USD').textContent, '-1.875 USD');
  assert.equal(d.nodes.get('totalAfterDebts').textContent, '1.946 USD');
  assert.match(d.nodes.get('ratesText').textContent, /1700 IQD/);
});

test('freezing an account or one person currency excludes it while keeping with-frozen totals', async () => {
  const d = device();
  await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'Savings',currency:'JOD',opening_balance:100,is_frozen:false})");
  await d.run("insertRow('debt_people',{id:'33333333-3333-4333-8333-333333333333',name:'Ali',frozen_currencies:[],created_at:'2026-11-11T00:00:00Z'})");
  await d.run("insertRow('debt_entries',{id:'44444444-4444-4444-8444-444444444444',person_id:'33333333-3333-4333-8333-333333333333',direction:'owed_to_me',amount:20,currency:'JOD',note:'',occurred_on:'2026-11-11',created_at:'2026-11-11T00:00:00Z'})");
  d.run('render()');
  assert.equal(d.nodes.get('wallet-JOD').textContent, '100.00');
  assert.equal(d.nodes.get('receivable-JOD').textContent, '+20.00');

  await d.run("toggleAccountFreeze('11111111-1111-4111-8111-111111111111')");
  assert.equal(d.nodes.get('wallet-JOD').textContent, '0.00');
  assert.equal(d.nodes.get('walletWithFrozen-JOD').textContent, 'مع المجمّد: 100.00 JOD');
  assert.match(d.nodes.get('totalWithFrozen').textContent, /مع المجمّد:/);

  await d.run("toggleDebtFreeze('33333333-3333-4333-8333-333333333333', 'JOD')");
  assert.equal(d.nodes.get('receivable-JOD').textContent, '0.00');
  assert.equal(d.nodes.get('net-JOD').textContent, '0.00 JOD');
  assert.equal(d.nodes.get('netWithFrozen-JOD').textContent, 'مع المجمّد: 120.00 JOD');
  assert.match(d.nodes.get('totalAfterDebtsWithFrozen').textContent, /مع المجمّد:/);

  const restarted = device(d.storage);
  assert.equal(restarted.run('state.accounts[0].is_frozen'), true);
  assert.equal(restarted.run('JSON.stringify(state.debt_people[0].frozen_currencies)'), '["JOD"]');
});

test('unlinked spending counts in reports without changing a wallet balance', async () => {
  const d = device();
  await d.run("insertRow('accounts',{id:'11111111-1111-4111-8111-111111111111',name:'JKB',currency:'JOD',opening_balance:100})");
  d.run('render()');
  assert.equal(d.nodes.get('entryAccount').value, d.run('state.accounts[0].id'));
  d.nodes.get('entryAccount').value = '';
  d.run('updateEntryAccount()');
  d.context.document.getElementById('entryCurrency').value = 'USD';
  d.context.document.getElementById('amount').value = '10';
  d.context.document.getElementById('category').value = '🍔 أكل وشرب';
  d.context.document.getElementById('date').value = '2026-11-20';
  await d.run('saveEntry()');
  assert.equal(d.run('state.entries[0].account_id'), null);
  assert.equal(d.run('state.entries[0].currency'), 'USD');
  assert.equal(d.run('bal(state.accounts[0])'), 100);
  assert.equal(d.run("FuloosiCore.monthStats(state,'2026-11').total_spent_jod"), 7.09);
  assert.match(d.nodes.get('entryList').innerHTML, /بدون حساب/);
  assert.match(d.nodes.get('entryList').innerHTML, /USD/);
  d.run('editEntry(state.entries[0].id)');
  d.nodes.get('entryAccount').value = d.run('state.accounts[0].id');
  d.run('updateEntryAccount()');
  await d.run('saveEntry()');
  assert.equal(d.run('state.entries[0].currency'), 'JOD');
  assert.equal(d.run('bal(state.accounts[0])'), 90);
});



