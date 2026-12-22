/** Account identity comes from the statement header, never its name or a transaction. */
import { clean, isAcquirerReport } from "./statement-pdf-layouts.ts";

export type StatementAccountIdentity = {
  institution: string;
  branch: string;
  account: string;
  holder?: string;
};

const banks: Record<string, string> = {
  "001": "Banco do Brasil",
  "041": "Banrisul",
  "237": "Bradesco",
  "748": "Sicredi",
  "756": "Sicoob",
  "104": "Caixa Econômica Federal",
  "033": "Santander",
  "341": "Itaú",
  "077": "Inter",
  "260": "Nubank",
  "290": "PagBank",
  "336": "C6 Bank",
  "212": "Banco Original",
  "655": "Banco Votorantim",
};

export function institutionCode(value: string): string | null {
  const s = clean(value).trim();
  const numeric = s.match(/^(?:BANCO\s+)?(\d{1,3})$/);
  if (numeric) return numeric[1].padStart(3, "0");
  if (/BANCO DO BRASIL|^BB$/.test(s)) return "001";
  if (/B\s*A\s*N\s*R\s*I\s*S\s*U\s*L/.test(s)) return "041";
  if (/BRADESCO/.test(s)) return "237";
  if (/SICREDI/.test(s)) return "748";
  if (/SICOOB|SISBR/.test(s)) return "756";
  if (/CAIXA ECONOMICA/.test(s)) return "104";
  if (/SANTANDER/.test(s)) return "033";
  if (/ITAU/.test(s)) return "341";
  if (/^(BANCO )?INTER$/.test(s)) return "077";
  if (/NUBANK/.test(s)) return "260";
  if (/PAGBANK|PAGSEGURO/.test(s)) return "290";
  if (/C6 BANK/.test(s)) return "336";
  if (/BANCO ORIGINAL/.test(s)) return "212";
  if (/BANCO VOTORANTIM/.test(s)) return "655";
  return null;
}
export function institutionName(code: string) {
  return banks[code] ?? "Banco " + code;
}
const stripZeros = (v: string) => v.replace(/^0+(?=\d)/, "");
const fieldPattern = /^\d[\d.\-]{0,29}[\dXx]$|^\d$/;
export function normalizeStatementIdentity(input: StatementAccountIdentity) {
  const code = institutionCode(input.institution);
  const agency = input.branch.trim(),
    number = input.account.trim();
  if (!code || !fieldPattern.test(agency) || !fieldPattern.test(number))
    return null;
  // For the agency the check digit is not part of the branch identifier.
  const branch = stripZeros(agency.split("-")[0].replace(/\D/g, ""));
  // Preserve the account check digit, including X, across formatted OFX and PDF.
  const account = stripZeros(number.replace(/[^0-9Xx]/g, "").toUpperCase());
  if (
    !branch ||
    account.length < 2 ||
    account.length > 24 ||
    branch.length > 10
  )
    return null;
  return {
    institution: code,
    bank: institutionName(code),
    branch,
    account,
    holder: input.holder?.trim().slice(0, 120) || "",
    key: code + "|" + branch + "|" + account,
  };
}
function checked(i: StatementAccountIdentity): StatementAccountIdentity | null {
  return normalizeStatementIdentity(i)
    ? { ...i, holder: i.holder?.slice(0, 120) }
    : null;
}

// A header-only parser avoids guessing the account from an unrelated PIX/transfer.
export function extractHeaderIdentity(
  input: readonly string[],
  bankHint?: string,
): StatementAccountIdentity | null {
  const lines = input
    .slice(0, 32)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const head = lines.join("\n"),
    upper = clean(head);
  if (isAcquirerReport(upper)) return null;
  let code = bankHint ? institutionCode(bankHint) : null;
  if (!code) {
    if (/B A N R I S U L|^BANRISUL\b/m.test(upper)) code = "041";
    else if (/CONSULTAS - EXTRATO DE CONTA CORRENTE/.test(upper)) code = "001";
    else if (/EXTRATO MENSAL \/ POR PERIODO/.test(upper)) code = "237";
    else if (/SICOOB|SISBR/.test(upper)) code = "756";
    else if (/SICREDI|ASSOCIADO:.*\nCOOPERATIVA:/.test(upper)) code = "748";
    else
      code = institutionCode(
        upper.match(/^BANCO\s*[:;|]\s*([^\n;|]+)/m)?.[1] ?? "",
      );
  }
  if (!code) return null;
  let branch = "",
    account = "",
    holder = "";
  const bankNumber = "([0-9][0-9.\\-]*[0-9X]|[0-9])";
  const agencyMatch = upper.match(
    new RegExp(
      "^(?:AGENCIA|COOPERATIVA|COOP\\.?)(?:[ .:;|]+)" + bankNumber,
      "m",
    ),
  );
  branch = agencyMatch?.[1] ?? "";
  const accountMatch = upper.match(
    new RegExp("^CONTA(?: CORRENTE)?(?:[ .:;|]+)" + bankNumber + "(.*)$", "m"),
  );
  account = accountMatch?.[1] ?? "";
  if (accountMatch?.[2])
    holder = accountMatch[2].replace(/^\s*[\/;|:-]?\s*/, "").trim();
  if (code === "237") {
    const m = upper.match(
      new RegExp(
        "EXTRATO DE:\\s*AG:\\s*" +
          bankNumber +
          "\\s*\\|\\s*CC:\\s*" +
          bankNumber,
      ),
    );
    if (m) {
      branch = m[1];
      account = m[2];
    }
    holder = upper.match(/^([^\n|]+)\s*\|\s*CNPJ:/m)?.[1]?.trim() ?? holder;
  }
  if (code === "748" && !account) {
    // Some Sicredi PDFs print the account on its own line directly before 'Conta:'.
    const pos = lines.findIndex((s) => /^CONTA\s*:$/i.test(clean(s)));
    if (pos > 0 && /^[0-9][0-9.\-]*[0-9X]$/i.test(lines[pos - 1]))
      account = lines[pos - 1];
  }
  if (code === "041")
    holder = upper.match(/^NOME[. ]*:\s*([^\n]+)/m)?.[1]?.trim() ?? holder;
  if (code === "748")
    holder = upper.match(/^ASSOCIADO:\s*([^\n]+)/m)?.[1]?.trim() ?? holder;
  return checked({ institution: code, branch, account, holder });
}

export function extractOfxIdentity(
  content: string,
): StatementAccountIdentity | null {
  const sections = [
    ...content.matchAll(
      /<BANKACCTFROM>([\s\S]*?)(?:<\/BANKACCTFROM>|<BANKTRANLIST>)/gi,
    ),
  ];
  if (!sections.length) return null;
  const read = (s: string, t: string) =>
    s.match(new RegExp("<" + t + ">([^<\\r\\n]+)", "i"))?.[1]?.trim() ?? "";
  const raw = sections.map((m) => ({
    institution: read(m[1], "BANKID"),
    branch: read(m[1], "BRANCHID"),
    account: read(m[1], "ACCTID"),
  }));
  const unique = new Set(
    raw.map(
      (x) =>
        normalizeStatementIdentity(x)?.key ??
        [x.institution, x.branch, x.account].join("|"),
    ),
  );
  if (unique.size > 1)
    throw new Error(
      "O OFX contém contas diferentes. Exporte um arquivo por conta.",
    );
  return checked(raw[0]);
}
