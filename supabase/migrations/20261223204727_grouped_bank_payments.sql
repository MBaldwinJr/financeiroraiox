-- Several existing paid expenses may explain one bank debit. No new expenses.
alter table public.bank_statement_entries
  add column grouped_transaction_count integer not null default 0
  check (grouped_transaction_count=0 or (grouped_transaction_count between 2 and 100
    and reconciliation_status='matched' and matched_transaction_id is null
    and fee_transaction_id is null and fee_type is null and amount_cents<0));

create table public.bank_statement_group_links (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null,
  company_id uuid not null references public.companies(id) on delete cascade,
  entry_id uuid not null references public.bank_statement_entries(id) on delete restrict,
  transaction_id uuid not null references public.transactions(id) on delete restrict,
  amount_cents bigint not null check(amount_cents>0),
  previous_bank_account_id uuid references public.bank_accounts(id) on delete restrict,
  review_note text not null check(length(review_note) between 3 and 280),
  confirmed_at timestamptz not null default now(),
  confirmed_by uuid not null references auth.users(id),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  check((revoked_at is null)=(revoked_by is null)),
  unique(group_id,transaction_id)
);
create unique index bank_statement_group_active_transaction on public.bank_statement_group_links(transaction_id) where revoked_at is null;
create index bank_statement_group_active_entry on public.bank_statement_group_links(entry_id) where revoked_at is null;
create index bank_statement_group_company on public.bank_statement_group_links(company_id,entry_id);
alter table public.bank_statement_group_links enable row level security;
revoke all on public.bank_statement_group_links from public,anon,authenticated;
grant select on public.bank_statement_group_links to authenticated;
create policy bank_group_member_read on public.bank_statement_group_links for select to authenticated
  using(migration_stage.is_member(company_id));

-- Both the old one-to-one flow and grouped confirmation lock the transaction
-- before claiming it. The trigger also makes direct API updates respect groups.
create function migration_stage.guard_group_bank_entry() returns trigger
language plpgsql security definer set search_path='' as $$
declare active_count integer; active_sum numeric; tx uuid;
begin
  if tg_op='INSERT' and new.grouped_transaction_count<>0 then
    raise exception 'Use a confirmação de pagamentos agrupados.';
  end if;
  select count(*),coalesce(sum(l.amount_cents),0) into active_count,active_sum
    from public.bank_statement_group_links l where l.entry_id=new.id and l.revoked_at is null;
  if active_count<>new.grouped_transaction_count or
    (active_count>0 and (new.reconciliation_status<>'matched' or new.matched_transaction_id is not null
      or new.fee_transaction_id is not null or new.fee_type is not null
      or new.fee_amount_cents<>0 or active_sum<>-new.amount_cents)) then
    raise exception 'Movimento com grupo ativo. Desfaça o grupo antes de alterar.';
  end if;
  for tx in select distinct x from unnest(array[new.matched_transaction_id,new.fee_transaction_id]) x where x is not null order by x loop
    perform t.id from public.transactions t where t.id=tx for update;
    if exists(select 1 from public.bank_statement_group_links l where l.transaction_id=tx and l.revoked_at is null) then
      raise exception 'Título já conciliado em pagamento agrupado.';
    end if;
  end loop;
  return new;
end $$;
revoke all on function migration_stage.guard_group_bank_entry() from public,anon,authenticated;
create trigger guard_group_bank_entry before insert or update of reconciliation_status,matched_transaction_id,fee_transaction_id,fee_type,fee_amount_cents,grouped_transaction_count
on public.bank_statement_entries for each row execute function migration_stage.guard_group_bank_entry();

