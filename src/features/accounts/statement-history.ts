// Shared date boundaries for historical statement queries. No data mutation.
export const STATEMENT_MONTH_PATTERN =
  /^(?:19\d{2}|20\d{2}|21\d{2})-(?:0[1-9]|1[0-2])$/;

export function statementMonthBounds(month: string) {
  if (!STATEMENT_MONTH_PATTERN.test(month)) throw new Error("Mês inválido.");
  const [y, m] = month.split("-").map(Number);
  return {
    start: month + "-01",
    end:
      month +
      "-" +
      String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0"),
  };
}

export function statementPeriodLabel(start: string | null, end: string | null) {
  const br = (date: string | null) =>
    date ? date.split("-").reverse().join("/") : "—";
  return start || end ? br(start) + " a " + br(end) : "Período não informado";
}
