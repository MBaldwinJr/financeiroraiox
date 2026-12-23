-- Add a read-only debit inventory for report 540 comparison. Existing candidate and confirmation logic remains unchanged.
-- Does not create transactions, change their amounts/status, or modify source data.
create or replace function public.preview_bank_statement_batch(p_company_id uuid, p_month date)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(migration_stage.is_member(p_company_id),false) then
    raise exception 'Empresa não autorizada.';
  end if;
  if p_month is null or p_month <> date_trunc('month',p_month)::date then
    raise exception 'Informe o primeiro dia do mês.';
  end if;
  with entries as materialized (
    select e.id, e.import_id, e.bank_account_id, a.name as account_name, a.type as account_type,
      e.posted_at, e.description, e.reference as bank_reference, e.amount_cents, e.reconciliation_status, e.fee_type, e.fee_transaction_id,
      translate(lower(e.description),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as norm
    from public.bank_statement_entries e
    join public.bank_statement_imports i on i.id=e.import_id and i.company_id=e.company_id
      and i.bank_account_id=e.bank_account_id and i.status='imported'
    join public.bank_accounts a on a.id=e.bank_account_id and a.company_id=e.company_id
    where e.company_id=p_company_id and e.posted_at>=p_month
      and e.posted_at < (p_month + interval '1 month')::date
  ), titles as materialized (
    select t.id,t.description,t.party_id,t.company_id,t.date,coalesce(t.paid_at,t.date) as payment_date,t.amount_cents,t.bank_account_id
    from public.transactions t
    where t.company_id=p_company_id and t.status='paid' and t.kind='expense' and t.deleted_at is null
      and coalesce(t.paid_at,t.date)>=p_month and coalesce(t.paid_at,t.date)<(p_month+interval '1 month')::date
  ), linked as materialized (
    select x.matched_transaction_id as id from public.bank_statement_entries x where x.company_id=p_company_id and x.matched_transaction_id is not null
    union
    select x.fee_transaction_id as id from public.bank_statement_entries x where x.company_id=p_company_id and x.fee_transaction_id is not null
  ), available_titles as materialized (
    select t.*,p.name as party_name,p.document
    from titles t left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
    where not exists(select 1 from linked l where l.id=t.id)
  ), candidates as materialized (
    select e.id as entry_id, t.id as transaction_id, t.description as transaction_description,
      t.party_name, t.document, t.date as transaction_date, t.payment_date,
      translate(lower(concat_ws(' ',t.description,t.party_name)),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as tx_norm,
      count(*) over(partition by e.id) as entry_choices,
      count(*) over(partition by t.id) as transaction_choices
    from entries e
    join available_titles t on t.payment_date=e.posted_at and t.amount_cents=-e.amount_cents
      and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id)
    where e.reconciliation_status='unmatched' and e.amount_cents<0
  ), unique_pairs as (
    select * from candidates where entry_choices=1 and transaction_choices=1
  ), assessed as (
    select e.*, u.transaction_id, u.transaction_description, u.party_name, u.document as party_document, u.transaction_date, u.payment_date,
      case when u.transaction_id is null then null
        when length(regexp_replace(coalesce(u.document,''),'[^0-9]','','g')) in (11,14)
          and exists(select 1 from regexp_matches(e.description,'(?:^|[^0-9])([0-9]{14}|[0-9]{11}|[0-9]{2}[.][0-9]{3}[.][0-9]{3}/[0-9]{4}-[0-9]{2}|[0-9]{3}[.][0-9]{3}[.][0-9]{3}-[0-9]{2})(?:[^0-9]|$)','g') m
            where regexp_replace(m[1],'[^0-9]','','g')=regexp_replace(u.document,'[^0-9]','','g'))
          then 'Documento do favorecido'
        when (select count(distinct token) from regexp_split_to_table(e.norm,'[^a-z0-9]+') as words(token)
          where length(token)>=4 and token ~ '[a-z]' and token !~ '[0-9]'
          and token not in ('pagamento','transferencia','transfer','enviado','debito','credito','boleto','cobranca','bancaria','bancario','banco','conta','financeiro','documento','fornecedor','compra','compras','titulo','titulos','liquidacao','pagto','recebimento','favorecido','ltda','eireli','empresa','comercio','servicos','materiais','construcao')
          and token=any(regexp_split_to_array(u.tx_norm,'[^a-z0-9]+'))) >=2
          then 'Dois termos de identificação em comum'
        else null end as evidence,
      exists(select 1 from candidates c where c.entry_id=e.id) as has_candidates
    from entries e left join unique_pairs u on u.entry_id=e.id
  ), classified as (
    select assessed.*, case
      when reconciliation_status='matched' then 'matched'
      when reconciliation_status='ignored' then 'ignored'
      when amount_cents>=0 or fee_type is not null or fee_transaction_id is not null or norm ~ 'aplicacao|resgate|rende facil|rdc automatico|invest facil|mesma tit|out if.msm|outra if mt|transf.poup|integralizacao|plano int capital|operacao de cred|liberacao de credito|split|vloz|pagbank|pag seguro|pagseguro|cielo|banricompras|(^|[^a-z])vero([^a-z]|$)|tarifa|juros|estorno|devolucao|transferencia entre' then 'special'
      when transaction_id is not null and evidence is not null then 'ready'
      when transaction_id is not null then 'review'
      when has_candidates then 'ambiguous'
      else 'unmatched' end as state
    from assessed
  )
  select jsonb_build_object(
    'counts',jsonb_build_object('total',count(*),'matched',count(*) filter(where state='matched'),
      'ignored',count(*) filter(where state='ignored'),'special',count(*) filter(where state='special'),
      'ready',count(*) filter(where state='ready'),'review',count(*) filter(where state='review'),
      'ambiguous',count(*) filter(where state='ambiguous'),'unmatched',count(*) filter(where state='unmatched')),
    'debits',coalesce(jsonb_agg(jsonb_build_object('entryId',id,'importId',import_id,'accountId',bank_account_id,
      'accountName',account_name,'date',posted_at,'description',description,'amountCents',amount_cents,
      'bankReference',bank_reference,'state',case when account_type in ('cash','supplier_credit') or lower(account_name) ~ '(^|[^a-z])vloz([^a-z]|$)' then 'special' else state end)
      order by posted_at,id) filter(where amount_cents<0),'[]'::jsonb),
    'rows',coalesce(jsonb_agg(jsonb_build_object('entryId',id,'importId',import_id,'accountId',bank_account_id,
      'accountName',account_name,'date',posted_at,'description',description,'amountCents',amount_cents,
      'transactionId',transaction_id,'transactionDescription',transaction_description,'partyName',party_name,
      'partyDocument',party_document,'transactionDate',transaction_date,'paymentDate',payment_date,'bankReference',bank_reference,
      'evidence',evidence,'state',state) order by posted_at,id) filter(where state in ('ready','review')),'[]'::jsonb)
  ) into result from classified;
  return result;
end;
$$;
revoke all on function public.preview_bank_statement_batch(uuid,date) from public, anon;
grant execute on function public.preview_bank_statement_batch(uuid,date) to authenticated;