create function migration_stage.guard_group_transaction() returns trigger
language plpgsql security definer set search_path='' as $$
declare entry_id uuid;
begin
  if tg_op='UPDATE' and (new.amount_cents is distinct from old.amount_cents
    or new.company_id is distinct from old.company_id or new.kind is distinct from old.kind
    or new.status is distinct from old.status or new.deleted_at is distinct from old.deleted_at
    or coalesce(new.paid_at,new.date) is distinct from coalesce(old.paid_at,old.date)
    or new.bank_account_id is distinct from old.bank_account_id)
    and exists(select 1 from public.bank_statement_group_links l where l.transaction_id=old.id and l.revoked_at is null) then
    raise exception 'Título conciliado em grupo. Desfaça o grupo antes de alterar valor, baixa ou conta.';
  end if;
  if new.fingerprint ~ '^bank-statement:[0-9a-fA-F-]{36}$' then
    entry_id:=substring(new.fingerprint from 16)::uuid;
    perform b.id from public.bank_statement_entries b where b.id=entry_id and b.company_id=new.company_id for update;
    if exists(select 1 from public.bank_statement_group_links l where l.entry_id=entry_id and l.revoked_at is null) then
      raise exception 'Movimentação já conciliada em grupo.';
    end if;
  end if;
  return new;
end $$;
revoke all on function migration_stage.guard_group_transaction() from public,anon,authenticated;
create trigger guard_group_transaction before insert or update of amount_cents,company_id,kind,status,deleted_at,paid_at,date,bank_account_id,fingerprint
on public.transactions for each row execute function migration_stage.guard_group_transaction();

-- A common eligibility predicate used in preview and confirmation.
create function migration_stage.group_payment_eligible(p_company uuid,p_entry uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists (
    select 1 from public.bank_statement_entries e
    join public.bank_statement_imports i on i.id=e.import_id and i.company_id=e.company_id and i.bank_account_id=e.bank_account_id and i.status='imported'
    join public.bank_accounts a on a.id=e.bank_account_id and a.company_id=e.company_id
    where e.company_id=p_company and e.id=p_entry and e.amount_cents<0
      and e.reconciliation_status='unmatched' and e.grouped_transaction_count=0
      and e.matched_transaction_id is null and e.fee_transaction_id is null and e.fee_type is null and e.fee_amount_cents=0
      and a.type not in ('cash','supplier_credit') and lower(a.name) !~ '(^|[^a-z])vloz([^a-z]|$)'
      and translate(lower(e.description),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') !~ 'aplicacao|resgate|rende facil|rdc automatico|invest facil|mesma tit|out if.msm|outra if mt|transf.poup|integralizacao|plano int capital|operacao de cred|liberacao de credito|split|vloz|pagbank|pag seguro|pagseguro|cielo|banricompras|(^|[^a-z])vero([^a-z]|$)|tarifa|juros|estorno|devolucao|transferencia entre|repasse'
      and not exists(select 1 from public.acquirer_bank_links l where l.bank_entry_id=e.id and l.revoked_at is null)
      and not exists(select 1 from public.transactions t where t.company_id=e.company_id and t.deleted_at is null and t.fingerprint='bank-statement:'||e.id::text)
  );
$$;
revoke all on function migration_stage.group_payment_eligible(uuid,uuid) from public,anon;
grant execute on function migration_stage.group_payment_eligible(uuid,uuid) to authenticated;

create function public.preview_grouped_bank_payment(p_company_id uuid,p_entry_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare e public.bank_statement_entries%rowtype; result jsonb;
begin
  if auth.uid() is null or not coalesce(migration_stage.is_member(p_company_id),false) then raise exception 'Empresa não autorizada.'; end if;
  select * into e from public.bank_statement_entries where id=p_entry_id and company_id=p_company_id;
  if not found then raise exception 'Movimentação não encontrada.'; end if;
  if e.grouped_transaction_count>0 then
    select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'description',t.description,'amount',l.amount_cents,
      'party',p.name,'paidDate',coalesce(t.paid_at,t.date),'note',l.review_note) order by t.id),'[]'::jsonb)
      into result from public.bank_statement_group_links l join public.transactions t on t.id=l.transaction_id and t.company_id=l.company_id
      left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
      where l.entry_id=e.id and l.company_id=p_company_id and l.revoked_at is null;
    return jsonb_build_object('state','matched','amount',-e.amount_cents,'titles',result);
  end if;
  if not migration_stage.group_payment_eligible(p_company_id,p_entry_id) then
    return jsonb_build_object('state','ineligible','amount',abs(e.amount_cents),'titles','[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'description',t.description,'amount',t.amount_cents,
    'party',t.party,'paidDate',t.payment_date,'note',null) order by t.id),'[]'::jsonb) into result
  from (
    select t.id,t.description,t.amount_cents,p.name party,coalesce(t.paid_at,t.date) payment_date
    from public.transactions t left join public.parties p on p.id=t.party_id and p.company_id=t.company_id
    where t.company_id=p_company_id and t.kind='expense' and t.status='paid' and t.deleted_at is null and coalesce(t.fingerprint,'') not like 'bank-statement:%'
      and coalesce(t.paid_at,t.date)=e.posted_at and t.amount_cents>0 and t.amount_cents < -e.amount_cents
      and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id)
      and not exists(select 1 from public.bank_statement_entries x where x.matched_transaction_id=t.id or x.fee_transaction_id=t.id)
      and not exists(select 1 from public.bank_statement_group_links l where l.transaction_id=t.id and l.revoked_at is null)
    order by t.id limit 1001
  ) t;
  if jsonb_array_length(result)>1000 then raise exception 'Mais de 1.000 títulos no dia; confira individualmente no ERP.'; end if;
  return jsonb_build_object('state','pending','amount',-e.amount_cents,'titles',result);
