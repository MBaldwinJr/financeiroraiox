// Presentation only: never changes balances, identities, reconciliation or account types.
type AccountListRow = {
  name: string;
  type: string;
  statement_bank?: string | null;
  statement_branch?: string | null;
  statement_last4?: string | null;
  statement_holder?: string | null;
};

export function accountGroup(account: AccountListRow): "bank" | "cash" | "supplier" | "other" {
  // Vloz is stored as a bank-type account historically, but is a supplier credit.
  if (/\bvloz\b/i.test(account.name)) return "supplier";
  if (account.type === "bank") return "bank";
  if (account.type === "cash") return "cash";
  return "other";
}

export function accountDisplayName(account: AccountListRow): string {
  const { statement_bank: bank, statement_branch: branch, statement_last4: last4 } = account;
  // Only shorten the exact automatic display name; retain manually chosen names.
  if (bank && branch && last4 && account.name === (bank + " • Ag " + branch + " • Cc …" + last4).slice(0, 120)) return bank;
  return account.name;
}

function normalized(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function accountMatches(account: AccountListRow, query: string): boolean {
  const fields = normalized([
    account.name, account.statement_bank, account.statement_branch, account.statement_last4, account.statement_holder,
  ].filter(Boolean).join(" "));
  return normalized(query).split(/\s+/).every((word) => fields.includes(word));
}
