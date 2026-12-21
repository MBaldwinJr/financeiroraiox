export interface StatementMatchEntry {
  posted_at: string;
  amount_cents: number;
  description: string;
  bank_account_id: string;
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
  return transactions
    .filter((transaction) =>
      !reservedTransactionIds.has(transaction.id) &&
      transaction.kind === expectedKind &&
      transaction.amount_cents === amount &&
      (!transaction.bank_account_id || transaction.bank_account_id === entry.bank_account_id),
    )
    .map((transaction) => {
      const days = dateDistanceDays(entry.posted_at, transaction.date);
      const similarity = descriptionSimilarity(entry.description, transaction.description);
      const score = days > 30 ? 0 : Math.max(0, 90 - days * 2 + Math.round(similarity * 10));
      return {
        transaction,
        score,
        reason: days === 0 ? "Mesmo dia e valor" : days === 1 ? "Valor igual, data próxima" : days <= 3 ? "Valor igual, até 3 dias de diferença" : "Valor igual, data distante",
      };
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
