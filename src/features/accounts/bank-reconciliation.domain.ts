export interface StatementMatchEntry {
  posted_at: string;
  amount_cents: number;
  description: string;
  bank_account_id: string;
  fee_provider?: string | null;
}

export interface StatementMatchTransaction {
  id: string;
  date: string;
  description: string;
  amount_cents: number;
  kind: "revenue" | "expense";
  bank_account_id: string | null;
}

export interface StatementMatchSuggestion {
  transaction: StatementMatchTransaction;
  score: number;
  reason: string;
  requiresFee: boolean;
  feeAmountCents: number;
  feeRateBps: number;
}

export function normalizeBankText(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function dateDistanceDays(left: string, right: string): number {
  const a = Date.parse(left.slice(0, 10) + "T00:00:00Z");
  const b = Date.parse(right.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.MAX_SAFE_INTEGER;
  return Math.round(Math.abs(a - b) / 86_400_000);
}

function descriptionSimilarity(left: string, right: string): number {
  const a = new Set(normalizeBankText(left).split(" ").filter((token) => token.length > 2));
  const b = new Set(normalizeBankText(right).split(" ").filter((token) => token.length > 2));
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const token of a) if (b.has(token)) common++;
  return common / Math.max(a.size, b.size);
}

export function findStatementMatchSuggestions(
  entry: StatementMatchEntry,
  transactions: readonly StatementMatchTransaction[],
  reservedTransactionIds: ReadonlySet<string>,
  limit = 3,
): StatementMatchSuggestion[] {
  const expectedKind = entry.amount_cents > 0 ? "revenue" : "expense";
  const amount = Math.abs(entry.amount_cents);
  const providerDetected = !/votoran|vloz|pagbank|pag seguro|pagseguro/.test(normalizeBankText(entry.description+" "+(entry.fee_provider??""))) && (Boolean(entry.fee_provider) ||
    /cielo|pagbank|pag seguro|vero|rede|stone|getnet|safrapay|votoran/.test(normalizeBankText(entry.description)));

  return transactions
    .filter((transaction) => {
      if (
        reservedTransactionIds.has(transaction.id) ||
        transaction.kind !== expectedKind ||
        (transaction.bank_account_id && transaction.bank_account_id !== entry.bank_account_id)
      ) return false;
      const exact = transaction.amount_cents === amount;
      const netSettlement = entry.amount_cents > 0 &&
        transaction.kind === "revenue" &&
        providerDetected &&
        transaction.amount_cents > amount;
      if (!exact && !netSettlement) return false;
      if (netSettlement) {
        const feeRate = (transaction.amount_cents - amount) / transaction.amount_cents;
        if (feeRate <= 0 || feeRate > 0.3) return false;
      }
      return true;
    })
    .map((transaction) => {
      const days = dateDistanceDays(entry.posted_at, transaction.date);
      const similarity = descriptionSimilarity(entry.description, transaction.description);
      const requiresFee = transaction.amount_cents > amount && entry.amount_cents > 0;
      const feeAmountCents = requiresFee ? transaction.amount_cents - amount : 0;
      const feeRateBps = requiresFee
        ? Math.round((feeAmountCents / transaction.amount_cents) * 10_000)
        : 0;
      const feePenalty = requiresFee ? Math.round(feeRateBps / 1000) : 0;
      const score = days > 30
        ? 0
        : Math.max(0, (requiresFee ? 82 : 90) - days * 2 + Math.round(similarity * 10) - feePenalty);
      const reason = requiresFee
        ? "Crédito líquido; possível taxa retida de " + (feeRateBps / 100).toFixed(2) + "%"
        : days === 0
          ? "Mesmo dia e valor"
          : days === 1
            ? "Valor igual, data próxima"
            : days <= 3
              ? "Valor igual, até 3 dias de diferença"
              : "Valor igual, data distante";
      return { transaction, score, reason, requiresFee, feeAmountCents, feeRateBps };
    })
    .filter((candidate) => candidate.score >= 30)
    .sort((a, b) => b.score - a.score || a.transaction.date.localeCompare(b.transaction.date))
    .slice(0, limit);
}

export function feeRateBps(feeAmountCents: number, baseAmountCents: number): number | null {
  if (baseAmountCents <= 0 || feeAmountCents <= 0) return null;
  return Math.round((feeAmountCents / baseAmountCents) * 10_000);
}

export function expectedFeeCents(baseAmountCents: number, rateBps: number): number {
  return Math.round((baseAmountCents * rateBps) / 10_000);
}

