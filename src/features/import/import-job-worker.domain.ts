import { createHash } from "node:crypto";

/** Worker fingerprint compatible with the historic ERP importer. */
export interface ImportPayloadRow {
  date: string;
  description: string;
  amountCents: number;
  kind: "revenue" | "expense";
  categoryName?: string | null;
  partyName?: string | null;
  erpCode?: string | null;
  docNumber?: string | null;
  notes?: string | null;
}

function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function fingerprintImportRows(companyId: string, rows: readonly ImportPayloadRow[]) {
  const occurrences = new Map<string, number>();
  return rows.map((row) => {
    const key = [
      companyId,
      row.date,
      row.kind,
      row.amountCents,
      normalize(row.description),
      row.docNumber ?? "",
      row.erpCode ?? "",
    ].join("|");
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);
    const hash = (s: string) => createHash("sha256").update(s).digest("hex");
    return {
      row,
      occurrence,
      fingerprint: hash(occurrence === 1 ? key + "|occurrence:1" : key + "|occurrence:" + occurrence),
      legacyFingerprint: hash(key),
    };
  });
}
