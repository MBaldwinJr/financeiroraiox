-- Support monthly lookup and the foreign keys as confirmations accumulate.
create index acquirer_bank_links_active_date_idx
  on public.acquirer_bank_links(company_id,source_date) where revoked_at is null;
create index acquirer_bank_links_created_by_idx on public.acquirer_bank_links(created_by);
create index acquirer_bank_links_revoked_by_idx on public.acquirer_bank_links(revoked_by);
