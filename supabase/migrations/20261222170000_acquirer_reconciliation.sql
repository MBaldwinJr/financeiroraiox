-- Immutable evidence used by the reconciliation workspace, never by DRE or transaction posting.
create table if not exists public.acquirer_reconciliation_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  file_name text not null check (length(file_name) between 1 and 250),
  file_sha256 text not null check (file_sha256 ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('pagbank','vloz-sales','vloz-balance','cielo','vero','banricompras')),
  scope text not null check (length(scope) between 1 and 100),
  period text not null check (length(period) between 1 and 100),
  report jsonb not null check (jsonb_typeof(report) = 'object' and octet_length(report::text) <= 4000000),
  unique(company_id,file_sha256)
);
create index if not exists acquirer_reports_company_period_idx
  on public.acquirer_reconciliation_reports(company_id,period,created_at desc);
alter table public.acquirer_reconciliation_reports enable row level security;
revoke all on public.acquirer_reconciliation_reports from anon, authenticated;
grant select, insert on public.acquirer_reconciliation_reports to authenticated;
drop policy if exists acquirer_report_member_read on public.acquirer_reconciliation_reports;
create policy acquirer_report_member_read on public.acquirer_reconciliation_reports for select to authenticated
  using (migration_stage.is_member(company_id));
drop policy if exists acquirer_report_writer_insert on public.acquirer_reconciliation_reports;
create policy acquirer_report_writer_insert on public.acquirer_reconciliation_reports for insert to authenticated
  with check (migration_stage.can_write(company_id) and created_by=(select auth.uid()));
comment on table public.acquirer_reconciliation_reports is 'Private, append-only source reports; reconciliation evidence only, not cash or revenue.';
