-- Bank statement imports and reconciliation.
-- All amounts are stored as integer cents. Statement debits are negative and credits positive.

create table if not exists public.bank_statement_imports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  bank_account_id uuid not null references public.bank_accounts(id) on delete restrict,
  file_name text not null,
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  file_format text not null check (file_format in ('ofx', 'csv', 'xlsx', 'pdf')),
  period_start date,
  period_end date,
  opening_balance_cents bigint,
  closing_balance_cents bigint,
  entries_count integer not null default 0 check (entries_count >= 0),
  duplicate_count integer not null default 0 check (duplicate_count >= 0),
  credit_total_cents bigint not null default 0,
  debit_total_cents bigint not null default 0,
  status text not null default 'processing' check (status in ('processing', 'imported', 'failed')),
  error text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bank_statement_imports_period_check
    check (period_start is null or period_end is null or period_start <= period_end),
  constraint bank_statement_imports_account_file_unique
    unique (bank_account_id, file_sha256)
);

create table if not exists public.bank_statement_entries (
  id uuid primary key default gen_random_uuid(),
  import_id uuid not null references public.bank_statement_imports(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  bank_account_id uuid not null references public.bank_accounts(id) on delete restrict,
  posted_at date not null,
  description text not null check (length(description) between 1 and 500),
  amount_cents bigint not null check (amount_cents <> 0),
  external_id text,
  reference text,
  balance_cents bigint,
  fingerprint text not null,
  raw_data jsonb not null default '{}'::jsonb,
  fee_type text check (fee_type in (
    'bank_tariff', 'pix_fee', 'transfer_fee', 'card_mdr',
    'anticipation', 'iof', 'interest', 'other_fee'
  )),
  fee_provider text,
  fee_amount_cents bigint not null default 0 check (fee_amount_cents >= 0),
  fee_transaction_id uuid references public.transactions(id) on delete set null,
  fee_base_amount_cents bigint check (fee_base_amount_cents is null or fee_base_amount_cents > 0),
  expected_rate_bps integer check (expected_rate_bps is null or expected_rate_bps between 0 and 10000),
  reconciliation_status text not null default 'unmatched'
    check (reconciliation_status in ('unmatched', 'matched', 'ignored')),
  matched_transaction_id uuid references public.transactions(id) on delete set null,
  match_confidence smallint check (match_confidence is null or match_confidence between 0 and 100),
  match_method text check (match_method is null or match_method in ('manual', 'suggested', 'created')),
  matched_at timestamptz,
  matched_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint bank_statement_entries_import_fingerprint_unique
    unique (import_id, fingerprint)
);

create index if not exists bank_statement_imports_company_account_date_idx
  on public.bank_statement_imports(company_id, bank_account_id, created_at desc);

create unique index if not exists bank_statement_entries_account_fingerprint_unique
  on public.bank_statement_entries(bank_account_id, fingerprint);

create index if not exists bank_statement_entries_company_account_date_idx
  on public.bank_statement_entries(company_id, bank_account_id, posted_at desc);

create index if not exists bank_statement_entries_import_date_idx
  on public.bank_statement_entries(import_id, posted_at);

create index if not exists bank_statement_entries_unmatched_idx
  on public.bank_statement_entries(company_id, bank_account_id, posted_at)
  where reconciliation_status = 'unmatched';

create unique index if not exists bank_statement_entries_one_match_per_transaction
  on public.bank_statement_entries(matched_transaction_id)
  where matched_transaction_id is not null;

create unique index if not exists bank_statement_entries_one_fee_transaction
  on public.bank_statement_entries(fee_transaction_id)
  where fee_transaction_id is not null;

alter table public.bank_statement_imports enable row level security;
alter table public.bank_statement_entries enable row level security;

drop policy if exists bank_statement_imports_member_read on public.bank_statement_imports;
create policy bank_statement_imports_member_read
  on public.bank_statement_imports for select to authenticated
  using (migration_stage.is_member(company_id));

drop policy if exists bank_statement_imports_member_insert on public.bank_statement_imports;
create policy bank_statement_imports_member_insert
  on public.bank_statement_imports for insert to authenticated
  with check (
    migration_stage.can_write(company_id)
    and created_by = (select auth.uid())
    and exists (
      select 1 from public.bank_accounts a
      where a.id = bank_account_id and a.company_id = bank_statement_imports.company_id
    )
  );

drop policy if exists bank_statement_imports_member_update on public.bank_statement_imports;
create policy bank_statement_imports_member_update
  on public.bank_statement_imports for update to authenticated
  using (migration_stage.can_write(company_id))
  with check (
    migration_stage.can_write(company_id)
    and exists (
      select 1 from public.bank_accounts a
      where a.id = bank_account_id and a.company_id = bank_statement_imports.company_id
    )
  );

drop policy if exists bank_statement_entries_member_read on public.bank_statement_entries;
create policy bank_statement_entries_member_read
  on public.bank_statement_entries for select to authenticated
  using (migration_stage.is_member(company_id));

drop policy if exists bank_statement_entries_member_insert on public.bank_statement_entries;
create policy bank_statement_entries_member_insert
  on public.bank_statement_entries for insert to authenticated
  with check (
    migration_stage.can_write(company_id)
    and exists (
      select 1 from public.bank_statement_imports i
      where i.id = import_id
        and i.company_id = bank_statement_entries.company_id
        and i.bank_account_id = bank_statement_entries.bank_account_id
    )
  );

drop policy if exists bank_statement_entries_member_update on public.bank_statement_entries;
create policy bank_statement_entries_member_update
  on public.bank_statement_entries for update to authenticated
  using (migration_stage.can_write(company_id))
  with check (
    migration_stage.can_write(company_id)
    and exists (
      select 1 from public.bank_statement_imports i
      where i.id = import_id
        and i.company_id = bank_statement_entries.company_id
        and i.bank_account_id = bank_statement_entries.bank_account_id
    )
    and exists (
      select 1 from public.bank_accounts a
      where a.id = bank_account_id and a.company_id = bank_statement_entries.company_id
    )
    and (
      matched_transaction_id is null
      or exists (
        select 1 from public.transactions t
        where t.id = matched_transaction_id
          and t.company_id = bank_statement_entries.company_id
      )
    )
    and (
      fee_transaction_id is null
      or exists (
        select 1 from public.transactions t
        where t.id = fee_transaction_id
          and t.company_id = bank_statement_entries.company_id
      )
    )
  );

revoke all on public.bank_statement_imports from anon, authenticated;
revoke all on public.bank_statement_entries from anon, authenticated;
grant select, insert, update on public.bank_statement_imports to authenticated;
grant select, insert, update on public.bank_statement_entries to authenticated;

comment on table public.bank_statement_imports is
  'Metadados de extratos bancários importados; arquivo identificado por SHA-256 por conta.';
comment on table public.bank_statement_entries is
  'Movimentações normalizadas do extrato; débitos negativos, créditos positivos e conciliação auditável.';
