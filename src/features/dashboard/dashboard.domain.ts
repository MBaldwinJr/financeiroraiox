import {
  emptyMonthBucket,
  PAYMENT_METHODS,
  type DreGroup,
  type ErpSaleRow,
  type MonthBucket,
  type PaidExpenseRow,
  type PaidRevenueRow,
  type PaymentMethod,
  type PrevMonthBucket,
  type PrevTransactionRow,
  type RevenueBasis,
  type TransactionRow,
} from "./dashboard.types";

const monthIndex = (iso: string): number => Number(iso.slice(5, 7)) - 1;

const isPaymentMethod = (m: string | null): m is PaymentMethod =>
  m !== null && (PAYMENT_METHODS as readonly string[]).includes(m);

export interface BucketedYear {
  monthly: MonthBucket[];
  byPayment: Record<PaymentMethod, number>;
}

export function bucketTransactionsByMonth(txs: readonly TransactionRow[]): BucketedYear {
  const monthly = Array.from({ length: 12 }, emptyMonthBucket);
  const byPayment = PAYMENT_METHODS.reduce(
    (acc, m) => {
      acc[m] = 0;
      return acc;
    },
    {} as Record<PaymentMethod, number>,
  );

  for (const tx of txs) {
    if (tx.category?.is_balance_sheet === true) continue;
    const bucket = monthly[monthIndex(tx.competencia)];
    if (tx.kind === "revenue") {
      bucket.revenue += tx.amount_cents;
      if (isPaymentMethod(tx.payment_method)) {
        byPayment[tx.payment_method] += tx.amount_cents;
      }
      continue;
    }
    bucket.expense += tx.amount_cents;
    const group = tx.category?.dre_group ?? "other";
    (bucket as unknown as Record<string, number>)[group] += tx.amount_cents;
  }

  return { monthly, byPayment };
}

/** Distribuição de receitas por pagamento na MESMA janela escolhida para os KPIs. */
export function paymentBreakdownForPeriod(
  basis: RevenueBasis,
  month: number | null | undefined,
  txs: readonly TransactionRow[],
  paidRows: readonly PaidRevenueRow[],
): Record<PaymentMethod, number> {
  const totals = PAYMENT_METHODS.reduce((acc, method) => {
    acc[method] = 0;
    return acc;
  }, {} as Record<PaymentMethod, number>);
  const sameMonth = (date: string | null | undefined) =>
    !!date && (month == null || monthIndex(date) === month - 1);

  if (basis === "erp_sales") return totals;

  if (basis === "cash") {
    for (const row of paidRows) {
      if (row.category?.is_balance_sheet === true || !sameMonth(row.paid_at)) continue;
      if (isPaymentMethod(row.payment_method)) {
        totals[row.payment_method] += row.amount_cents;
      }
    }
    return totals;
  }

  for (const tx of txs) {
    if (tx.kind !== "revenue" || tx.category?.is_balance_sheet === true || !sameMonth(tx.competencia)) continue;
    if (isPaymentMethod(tx.payment_method)) {
      totals[tx.payment_method] += tx.amount_cents;
    }
  }
  return totals;
}

export function applyRevenueBasis(
  monthly: MonthBucket[],
  basis: RevenueBasis,
  paidRows: readonly PaidRevenueRow[],
  salesRows: readonly ErpSaleRow[],
): MonthBucket[] {
  if (basis === "accrual") return monthly;

  for (const b of monthly) b.revenue = 0;

  if (basis === "cash") {
    for (const r of paidRows) {
      if (!r.paid_at || r.category?.is_balance_sheet === true) continue;
      monthly[monthIndex(r.paid_at)].revenue += r.amount_cents;
    }
    return monthly;
  }

  // erp_sales
  for (const r of salesRows) {
    monthly[monthIndex(r.period_start)].revenue += r.net_amount_cents - r.returns_cents;
  }
  return monthly;
}

const EXPENSE_GROUPS: readonly DreGroup[] = [
  "cmv",
  "supplier",
  "freight",
  "fixed",
  "variable",
  "operational",
  "other",
];

