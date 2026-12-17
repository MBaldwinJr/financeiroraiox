export interface SuggestionCategory {
  id: string;
  name: string;
  kind: "revenue" | "expense";
  account_class: string | null;
  dre_line: string | null;
  is_balance_sheet: boolean | null;
}

export interface SuggestionTransaction {
  kind: "revenue" | "expense";
  description: string | null;
  category?: Pick<SuggestionCategory, "id" | "name" | "account_class" | "is_balance_sheet"> | null;
}

export type CategorySuggestionReason =
  | "commission"
  | "financial_interest"
  | "financial_income"
  | "loan_proceeds"
  | "loan_return";

export type SemanticAuditReason =
  | "possivel_comissao_fora_comercial"
  | "possivel_juros_fora_financeiro"
  | "possivel_receita_financeira_fora_financeiro"
  | "possivel_emprestimo_como_receita"
  | "possivel_devolucao_emprestimo_como_receita";

export interface CategorySuggestion {
  categoryId: string;
  categoryName: string;
  reason: CategorySuggestionReason;
  confidence: "alta";
  explanation: string;
}

function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function findCategory(
  categories: readonly SuggestionCategory[],
  predicate: (category: SuggestionCategory) => boolean,
): SuggestionCategory | undefined {
  return categories.find(predicate);
}

/**
 * Regras conservadoras: só sugere quando a descrição é explícita e existe
 * categoria com natureza contábil compatível. Nunca altera lançamentos.
 */
export function suggestTransactionCategory(
  transaction: SuggestionTransaction,
  categories: readonly SuggestionCategory[],
): CategorySuggestion | null {
  const description = normalize(transaction.description);
  let target: SuggestionCategory | undefined;
  let reason: CategorySuggestionReason | null = null;
  let explanation = "";

  if (transaction.kind === "expense" && /\bcomiss\w*/.test(description)) {
    target = findCategory(
      categories,
      (category) =>
        category.kind === "expense" &&
        category.account_class === "selling_expense" &&
        !category.is_balance_sheet &&
        normalize(category.name) === "comissoes",
    );
    reason = "commission";
    explanation = "A descrição indica comissão; a categoria sugerida é despesa comercial.";
  } else if (transaction.kind === "expense" && /\bjuros\b/.test(description)) {
    target = findCategory(
      categories,
      (category) =>
        category.kind === "expense" &&
        category.account_class === "financial_result" &&
        category.dre_line === "resultado_financeiro" &&
        !category.is_balance_sheet &&
        normalize(category.name) === "despesas financeiras",
    );
    reason = "financial_interest";
    explanation = "A descrição indica juros; se o valor for apenas encargo, ele deve ser separado do principal patrimonial do empréstimo.";
  } else if (transaction.kind === "revenue" && /\bjuros\b/.test(description)) {
    target = findCategory(
      categories,
      (category) =>
        category.kind === "revenue" &&
        category.account_class === "financial_result" &&
        category.dre_line === "resultado_financeiro" &&
        !category.is_balance_sheet &&
        normalize(category.name) === "receitas financeiras",
    );
    reason = "financial_income";
    explanation = "A descrição indica juros recebidos; se for rendimento financeiro, deve reduzir a despesa financeira líquida.";
  } else if (
    transaction.kind === "revenue" &&
    /\bdevolu\w*/.test(description) &&
    /\bemprest\w*/.test(description)
  ) {
    target = findCategory(
      categories,
      (category) =>
        category.kind === "revenue" &&
        category.account_class === "balance_sheet" &&
        category.is_balance_sheet === true &&
        normalize(category.name) === "devolucao de emprestimos",
    );
    reason = "loan_return";
    explanation = "A descrição indica devolução de principal emprestado; confirme contrato e extrato antes de retirar da receita.";
  } else if (
    transaction.kind === "revenue" &&
    /\bemprest\w*/.test(description) &&
    (/\b(aporte|recebimento|captacao)\b/.test(description) ||
      /\bemprest\w*.*\b(recebido|aporte|captacao)\b/.test(description))
  ) {
    target = findCategory(
      categories,
      (category) =>
        category.kind === "revenue" &&
        category.account_class === "balance_sheet" &&
        category.is_balance_sheet === true &&
        normalize(category.name) === "emprestimos recebidos",
    );
    reason = "loan_proceeds";
    explanation = "A descrição indica entrada de principal de empréstimo; principal recebido é passivo, não receita operacional.";
  }

  if (!target || !reason || target.id === transaction.category?.id) return null;

  return {
    categoryId: target.id,
    categoryName: target.name,
    reason,
    confidence: "alta",
    explanation,
  };
}

export function semanticAuditReason(
  suggestion: CategorySuggestion,
): SemanticAuditReason {
  switch (suggestion.reason) {
    case "commission":
      return "possivel_comissao_fora_comercial";
    case "financial_interest":
      return "possivel_juros_fora_financeiro";
    case "financial_income":
      return "possivel_receita_financeira_fora_financeiro";
    case "loan_proceeds":
      return "possivel_emprestimo_como_receita";
    case "loan_return":
      return "possivel_devolucao_emprestimo_como_receita";
  }
}
