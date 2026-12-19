-- Histórico imutável de reclassificações de lançamentos.
-- O gatilho registra toda alteração de category_id, inclusive mudanças feitas fora da Auditoria DRE.
-- Sem FKs para transações/categorias/usuários: snapshots permanecem disponíveis mesmo após exclusões cadastrais.

create table if not exists public.transaction_reclassification_history (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  transaction_id uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid,
  changed_by_name text,
  changed_by_email text,
  transaction_description text not null,
  kind public.tx_kind not null,
  amount_cents bigint not null check (amount_cents >= 0),
  transaction_date date not null,
  competencia date,
  previous_category_id uuid,
  previous_category_name text,
  previous_dre_group text,
  previous_dre_line text,
  previous_account_class text,
  previous_is_balance_sheet boolean,
  new_category_id uuid,
  new_category_name text,
  new_dre_group text,
  new_dre_line text,
  new_account_class text,
  new_is_balance_sheet boolean
);

comment on table public.transaction_reclassification_history is
  'Registro append-only de toda mudança de categoria de um lançamento. Snapshots sem FKs preservam o histórico.';
comment on column public.transaction_reclassification_history.changed_by is
  'UUID do usuário autenticado que realizou a alteração; nulo para operações administrativas sem sessão de usuário.';
comment on column public.transaction_reclassification_history.previous_category_name is
  'Snapshot do nome da categoria anterior no momento da reclassificação.';
comment on column public.transaction_reclassification_history.new_category_name is
  'Snapshot do nome da nova categoria no momento da reclassificação.';

create index if not exists transaction_reclassification_history_company_changed_idx
  on public.transaction_reclassification_history (company_id, changed_at desc);
create index if not exists transaction_reclassification_history_transaction_changed_idx
  on public.transaction_reclassification_history (transaction_id, changed_at desc);

alter table public.transaction_reclassification_history enable row level security;

drop policy if exists transaction_reclassification_history_read on public.transaction_reclassification_history;
create policy transaction_reclassification_history_read
  on public.transaction_reclassification_history
  for select
  to authenticated
  using (migration_stage.is_member(company_id));

-- Nenhum usuário ou serviço da aplicação pode inserir, editar ou apagar o histórico diretamente.
revoke all privileges on table public.transaction_reclassification_history from public, anon, authenticated, service_role;
grant select on table public.transaction_reclassification_history to authenticated, service_role;

create or replace function public.capture_transaction_reclassification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_previous public.categories%rowtype;
  v_next public.categories%rowtype;
begin
  if old.category_id is not distinct from new.category_id then
    return new;
  end if;

  if old.category_id is not null then
    select c.*
      into v_previous
      from public.categories c
     where c.id = old.category_id
       and c.company_id = old.company_id;
  end if;

  if new.category_id is not null then
    select c.*
      into v_next
      from public.categories c
     where c.id = new.category_id
       and c.company_id = new.company_id;
  end if;

  insert into public.transaction_reclassification_history (
    company_id,
    transaction_id,
    changed_by,
    changed_by_name,
    changed_by_email,
    transaction_description,
    kind,
    amount_cents,
    transaction_date,
    competencia,
    previous_category_id,
    previous_category_name,
    previous_dre_group,
    previous_dre_line,
    previous_account_class,
    previous_is_balance_sheet,
    new_category_id,
    new_category_name,
    new_dre_group,
    new_dre_line,
    new_account_class,
    new_is_balance_sheet
  ) values (
    new.company_id,
    new.id,
    auth.uid(),
    coalesce(
      nullif(v_claims #>> '{user_metadata,full_name}', ''),
      nullif(v_claims #>> '{user_metadata,name}', '')
    ),
    nullif(v_claims ->> 'email', ''),
    new.description,
    new.kind,
    new.amount_cents,
    new.date,
    new.competencia,
    old.category_id,
    v_previous.name,
    v_previous.dre_group::text,
    v_previous.dre_line::text,
    v_previous.account_class::text,
    v_previous.is_balance_sheet,
    new.category_id,
    v_next.name,
    v_next.dre_group::text,
    v_next.dre_line::text,
    v_next.account_class::text,
    v_next.is_balance_sheet
  );

  return new;
end;
$$;

revoke all on function public.capture_transaction_reclassification() from public, anon, authenticated, service_role;

drop trigger if exists trg_capture_transaction_reclassification on public.transactions;
create trigger trg_capture_transaction_reclassification
  after update of category_id on public.transactions
  for each row
  when (old.category_id is distinct from new.category_id)
  execute function public.capture_transaction_reclassification();

create or replace function public.reject_transaction_reclassification_history_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'O histórico de reclassificações é imutável.'
    using errcode = '55000';
end;
$$;

revoke all on function public.reject_transaction_reclassification_history_mutation() from public, anon, authenticated, service_role;

drop trigger if exists trg_transaction_reclassification_history_no_row_mutation on public.transaction_reclassification_history;
create trigger trg_transaction_reclassification_history_no_row_mutation
  before update or delete on public.transaction_reclassification_history
  for each row
  execute function public.reject_transaction_reclassification_history_mutation();

drop trigger if exists trg_transaction_reclassification_history_no_truncate on public.transaction_reclassification_history;
create trigger trg_transaction_reclassification_history_no_truncate
  before truncate on public.transaction_reclassification_history
  for each statement
  execute function public.reject_transaction_reclassification_history_mutation();