end $$;
revoke all on function public.preview_grouped_bank_payment(uuid,uuid) from public,anon;
grant execute on function public.preview_grouped_bank_payment(uuid,uuid) to authenticated;

-- Elevated writes are confined to the private schema and explicitly authorized;
-- no client can insert or revoke individual link rows or edit the group count.
create function migration_stage.confirm_grouped_bank_payment(p_company_id uuid,p_entry_id uuid,p_transaction_ids uuid[],p_review_note text) returns integer
language plpgsql volatile security definer set search_path='' as $$
declare e public.bank_statement_entries%rowtype; n integer; actual integer; total numeric; unassigned uuid[]; g uuid:=gen_random_uuid(); actor uuid:=auth.uid();
begin
  if actor is null or not coalesce(migration_stage.can_write(p_company_id),false) then raise exception 'Empresa não autorizada para conciliar.'; end if;
  n:=coalesce(cardinality(p_transaction_ids),0);
  if n<2 or n>100 or (select count(distinct v) from unnest(p_transaction_ids) v)<>n
    or p_review_note is null or length(btrim(p_review_note)) not between 3 and 280 then
    raise exception 'Selecione 2 a 100 títulos distintos e informe a referência da conferência.';
  end if;
  select * into e from public.bank_statement_entries where id=p_entry_id and company_id=p_company_id for update;
  if not found or not migration_stage.group_payment_eligible(p_company_id,p_entry_id) then raise exception 'Movimentação alterada ou não elegível. Atualize a análise.'; end if;
  perform t.id from public.transactions t where t.company_id=p_company_id and t.id=any(p_transaction_ids) order by t.id for update;
  select count(*),coalesce(sum(t.amount_cents),0) into actual,total from public.transactions t
    where t.company_id=p_company_id and t.id=any(p_transaction_ids) and t.kind='expense' and t.status='paid' and t.deleted_at is null and coalesce(t.fingerprint,'') not like 'bank-statement:%'
      and coalesce(t.paid_at,t.date)=e.posted_at and t.amount_cents>0
      and (t.bank_account_id is null or t.bank_account_id=e.bank_account_id)
      and not exists(select 1 from public.bank_statement_entries x where x.matched_transaction_id=t.id or x.fee_transaction_id=t.id)
      and not exists(select 1 from public.bank_statement_group_links l where l.transaction_id=t.id and l.revoked_at is null);
  if actual<>n or total<>-e.amount_cents then raise exception 'Os títulos mudaram, já estão vinculados ou não somam exatamente o débito.'; end if;
  -- Preserve prior account assignments, and fill only missing bank accounts.
  select coalesce(array_agg(t.id),'{}'::uuid[]) into unassigned from public.transactions t
    where t.company_id=p_company_id and t.id=any(p_transaction_ids) and t.bank_account_id is null;
  update public.transactions set bank_account_id=e.bank_account_id
    where company_id=p_company_id and id=any(unassigned) and bank_account_id is null;
  insert into public.bank_statement_group_links(group_id,company_id,entry_id,transaction_id,amount_cents,previous_bank_account_id,review_note,confirmed_by)
    select g,p_company_id,e.id,t.id,t.amount_cents,case when t.id=any(unassigned) then null else t.bank_account_id end,btrim(p_review_note),actor
    from public.transactions t where t.company_id=p_company_id and t.id=any(p_transaction_ids);
  update public.bank_statement_entries set grouped_transaction_count=n,reconciliation_status='matched',
    match_method='manual',match_confidence=100,matched_at=now(),matched_by=actor
    where id=e.id and company_id=p_company_id;
  return n;
