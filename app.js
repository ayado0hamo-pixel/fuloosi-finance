'use strict';

const KEY = 'fuloosi-v3';
const CURRENCIES = ['IQD', 'JOD', 'USD'];
const labels = { IQD: '🇮🇶 عراقي', JOD: '🇯🇴 أردني', USD: '🇺🇸 دولار' };
const uid = () => crypto.randomUUID();
const today = () => new Date().toLocaleDateString('en-CA');
const thisMonth = () => today().slice(0, 7);
const initial = () => ({
  accounts: [],
  entries: [],
  transfers: [],
  budgets: FuloosiCore.defaultBudgets(),
  debt_people: [],
  debt_entries: [],
  settings: { iqd_per_usd: 1679, jod_per_usd: 0.709, monthly_budget_jod: 600 }
});

let local = initial();
let localRaw = null;
let storageBroken = false;
try {
  const raw = localStorage.getItem(KEY);
  localRaw = raw;
  if (raw) local = FuloosiCore.validate(JSON.parse(raw));
} catch (error) {
  storageBroken = true;
  setTimeout(() => alert('تعذر قراءة البيانات المحلية؛ احتفظنا بالنص الأصلي دون استبداله. ' + error.message), 0);
}

const needsLogin = () => Boolean(window.FULOOSI_CONFIG?.requireAuth);
let state = needsLogin() ? initial() : local;
let client = null;
let cloud = false;
let currentUser = null;
let authSubscription = null;
let epoch = 0;
let loading = null;
let busy = false;
let cloudReady = false;

let accountEditId = null;
let accountRevision = null;
let balanceDraft = null;
let entryEditId = null;
let entryRevision = null;
let entryDraft = null;
let entryAccountInitialized = false;
let budgetEditCategory = null;
let budgetRevision = null;
let personEditId = null;
let personRevision = null;
let debtEditId = null;
let debtRevision = null;
let debtDraft = null;
let settlementDraft = null;
let settingsDirty = false;
let settingsRevision = null;
let reportUrl = null;

const num = value => Number(value || 0);
const fmt = (value, currency = 'JOD') => new Intl.NumberFormat('en-US', {
  minimumFractionDigits: currency === 'IQD' ? 0 : 2,
  maximumFractionDigits: 3
}).format(num(value));
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const enc = value => encodeURIComponent(String(value));

function saveLocal() {
  if (storageBroken) throw Error('التخزين المحلي غير متاح؛ لم نحذف بياناتك');
  localStorage.setItem(KEY, JSON.stringify(local));
}

function localMutation(change) {
  if (needsLogin()) throw Error('سجل الدخول أولاً لحفظ بياناتك على السحابة');
  if (storageBroken) throw Error('تعذر قراءة التخزين؛ لم نغير بياناتك');
  if (localStorage.getItem(KEY) !== localRaw) throw Error('تغيرت البيانات في نافذة أخرى. حدّث الصفحة أولاً.');
  const next = structuredClone(local);
  change(next);
  const validated = FuloosiCore.validate(next);
  localStorage.setItem(KEY, JSON.stringify(validated));
  localRaw = JSON.stringify(validated);
  local = validated;
  state = local;
}

async function action(task) {
  if (busy) return;
  busy = true;
  document.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    return await task();
  } catch (error) {
    msg(error.message);
    alert(error.message);
  } finally {
    busy = false;
    document.querySelectorAll('button').forEach(button => { button.disabled = false; });
  }
}

function bal(account) {
  return FuloosiCore.balance(account, state.entries, state.transfers, state.debt_entries);
}

function debtIsFrozen(person, currency) {
  return Array.isArray(person?.frozen_currencies) && person.frozen_currencies.includes(currency);
}

function render() {
  const fullSums = Object.fromEntries(CURRENCIES.map(currency => [
    currency,
    state.accounts.filter(account => account.currency === currency).reduce((sum, account) => sum + bal(account), 0)
  ]));
  const sums = Object.fromEntries(CURRENCIES.map(currency => [
    currency,
    state.accounts.filter(account => account.currency === currency && !account.is_frozen).reduce((sum, account) => sum + bal(account), 0)
  ]));
  const emptyDebts = () => Object.fromEntries(CURRENCIES.map(currency => [currency, { receivable: 0, payable: 0 }]));
  const fullDebts = emptyDebts();
  const debts = emptyDebts();
  for (const person of state.debt_people) {
    const net = FuloosiCore.debtNet(person.id, state.debt_entries);
    for (const currency of CURRENCIES) {
      if (net[currency] > 0) fullDebts[currency].receivable += net[currency];
      else if (net[currency] < 0) fullDebts[currency].payable += Math.abs(net[currency]);
      if (!debtIsFrozen(person, currency)) {
        if (net[currency] > 0) debts[currency].receivable += net[currency];
        else if (net[currency] < 0) debts[currency].payable += Math.abs(net[currency]);
      }
    }
  }
  for (const currency of CURRENCIES) {
    const receivable = debts[currency].receivable;
    const payable = debts[currency].payable;
    const net = sums[currency] + receivable - payable;
    const fullNet = fullSums[currency] + fullDebts[currency].receivable - fullDebts[currency].payable;
    document.getElementById(`accountCount-${currency}`).textContent = state.accounts.filter(account => account.currency === currency).length;
    document.getElementById(`wallet-${currency}`).textContent = fmt(sums[currency], currency);
    document.getElementById(`receivable-${currency}`).textContent = (receivable ? '+' : '') + fmt(receivable, currency);
    document.getElementById(`payable-${currency}`).textContent = (payable ? '-' : '') + fmt(payable, currency);
    const netElement = document.getElementById(`net-${currency}`);
    netElement.textContent = fmt(net, currency) + ' ' + currency;
    netElement.classList.toggle('negative', net < 0);
    const walletWithFrozen = document.getElementById(`walletWithFrozen-${currency}`);
    const walletDiffers = fullSums[currency] !== sums[currency];
    walletWithFrozen.textContent = walletDiffers ? `مع المجمّد: ${fmt(fullSums[currency], currency)} ${currency}` : '';
    walletWithFrozen.classList.toggle('hide', !walletDiffers);
    const netWithFrozen = document.getElementById(`netWithFrozen-${currency}`);
    const netDiffers = fullNet !== net;
    netWithFrozen.textContent = netDiffers ? `مع المجمّد: ${fmt(fullNet, currency)} ${currency}` : '';
    netWithFrozen.classList.toggle('hide', !netDiffers);
  }

  const settings = state.settings;
  const toUsd = amounts => amounts.USD + amounts.IQD / num(settings.iqd_per_usd) + amounts.JOD / num(settings.jod_per_usd);
  const walletTotal = toUsd(sums);
  const fullWalletTotal = toUsd(fullSums);
  const debtAmounts = Object.fromEntries(CURRENCIES.map(currency => [currency, debts[currency].receivable - debts[currency].payable]));
  const fullDebtAmounts = Object.fromEntries(CURRENCIES.map(currency => [currency, fullDebts[currency].receivable - fullDebts[currency].payable]));
  const netTotal = walletTotal + toUsd(debtAmounts);
  const fullNetTotal = fullWalletTotal + toUsd(fullDebtAmounts);
  for (const [id, amount] of [['total', walletTotal], ['totalAfterDebts', netTotal]]) {
    const element = document.getElementById(id);
    element.textContent = fmt(amount, 'USD') + ' USD';
    element.classList.toggle('negative', amount < 0);
    const iqdEquivalent = document.getElementById(id + 'Iqd');
    iqdEquivalent.textContent = '≈ ' + fmt(amount * num(settings.iqd_per_usd), 'IQD') + ' IQD';
    iqdEquivalent.classList.toggle('negative', amount < 0);
  }
  const totalWithFrozen = document.getElementById('totalWithFrozen');
  totalWithFrozen.textContent = `مع المجمّد: ${fmt(fullWalletTotal, 'USD')} USD`;
  totalWithFrozen.classList.toggle('hide', fullWalletTotal === walletTotal);
  const totalAfterDebtsWithFrozen = document.getElementById('totalAfterDebtsWithFrozen');
  totalAfterDebtsWithFrozen.textContent = `مع المجمّد: ${fmt(fullNetTotal, 'USD')} USD`;
  totalAfterDebtsWithFrozen.classList.toggle('hide', fullNetTotal === netTotal);
  document.getElementById('ratesText').textContent = `1 USD = ${settings.iqd_per_usd} IQD = ${settings.jod_per_usd} JOD`;
  if (!settingsDirty) {
    document.getElementById('iqdRate').value = settings.iqd_per_usd;
    document.getElementById('jodRate').value = settings.jod_per_usd;
    document.getElementById('monthlyBudget').value = settings.monthly_budget_jod ?? 600;
  }

  renderAccounts();
  renderEntries();
  renderCategories();
  renderTransfers();
  renderStats();
  renderDebts();
}

