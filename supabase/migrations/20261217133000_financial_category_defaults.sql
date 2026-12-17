-- Default accounting categories for separating financing principal from P&L.
-- Idempotent: existing categories with the same company/name are preserved.
-- No transaction is reclassified by this script.

with defaults(name, kind, account_class, dre_group, dre_line, is_balance_sheet, ordem) as (
  values
    ('Despesas Financeiras', 'expense', 'financial_result', 'other', 'resultado_financeiro', false, 210),
    ('Receitas Financeiras', 'revenue', 'financial_result', 'other', 'resultado_financeiro', false, 211),
    ('Empréstimos Recebidos', 'revenue', 'balance_sheet', 'other', 'nao_aplicavel', true, 212),
    ('Devolução de Empréstimos', 'revenue', 'balance_sheet', 'other', 'nao_aplicavel', true, 213)
)
insert into public.categories
  (company_id, name, kind, account_class, dre_group, dre_line, is_balance_sheet, ordem)
select
  companies.id,
  defaults.name,
  defaults.kind::public.category_kind,
  defaults.account_class::public.account_class,
  defaults.dre_group::public.dre_group,
  defaults.dre_line::public.dre_line,
  defaults.is_balance_sheet,
  defaults.ordem
from public.companies
cross join defaults
where not exists (
  select 1
  from public.categories existing
  where existing.company_id = companies.id
    and lower(existing.name) = lower(defaults.name)
);
