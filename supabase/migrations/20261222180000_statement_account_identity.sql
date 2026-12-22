-- Store a company-scoped identity digest and display metadata, never a raw full account number.
alter table public.bank_accounts
  add column if not exists statement_identity_key text,
  add column if not exists statement_bank text,
  add column if not exists statement_branch text,
  add column if not exists statement_last4 text,
  add column if not exists statement_holder text,
  add column if not exists statement_opening_known boolean;
create unique index if not exists bank_accounts_statement_identity_unique
  on public.bank_accounts(company_id, statement_identity_key)
  where statement_identity_key is not null;
-- A discovered account can only have one identity in its company. Existing
-- manually-created accounts are left unchanged; normal membership RLS remains.
do $$ begin
if not exists (select 1 from pg_constraint where conrelid='public.bank_accounts'::regclass and conname='bank_accounts_statement_identity_shape') then
  alter table public.bank_accounts
  add constraint bank_accounts_statement_identity_shape check (
    statement_identity_key is null or (
      statement_identity_key ~ '^[0-9a-f]{64}$' and
      statement_bank is not null and
      statement_branch is not null and
      statement_last4 is not null
    )
  );
end if; end $$;
-- Identical bytes identify one source file per company, not one per chosen account.
create unique index if not exists bank_statement_imports_company_file_unique
  on public.bank_statement_imports(company_id,file_sha256);