function renderAccounts() {
  document.getElementById('accountList').innerHTML = CURRENCIES.map(currency => `
    <h3>${labels[currency]}</h3>
    ${state.accounts.filter(account => account.currency === currency).map(account => {
      const amount = bal(account);
      const formatted = fmt(amount, currency);
      return `
      <div class="item ${account.is_frozen ? 'frozen' : ''}">
        <div><b>${escapeHtml(account.name)}</b><br><small>${currency}</small>${account.is_frozen ? '<br><span class="frozen-badge">❄️ مجمّد</span>' : ''}</div>
        <div style="text-align:left">
          <button type="button" class="amount balance-button ${amount < 0 ? 'negative' : ''}" onclick="showBalanceForm('${account.id}')" aria-label="تعديل رصيد ${escapeHtml(account.name)}، ${formatted} ${currency}">${formatted}</button>
          <div class="controls">
            <button class="${account.is_frozen ? 'primary' : ''}" onclick="toggleAccountFreeze('${account.id}')">${account.is_frozen ? 'إلغاء التجميد' : 'تجميد'}</button>
            <button onclick="showAccountForm('${account.id}')">تعديل</button>
            <button class="danger" onclick="deleteAccount('${account.id}')">حذف</button>
          </div>
        </div>
      </div>
      `;
    }).join('') || '<small>لا توجد حسابات بهذه العملة</small>'}
    ${state.debt_people.map(person => {
      const debt = FuloosiCore.debtNet(person.id, state.debt_entries)[currency];
      if (!debt) return '';
      const frozen = debtIsFrozen(person, currency);
      return `
      <div class="item debt-wallet-row ${frozen ? 'frozen' : ''}">
        <div><b>🤝 ${escapeHtml(person.name)}</b><br><small>${currency} · ${debt > 0 ? 'إلك' : 'عليك'}</small>${frozen ? '<br><span class="frozen-badge">❄️ مجمّد</span>' : ''}</div>
        <div style="text-align:left">
          <strong class="amount ${debt > 0 ? 'good' : 'negative'}">${fmt(Math.abs(debt), currency)} ${currency}</strong>
          <div class="controls"><button class="${frozen ? 'primary' : ''}" onclick="toggleDebtFreeze('${person.id}', '${currency}')">${frozen ? 'إلغاء التجميد' : 'تجميد'}</button><button class="primary" onclick="showDebtPersonCurrency('${person.id}', '${currency}')">عرض الدين</button></div>
        </div>
      </div>
      `;
    }).join('')}
  `).join('');
}

function renderCategories() {
  const select = document.getElementById('category');
  const selected = select.value;
  const { balanceAdjustmentCategory } = FuloosiCore;
  const categories = new Set([
    ...FuloosiCore.defaultBudgets().map(row => row.category),
    ...state.budgets.map(row => row.category),
    ...state.entries.map(row => row.category),
    '💰 تحويل أو إيداع',
    'أخرى'
  ].filter(category => category !== balanceAdjustmentCategory));
  if (entryDraft?.category === balanceAdjustmentCategory) categories.add(balanceAdjustmentCategory);
  select.innerHTML = [...categories].map(category => `<option>${escapeHtml(category)}</option>`).join('');
  if ([...categories].includes(selected)) select.value = selected;

  const accountSelect = document.getElementById('entryAccount');
  const selectedAccount = accountSelect.value;
  accountSelect.innerHTML = state.accounts.map(account => `<option value="${account.id}">${escapeHtml(account.name)} — ${account.currency} (${fmt(bal(account), account.currency)})</option>`).join('') + '<option value="">بدون حساب (مصروف فقط)</option>';
  if (!entryAccountInitialized && state.accounts.length) {
    accountSelect.value = state.accounts[0].id;
    entryAccountInitialized = true;
  } else if (state.accounts.some(account => account.id === selectedAccount) || !selectedAccount) {
    accountSelect.value = selectedAccount;
  }
  updateEntryAccount();
}

function updateEntryAccount() {
  const account = state.accounts.find(row => row.id === document.getElementById('entryAccount').value);
  const withoutAccount = !account;
  document.getElementById('entryCurrencyField').classList.toggle('hide', !withoutAccount);
  document.getElementById('entryAmountLabel').textContent = withoutAccount ? 'المبلغ بعملة المصروف' : 'المبلغ بعملة الحساب';
  document.getElementById('saveEntryButton').textContent = withoutAccount ? 'حفظ المصروف بدون تعديل الأرصدة' : 'حفظ العملية وتحديث الرصيد';
  const kind = document.getElementById('kind');
  if (withoutAccount) kind.value = 'expense';
  for (const option of kind.options || []) option.disabled = withoutAccount && option.value !== 'expense';
  document.getElementById('entryAccountHint').classList.toggle('hide', !withoutAccount);
}

