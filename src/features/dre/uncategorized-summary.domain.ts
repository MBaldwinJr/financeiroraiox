/**
 * Resumo somente informativo de lançamentos sem categoria em uma competência.
 * Não presume que a operação seja despesa/receita da DRE: precisa de revisão.
 * Mantém receitas e despesas separadas para evitar compensação enganosa.
 */
export interface UncategorizedTransaction {
  amount_cents: number;
  kind: "revenue" | "expense";
}

export interface UncategorizedDreSummary {
  count: number;
  revenueCount: number;
  expenseCount: number;
  revenueCents: number;
  expenseCents: number;
  totalCents: number;
}

export function summarizeUncategorizedDre(
  rows: readonly UncategorizedTransaction[],
): UncategorizedDreSummary {
  const summary: UncategorizedDreSummary = {
    count: 0,
    revenueCount: 0,
    expenseCount: 0,
    revenueCents: 0,
    expenseCents: 0,
    totalCents: 0,
  };

  for (const row of rows) {
    if (!Number.isSafeInteger(row.amount_cents)) {
      throw new Error("Valor financeiro em centavos inválido.");
    }
    summary.count += 1;
    if (row.kind === "revenue") {
      summary.revenueCount += 1;
      summary.revenueCents += row.amount_cents;
    } else if (row.kind === "expense") {
      summary.expenseCount += 1;
      summary.expenseCents += row.amount_cents;
    } else {
      throw new Error("Tipo de lançamento não reconhecido.");
    }
    summary.totalCents += row.amount_cents;
  }

  return summary;
}
