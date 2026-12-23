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
    select t.id,t.date::text as date_text,t.kind::text as kind_text,t.amount_cents::text as amount_text,t.fingerprint
    from public.transactions t
    where t.company_id=p_company_id and t.deleted_at is null and t.status='paid'
      and coalesce(t.paid_at,t.date)>=p_month
      and coalesce(t.paid_at,t.date)<(p_month+interval '1 month')::date
  ), eligible_keys as materialized (
    select distinct date_text,kind_text,amount_text from eligible
  ), source_rows as materialized (
    select j.id job,r.item,r.ord,
      concat_ws('|',j.company_id::text,r.item->>'date',r.item->>'kind',r.item->>'amountCents',
        lower(btrim(regexp_replace(regexp_replace(pg_catalog.normalize(coalesce(r.item->>'description',''),'NFKD'),U&'[\0300-\036F]','','g'),'[[:space:]]+',' ','g'))),
        coalesce(r.item->>'docNumber',''),coalesce(r.item->>'erpCode','')) fingerprint_key
    from public.import_jobs j
    cross join lateral jsonb_array_elements(case when jsonb_typeof(j.payload->'rows')='array' then j.payload->'rows' else '[]'::jsonb end) with ordinality r(item,ord)
    join eligible_keys k on k.date_text=r.item->>'date' and k.kind_text=r.item->>'kind' and k.amount_text=r.item->>'amountCents'
    where j.company_id=p_company_id and j.source='erp_pdf' and j.status='completed'
      and j.processed=j.total
  ), numbered as (
    select *,row_number() over(partition by job,fingerprint_key order by ord) occurrence
    from source_rows
  ), hashes as materialized (
    select item,encode(extensions.digest(fingerprint_key||'|occurrence:'||occurrence,'sha256'),'hex') as fingerprint from numbered
    union all
    select item,encode(extensions.digest(fingerprint_key,'sha256'),'hex') as fingerprint from numbered where occurrence=1
  ), found as materialized (
    select distinct t.id,
      nullif(btrim(left(r.item->>'partyName',280)),'') as party_name,
      nullif(btrim(left(r.item->>'docNumber',160)),'') as document,
      nullif(btrim(left(r.item->>'erpCode',50)),'') as erp_code
    from hashes r
    join eligible t on t.fingerprint=r.fingerprint and t.date_text=r.item->>'date' and t.kind_text=r.item->>'kind'
      and t.amount_text=r.item->>'amountCents'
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