function renderEntries() {
  const query = document.getElementById('search').value.trim().toLowerCase();
  const currency = document.getElementById('filterCurrency').value;
  const settlements = state.debt_entries.filter(debt => debt.settlement_account_id).map(debt => {
    const person = state.debt_people.find(row => row.id === debt.person_id);
    const received = debt.direction === 'i_owe';
    return {
      ...debt,
      account_id: debt.settlement_account_id,
      kind: received ? 'income' : 'expense',
      category: received ? 'استلام تسديد دين' : 'دفع تسديد دين',
      note: [person?.name, debt.note].filter(Boolean).join(' · ')
    };
  });
  const rows = [...state.entries, ...settlements]
    .sort((a, b) => String(b.occurred_on).localeCompare(String(a.occurred_on)) || String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .filter(entry => {
      const account = state.accounts.find(row => row.id === entry.account_id);
      const entryCurrency = entry.currency ?? account?.currency;
      return entryCurrency && (!currency || entryCurrency === currency) && (!query || [account?.name || 'بدون حساب', entry.category, entry.note].join(' ').toLowerCase().includes(query));
    });

  document.getElementById('entryList').innerHTML = rows.length ? rows.map(entry => {
    const account = state.accounts.find(row => row.id === entry.account_id);
    return `
      <div class="item">
        <div><b>${escapeHtml(entry.category)}</b><br><small>${escapeHtml(account?.name || 'بدون حساب')} · ${escapeHtml(entry.occurred_on)} · ${escapeHtml(entry.note || '')}</small></div>
        <div style="text-align:left">
          <strong class="amount ${entry.kind === 'expense' ? 'negative' : 'good'}">${entry.kind === 'expense' ? '−' : '+'}${fmt(entry.amount, entry.currency ?? account?.currency)} ${entry.currency ?? account?.currency}</strong>
          <div class="controls">${entry.settlement_account_id
            ? `<button class="danger" onclick="deleteDebtEntry('${entry.id}')">حذف التسديد</button>`
            : `<button onclick="editEntry('${entry.id}')">تعديل</button><button class="danger" onclick="deleteEntry('${entry.id}')">حذف</button>`}</div>
        </div>
      </div>
    `;
  }).join('') : '<p class="muted">ماكو عمليات مسجلة بعد.</p>';

  document.getElementById('expenseSummary').textContent = 'مصاريف اليوم: ' + CURRENCIES.map(code => {
    const total = state.entries.filter(entry => FuloosiCore.isSpending(entry) && entry.occurred_on === today() && (entry.currency ?? state.accounts.find(account => account.id === entry.account_id)?.currency) === code).reduce((sum, entry) => sum + num(entry.amount), 0);
    return fmt(total, code) + ' ' + code;
  }).join(' | ');
}

function renderTransfers() {
  const from = document.getElementById('transferFrom');
  const to = document.getElementById('transferTo');
  const selectedFrom = from.value;
  const selectedTo = to.value;
  const options = state.accounts.map(account => `<option value="${account.id}">${escapeHtml(account.name)} — ${account.currency} (${fmt(bal(account), account.currency)})</option>`).join('');
  from.innerHTML = options;
  to.innerHTML = options;
  if (state.accounts.some(account => account.id === selectedFrom)) from.value = selectedFrom;
  if (state.accounts.some(account => account.id === selectedTo)) to.value = selectedTo;
  if (!selectedTo && state.accounts.length > 1) to.value = state.accounts[1].id;

  const rows = [...state.transfers].sort((a, b) => String(b.occurred_on).localeCompare(String(a.occurred_on)) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  document.getElementById('transferList').innerHTML = rows.length ? '<h3>سجل التحويلات</h3>' + rows.map(transfer => {
    const source = state.accounts.find(account => account.id === transfer.from_account_id);
    const target = state.accounts.find(account => account.id === transfer.to_account_id);
    return `
      <div class="item">
        <div><b>${escapeHtml(source?.name || 'حساب محذوف')} ← ${escapeHtml(target?.name || 'حساب محذوف')}</b><br><small>${escapeHtml(transfer.occurred_on)} · ${escapeHtml(transfer.note || '')}</small></div>
        <div style="text-align:left"><strong class="amount">−${fmt(transfer.from_amount, source?.currency)} ${source?.currency || ''} / +${fmt(transfer.to_amount, target?.currency)} ${target?.currency || ''}</strong>
          <div class="controls"><button class="danger" onclick="deleteTransfer('${transfer.id}')">حذف التحويل</button></div>
        </div>
      </div>
    `;
  }).join('') : '<p class="muted">ماكو تحويلات مسجلة بعد.</p>';
}

function renderStats() {
  const monthInput = document.getElementById('statsMonth');
  if (!monthInput.value) monthInput.value = thisMonth();
  const stats = FuloosiCore.monthStats(state, monthInput.value);
  const remainingClass = stats.total_remaining_jod < 0 ? 'negative' : 'good';
  document.getElementById('budgetSummary').innerHTML = `
    <div class="tile"><small>مصروف الشهر</small><strong>${fmt(stats.total_spent_jod)} JOD</strong></div>
    <div class="tile"><small>الميزانية الشهرية</small><strong>${fmt(stats.total_budget_jod)} JOD</strong></div>
    <div class="tile"><small>المتبقي الكلي</small><strong class="${remainingClass}">${fmt(stats.total_remaining_jod)} JOD</strong></div>
  `;

  document.getElementById('categoryStats').innerHTML = stats.rows.length ? stats.rows.map(row => {
    const percentage = row.limit_jod > 0 ? Math.min(100, row.spent_jod / row.limit_jod * 100) : 0;
    const over = row.remaining_jod != null && row.remaining_jod < 0;
    return `
      <div class="stat-card">
        <div class="bar"><b>${escapeHtml(row.category)}</b><span class="amount">${fmt(row.spent_jod)} JOD</span></div>
        ${row.limit_jod > 0
          ? `<small>الحد ${fmt(row.limit_jod)} · المتبقي <span class="${over ? 'negative' : 'good'}">${fmt(row.remaining_jod)} JOD</span></small><div class="progress ${over ? 'over' : ''}"><span style="width:${percentage}%"></span></div>`
          : '<small>ما محدد إله حد شهري بعد</small>'}
      </div>
    `;
  }).join('') : '<p class="muted">ماكو تصنيفات بعد.</p>';

  document.getElementById('budgetList').innerHTML = state.budgets.map(budget => `
    <div class="item">
      <div><b>${escapeHtml(budget.category)}</b><br><small>حد شهري</small></div>
      <div style="text-align:left"><strong class="amount">${fmt(budget.monthly_limit_jod)} JOD</strong>
        <div class="controls">
          <button onclick="showBudgetForm(decodeURIComponent('${enc(budget.category)}'))">تعديل</button>
          <button class="danger" onclick="deleteBudget(decodeURIComponent('${enc(budget.category)}'))">حذف</button>
        </div>
      </div>
    </div>
  `).join('') || '<p class="muted">أضف أول تصنيف وميزانيته.</p>';
}

function renderDebts() {
  const fullTotals = FuloosiCore.debtNet(null, state.debt_entries);
  const totals = Object.fromEntries(CURRENCIES.map(currency => [currency, 0]));
  for (const person of state.debt_people) {
    const net = FuloosiCore.debtNet(person.id, state.debt_entries);
    for (const currency of CURRENCIES) if (!debtIsFrozen(person, currency)) totals[currency] += net[currency];
  }
  document.getElementById('debtSummary').innerHTML = CURRENCIES.map(currency => `
    <div class="tile"><small>صافي الديون ${currency}</small><strong class="${totals[currency] < 0 ? 'negative' : 'good'}">${fmt(totals[currency], currency)}</strong>${totals[currency] ? `<small>${totals[currency] > 0 ? 'إلك' : 'عليك'}</small>` : ''}${totals[currency] !== fullTotals[currency] ? `<small class="frozen-inline">مع المجمّد: ${fmt(fullTotals[currency], currency)} ${currency}</small>` : ''}</div>
  `).join('');

  document.getElementById('personList').innerHTML = state.debt_people.length ? state.debt_people.map(person => {
    const net = FuloosiCore.debtNet(person.id, state.debt_entries);
    return `
      <div class="item">
        <div><b>${escapeHtml(person.name)}</b><div class="debt-chips">${CURRENCIES.filter(currency => net[currency]).map(currency => `<span class="chip ${net[currency] < 0 ? 'negative' : 'good'}">${debtIsFrozen(person, currency) ? '❄️ مجمّد · ' : ''}${net[currency] >= 0 ? 'إلك' : 'عليك'} ${fmt(Math.abs(net[currency]), currency)} ${currency}</span>`).join('') || '<span class="chip">ماكو دين مفتوح</span>'}</div></div>
        <div class="controls">
          <button onclick="showDebtHistory('${person.id}')">كشف الحركات</button>
          ${CURRENCIES.filter(currency => net[currency]).map(currency => `<button class="${debtIsFrozen(person, currency) ? 'primary' : ''}" onclick="toggleDebtFreeze('${person.id}', '${currency}')">${debtIsFrozen(person, currency) ? 'إلغاء تجميد' : 'تجميد'} ${currency}</button>`).join('')}
          ${CURRENCIES.filter(currency => net[currency]).map(currency => `<button class="primary" onclick="showSettlementForm('${person.id}', '${currency}')">تسديد ${currency}</button>`).join('')}
          <button onclick="showPersonForm('${person.id}')">تعديل الاسم</button><button class="danger" onclick="deletePerson('${person.id}')">حذف</button>
        </div>
      </div>
    `;
  }).join('') : '<p class="muted">أضف أسماء الشباب حتى تسجل الديون.</p>';

  const personSelect = document.getElementById('debtPerson');
  const selected = personSelect.value;
  const options = state.debt_people.map(person => `<option value="${person.id}">${escapeHtml(person.name)}</option>`).join('');
  personSelect.innerHTML = options;
  if (state.debt_people.some(person => person.id === selected)) personSelect.value = selected;

  const personFilter = document.getElementById('debtHistoryPerson');
  const selectedHistoryPerson = personFilter.value;
  personFilter.innerHTML = '<option value="">الكل</option>' + options;
  personFilter.value = state.debt_people.some(person => person.id === selectedHistoryPerson) ? selectedHistoryPerson : '';
  renderReportPeople();
  renderDebtHistory();
}

function renderReportPeople() {
  const select = document.getElementById('reportPerson');
  const selected = select.value;
  select.innerHTML = state.debt_people.map(person => `<option value="${person.id}">${escapeHtml(person.name)}</option>`).join('');
  select.value = state.debt_people.some(person => person.id === selected)
    ? selected
    : (state.debt_people[0]?.id || '');
}

function showDebtHistory(personId) {
  document.getElementById('debtHistoryPerson').value = personId;
  document.getElementById('debtHistoryCurrency').value = '';
  renderDebtHistory();
  const title = document.getElementById('debtHistoryTitle');
  title.focus?.({ preventScroll: true });
  title.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function showDebtCurrency(currency) {
  if (!CURRENCIES.includes(currency)) return;
  tab('debts');
  document.getElementById('debtHistoryPerson').value = '';
  document.getElementById('debtHistoryCurrency').value = currency;
  renderDebtHistory();
  const title = document.getElementById('debtHistoryTitle');
  title.focus?.({ preventScroll: true });
  title.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function showDebtPersonCurrency(personId, currency) {
  if (!state.debt_people.some(person => person.id === personId) || !CURRENCIES.includes(currency)) return;
  tab('debts');
  document.getElementById('debtHistoryPerson').value = personId;
  document.getElementById('debtHistoryCurrency').value = currency;
  renderDebtHistory();
  const title = document.getElementById('debtHistoryTitle');
  title.focus?.({ preventScroll: true });
  title.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function renderDebtHistory() {
  const personId = document.getElementById('debtHistoryPerson').value;
  const currency = document.getElementById('debtHistoryCurrency').value;
  const names = new Map(state.debt_people.map(person => [person.id, person.name]));
  const accounts = new Map(state.accounts.map(account => [account.id, account.name]));
  const rows = FuloosiCore.debtHistory(state.debt_entries, personId, currency);
  document.getElementById('debtList').innerHTML = rows.map(({ entry, balance }) => {
    const settled = Boolean(entry.settlement_account_id);
    const owedToMe = entry.direction === 'owed_to_me';
    const title = settled
      ? (owedToMe ? 'دفعت تسديد دين' : 'استلمت تسديد دين')
      : (owedToMe ? 'هو مدين إلي' : 'أنا مدين إله');
    const account = accounts.get(entry.settlement_account_id);
    const balanceClass = balance > 0 ? 'good' : balance < 0 ? 'negative' : 'muted';
    const balanceLabel = balance > 0 ? 'إلك' : balance < 0 ? 'عليك' : 'مسدّد';
    return `
      <div class="item debt-history-row">
        <div>
          <b>${escapeHtml(names.get(entry.person_id) || 'اسم محذوف')}</b>
          <div>${title}</div>
          <small><time datetime="${escapeHtml(entry.occurred_on)}" dir="ltr">${escapeHtml(entry.occurred_on)}</time>${account ? ` · ${escapeHtml(account)}` : ''}</small>
          ${entry.note ? `<div class="muted debt-history-note">${escapeHtml(entry.note)}</div>` : ''}
        </div>
        <div class="debt-history-amounts">
          <strong class="amount ${owedToMe ? 'good' : 'negative'}">${owedToMe ? '+' : '−'}${fmt(entry.amount, entry.currency)} ${entry.currency}</strong>
          <div class="debt-history-balance"><small>الرصيد بعدها</small> <span class="${balanceClass}">${balanceLabel} <bdi dir="ltr" class="amount">${fmt(Math.abs(balance), entry.currency)} ${entry.currency}</bdi></span></div>
          <div class="controls">${settled ? '' : `<button onclick="editDebtEntry('${entry.id}')">تعديل</button>`}<button class="danger" onclick="deleteDebtEntry('${entry.id}')">${settled ? 'حذف التسديد' : 'حذف'}</button></div>
        </div>
      </div>
    `;
  }).join('') || `<p class="muted">${personId || currency ? 'ماكو حركات بهذا الاختيار.' : 'ماكو حركات ديون بعد.'}</p>`;
}

function tab(id) {
  ['accounts', 'add', 'transfers', 'stats', 'debts', 'entries', 'settings'].forEach(section => document.getElementById(section).classList.toggle('hide', section !== id));
  window.scrollTo({ top: 280, behavior: 'smooth' });
}

function requireCloud() {
  if (!cloudReady || !currentUser) throw Error('انتظر نجاح المزامنة قبل الحفظ');
}

async function insertRow(table, object) {
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    requireCloud();
    const result = await client.from(table).insert({ ...object, user_id: currentUser.id }).select('*');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تعذر حفظ السجل');
  } else {
    localMutation(next => next[table].push(object));
  }
}

async function updateRow(table, id, object, revision) {
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    requireCloud();
    const result = await client.from(table).update(object).eq('id', id).eq('revision', revision).select('id');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تغير السجل من جهاز آخر أو حُذف. حدّث البيانات وراجع التعديل.');
  } else {
    localMutation(next => {
      const index = next[table].findIndex(row => row.id === id);
      if (index < 0) throw Error('السجل غير موجود');
      next[table][index] = { ...next[table][index], ...object };
    });
  }
}

async function removeRow(table, id, revision) {
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    requireCloud();
    const result = await client.from(table).delete().eq('id', id).eq('revision', revision).select('id');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تغير السجل من جهاز آخر؛ حدّث البيانات أولاً.');
  } else {
    localMutation(next => { next[table] = next[table].filter(row => row.id !== id); });
  }
}

function showAccountForm(id) {
  hideBalanceForm();
  accountEditId = id || null;
  const account = state.accounts.find(row => row.id === id);
  const hasActivity = Boolean(account && (state.entries.some(entry => entry.account_id === id)
    || state.transfers.some(transfer => transfer.from_account_id === id || transfer.to_account_id === id)
    || state.debt_entries.some(debt => debt.settlement_account_id === id)));
  accountRevision = account?.revision ?? null;
  document.getElementById('accountForm').classList.remove('hide');
  document.getElementById('accountFormTitle').textContent = account ? 'تعديل حساب' : 'إضافة حساب';
  document.getElementById('aname').value = account?.name || '';
  document.getElementById('acurrency').value = account?.currency || 'IQD';
  document.getElementById('abalance').value = account?.opening_balance ?? 0;
  document.getElementById('acurrency').disabled = hasActivity;
  document.getElementById('abalance').disabled = hasActivity;
  document.getElementById('openingBalanceField').classList.toggle('hide', hasActivity);
  document.getElementById('editBalanceAction').classList.toggle('hide', !account);
  if (account) document.getElementById('editCurrentBalance').textContent = `${fmt(bal(account), account.currency)} ${account.currency}`;
  document.getElementById('accountForm').scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}

function hideAccountForm() {
  document.getElementById('accountForm').classList.add('hide');
  document.getElementById('acurrency').disabled = false;
  document.getElementById('abalance').disabled = false;
  accountEditId = null;
  accountRevision = null;
}

function showBalanceForm(id = accountEditId) {
  if (busy) return;
  const account = state.accounts.find(row => row.id === id);
  if (!account) return;
  hideAccountForm();
  const current = bal(account);
  balanceDraft = { id, currency: account.currency, current };
  document.getElementById('balanceAccount').textContent = `${account.name} · الرصيد الحالي ${fmt(current, account.currency)} ${account.currency}`;
  document.getElementById('newBalance').value = current;
  const form = document.getElementById('balanceForm');
  form.classList.remove('hide');
  form.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  document.getElementById('newBalance').focus?.({ preventScroll: true });
  document.getElementById('newBalance').select?.();
}

function hideBalanceForm() {
  document.getElementById('balanceForm').classList.add('hide');
  document.getElementById('newBalance').value = '';
  balanceDraft = null;
}

async function saveAccountBalance() {
  const draft = balanceDraft;
  if (!draft) return;
  const target = FuloosiCore.money(document.getElementById('newBalance').value);
  if (cloud) await reload();
  const account = state.accounts.find(row => row.id === draft.id);
  if (balanceDraft !== draft) return;
  if (!account || account.currency !== draft.currency) {
    hideBalanceForm();
    throw Error('تغيّر الحساب. افتح الرصيد من القائمة مرة ثانية.');
  }
  const current = bal(account);
  if (current !== draft.current) {
    draft.current = current;
    document.getElementById('balanceAccount').textContent = `${account.name} · الرصيد الحالي ${fmt(current, account.currency)} ${account.currency}`;
    throw Error('تغيّر الرصيد بعد فتح التعديل. راجع الرصيد الحالي واضغط حفظ مرة ثانية إذا تريد تكمل.');
  }
  const difference = target - Math.round(current * 1000);
  if (difference) {
    const amount = Math.abs(difference) / 1000;
    FuloosiCore.money(amount);
    await insertRow('entries', {
      id: uid(), account_id: account.id, kind: difference < 0 ? 'expense' : 'adjustment', amount,
      category: FuloosiCore.balanceAdjustmentCategory, note: '', occurred_on: today(), created_at: new Date().toISOString()
    });
  }
  hideBalanceForm();
  if (difference) await reload({ fresh: true });
}

async function saveAccount() {
  const name = document.getElementById('aname').value.trim();
  const currency = document.getElementById('acurrency').value;
  const opening_balance = Number(document.getElementById('abalance').value);
  if (!name || !Number.isFinite(opening_balance) || Math.abs(opening_balance) > 1e12) throw Error('أدخل اسم ورصيد صحيح');
  const duplicateMessage = `هذا الاسم موجود بحساب عملته ${currency}`;
  if (!cloud && state.accounts.some(account => account.name === name && account.currency === currency && account.id !== accountEditId)) throw Error(duplicateMessage);
  const existing = state.accounts.find(account => account.id === accountEditId);
  const object = { id: accountEditId || uid(), name, currency, opening_balance, is_frozen: Boolean(existing?.is_frozen) };
  try {
    if (accountEditId) await updateRow('accounts', accountEditId, object, accountRevision);
    else await insertRow('accounts', object);
  } catch (error) {
    if (error.code === '23505') throw Error(duplicateMessage);
    throw error;
  }
  hideAccountForm();
  await reload({ fresh: true });
}

async function deleteAccount(id) {
  if (state.debt_entries.some(debt => debt.settlement_account_id === id)) throw Error('الحساب مرتبط بتسديد دين. احذف التسديد أولاً.');
  if (state.entries.some(entry => entry.account_id === id)) throw Error('الحساب يحتوي عمليات. احذف العمليات المرتبطة أولاً.');
  if (state.transfers.some(transfer => transfer.from_account_id === id || transfer.to_account_id === id)) throw Error('الحساب يحتوي تحويلات. احذف التحويلات المرتبطة أولاً.');
  if (!confirm('حذف الحساب نهائياً؟')) return;
  const account = state.accounts.find(row => row.id === id);
  if (!account) return;
  await removeRow('accounts', id, account.revision);
  await reload({ fresh: true });
}

async function toggleAccountFreeze(id) {
  const account = state.accounts.find(row => row.id === id);
  if (!account) return;
  await updateRow('accounts', id, { is_frozen: !account.is_frozen }, account.revision);
  await reload({ fresh: true });
}

async function saveEntry() {
  const account_id = document.getElementById('entryAccount').value || null;
  const account = state.accounts.find(row => row.id === account_id);
  const currency = account?.currency || document.getElementById('entryCurrency').value;
  const amount = Number(document.getElementById('amount').value);
  const selectedKind = document.getElementById('kind').value;
  const isDecrease = selectedKind === 'adjustment_decrease';
  const kind = isDecrease ? 'expense' : selectedKind;
  const selectedCategory = document.getElementById('category').value;
  const category = isDecrease ? FuloosiCore.balanceAdjustmentCategory : selectedCategory;
  const note = document.getElementById('note').value.trim();
  const occurred_on = document.getElementById('date').value;
  if ((account_id && !account) || !CURRENCIES.includes(currency) || (!account && kind !== 'expense') || !Number.isFinite(amount) || amount <= 0 || !occurred_on) throw Error('تأكد من الحساب أو العملة والمبلغ والتاريخ');
  const object = { id: entryEditId || uid(), account_id, currency, amount, kind, category, note, occurred_on, created_at: entryEditId ? entryDraft.created_at : new Date().toISOString() };
  if (entryEditId) await updateRow('entries', entryEditId, object, entryRevision);
  else await insertRow('entries', object);
  entryEditId = null;
  entryRevision = null;
  entryDraft = null;
  document.getElementById('amount').value = '';
  document.getElementById('note').value = '';
  await reload();
  tab('entries');
}

function editEntry(id) {
  const entry = state.entries.find(row => row.id === id);
  if (!entry) return;
  entryEditId = id;
  entryRevision = entry.revision ?? null;
  entryDraft = structuredClone(entry);
  tab('add');
  renderCategories();
  document.getElementById('entryAccount').value = entry.account_id || '';
  document.getElementById('entryCurrency').value = entry.currency ?? state.accounts.find(account => account.id === entry.account_id)?.currency ?? 'JOD';
  updateEntryAccount();
  document.getElementById('kind').value = entry.kind === 'expense' && !FuloosiCore.isSpending(entry) ? 'adjustment_decrease' : entry.kind;
  document.getElementById('category').value = entry.category;
  document.getElementById('date').value = entry.occurred_on;
  document.getElementById('note').value = entry.note;
  document.getElementById('amount').value = entry.amount;
}

async function deleteEntry(id) {
  const entry = state.entries.find(row => row.id === id);
  if (!entry || !confirm(entry.account_id ? 'تحذف العملية؟ راح يرجع تأثيرها من الرصيد.' : 'تحذف المصروف من السجل والإحصائيات؟')) return;
  await removeRow('entries', id, entry.revision);
  await reload();
}

function suggestTransferAmount() {
  const source = state.accounts.find(account => account.id === document.getElementById('transferFrom').value);
  const target = state.accounts.find(account => account.id === document.getElementById('transferTo').value);
  const amount = Number(document.getElementById('transferFromAmount').value);
  if (source && target && source.currency === target.currency && Number.isFinite(amount) && amount > 0) {
    document.getElementById('transferToAmount').value = amount;
  }
}

async function saveTransfer() {
  const from_account_id = document.getElementById('transferFrom').value;
  const to_account_id = document.getElementById('transferTo').value;
  const from_amount = Number(document.getElementById('transferFromAmount').value);
  const to_amount = Number(document.getElementById('transferToAmount').value);
  const occurred_on = document.getElementById('transferDate').value;
  const note = document.getElementById('transferNote').value.trim();
  if (!state.accounts.some(account => account.id === from_account_id) || !state.accounts.some(account => account.id === to_account_id)) throw Error('اختر حسابين صحيحين');
  if (from_account_id === to_account_id) throw Error('اختار حساب استلام غير حساب السحب');
  if (![from_amount, to_amount].every(amount => Number.isFinite(amount) && amount > 0) || !occurred_on) throw Error('تأكد من مبالغ التحويل والتاريخ');
  await insertRow('transfers', { id: uid(), from_account_id, to_account_id, from_amount, to_amount, occurred_on, note, created_at: new Date().toISOString() });
  document.getElementById('transferFromAmount').value = '';
  document.getElementById('transferToAmount').value = '';
  document.getElementById('transferNote').value = '';
  await reload();
  tab('transfers');
}

async function deleteTransfer(id) {
  if (!confirm('تحذف التحويل؟ راح يرجع المبلغان إلى أرصدة الحسابين.')) return;
  const transfer = state.transfers.find(row => row.id === id);
  await removeRow('transfers', id, transfer.revision);
  await reload();
}

function showBudgetForm(category) {
  budgetEditCategory = category || null;
  const budget = state.budgets.find(row => row.category === category);
  budgetRevision = budget?.revision ?? null;
  document.getElementById('budgetForm').classList.remove('hide');
  document.getElementById('budgetCategory').value = budget?.category || '';
  document.getElementById('budgetCategory').disabled = Boolean(budget);
  document.getElementById('budgetLimit').value = budget?.monthly_limit_jod ?? 0;
}

function hideBudgetForm() {
  document.getElementById('budgetForm').classList.add('hide');
  document.getElementById('budgetCategory').disabled = false;
  budgetEditCategory = null;
  budgetRevision = null;
}

async function saveBudget() {
  const category = document.getElementById('budgetCategory').value.trim();
  const monthly_limit_jod = Number(document.getElementById('budgetLimit').value);
  if (!category || category.length > 200 || !Number.isFinite(monthly_limit_jod) || monthly_limit_jod < 0 || monthly_limit_jod > 1e9) throw Error('أدخل تصنيف وحد شهري صحيح');
  if (!budgetEditCategory && state.budgets.some(row => row.category === category)) throw Error('هذا التصنيف موجود');
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    requireCloud();
    const result = budgetEditCategory
      ? await client.from('budgets').update({ monthly_limit_jod }).eq('category', budgetEditCategory).eq('revision', budgetRevision).select('category')
      : await client.from('budgets').insert({ user_id: currentUser.id, category, monthly_limit_jod }).select('category');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تغيرت الميزانية من جهاز آخر؛ حدّث البيانات');
  } else {
    localMutation(next => {
      const index = next.budgets.findIndex(row => row.category === budgetEditCategory);
      if (index >= 0) next.budgets[index].monthly_limit_jod = monthly_limit_jod;
      else next.budgets.push({ category, monthly_limit_jod });
    });
  }
  hideBudgetForm();
  await reload();
  tab('stats');
}

async function deleteBudget(category) {
  if (!confirm('تحذف حد هذا التصنيف؟ المصاريف المسجلة تبقى محفوظة.')) return;
  const budget = state.budgets.find(row => row.category === category);
  if (cloud) {
    requireCloud();
    const result = await client.from('budgets').delete().eq('category', category).eq('revision', budget.revision).select('category');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تغيرت الميزانية من جهاز آخر؛ حدّث البيانات');
  } else {
    localMutation(next => { next.budgets = next.budgets.filter(row => row.category !== category); });
  }
  await reload();
}

function showPersonForm(id) {
  personEditId = id || null;
  const person = state.debt_people.find(row => row.id === id);
  personRevision = person?.revision ?? null;
  const form = document.getElementById('personForm');
  form.classList.remove('hide');
  document.getElementById('personFormTitle').textContent = person ? 'تعديل الاسم' : 'إضافة شخص';
  document.getElementById('personName').value = person?.name || '';
  form.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}

function hidePersonForm() {
  document.getElementById('personForm').classList.add('hide');
  personEditId = null;
  personRevision = null;
}

async function savePerson() {
  const name = document.getElementById('personName').value.trim();
  if (!name || name.length > 100) throw Error('أدخل اسم صحيح');
  if (!cloud && state.debt_people.some(person => person.name === name && person.id !== personEditId)) throw Error('هذا الاسم موجود');
  const existing = state.debt_people.find(person => person.id === personEditId);
  if (personEditId && !existing) throw Error('انحذف هذا الاسم. حدّث قائمة الأسماء.');
  const object = { id: personEditId || uid(), name, frozen_currencies: existing?.frozen_currencies || [], created_at: existing?.created_at ?? new Date().toISOString() };
  try {
    if (personEditId) await updateRow('debt_people', personEditId, object, personRevision);
    else await insertRow('debt_people', object);
  } catch (error) {
    if (error.code === '23505') throw Error('هذا الاسم موجود');
    throw error;
  }
  hidePersonForm();
  await reload({ fresh: true });
  document.getElementById('debtPerson').value = object.id;
}

async function deletePerson(id) {
  if (state.debt_entries.some(entry => entry.person_id === id)) throw Error('هذا الشخص عنده حركات ديون. احذف حركاته أولاً.');
  if (!confirm('تحذف الاسم من سجل الديون؟')) return;
  const person = state.debt_people.find(row => row.id === id);
  if (!person) return;
  await removeRow('debt_people', id, person.revision);
  if (personEditId === id) hidePersonForm();
  await reload({ fresh: true });
}

async function toggleDebtFreeze(personId, currency) {
  if (!CURRENCIES.includes(currency)) return;
  const person = state.debt_people.find(row => row.id === personId);
  if (!person) return;
  const frozen = new Set(person.frozen_currencies || []);
  if (frozen.has(currency)) frozen.delete(currency);
  else frozen.add(currency);
  await updateRow('debt_people', personId, { frozen_currencies: CURRENCIES.filter(code => frozen.has(code)) }, person.revision);
  await reload({ fresh: true });
}

async function saveDebtEntry() {
  const person_id = document.getElementById('debtPerson').value;
  const direction = document.getElementById('debtDirection').value;
  const amount = FuloosiCore.money(document.getElementById('debtAmount').value) / 1000;
  const currency = document.getElementById('debtCurrency').value;
  const occurred_on = document.getElementById('debtDate').value;
  const note = document.getElementById('debtNote').value.trim();
  if (!state.debt_people.some(person => person.id === person_id)) throw Error('أضف اسم الشخص أولاً');
  if (amount <= 0 || !occurred_on) throw Error('تأكد من المبلغ والتاريخ');
  const object = { id: debtEditId || uid(), person_id, direction, amount, currency, occurred_on, note, created_at: debtEditId ? debtDraft.created_at : new Date().toISOString() };
  if (debtEditId) await updateRow('debt_entries', debtEditId, object, debtRevision);
  else await insertRow('debt_entries', object);
  cancelDebtEdit();
  await reload({ fresh: true });
}

function editDebtEntry(id) {
  const entry = state.debt_entries.find(row => row.id === id);
  if (!entry || entry.settlement_account_id) return;
  debtEditId = id;
  debtRevision = entry.revision ?? null;
  debtDraft = structuredClone(entry);
  document.getElementById('debtFormTitle').textContent = 'تعديل الدين';
  document.getElementById('cancelDebtEdit').classList.remove('hide');
  document.getElementById('debtPerson').value = entry.person_id;
  document.getElementById('debtDirection').value = entry.direction;
  document.getElementById('debtAmount').value = entry.amount;
  document.getElementById('debtCurrency').value = entry.currency;
  document.getElementById('debtDate').value = entry.occurred_on;
  document.getElementById('debtNote').value = entry.note;
  document.getElementById('debtFormTitle').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function cancelDebtEdit() {
  debtEditId = null;
  debtRevision = null;
  debtDraft = null;
  document.getElementById('debtFormTitle').textContent = 'إضافة دين';
  document.getElementById('cancelDebtEdit').classList.add('hide');
  document.getElementById('debtAmount').value = '';
  document.getElementById('debtNote').value = '';
  document.getElementById('debtDate').value = today();
}

function showSettlementForm(personId, currency) {
  const person = state.debt_people.find(row => row.id === personId);
  const net = FuloosiCore.debtNet(personId, state.debt_entries)[currency];
  if (!person || !net) return;
  const accounts = state.accounts.filter(account => account.currency === currency);
  if (!accounts.length) {
    alert(`أضف حساب بعملة ${currency} حتى تسجّل التسديد.`);
    return;
  }
  const received = net > 0;
  settlementDraft = { id: uid(), personId, currency, direction: received ? 'i_owe' : 'owed_to_me' };
  document.getElementById('settlementTitle').textContent = received ? 'استلام تسديد من ' + person.name : 'دفع تسديد إلى ' + person.name;
  document.getElementById('settlementDetails').textContent = `المبلغ المتبقي: ${fmt(Math.abs(net), currency)} ${currency}`;
  document.getElementById('settlementAccountLabel').textContent = received ? 'أضف المبلغ إلى حساب' : 'اخصم المبلغ من حساب';
  const accountSelect = document.getElementById('settlementAccount');
  accountSelect.innerHTML = accounts.map(account => `<option value="${account.id}">${escapeHtml(account.name)}</option>`).join('');
  accountSelect.value = accounts[0].id;
  document.getElementById('settlementAmount').value = Math.min(Math.abs(net), 1e12);
  document.getElementById('settlementDate').value = today();
  const form = document.getElementById('settlementForm');
  form.classList.remove('hide');
  form.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}

function hideSettlementForm() {
  settlementDraft = null;
  document.getElementById('settlementForm').classList.add('hide');
}

async function saveDebtSettlement() {
  const draft = settlementDraft;
  if (!draft) return;
  const accountId = document.getElementById('settlementAccount').value;
  const account = state.accounts.find(row => row.id === accountId);
  const amount = FuloosiCore.money(document.getElementById('settlementAmount').value) / 1000;
  const occurredOn = document.getElementById('settlementDate').value;
  if (!account || account.currency !== draft.currency) throw Error('اختار حساب بنفس عملة الدين.');
  if (amount <= 0 || !occurredOn) throw Error('تأكد من مبلغ التسديد والتاريخ.');
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    if (draft !== settlementDraft) return;
    requireCloud();
    const { error } = await client.rpc('fuloosi_settle_debt', {
      p_id: draft.id, p_person_id: draft.personId, p_account_id: accountId,
      p_currency: draft.currency, p_direction: draft.direction, p_amount: amount, p_occurred_on: occurredOn
    });
    if (error) throw error;
  } else {
    const net = FuloosiCore.debtNet(draft.personId, state.debt_entries)[draft.currency];
    if ((draft.direction === 'i_owe' ? net : -net) < amount) throw Error('مبلغ التسديد أكبر من الرصيد المتبقي أو اتجاه الدين تغيّر.');
    await insertRow('debt_entries', {
      id: draft.id, person_id: draft.personId, settlement_account_id: accountId, direction: draft.direction,
      amount, currency: draft.currency, occurred_on: occurredOn, note: '', created_at: new Date().toISOString()
    });
  }
  if (draft !== settlementDraft) return;
  hideSettlementForm();
  await reload({ fresh: true });
}

async function deleteDebtEntry(id) {
  const entry = state.debt_entries.find(row => row.id === id);
  if (!entry) return;
  if (!confirm(entry.settlement_account_id ? 'تحذف التسديد وترجع المبلغ إلى رصيد الدين والحساب قبل الدفعة؟' : 'تحذف حركة الدين؟')) return;
  await removeRow('debt_entries', id, entry.revision);
  if (debtEditId === id) cancelDebtEdit();
  await reload({ fresh: true });
}

async function saveSettings() {
  const iqd_per_usd = Number(document.getElementById('iqdRate').value);
  const jod_per_usd = Number(document.getElementById('jodRate').value);
  const monthly_budget_jod = Number(document.getElementById('monthlyBudget').value);
  if (![iqd_per_usd, jod_per_usd].every(value => Number.isFinite(value) && value > 0 && value <= 1e9) || !Number.isFinite(monthly_budget_jod) || monthly_budget_jod < 0 || monthly_budget_jod > 1e9) throw Error('الإعدادات المالية غير صالحة');
  if (cloud) {
    requireCloud();
    if (loading) await loading;
    requireCloud();
    const row = { user_id: currentUser.id, iqd_per_usd, jod_per_usd, monthly_budget_jod };
    const revision = settingsDirty ? settingsRevision : state.settings.revision;
    const result = revision
      ? await client.from('settings').update(row).eq('user_id', currentUser.id).eq('revision', revision).select('user_id')
      : await client.from('settings').insert(row).select('user_id');
    if (result.error) throw result.error;
    if (result.data.length !== 1) throw Error('تغيرت الإعدادات من جهاز آخر؛ حدّث البيانات');
  } else {
    localMutation(next => { next.settings = { iqd_per_usd, jod_per_usd, monthly_budget_jod }; });
  }
  settingsDirty = false;
  settingsRevision = null;
  await reload();
  msg('تم حفظ الإعدادات والميزانية الشهرية');
}

const reportFormats = {
  xlsx: { library: 'ExcelJS', script: 'exceljs-4.4.0.min.js', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: 'Excel' },
  pdf: { library: 'PDFLib', script: 'pdf-lib-1.17.1.min.js', mime: 'application/pdf', label: 'PDF' }
};

function updateReportPeriod() {
  const isMonth = document.getElementById('reportPeriod').value === 'month';
  document.getElementById('reportMonthField').classList.toggle('hide', !isMonth);
  const input = document.getElementById('reportMonth');
  if (isMonth && !input.value) input.value = thisMonth();
}

function updateReportType() {
  const personOnly = document.getElementById('reportType').value === 'debt_person';
  document.getElementById('reportPersonField').classList.toggle('hide', !personOnly);
  if (personOnly) renderReportPeople();
  clearReportDownload();
}

function clearReportDownload() {
  if (reportUrl) {
    URL.revokeObjectURL(reportUrl);
    reportUrl = null;
    document.getElementById('reportDownload').removeAttribute('href');
  }
  document.getElementById('reportDownloadBox').classList.add('hide');
}

async function loadReportLibrary(format) {
  if (window[format.library]) return window[format.library];
  const script = document.createElement('script');
  script.src = format.script;
  await new Promise((resolve, reject) => {
    script.onload = resolve;
    script.onerror = () => reject(Error(`تعذر تحميل أداة ${format.label}. جرّب مرة ثانية.`));
    document.head.appendChild(script);
  }).finally(() => script.remove());
  if (!window[format.library]) throw Error('تعذر تجهيز التصدير.');
  return window[format.library];
}

async function exportReport(extension) {
  const format = reportFormats[extension];
  if (!format) throw Error('صيغة التصدير غير متاحة.');
  const reportType = document.getElementById('reportType').value || 'full';
  const debtPersonId = reportType === 'debt_person' ? document.getElementById('reportPerson').value : '';
  if (reportType === 'debt_person' && !debtPersonId) throw Error('اختار الشخص المراد تصدير دينه.');
  const month = document.getElementById('reportPeriod').value === 'month' ? document.getElementById('reportMonth').value : '';
  if (!month && document.getElementById('reportPeriod').value === 'month') throw Error('اختار الشهر أولاً.');
  const status = document.getElementById('reportStatus');
  clearReportDownload();
  status.textContent = `جاري تجهيز ${format.label}…`;
  const version = epoch;
  try {
    if (cloud || needsLogin()) {
      if (!currentUser) throw Error('سجّل الدخول حتى تصدّر بياناتك.');
      await reload({ fresh: true });
      if (version !== epoch) return;
      requireCloud();
    } else if (storageBroken) {
      throw Error('تعذر قراءة البيانات المحلية.');
    }
    const report = FuloosiReports.build(state, month, today(), { type: reportType, debtPersonId });
    const library = await loadReportLibrary(format);
    if (version !== epoch) return;
    const bytes = extension === 'xlsx'
      ? await FuloosiReports.excel(report, library)
      : await FuloosiReports.pdf(report, library, document);
    if (version !== epoch) return;
    reportUrl = URL.createObjectURL(new Blob([bytes], { type: format.mime }));
    const link = document.getElementById('reportDownload');
    link.href = reportUrl;
    link.download = `${report.fileBase || 'fuloosi'}-${month || 'all'}-${report.stamp}.${extension}`;
    link.textContent = `تنزيل ${format.label}`;
    document.getElementById('reportDownloadBox').classList.remove('hide');
    status.textContent = `ملف ${format.label} جاهز.`;
    link.click();
  } catch (error) {
    if (version !== epoch) return;
    status.textContent = error.message;
    throw error;
  }
}

function exportData() {
  const blob = new Blob([JSON.stringify({ format: 'fuloosi-v4', exported_at: new Date().toISOString(), ...state }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'fuloosi-backup-' + today() + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function importData(input) {
  try {
    if (cloud) throw Error('الاستيراد متاح محلياً فقط. رفع السحابة يضيف السجلات دون استبدالها.');
    const file = input.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) throw Error('الملف أكبر من 10 MB');
    const next = FuloosiCore.validate(JSON.parse(await file.text()));
    if (!confirm('هذا سيستبدل بيانات فلوسي المحلية فقط. هل توافق؟ ستُحفظ النسخة السابقة تلقائياً.')) return;
    if (storageBroken) throw Error('يوجد خطأ في البيانات الحالية؛ لن نستبدلها');
    localStorage.setItem('fuloosi-before-import-' + Date.now(), JSON.stringify(local));
    localMutation(target => Object.assign(target, next));
    render();
    msg('تم الاستيراد وحفظ نسخة من البيانات السابقة');
  } finally {
    input.value = '';
  }
}

function msg(text) {
  document.getElementById('message').textContent = text;
}

function clearForms() {
  entryAccountInitialized = false;
  settingsDirty = false;
  settingsRevision = null;
  accountEditId = null;
  entryEditId = null;
  budgetEditCategory = null;
  personEditId = null;
  debtEditId = null;
  hideAccountForm();
  hideBalanceForm();
  hideBudgetForm();
  hidePersonForm();
  hideSettlementForm();
  document.getElementById('debtHistoryPerson').value = '';
  document.getElementById('debtHistoryCurrency').value = '';
  clearReportDownload();
  document.getElementById('reportStatus').textContent = '';
  cancelDebtEdit();
  ['amount', 'note', 'password', 'aname', 'abalance', 'personName', 'budgetCategory', 'budgetLimit'].forEach(id => { document.getElementById(id).value = ''; });
}

function snapshotState(data) {
  return {
    accounts: data?.accounts || [],
    entries: data?.entries || [],
    transfers: data?.transfers || [],
    budgets: data?.budgets || [],
    debt_people: data?.debt_people || [],
    debt_entries: data?.debt_entries || [],
    settings: data?.settings || initial().settings
  };
}

async function activate(session) {
  const id = session?.user?.id || null;
  if (id === currentUser?.id && cloud === Boolean(session)) {
    if (session) await reload();
    return;
  }
  epoch++;
  loading = null;
  currentUser = session?.user || null;
  cloud = Boolean(session);
  cloudReady = false;
  clearForms();
  if (currentUser?.email) document.getElementById('email').value = currentUser.email;
  document.getElementById('recoverButton').classList.toggle('hide', !currentUser);
  state = cloud || needsLogin() ? initial() : local;
  render();
  document.getElementById('status').textContent = cloud ? 'جارٍ تحميل بيانات حسابك' : needsLogin() ? 'سجل الدخول لحفظ بياناتك' : 'محلي على هذا الجهاز';
  document.getElementById('localWarn').classList.toggle('hide', cloud);
  await reload();
}

async function connectCloud() {
  const url = document.getElementById('sbUrl').value.trim();
  const key = document.getElementById('sbKey').value.trim();
  if (!FuloosiCore.validConfig(url, key)) throw Error('أدخل رابط Supabase ومفتاح publishable أو anon فقط');
  if (!window.supabase) throw Error('تعذر تحميل مكتبة الاتصال؛ تحقق من الإنترنت');
  if (client) {
    if (url !== client.supabaseUrl.replace(/\/$/, '')) throw Error('المشروع مرتبط بالفعل؛ حدّث الصفحة قبل تغييره');
    return;
  }
  localStorage.setItem('fuloosi-cloud-config', JSON.stringify({ url, key }));
  client = window.supabase.createClient(url, key, {
    auth: { storageKey: 'fuloosi-auth-' + new URL(url).hostname, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
  });
  document.getElementById('authBox').classList.remove('hide');
  authSubscription = client.auth.onAuthStateChange((event, session) => {
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') document.getElementById('recoverButton').classList.remove('hide');
      activate(session).catch(error => msg(error.message));
    }, 0);
  }).data.subscription;
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  await activate(data.session);
  msg(data.session ? 'تم الاتصال بحسابك' : 'سجل الدخول أو أنشئ حساباً');
}

const credentials = () => ({ email: document.getElementById('email').value.trim(), password: document.getElementById('password').value });

async function signUp() {
  if (!client) throw Error('اربط المشروع أولاً');
  const values = credentials();
  if (values.password.length < 12) throw Error('استخدم كلمة مرور لا تقل عن 12 حرفاً');
  const { data, error } = await client.auth.signUp({ ...values, options: { emailRedirectTo: location.origin + location.pathname } });
  document.getElementById('password').value = '';
  if (error) throw error;
  if (data.session) await activate(data.session);
  msg('راجع بريدك لتأكيد الحساب ثم سجل الدخول.');
}

async function signIn() {
  if (!client) throw Error('اربط المشروع أولاً');
  const { data, error } = await client.auth.signInWithPassword(credentials());
  document.getElementById('password').value = '';
  if (error) throw error;
  await activate(data.session);
  msg('تم تسجيل الدخول');
}

async function signOut() {
  if (client) {
    const { error } = await client.auth.signOut();
    if (error) throw error;
  }
  await activate(null);
  document.getElementById('recoverButton').classList.add('hide');
  msg('تم تسجيل الخروج');
}

async function resetPassword() {
  if (!client) throw Error('اربط المشروع أولاً');
  const email = credentials().email || currentUser?.email || '';
  if (!email) throw Error('اكتب البريد الإلكتروني أولاً');
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: new URL('reset-password.html', location.href).href });
  if (error) throw error;
  msg('إذا كان البريد مسجلاً، سيصله رابط يفتح صفحة مستقلة لتعيين كلمة مرور جديدة.');
}

async function updatePassword() {
  const password = credentials().password;
  if (password.length < 12) throw Error('استخدم 12 حرفاً على الأقل');
  const { error } = await client.auth.updateUser({ password });
  document.getElementById('password').value = '';
  if (error) throw error;
  document.getElementById('recoverButton').classList.add('hide');
  msg('تم تغيير كلمة المرور');
}

async function reload({ fresh = false } = {}) {
  if (!cloud) {
    state = needsLogin() ? initial() : local;
    render();
    return;
  }
  if (loading && !fresh) return loading;
  const version = epoch;
  const who = currentUser.id;
  const task = (async () => {
    const { data, error } = await client.rpc('fuloosi_snapshot');
    if (loading !== task || version !== epoch || who !== currentUser?.id) return;
    if (error) {
      cloudReady = false;
      document.getElementById('status').textContent = '⚠️ تعذرت المزامنة';
      document.getElementById('syncInfo').textContent = 'لم تنجح المزامنة؛ البيانات المعروضة قديمة';
      throw error;
    }
    state = snapshotState(data);
    cloudReady = true;
    document.getElementById('status').textContent = '☁️ ' + currentUser.email;
    document.getElementById('syncInfo').textContent = 'آخر مزامنة: ' + new Date().toLocaleTimeString('ar-JO');
    render();
  })();
  loading = task;
  try { await task; } finally { if (loading === task) loading = null; }
}

async function syncNow() {
  await reload();
  if (!cloud) msg('تستخدم التخزين المحلي؛ سجل الدخول للمزامنة بين الأجهزة');
}

async function migrateLocal() {
  if (!cloud) throw Error('سجل دخول أولاً');
  requireCloud();
  const payload = FuloosiCore.validate(local);
  if (!confirm('إضافة بيانات النسخة المحلية إلى حسابك؟ لن نستبدل أي سجل أو إعداد موجود.')) return;
  const { data, error } = await client.rpc('fuloosi_import_missing', { payload });
  if (error) throw error;
  await reload();
  msg('تمت إضافة السجلات الناقصة فقط. بياناتك المحلية محفوظة.');
}

const protectedActions = {
  saveAccount, saveAccountBalance, deleteAccount, toggleAccountFreeze, saveEntry, deleteEntry, saveBudget, deleteBudget,
  saveTransfer, deleteTransfer, savePerson, deletePerson, toggleDebtFreeze, saveDebtEntry, saveDebtSettlement, deleteDebtEntry, saveSettings,
  connectCloud, signUp, signIn, signOut, resetPassword, updatePassword, syncNow, migrateLocal, exportReport
};
for (const [name, original] of Object.entries(protectedActions)) {
  window[name] = (...args) => action(() => original(...args));
}

Object.assign(window, {
  tab,
  showAccountForm,
  hideAccountForm,
  showBalanceForm,
  hideBalanceForm,
  editEntry,
  updateEntryAccount,
  renderEntries,
  renderStats,
  showBudgetForm,
  hideBudgetForm,
  showPersonForm,
  hidePersonForm,
  showDebtHistory,
  renderDebtHistory,
  showSettlementForm,
  hideSettlementForm,
  editDebtEntry,
  cancelDebtEdit,
  suggestTransferAmount,
  updateReportPeriod,
  updateReportType,
  exportData,
  importData
});

document.getElementById('kind').addEventListener('change', updateEntryAccount);

for (const id of ['iqdRate', 'jodRate', 'monthlyBudget']) {
  document.getElementById(id).addEventListener('input', () => {
    if (needsLogin() && !cloudReady) return;
    if (!settingsDirty) {
      settingsRevision = state.settings.revision ?? null;
      settingsDirty = true;
    }
  });
}

window.addEventListener('online', () => { if (cloud) reload().catch(error => msg(error.message)); });
window.addEventListener('offline', () => {
  if (cloud) {
    cloudReady = false;
    document.getElementById('status').textContent = '⚠️ لا يوجد اتصال';
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && cloud) reload().catch(error => msg(error.message)); });
setInterval(() => { if (cloud && !document.hidden && !busy) reload().catch(error => msg(error.message)); }, 15000);

(async () => {
  document.getElementById('date').value = today();
  document.getElementById('transferDate').value = today();
  document.getElementById('debtDate').value = today();
  document.getElementById('statsMonth').value = thisMonth();
  render();
  if (needsLogin()) {
    tab('settings');
    document.getElementById('localWarn').textContent = 'سجل الدخول أو أنشئ حساباً حتى تنحفظ بياناتك وتتزامن بين أجهزتك.';
    document.getElementById('projectSetup').classList.add('hide');
  }
  try {
    const config = window.FULOOSI_CONFIG?.url ? window.FULOOSI_CONFIG : JSON.parse(localStorage.getItem('fuloosi-cloud-config') || 'null');
    if (config) {
      document.getElementById('sbUrl').value = config.url;
      document.getElementById('sbKey').value = config.key;
      await connectCloud();
    }
  } catch (error) {
    msg(error.message);
  }
})();


