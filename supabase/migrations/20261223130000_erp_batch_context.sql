-- Preserve batch review while exposing source references and using payment dates.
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
    select e.id, e.import_id, e.bank_account_id, a.name as account_name,
      e.posted_at, e.description, e.reference as bank_reference, e.amount_cents, e.reconciliation_status, e.fee_type, e.fee_transaction_id,
      translate(lower(e.description),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as norm
    from public.bank_statement_entries e
    join public.bank_statement_imports i on i.id=e.import_id and i.company_id=e.company_id
      and i.bank_account_id=e.bank_account_id and i.status='imported'
    join public.bank_accounts a on a.id=e.bank_account_id and a.company_id=e.company_id
    where e.company_id=p_company_id and e.posted_at>=p_month
      and e.posted_at < (p_month + interval '1 month')::date
  ), candidates as materialized (
    select e.id as entry_id, t.id as transaction_id, t.description as transaction_description,
      p.name as party_name, p.document, t.date as transaction_date, coalesce(t.paid_at,t.date) as payment_date,
      translate(lower(concat_ws(' ',t.description,p.name)),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as tx_norm,
      count(*) over(partition by e.id) as entry_choices,
      count(*) over(partition by t.id) as transaction_choices
    from entries e
    join public.transactions t on t.company_id=p_company_id
      and t.status='paid' and t.kind='expense' and t.deleted_at is null
      and coalesce(t.paid_at,t.date)=e.posted_at and t.amount_cents=-e.amount_cents
      and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id)
    left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
    where e.reconciliation_status='unmatched' and e.amount_cents<0
      and not exists(select 1 from public.bank_statement_entries x where x.company_id=p_company_id
        and (x.matched_transaction_id=t.id or x.fee_transaction_id=t.id))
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

-- Recover context from completed AGNE imports by the same immutable
-- fingerprint/occurrence algorithm used by the import worker. This is
-- documentary context only: never create parties, titles or payment links.
create or replace function public.preview_erp_batch_context(p_company_id uuid,p_month date)
returns jsonb
language plpgsql stable security invoker set search_path=''
as $$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(migration_stage.is_member(p_company_id),false) then
    raise exception 'Empresa não autorizada.';
  end if;
  if p_month is null or p_month<>date_trunc('month',p_month)::date then
    raise exception 'Informe o primeiro dia do mês.';
  end if;
  with eligible as materialized (
    select t.id,t.date,t.kind,t.amount_cents,t.fingerprint
    from public.transactions t
    where t.company_id=p_company_id and t.deleted_at is null and t.status='paid'
      and coalesce(t.paid_at,t.date)>=p_month
      and coalesce(t.paid_at,t.date)<(p_month+interval '1 month')::date
  ), source_rows as materialized (
    select j.id job,r.item,r.ord,
      concat_ws('|',j.company_id::text,r.item->>'date',r.item->>'kind',r.item->>'amountCents',
        lower(btrim(regexp_replace(regexp_replace(pg_catalog.normalize(coalesce(r.item->>'description',''),'NFKD'),U&'[\0300-\036F]','','g'),'[[:space:]]+',' ','g'))),
        coalesce(r.item->>'docNumber',''),coalesce(r.item->>'erpCode','')) fingerprint_key
    from public.import_jobs j
    cross join lateral jsonb_array_elements(case when jsonb_typeof(j.payload->'rows')='array' then j.payload->'rows' else '[]'::jsonb end) with ordinality r(item,ord)
    where j.company_id=p_company_id and j.source='erp_pdf' and j.status='completed'
      and j.processed=j.total
      and exists(select 1 from eligible t where t.date::text=r.item->>'date'
        and t.kind::text=r.item->>'kind' and t.amount_cents::text=r.item->>'amountCents')
  ), numbered as (
    select *,row_number() over(partition by job,fingerprint_key order by ord) occurrence
    from source_rows
  ), found as materialized (
    select distinct t.id,
      nullif(btrim(left(r.item->>'partyName',280)),'') as party_name,
      nullif(btrim(left(r.item->>'docNumber',160)),'') as document,
      nullif(btrim(left(r.item->>'erpCode',50)),'') as erp_code
    from numbered r
    join eligible t on t.date::text=r.item->>'date' and t.kind::text=r.item->>'kind'
      and t.amount_cents::text=r.item->>'amountCents'
      and (t.fingerprint=encode(extensions.digest(r.fingerprint_key||'|occurrence:'||r.occurrence,'sha256'),'hex')
        or (r.occurrence=1 and t.fingerprint=encode(extensions.digest(r.fingerprint_key,'sha256'),'hex')))
  ), grouped as (
    select id,count(*) as variants,min(party_name) as party_name,min(document) as document,min(erp_code) as erp_code
    from found group by id
  )
  select jsonb_build_object(
    'counts',jsonb_build_object('eligible',(select count(*) from eligible),'recovered',count(*),
      'withParty',count(*) filter(where variants=1 and party_name is not null),
      'withDocument',count(*) filter(where variants=1 and document is not null),
      'conflicts',count(*) filter(where variants>1)),
    'rows',coalesce(jsonb_agg(jsonb_build_object('transactionId',id,'conflict',variants>1,
      'partyName',case when variants=1 then party_name else null end,
      'document',case when variants=1 then document else null end,
      'erpCode',case when variants=1 then erp_code else null end) order by id),'[]'::jsonb)
  ) into result from grouped;
  return result;
end;
$$;
revoke all on function public.preview_erp_batch_context(uuid,date) from public, anon;
grant execute on function public.preview_erp_batch_context(uuid,date) to authenticated;
