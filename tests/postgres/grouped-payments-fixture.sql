-- Disposable PostgreSQL fixture, not a production schema or data dump.
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema migration_stage;
grant usage on schema auth,migration_stage,public to authenticated;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable set search_path='' as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant execute on function auth.uid() to authenticated;
create table public.companies(id uuid primary key);
create table public.company_members(company_id uuid references public.companies,user_id uuid references auth.users,role text not null);
create function migration_stage.is_member(p uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.company_members where company_id=p and user_id=auth.uid())
$$;
create function migration_stage.can_write(p uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.company_members where company_id=p and user_id=auth.uid() and role in ('owner','admin'))
$$;
create table public.bank_accounts(id uuid primary key,company_id uuid references public.companies,name text,type text);
create table public.parties(id uuid primary key,company_id uuid references public.companies,name text,document text);
create table public.transactions(id uuid primary key,company_id uuid references public.companies,description text,amount_cents bigint,
  date date,paid_at date,kind text,status text,deleted_at timestamptz,bank_account_id uuid references public.bank_accounts,party_id uuid references public.parties,fingerprint text);
alter table public.transactions enable row level security;
create policy tx_read on public.transactions for select to authenticated using(migration_stage.is_member(company_id));
create policy tx_update on public.transactions for update to authenticated using(migration_stage.can_write(company_id)) with check(migration_stage.can_write(company_id));
grant select,update on public.transactions to authenticated;
grant select on public.bank_accounts,public.parties to authenticated;
-- Existing acquirer evidence and bank statement rows are installed by the real migrations.
create table public.acquirer_reconciliation_reports(id uuid primary key,company_id uuid references public.companies,period text,scope text);
grant select on public.acquirer_reconciliation_reports to authenticated;
