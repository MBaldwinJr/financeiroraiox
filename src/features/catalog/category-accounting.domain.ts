export const ACCOUNT_CLASS_VALUES = [
  "revenue",
  "deduction",
  "cogs",
  "selling_expense",
  "admin_expense",
  "other_operating_expense",
  "depreciation",
  "financial_result",
  "tax_on_profit",
  "non_operating",
  "balance_sheet",
] as const;

export type AccountClass = (typeof ACCOUNT_CLASS_VALUES)[number];
export type CategoryKind = "revenue" | "expense";

export const DRE_GROUP_VALUES = [
  "revenue",
  "cmv",
  "supplier",
  "freight",
  "fixed",
  "variable",
  "operational",
  "other",
] as const;

export type DreGroup = (typeof DRE_GROUP_VALUES)[number];
export type CategoryDreLine =
  | "receita_bruta"
  | "deducoes"
  | "cmv"
  | "despesa_comercial"
  | "despesa_administrativa"
  | "despesa_operacional"
  | "depreciacao"
  | "resultado_financeiro"
  | "ir_csll"
  | "nao_aplicavel";

export const ACCOUNT_CLASS_OPTIONS: { value: AccountClass; label: string }[] = [
  { value: "revenue", label: "Receita operacional" },
  { value: "deduction", label: "Dedução de receita" },
  { value: "cogs", label: "Custo da mercadoria vendida (CMV)" },
  { value: "selling_expense", label: "Despesa comercial" },
  { value: "admin_expense", label: "Despesa administrativa" },
  { value: "other_operating_expense", label: "Despesa operacional" },
  { value: "depreciation", label: "Depreciação e amortização" },
  { value: "financial_result", label: "Resultado financeiro (juros e encargos)" },
  { value: "tax_on_profit", label: "Tributos sobre o lucro" },
  { value: "non_operating", label: "Não operacional (revisão necessária)" },
  { value: "balance_sheet", label: "Patrimonial (Balanço, fora da DRE)" },
];

export const ACCOUNT_CLASS_LABELS = Object.fromEntries(
  ACCOUNT_CLASS_OPTIONS.map((option) => [option.value, option.label]),
) as Record<AccountClass, string>;

export const CATEGORY_DRE_LINE_LABELS: Record<CategoryDreLine, string> = {
  receita_bruta: "Receita Bruta",
  deducoes: "Deduções",
  cmv: "CMV",
  despesa_comercial: "Despesas Comerciais",
  despesa_administrativa: "Despesas Administrativas",
  despesa_operacional: "Despesas Operacionais",
  depreciacao: "Depreciação e Amortização",
  resultado_financeiro: "Resultado Financeiro",
  ir_csll: "IRPJ + CSLL",
  nao_aplicavel: "Fora da DRE",
};

const DRE_LINE_BY_ACCOUNT_CLASS: Record<AccountClass, CategoryDreLine> = {
  revenue: "receita_bruta",
  deduction: "deducoes",
  cogs: "cmv",
  selling_expense: "despesa_comercial",
  admin_expense: "despesa_administrativa",
  other_operating_expense: "despesa_operacional",
  depreciation: "depreciacao",
  financial_result: "resultado_financeiro",
  tax_on_profit: "ir_csll",
  non_operating: "nao_aplicavel",
  balance_sheet: "nao_aplicavel",
};

const DEFAULT_DRE_GROUP: Record<AccountClass, DreGroup> = {
  revenue: "revenue",
  deduction: "variable",
  cogs: "cmv",
  selling_expense: "variable",
  admin_expense: "fixed",
  other_operating_expense: "operational",
  depreciation: "other",
  financial_result: "other",
  tax_on_profit: "other",
  non_operating: "other",
  balance_sheet: "other",
};

const REVENUE_CLASSES: AccountClass[] = [
  "revenue",
  "financial_result",
  "balance_sheet",
];

const EXPENSE_CLASSES: AccountClass[] = [
  "deduction",
  "cogs",
  "selling_expense",
  "admin_expense",
  "other_operating_expense",
  "depreciation",
  "financial_result",
  "tax_on_profit",
  "non_operating",
  "balance_sheet",
];

export function getAllowedAccountClasses(kind: CategoryKind): AccountClass[] {
  return kind === "revenue" ? [...REVENUE_CLASSES] : [...EXPENSE_CLASSES];
}

export function getDefaultAccountClass(kind: CategoryKind): AccountClass {
  return kind === "revenue" ? "revenue" : "other_operating_expense";
}

export function getDefaultDreGroup(accountClass: AccountClass): DreGroup {
  return DEFAULT_DRE_GROUP[accountClass];
}

export function resolveCategoryAccounting(
  kind: CategoryKind,
  accountClass: AccountClass,
): { dreLine: CategoryDreLine; isBalanceSheet: boolean } {
  if (!getAllowedAccountClasses(kind).includes(accountClass)) {
    throw new Error("A natureza contábil selecionada não é compatível com o tipo do lançamento.");
  }

  return {
    dreLine: DRE_LINE_BY_ACCOUNT_CLASS[accountClass],
    isBalanceSheet: accountClass === "balance_sheet",
  };
}