end $$;
revoke all on function migration_stage.confirm_grouped_bank_payment(uuid,uuid,uuid[],text) from public,anon;
grant execute on function migration_stage.confirm_grouped_bank_payment(uuid,uuid,uuid[],text) to authenticated;
create function public.confirm_grouped_bank_payment(p_company_id uuid,p_entry_id uuid,p_transaction_ids uuid[],p_review_note text) returns integer
language sql volatile security invoker set search_path='' as $$
  select migration_stage.confirm_grouped_bank_payment(p_company_id,p_entry_id,p_transaction_ids,p_review_note)
$$;
revoke all on function public.confirm_grouped_bank_payment(uuid,uuid,uuid[],text) from public,anon;
grant execute on function public.confirm_grouped_bank_payment(uuid,uuid,uuid[],text) to authenticated;

create function migration_stage.revoke_grouped_bank_payment(p_company_id uuid,p_entry_id uuid) returns integer
language plpgsql volatile security definer set search_path='' as $$
declare e public.bank_statement_entries%rowtype; n integer; g uuid; actor uuid:=auth.uid();
begin
  if actor is null or not coalesce(migration_stage.can_write(p_company_id),false) then raise exception 'Empresa não autorizada para desfazer.'; end if;
  select * into e from public.bank_statement_entries where id=p_entry_id and company_id=p_company_id for update;
  if not found or e.grouped_transaction_count<2 then raise exception 'Grupo ativo não encontrado.'; end if;
  perform t.id from public.transactions t join public.bank_statement_group_links l on l.transaction_id=t.id
    where l.entry_id=e.id and l.company_id=p_company_id and l.revoked_at is null order by t.id for update of t;
  select group_id into g from public.bank_statement_group_links where entry_id=e.id and company_id=p_company_id and revoked_at is null limit 1;
  update public.bank_statement_group_links set revoked_at=now(),revoked_by=actor where entry_id=e.id and company_id=p_company_id and revoked_at is null;
  get diagnostics n=row_count;
  if n<>e.grouped_transaction_count then raise exception 'Grupo inconsistente; operação cancelada.'; end if;
  update public.transactions t set bank_account_id=null from public.bank_statement_group_links l
    where l.group_id=g and l.company_id=p_company_id and l.entry_id=e.id and l.transaction_id=t.id
      and t.company_id=p_company_id and l.previous_bank_account_id is null and t.bank_account_id=e.bank_account_id;
  update public.bank_statement_entries set grouped_transaction_count=0,reconciliation_status='unmatched',
    match_method=null,match_confidence=null,matched_at=null,matched_by=null where id=e.id and company_id=p_company_id;
  return n;
end $$;
revoke all on function migration_stage.revoke_grouped_bank_payment(uuid,uuid) from public,anon;
grant execute on function migration_stage.revoke_grouped_bank_payment(uuid,uuid) to authenticated;
create function public.revoke_grouped_bank_payment(p_company_id uuid,p_entry_id uuid) returns integer
language sql volatile security invoker set search_path='' as $$ select migration_stage.revoke_grouped_bank_payment(p_company_id,p_entry_id) $$;
revoke all on function public.revoke_grouped_bank_payment(uuid,uuid) from public,anon;
grant execute on function public.revoke_grouped_bank_payment(uuid,uuid) to authenticated;

-- Exclude all active grouped title claims from the ordinary batch.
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
      e.posted_at, e.description, e.reference as bank_reference, e.amount_cents, e.reconciliation_status, e.fee_type, e.fee_transaction_id, e.grouped_transaction_count,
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
    union
    select l.transaction_id from public.bank_statement_group_links l where l.company_id=p_company_id and l.revoked_at is null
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
      'bankReference',bank_reference,'groupedCount',grouped_transaction_count,'state',case when account_type in ('cash','supplier_credit') or lower(account_name) ~ '(^|[^a-z])vloz([^a-z]|$)' then 'special' else state end)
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

