-- Protect imported statement source data from edits.
-- Authenticated users may update only reconciliation and fee-analysis fields.

revoke update on table public.bank_statement_imports from authenticated;
revoke update on table public.bank_statement_entries from authenticated;

grant update (
  status,
  error,
  entries_count,
  duplicate_count,
  credit_total_cents,
  debit_total_cents,
  updated_at
) on table public.bank_statement_imports to authenticated;

grant update (
  fee_type,
  fee_amount_cents,
  fee_transaction_id,
  fee_base_amount_cents,
  expected_rate_bps,
  reconciliation_status,
  matched_transaction_id,
  match_confidence,
  match_method,
  matched_at,
  matched_by
) on table public.bank_statement_entries to authenticated;
