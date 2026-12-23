-- Allow individually reviewed exact candidates in the same atomic batch. No bulk select of unverified cases.
create or replace function public.confirm_bank_statement_batch(p_company_id uuid,p_month date,p_pairs jsonb)
returns integer
language plpgsql volatile security invoker set search_path = ''
as $$
declare n integer; affected integer; pair record; preview jsonb;
begin
  if auth.uid() is null or not coalesce(migration_stage.can_write(p_company_id),false) then
    raise exception 'Empresa não autorizada para conciliar.';
  end if;
  if p_pairs is null or jsonb_typeof(p_pairs)<>'array' then raise exception 'Seleção inválida.'; end if;
  n:=jsonb_array_length(p_pairs);
  if n<1 or n>100 then raise exception 'Selecione de 1 a 100 movimentações.'; end if;
  if (select count(distinct entry_id) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean))<>n
    or (select count(distinct transaction_id) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean))<>n
    then raise exception 'Seleção duplicada ou inválida.'; end if;
  -- Lock selected rows in deterministic order; the unique match index also rejects concurrent claims.
  perform e.id from public.bank_statement_entries e
    join jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean) on x.entry_id=e.id
    where e.company_id=p_company_id order by e.id for update of e;
  perform t.id from public.transactions t
    join jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean) on x.transaction_id=t.id
    where t.company_id=p_company_id order by t.id for update of t;
  preview:=public.preview_bank_statement_batch(p_company_id,p_month);
  if (select count(*) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean)
    join jsonb_array_elements(preview->'rows') r on r->>'entryId'=x.entry_id::text
      and r->>'transactionId'=x.transaction_id::text
      and (r->>'state'='ready' or (r->>'state'='review' and x.reviewed is true)))<>n
    then raise exception 'As sugestões mudaram. Atualize a análise antes de confirmar.'; end if;
  for pair in
    select e.id as entry_id,e.bank_account_id,x.transaction_id,x.reviewed
    from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid,reviewed boolean)
    join public.bank_statement_entries e on e.id=x.entry_id and e.company_id=p_company_id
    order by e.id
  loop
    update public.transactions t set bank_account_id=pair.bank_account_id
      where t.id=pair.transaction_id and t.company_id=p_company_id and t.status='paid'
        and t.kind='expense' and t.deleted_at is null
        and (t.bank_account_id is null or t.bank_account_id=pair.bank_account_id);
    get diagnostics affected=row_count;
    if affected<>1 then raise exception 'Lançamento alterado; nenhum vínculo foi gravado.'; end if;
    update public.bank_statement_entries e set reconciliation_status='matched',matched_transaction_id=pair.transaction_id,
      match_method=case when pair.reviewed is true then 'manual' else 'suggested' end,match_confidence=100,matched_at=now(),matched_by=auth.uid()
      where e.id=pair.entry_id and e.company_id=p_company_id and e.reconciliation_status='unmatched'
        and e.fee_type is null and e.fee_transaction_id is null and e.amount_cents<0;
    get diagnostics affected=row_count;
    if affected<>1 then raise exception 'Movimentação alterada; nenhum vínculo foi gravado.'; end if;
  end loop;
  return n;
end;
$$;
revoke all on function public.confirm_bank_statement_batch(uuid,date,jsonb) from public, anon;
grant execute on function public.confirm_bank_statement_batch(uuid,date,jsonb) to authenticated;