export function applyCashExpenses(
  monthly: MonthBucket[],
  paidExpenseRows: readonly PaidExpenseRow[],
): MonthBucket[] {
  for (const b of monthly) {
    b.expense = 0;
    for (const g of EXPENSE_GROUPS) {
      (b as unknown as Record<string, number>)[g] = 0;
    }
  }
  for (const r of paidExpenseRows) {
    if (!r.paid_at) continue;
    const group = r.category?.dre_group ?? "other";

    // CMV é custo por competência, não uma saída adicional de caixa.
    // O fluxo de caixa também exclui CMV marcado como pago.
    if (group === "cmv") continue;

    // Pagamentos a fornecedores liquidam obrigações patrimoniais e são
    // saídas reais de caixa, mesmo com is_balance_sheet = true.
    // Outros itens patrimoniais continuam fora deste resultado operacional
    // do Dashboard; a tela Fluxo de Caixa os apresenta separadamente.
    if (r.category?.is_balance_sheet === true && group !== "supplier") continue;

    const b = monthly[monthIndex(r.paid_at)];
    b.expense += r.amount_cents;
    (b as unknown as Record<string, number>)[group] += r.amount_cents;
  }
  return monthly;
}

export function bucketPrevYear(rows: readonly PrevTransactionRow[]): PrevMonthBucket[] {
  const prevMonthly: PrevMonthBucket[] = Array.from({ length: 12 }, () => ({
    revenue: 0,
    expense: 0,
  }));
  for (const r of rows) {
    if (r.category?.is_balance_sheet === true) continue;
    const b = prevMonthly[monthIndex(r.date)];
    if (r.kind === "revenue") b.revenue += r.amount_cents;
    else b.expense += r.amount_cents;
  }
  return prevMonthly;
}

export function sumPrevYearTotals(rows: readonly PrevTransactionRow[]): {
  revenue: number;
  expense: number;
} {
  return rows.reduce(
    (acc, r) => {
      if (r.category?.is_balance_sheet === true) return acc;
      if (r.kind === "revenue") acc.revenue += r.amount_cents;
      else acc.expense += r.amount_cents;
      return acc;
    },
    { revenue: 0, expense: 0 },
  );
}

export interface Kpis {
  grossRevenue: number;
  cmv: number;
  grossProfit: number;
  totalRevenue: number;
  totalExpenses: number;
  operatingResult: number;
  netProfit: number;
  margin: number;
}

export interface ExpenseComposition {
  cmv: number;
  supplier: number;
  freight: number;
  fixed: number;
  variable: number;
  operational: number;
  other: number;
}

export function selectedMonthIndices(month: number | null | undefined): number[] {
  if (month) return [month - 1];
  return Array.from({ length: 12 }, (_, i) => i);
}

const sumOver =
  (monthly: MonthBucket[], indices: number[]) =>
  (key: keyof MonthBucket): number =>
    indices.reduce((acc, i) => acc + monthly[i][key], 0);

export function computeKpis(monthly: MonthBucket[], indices: number[]): Kpis {
  const sum = sumOver(monthly, indices);
  const grossRevenue = sum("revenue");
  const cmv = sum("cmv");
  const grossProfit = grossRevenue - cmv;
  // Total Despesas exclui CMV (CMV já reduz a Receita p/ Lucro Bruto)
  const totalExpenses = sum("expense") - cmv;
  const operatingResult =
    grossRevenue -
    cmv -
    sum("supplier") -
    sum("freight") -
    sum("fixed") -
    sum("variable") -
    sum("operational");
  const netProfit = grossRevenue - cmv - totalExpenses;
  const margin = grossRevenue > 0 ? netProfit / grossRevenue : 0;

  return {
    grossRevenue,
    cmv,
    grossProfit,
    totalRevenue: grossRevenue,
    totalExpenses,
    operatingResult,
    netProfit,
    margin,
  };
}

export function computeExpenseComposition(
  monthly: MonthBucket[],
  indices: number[],
): ExpenseComposition {
  const sum = sumOver(monthly, indices);
  return {
    cmv: sum("cmv"),
    supplier: sum("supplier"),
    freight: sum("freight"),
    fixed: sum("fixed"),
    variable: sum("variable"),
    operational: sum("operational"),
    other: sum("other"),
  };
}

export interface PreviousSnapshot {
  revenue: number;
  expense: number;
  netProfit: number;
}

