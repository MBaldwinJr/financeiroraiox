-- Confirmed bank-receipt evidence, separate from amounts in the books.
create table public.acquirer_bank_links (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  bank_entry_id uuid not null references public.bank_statement_entries(id) on delete restrict,
  period text not null check (period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}/[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  scope text not null check (scope ~ '^[0-9]{11}([0-9]{3})?$'),
  source_key text not null check (length(source_key) between 1 and 250),
  provider text not null check (length(provider) between 1 and 80),
  source_date date not null,
  expected_cents bigint not null check (expected_cents > 0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  check ((revoked_at is null) = (revoked_by is null))
);
create unique index acquirer_bank_links_active_entry on public.acquirer_bank_links(bank_entry_id) where revoked_at is null;
create unique index acquirer_bank_links_active_source on public.acquirer_bank_links(company_id,period,scope,source_key) where revoked_at is null;
create index acquirer_bank_links_company_period on public.acquirer_bank_links(company_id,period,scope);
alter table public.acquirer_bank_links enable row level security;
revoke all on public.acquirer_bank_links from anon, authenticated;
grant select, insert on public.acquirer_bank_links to authenticated;
grant update(revoked_at,revoked_by) on public.acquirer_bank_links to authenticated;
create policy acquirer_bank_links_member_read on public.acquirer_bank_links for select to authenticated
  using(migration_stage.is_member(company_id));
create policy acquirer_bank_links_writer_insert on public.acquirer_bank_links for insert to authenticated
  with check(migration_stage.can_write(company_id) and created_by=(select auth.uid())
    and revoked_at is null and revoked_by is null
    and exists(select 1 from public.acquirer_reconciliation_reports r where r.company_id=acquirer_bank_links.company_id
       and r.period=acquirer_bank_links.period and split_part(r.scope,':',1)=acquirer_bank_links.scope)
    and exists(select 1 from public.bank_statement_entries e where e.id=bank_entry_id
       and e.company_id=acquirer_bank_links.company_id and e.amount_cents=expected_cents
       and e.reconciliation_status='unmatched'));
create policy acquirer_bank_links_writer_revoke on public.acquirer_bank_links for update to authenticated
  using(migration_stage.can_write(company_id) and revoked_at is null)
  with check(migration_stage.can_write(company_id) and revoked_at is not null and revoked_by=(select auth.uid()));

-- Lock the source movement while validating each confirmed link. Any conflict
-- rejects the entire insert; existing accounting records are never changed.
create or replace function public.validate_acquirer_bank_link()
returns trigger language plpgsql security invoker set search_path='' as $$
declare e record;
begin
  select b.id,b.reconciliation_status,b.amount_cents,b.posted_at,b.matched_transaction_id,b.fee_transaction_id
    into e from public.bank_statement_entries b
    join public.bank_statement_imports i on i.id=b.import_id and i.company_id=b.company_id and i.status='imported'
    where b.company_id=new.company_id and b.id=new.bank_entry_id for update of b;
  if not found or e.reconciliation_status<>'unmatched' or e.matched_transaction_id is not null
    or e.fee_transaction_id is not null or e.amount_cents<>new.expected_cents
    or e.posted_at<new.source_date or e.posted_at>new.source_date+3
    then raise exception 'Movimentação bancária alterada ou não elegível.'; end if;
  if exists(select 1 from public.transactions t where t.company_id=new.company_id and t.deleted_at is null
    and t.fingerprint='bank-statement:'||new.bank_entry_id::text) then
    raise exception 'Já existe lançamento financeiro criado a partir do extrato.';
  end if;
  return new;
end $$;
revoke all on function public.validate_acquirer_bank_link() from public, anon;
create trigger validate_acquirer_bank_link before insert on public.acquirer_bank_links
  for each row execute function public.validate_acquirer_bank_link();
-- The existing manual bank workflow cannot also claim a confirmed settlement.
create or replace function public.guard_acquirer_bank_link()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if (new.reconciliation_status is distinct from old.reconciliation_status
      or new.matched_transaction_id is distinct from old.matched_transaction_id)
    and exists(select 1 from public.acquirer_bank_links l where l.company_id=new.company_id
      and l.bank_entry_id=new.id and l.revoked_at is null)
    then raise exception 'Crédito confirmado em adquirentes. Revogue o vínculo antes de alterar.'; end if;
  return new;
end $$;
revoke all on function public.guard_acquirer_bank_link() from public, anon;
create trigger guard_acquirer_bank_link before update of reconciliation_status,matched_transaction_id on public.bank_statement_entries
  for each row execute function public.guard_acquirer_bank_link();
-- Serialize creation of bank-import financial transactions against the same
-- evidence lock, including concurrent requests to the existing server action.
create or replace function public.guard_acquirer_bank_transaction()
returns trigger language plpgsql security invoker set search_path='' as $$
declare entry_id uuid;
begin
  if new.fingerprint is null or new.fingerprint !~ '^bank-statement:[0-9a-fA-F-]{36}$' then return new; end if;
  entry_id:=substring(new.fingerprint from 16)::uuid;
  perform b.id from public.bank_statement_entries b where b.company_id=new.company_id and b.id=entry_id for update;
  if exists(select 1 from public.acquirer_bank_links l where l.company_id=new.company_id
      and l.bank_entry_id=entry_id and l.revoked_at is null)
    then raise exception 'Crédito confirmado em adquirentes. Não crie uma nova receita.'; end if;
  return new;
end $$;
revoke all on function public.guard_acquirer_bank_transaction() from public, anon;
create trigger guard_acquirer_bank_transaction before insert on public.transactions
  for each row execute function public.guard_acquirer_bank_transaction();
comment on table public.acquirer_bank_links is 'User-confirmed audit evidence only; never revenue, expense, or cash flow. Soft reversal preserves history.';
