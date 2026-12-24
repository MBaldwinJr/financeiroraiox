-- Read-only monthly inventory. The same eligibility predicate used by final
-- confirmation is authoritative; the queue never reserves or confirms titles.
create function public.preview_grouped_bank_queue(p_company_id uuid,p_month date) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(migration_stage.is_member(p_company_id),false) then
    raise exception 'Empresa não autorizada.';
  end if;
  if p_month is null or p_month<>date_trunc('month',p_month)::date then
    raise exception 'Informe o primeiro dia do mês.';
  end if;
  with eligible as materialized (
    select e.id,e.import_id,e.bank_account_id,a.name account_name,e.posted_at,e.description,-e.amount_cents amount
    from public.bank_statement_entries e
    join public.bank_accounts a on a.id=e.bank_account_id and a.company_id=e.company_id
    where e.company_id=p_company_id and e.posted_at>=p_month and e.posted_at<(p_month+interval '1 month')::date
      and e.reconciliation_status='unmatched' and e.amount_cents<0
      and migration_stage.group_payment_eligible(p_company_id,e.id)
    order by e.posted_at,e.id limit 6001
  ), available as materialized (
    select t.id,t.description,t.amount_cents,p.name party,coalesce(t.paid_at,t.date) paid_date,t.bank_account_id
    from public.transactions t
    left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
    where t.company_id=p_company_id and t.kind='expense' and t.status='paid' and t.deleted_at is null
      and coalesce(t.fingerprint,'') not like 'bank-statement:%' and t.amount_cents>0
      and coalesce(t.paid_at,t.date)>=p_month and coalesce(t.paid_at,t.date)<(p_month+interval '1 month')::date
      and exists(select 1 from eligible e where e.posted_at=coalesce(t.paid_at,t.date)
        and t.amount_cents<=e.amount and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id))
      and not exists(select 1 from public.bank_statement_entries x where x.company_id=p_company_id
        and (x.matched_transaction_id=t.id or x.fee_transaction_id=t.id))
      and not exists(select 1 from public.bank_statement_group_links l where l.company_id=p_company_id
        and l.transaction_id=t.id and l.revoked_at is null)
    order by coalesce(t.paid_at,t.date),t.id limit 12001
  )
  select jsonb_build_object(
    'debits',coalesce((select jsonb_agg(jsonb_build_object('entryId',id,'importId',import_id,
      'accountId',bank_account_id,'accountName',account_name,'date',posted_at,'description',description,'amount',amount) order by posted_at,id) from eligible),'[]'::jsonb),
    'titles',coalesce((select jsonb_agg(jsonb_build_object('id',id,'description',description,'amount',amount_cents,
      'party',party,'paidDate',paid_date,'accountId',bank_account_id,'note',null) order by paid_date,id) from available),'[]'::jsonb)
  ) into result;
  if jsonb_array_length(result->'debits')>6000 or jsonb_array_length(result->'titles')>12000 then
    raise exception 'Mês acima do limite da fila (6.000 débitos / 12.000 títulos). Use a montagem individual para conferir os demais casos.';
  end if;
  return result;
end $$;
revoke all on function public.preview_grouped_bank_queue(uuid,date) from public,anon;
grant execute on function public.preview_grouped_bank_queue(uuid,date) to authenticated;
comment on function public.preview_grouped_bank_queue(uuid,date) is 'Inventário somente leitura de débitos elegíveis e títulos pagos/disponíveis no mês. Inclui valores iguais para alertar alternativa individual. Não confirma nem reserva.';
