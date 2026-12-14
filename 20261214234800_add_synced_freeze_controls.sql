alter table public.accounts
  add column if not exists is_frozen boolean not null default false;

alter table public.debt_people
  add column if not exists frozen_currencies text[] not null default '{}'::text[];

alter table public.debt_people
  drop constraint if exists debt_people_frozen_currencies_check;

alter table public.debt_people
  add constraint debt_people_frozen_currencies_check
  check (
    frozen_currencies <@ array['IQD','JOD','USD']::text[]
    and array_position(frozen_currencies, null) is null
  );

create or replace function public.fuloosi_import_missing(payload jsonb)
returns jsonb
language plpgsql
set search_path to ''
as $function$
declare
  who uuid := auth.uid();
  a jsonb; e jsonb; b jsonb; p jsonb; d jsonb;
  old_a public.accounts; old_e public.entries; old_b public.budgets;
  old_p public.debt_people; old_d public.debt_entries;
  frozen text[];
  ac integer := 0; ec integer := 0; bc integer := 0; pc integer := 0; dc integer := 0;
begin
  if who is null then raise exception 'Authentication required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(who::text, 0));
  if jsonb_typeof(payload -> 'accounts') is distinct from 'array'
     or jsonb_typeof(payload -> 'entries') is distinct from 'array' then
    raise exception 'Invalid backup';
  end if;

  for a in select value from jsonb_array_elements(payload -> 'accounts') loop
    select * into old_a from public.accounts where id = (a ->> 'id')::uuid;
    if found then
      if old_a.name is distinct from a ->> 'name'
         or old_a.currency is distinct from a ->> 'currency'
         or old_a.opening_balance is distinct from (a ->> 'opening_balance')::numeric
         or old_a.is_frozen is distinct from coalesce((a ->> 'is_frozen')::boolean, false) then
        raise exception 'Account conflict; no records were imported';
      end if;
    else
      insert into public.accounts(id, user_id, name, currency, opening_balance, is_frozen)
      values ((a ->> 'id')::uuid, who, a ->> 'name', a ->> 'currency', (a ->> 'opening_balance')::numeric,
              coalesce((a ->> 'is_frozen')::boolean, false));
      ac := ac + 1;
    end if;
  end loop;

  for e in select value from jsonb_array_elements(payload -> 'entries') loop
    select * into old_e from public.entries where id = (e ->> 'id')::uuid;
    if found then
      if old_e.account_id is distinct from (e ->> 'account_id')::uuid
         or old_e.currency is distinct from coalesce(e ->> 'currency', (select currency from public.accounts where id = (e ->> 'account_id')::uuid and user_id = who))
         or old_e.kind is distinct from e ->> 'kind'
         or old_e.amount is distinct from (e ->> 'amount')::numeric
         or old_e.category is distinct from e ->> 'category'
         or old_e.note is distinct from e ->> 'note'
         or old_e.occurred_on is distinct from (e ->> 'occurred_on')::date then
        raise exception 'Entry conflict; no records were imported';
      end if;
    else
      insert into public.entries(id, user_id, account_id, currency, kind, amount, category, note, occurred_on, created_at)
      values ((e ->> 'id')::uuid, who, (e ->> 'account_id')::uuid, e ->> 'currency', e ->> 'kind',
              (e ->> 'amount')::numeric, e ->> 'category', e ->> 'note',
              (e ->> 'occurred_on')::date, coalesce((e ->> 'created_at')::timestamptz, now()));
      ec := ec + 1;
    end if;
  end loop;

  for b in select value from jsonb_array_elements(coalesce(payload -> 'budgets', '[]'::jsonb)) loop
    select * into old_b from public.budgets where user_id = who and category = b ->> 'category';
    if found then
      if old_b.monthly_limit_jod is distinct from (b ->> 'monthly_limit_jod')::numeric then
        raise exception 'Budget conflict; no records were imported';
      end if;
    else
      insert into public.budgets(user_id, category, monthly_limit_jod)
      values (who, b ->> 'category', (b ->> 'monthly_limit_jod')::numeric);
      bc := bc + 1;
    end if;
  end loop;

  for p in select value from jsonb_array_elements(coalesce(payload -> 'debt_people', '[]'::jsonb)) loop
    frozen := coalesce(array(select jsonb_array_elements_text(coalesce(p -> 'frozen_currencies', '[]'::jsonb))), '{}'::text[]);
    select * into old_p from public.debt_people where id = (p ->> 'id')::uuid;
    if found then
      if old_p.name is distinct from p ->> 'name'
         or old_p.frozen_currencies is distinct from frozen then
        raise exception 'Debt person conflict; no records were imported';
      end if;
    else
      insert into public.debt_people(id, user_id, name, frozen_currencies, created_at)
      values ((p ->> 'id')::uuid, who, p ->> 'name', frozen, coalesce((p ->> 'created_at')::timestamptz, now()));
      pc := pc + 1;
    end if;
  end loop;

  for d in select value from jsonb_array_elements(coalesce(payload -> 'debt_entries', '[]'::jsonb)) loop
    select * into old_d from public.debt_entries where id = (d ->> 'id')::uuid;
    if found then
      if old_d.person_id is distinct from (d ->> 'person_id')::uuid
         or old_d.settlement_account_id is distinct from (d ->> 'settlement_account_id')::uuid
         or old_d.direction is distinct from d ->> 'direction'
         or old_d.amount is distinct from (d ->> 'amount')::numeric
         or old_d.currency is distinct from d ->> 'currency'
         or old_d.note is distinct from d ->> 'note'
         or old_d.occurred_on is distinct from (d ->> 'occurred_on')::date then
        raise exception 'Debt entry conflict; no records were imported';
      end if;
    else
      insert into public.debt_entries(id, user_id, person_id, settlement_account_id, direction, amount, currency, note, occurred_on, created_at)
      values ((d ->> 'id')::uuid, who, (d ->> 'person_id')::uuid, (d ->> 'settlement_account_id')::uuid, d ->> 'direction',
              (d ->> 'amount')::numeric, d ->> 'currency', d ->> 'note',
              (d ->> 'occurred_on')::date, coalesce((d ->> 'created_at')::timestamptz, now()));
      dc := dc + 1;
    end if;
  end loop;

  insert into public.settings(user_id, iqd_per_usd, jod_per_usd, monthly_budget_jod)
  values (
    who,
    (payload -> 'settings' ->> 'iqd_per_usd')::numeric,
    (payload -> 'settings' ->> 'jod_per_usd')::numeric,
    coalesce((payload -> 'settings' ->> 'monthly_budget_jod')::numeric, 600)
  )
  on conflict (user_id) do nothing;

  return jsonb_build_object('accounts', ac, 'entries', ec, 'budgets', bc, 'debt_people', pc, 'debt_entries', dc);
end
$function$;
