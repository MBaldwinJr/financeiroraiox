-- Supplier evidence only. No accounting records or status are posted.
create table public.vloz_supplier_evidence (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  report_id uuid not null references public.acquirer_reconciliation_reports(id) on delete restrict,
  credit_index integer not null check (credit_index >= 0),
  source_key text not null check (length(source_key) between 1 and 250),
  title_id uuid not null references public.transactions(id) on delete restrict,
  applied_cents bigint not null check (applied_cents > 0),
  source_cents bigint not null check (source_cents > 0),
  source_date date not null,
  reference text not null check (length(btrim(reference)) between 5 and 250),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  check ((revoked_at is null) = (revoked_by is null))
);
create unique index vloz_evidence_active_pair on public.vloz_supplier_evidence(company_id,source_key,title_id) where revoked_at is null;
create index vloz_evidence_active_title on public.vloz_supplier_evidence(company_id,title_id) where revoked_at is null;
create index vloz_evidence_report on public.vloz_supplier_evidence(report_id);
create index vloz_evidence_title on public.vloz_supplier_evidence(title_id);
create index vloz_evidence_created_by on public.vloz_supplier_evidence(created_by);
create index vloz_evidence_revoked_by on public.vloz_supplier_evidence(revoked_by);
alter table public.vloz_supplier_evidence enable row level security;
revoke all on public.vloz_supplier_evidence from anon, authenticated;
grant select, insert on public.vloz_supplier_evidence to authenticated;
grant update(revoked_at,revoked_by) on public.vloz_supplier_evidence to authenticated;
create policy vloz_evidence_member_read on public.vloz_supplier_evidence for select to authenticated
  using(migration_stage.is_member(company_id));
create policy vloz_evidence_writer_insert on public.vloz_supplier_evidence for insert to authenticated
  with check(migration_stage.can_write(company_id) and created_by=(select auth.uid()) and revoked_at is null and revoked_by is null);
create policy vloz_evidence_writer_revoke on public.vloz_supplier_evidence for update to authenticated
  using(migration_stage.can_write(company_id) and revoked_at is null)
  with check(migration_stage.can_write(company_id) and revoked_at is not null and revoked_by=(select auth.uid()));

create function public.validate_vloz_supplier_evidence()
returns trigger language plpgsql security invoker set search_path='' as $$
declare c jsonb; s text; t record; canonical text; source_used bigint; title_used bigint;
begin
  select r.report->'credits'->new.credit_index, split_part(r.scope,':',1) into c,s
    from public.acquirer_reconciliation_reports r
    where r.id=new.report_id and r.company_id=new.company_id and r.kind='vloz-balance';
  if not found or c is null or c->>'kind' is distinct from 'use'
    or c->>'repeated' is distinct from 'false'
    or (c->>'amount')::bigint is distinct from new.source_cents
    or (c->>'date')::date is distinct from new.source_date
    or ((c->>'opening')::bigint-new.source_cents) is distinct from (c->>'closing')::bigint
    then raise exception 'Abatimento não elegível ou modificado.'; end if;
  canonical:=concat_ws('|',s,c->>'date',c->>'order',c->>'opening',c->>'closing',c->>'amount');
  if new.source_key is distinct from canonical then raise exception 'Identificador do abatimento inválido.'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.company_id::text||'|'||canonical,0));
  select x.amount_cents,x.description,p.name into t from public.transactions x
    left join public.parties p on p.id=x.party_id and p.company_id=x.company_id
    where x.id=new.title_id and x.company_id=new.company_id and x.kind='expense' and x.deleted_at is null
    for update of x;
  if not found or upper(coalesce(t.description,'')||' '||coalesce(t.name,'')) not like '%VOTORAN%'
    then raise exception 'Título Votorantim não elegível.'; end if;
  select coalesce(sum(e.applied_cents),0) into source_used from public.vloz_supplier_evidence e
    where e.company_id=new.company_id and e.source_key=canonical and e.revoked_at is null;
  select coalesce(sum(e.applied_cents),0) into title_used from public.vloz_supplier_evidence e
    where e.company_id=new.company_id and e.title_id=new.title_id and e.revoked_at is null;
  if new.applied_cents+source_used>new.source_cents or new.applied_cents+title_used>t.amount_cents
    then raise exception 'Valor supera o saldo disponível do abatimento ou do título.'; end if;
  return new;
end $$;
revoke all on function public.validate_vloz_supplier_evidence() from public, anon;
create trigger validate_vloz_supplier_evidence before insert on public.vloz_supplier_evidence
 for each row execute function public.validate_vloz_supplier_evidence();
comment on table public.vloz_supplier_evidence is 'Manual, reversible supplier evidence. Allocations never change accounting or title status.';