/** Compara períodos usando o MESMO regime e a MESMA regra de KPIs.
 * Mês 1 compara dezembro do ano anterior; ano completo compara ano anterior.
 * Em particular, a despesa comparada exclui CMV, assim como a atual.
 */
export function computePrevious(
  month: number | null | undefined,
  year: number,
  monthly: MonthBucket[],
  prevMonthly: MonthBucket[],
): PreviousSnapshot | null {
  if (month === 1 && year <= 2000) return null;
  const source = month == null || month === 1 ? prevMonthly : monthly;
  const indices = month == null ? selectedMonthIndices(null) : [month === 1 ? 11 : month - 2];
  const snapshot = computeKpis(source, indices);
  return {
    revenue: snapshot.grossRevenue,
    expense: snapshot.totalExpenses,
    netProfit: snapshot.netProfit,
  };
}

/**
 * Informa se há registros para o período/regime selecionado, independentemente
 * de seu valor monetário (que pode ser zero). Não presume que a falta de
 * lançamentos significa faturamento zero definitivo.
 */
export function hasFinancialActivity(
  basis: RevenueBasis,
  month: number | null | undefined,
  txs: readonly TransactionRow[],
  paidRevenues: readonly PaidRevenueRow[],
  paidExpenses: readonly PaidExpenseRow[],
  salesRows: readonly ErpSaleRow[],
): boolean {
  const isWithinPeriod = (date: string | null | undefined): boolean =>
    !!date && (month == null || Number(date.slice(5, 7)) === month);

  const isResultCategory = (category?: { is_balance_sheet?: boolean | null } | null): boolean =>
    category?.is_balance_sheet !== true;

  if (basis === "cash") {
    return (
      paidRevenues.some((row) => isResultCategory(row.category) && isWithinPeriod(row.paid_at)) ||
      paidExpenses.some((row) =>
        isWithinPeriod(row.paid_at) &&
        row.category?.dre_group !== "cmv" &&
        (row.category?.dre_group === "supplier" || isResultCategory(row.category))
      )
    );
  }

  if (basis === "erp_sales") {
    // A receita vem do ERP; a despesa da mesma consulta gerencial.
    return (
      salesRows.some((row) => isWithinPeriod(row.period_start)) ||
      txs.some(
        (row) =>
          row.kind === "expense" &&
          isResultCategory(row.category) &&
          isWithinPeriod(row.competencia),
      )
    );
  }

  return txs.some(
    (row) => isResultCategory(row.category) && isWithinPeriod(row.competencia),
  );
}

/**
 * Resultado gerencial acumulado em centavos. Não é saldo bancário.
 * O CMV já integra expense e não pode ser somado de volta.
 */
export function accumulatedNetResult(monthly: readonly MonthBucket[]): number[] {
  let cumulative = 0;
  return monthly.map((bucket) => {
    cumulative += bucket.revenue - bucket.expense;
    return cumulative;
  });
}


/**
 * Projeta os doze meses a partir de UM único resumo anual autenticado.
 * Usar no Dashboard impede novos downloads de 2026/2025 ao apenas trocar o mês.
 * A chave React Query continua específica por empresa, ano, regime e filtros.
 */
export function buildFinancialMonthViews(
  year: number,
  basis: RevenueBasis,
  monthly: MonthBucket[],
  previousMonths: MonthBucket[],
  transactions: readonly TransactionRow[],
  paidRevenue: readonly PaidRevenueRow[],
  paidExpenses: readonly PaidExpenseRow[],
  sales: readonly ErpSaleRow[],
) {
  const hasYearData = hasFinancialActivity(
    basis, null, transactions, paidRevenue, paidExpenses, sales,
  );
  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    return {
      kpis: {
        ...computeKpis(monthly, [index]),
        prev: computePrevious(month, year, monthly, previousMonths),
      },
      byPayment: paymentBreakdownForPeriod(basis, month, transactions, paidRevenue),
      expenseComposition: computeExpenseComposition(monthly, [index]),
      periodActivity: {
        hasSelectedPeriodData: hasFinancialActivity(
          basis, month, transactions, paidRevenue, paidExpenses, sales,
        ),
        hasYearData,
      },
    };
  });
}
