-- Monthly read-only triage and explicitly confirmed atomic association.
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
      e.posted_at, e.description, e.amount_cents, e.reconciliation_status, e.fee_type, e.fee_transaction_id,
      translate(lower(e.description),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as norm
    from public.bank_statement_entries e
    join public.bank_statement_imports i on i.id=e.import_id and i.company_id=e.company_id
      and i.bank_account_id=e.bank_account_id and i.status='imported'
    join public.bank_accounts a on a.id=e.bank_account_id and a.company_id=e.company_id
    where e.company_id=p_company_id and e.posted_at>=p_month
      and e.posted_at < (p_month + interval '1 month')::date
  ), candidates as materialized (
    select e.id as entry_id, t.id as transaction_id, t.description as transaction_description,
      p.name as party_name, p.document,
      translate(lower(concat_ws(' ',t.description,p.name)),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') as tx_norm,
      count(*) over(partition by e.id) as entry_choices,
      count(*) over(partition by t.id) as transaction_choices
    from entries e
    join public.transactions t on t.company_id=p_company_id
      and t.status='paid' and t.kind='expense' and t.deleted_at is null
      and t.date=e.posted_at and t.amount_cents=-e.amount_cents
      and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id)
    left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
    where e.reconciliation_status='unmatched' and e.amount_cents<0
      and not exists(select 1 from public.bank_statement_entries x where x.company_id=p_company_id
        and (x.matched_transaction_id=t.id or x.fee_transaction_id=t.id))
  ), unique_pairs as (
    select * from candidates where entry_choices=1 and transaction_choices=1
  ), assessed as (
    select e.*, u.transaction_id, u.transaction_description, u.party_name,
      case when u.transaction_id is null then null
        when length(regexp_replace(coalesce(u.document,''),'[^0-9]','','g')) in (11,14)
          and strpos(regexp_replace(e.description,'[^0-9]','','g'),regexp_replace(u.document,'[^0-9]','','g'))>0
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
      'evidence',evidence,'state',state) order by posted_at,id) filter(where state in ('ready','review')),'[]'::jsonb)
  ) into result from classified;
  return result;
end;
$$;
revoke all on function public.preview_bank_statement_batch(uuid,date) from public, anon;
grant execute on function public.preview_bank_statement_batch(uuid,date) to authenticated;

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
  if (select count(distinct entry_id) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid))<>n
    or (select count(distinct transaction_id) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid))<>n
    then raise exception 'Seleção duplicada ou inválida.'; end if;
  -- Lock selected rows in deterministic order; the unique match index also rejects concurrent claims.
  perform e.id from public.bank_statement_entries e
    join jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid) on x.entry_id=e.id
    where e.company_id=p_company_id order by e.id for update of e;
  perform t.id from public.transactions t
    join jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid) on x.transaction_id=t.id
    where t.company_id=p_company_id order by t.id for update of t;
  preview:=public.preview_bank_statement_batch(p_company_id,p_month);
  if (select count(*) from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid)
    join jsonb_array_elements(preview->'rows') r on r->>'entryId'=x.entry_id::text
      and r->>'transactionId'=x.transaction_id::text and r->>'state'='ready')<>n
    then raise exception 'As sugestões mudaram. Atualize a análise antes de confirmar.'; end if;
  for pair in
    select e.id as entry_id,e.bank_account_id,x.transaction_id
    from jsonb_to_recordset(p_pairs) as x(entry_id uuid,transaction_id uuid)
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
      match_method='suggested',match_confidence=100,matched_at=now(),matched_by=auth.uid()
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
