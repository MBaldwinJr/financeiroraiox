import * as XLSX from "xlsx";
import * as pdfjs from "pdfjs-dist";
import { parseKnownBankPdf, isAcquirerReport, nonOperatingMovement } from "./statement-pdf-layouts";
import { extractHeaderIdentity, extractOfxIdentity, type StatementAccountIdentity } from "./statement-account-identity";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export type BankStatementFormat = "ofx" | "csv" | "xlsx" | "pdf";
export type BankFeeType =
  | "bank_tariff"
  | "pix_fee"
  | "transfer_fee"
  | "card_mdr"
  | "anticipation"
  | "iof"
  | "interest"
  | "other_fee";

export interface ParsedBankStatementRow {
  postedAt: string;
  description: string;
  amountCents: number;
  externalId: string | null;
  reference: string | null;
  balanceCents: number | null;
  feeType: BankFeeType | null;
  feeProvider: string | null;
  rawData: Record<string, unknown>;
}

export interface ParsedBankStatement {
  format: BankStatementFormat;
  accountIdentity: StatementAccountIdentity | null;
  rows: ParsedBankStatementRow[];
  periodStart: string | null;
  periodEnd: string | null;
  openingBalanceCents: number | null;
  closingBalanceCents: number | null;
  warnings: string[];
}

function normalize(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function parseBrazilianMoney(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value * 100);
  const original = String(value).trim();
  if (!original) return null;
  const negative = /^\s*-/.test(original) || /-\s*$/.test(original) || /^\s*\(.*\)\s*$/.test(original) || /D(?:EBITO)?\s*$/i.test(original);
  let text = original.replace(/R\$\s*/gi, "").replace(/BRL/gi, "").replace(/[^\d,.-]/g, "");
  if (!text || !/\d/.test(text)) return null;
  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    text = comma > dot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
  } else if (comma >= 0) {
    text = text.replace(/\./g, "").replace(",", ".");
  } else if ((text.match(/\./g) ?? []).length > 1) {
    const last = text.lastIndexOf(".");
    text = text.slice(0, last).replace(/\./g, "") + text.slice(last);
  }
  const amount = Number(text);
  if (!Number.isFinite(amount)) return null;
  return Math.round((negative ? -1 : 1) * Math.abs(amount) * 100);
}

function parseDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "number" && value > 20000 && value < 90000) {
    const date = XLSX.SSF.parse_date_code(value);
    if (date) return String(date.y).padStart(4, "0") + "-" +
      String(date.m).padStart(2, "0") + "-" + String(date.d).padStart(2, "0");
  }
  const text = String(value ?? "").trim();
  let match = text.match(/^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})/);
  if (match) return match[1] + "-" + match[2] + "-" + match[3];
  match = text.match(/^(\d{2})[/. -](\d{2})[/. -](\d{2,4})/);
  if (match) {
    const year = match[3].length === 2 ? "20" + match[3] : match[3];
    return year + "-" + match[2].padStart(2, "0") + "-" + match[1].padStart(2, "0");
  }
  match = text.match(/^(\d{4})(\d{2})(\d{2})/);
  if (match) return match[1] + "-" + match[2] + "-" + match[3];
  return null;
}

export function classifyBankFee(description: string, amountCents: number): {
  feeType: BankFeeType | null;
  provider: string | null;
} {
  const value = normalize(description);
  const provider = value.includes("cielo") ? "Cielo"
    : value.includes("pagbank") || value.includes("pag seguro") ? "PagBank"
    : value.includes("vero") ? "Vero"
    : value.includes("rede") ? "Rede"
    : value.includes("stone") ? "Stone"
    : value.includes("getnet") ? "Getnet"
    : value.includes("safrapay") ? "SafraPay"
    : value.includes("votoran") ? "Votoran"
    : null;
  if (amountCents >= 0) return { feeType: null, provider };
  if (/\biof\b/.test(value)) return { feeType: "iof", provider };
  if (/antecipacao|antecipacao de recebiveis/.test(value)) return { feeType: "anticipation", provider };
  if (/mdr|taxa cartao|taxa credito|taxa debito|desconto cartao|desconto recebiveis|(?:cielo|pagbank|vero).*(?:taxa|tarifa|desconto)|(?:taxa|tarifa|desconto).*(?:cielo|pagbank|vero)/.test(value)) {
    return { feeType: "card_mdr", provider };
  }
  if (/tarifa pix|taxa pix|pix tarifa/.test(value)) return { feeType: "pix_fee", provider };
  if (/tarifa.*(ted|doc)|taxa.*(ted|doc)|(ted|doc).*(tarifa|taxa)|transferencia.*tarifa|tarifa.*transferencia/.test(value)) {
    return { feeType: "transfer_fee", provider };
  }
  if (/cbr liquidacao|tar agrupadas/.test(value)) return { feeType: "bank_tariff", provider };
  if (/juros|encargo financeiro|pagto cm contr rotativ|transferencia encargos conta unica|encargos c garantida/.test(value)) return { feeType: "interest", provider };
  if (/tarifa|cesta|manutencao|pacote servicos|servicos bancarios|anuidade/.test(value)) {
    return { feeType: "bank_tariff", provider };
  }
  if (/taxa|encargo/.test(value)) return { feeType: "other_fee", provider };
  return { feeType: null, provider };
}

function row(
  postedAt: string | null,
  description: string,
  amountCents: number | null,
  rawData: Record<string, unknown>,
  externalId: string | null = null,
  reference: string | null = null,
  balanceCents: number | null = null,
): ParsedBankStatementRow | null {
  const normalizedDescription = normalize(description);
  if (!postedAt || !description.trim() || amountCents === null || amountCents === 0) return null;
  if (/saldo anterior|saldo final|saldo do dia|saldo atual|total de lancamentos/.test(normalizedDescription)) return null;
  const fee = nonOperatingMovement(description) ? {feeType:null,provider:null} : classifyBankFee(description, amountCents);
  return {
    postedAt,
    description: description.trim().slice(0, 500),
    amountCents,
    externalId: externalId?.trim() || null,
    reference: reference?.trim() || null,
    balanceCents,
    feeType: fee.feeType,
    feeProvider: fee.provider,
    rawData,
  };
}

function parseOfx(text: string): ParsedBankStatementRow[] {
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<STMTTRN>|<\/BANKTRANLIST>|$)/gi) ?? [];
  const rows: ParsedBankStatementRow[] = [];
  for (const block of blocks) {
    const tag = (name: string) => {
      const match = block.match(new RegExp("<" + name + ">([^<\\r\\n]*)", "i"));
      return match?.[1]?.trim() ?? "";
    };
    const postedAt = parseDate(tag("DTPOSTED"));
    const amountCents = parseBrazilianMoney(tag("TRNAMT"));
    const name = tag("NAME");
    const memo = tag("MEMO");
    const description = [name, memo].filter(Boolean).join(" — ") || tag("TRNTYPE") || "Movimentação OFX";
    const parsed = row(postedAt, description, amountCents, {
      type: tag("TRNTYPE"),
      datePosted: tag("DTPOSTED"),
      amount: tag("TRNAMT"),
      name,
      memo,
      fitId: tag("FITID"),
      checkNumber: tag("CHECKNUM"),
    }, tag("FITID") || null, tag("CHECKNUM") || null);
    if (parsed) rows.push(parsed);
  }
  if (!rows.length) throw new Error("O OFX não contém movimentações reconhecíveis (STMTTRN).");
  return rows;
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseMatrix(matrix: unknown[][]): ParsedBankStatementRow[] {
  const cleaned = matrix.map((r) => r.map((v) => v instanceof Date ? v : v ?? ""));
  const headerIndex = cleaned.slice(0, 12).findIndex((cells) => {
    const headers = cells.map(normalize);
    return headers.some((h) => /data|date|lancamento|^dt\b/.test(h)) &&
      headers.some((h) => /historico|descricao|description|memo/.test(h)) &&
      headers.some((h) => /valor|amount|credito|debito/.test(h));
  });
  if (headerIndex < 0) {
    throw new Error("Não identifiquei o cabeçalho do extrato. Use CSV/XLSX com colunas de data, descrição e valor.");
  }
  const headers = cleaned[headerIndex].map(normalize);
  const find = (patterns: RegExp[]) => headers.findIndex((h) => patterns.some((p) => p.test(h)));
  const dateIndex = find([/^data$/, /data.*lancamento/, /data.*movimento/, /^date$/, /^dt\b/]);
  const descriptionIndex = find([/historico/, /descricao/, /description/, /^memo$/, /lancamento/]);
  const amountIndex = find([/^valor$/, /valor lancamento/, /^amount$/, /valor r/, /^vlr/]);
  const debitIndex = find([/^debito\b/, /valor debito/, /saida/, /^debit\b/]);
  const creditIndex = find([/^credito\b/, /valor credito/, /entrada/, /^credit\b/]);
  const balanceIndex = find([/^saldo$/, /saldo apos/, /balance/]);
  const idIndex = find([/^fitid$/, /^id$/, /identificador/, /^nsu$/]);
  const referenceIndex = find([/documento/, /^doc$/, /referencia/, /^reference$/]);
  const typeIndex = find([/^tipo/, /^d c$/, /^c d$/, /natureza/, /operacao/]);
  if (dateIndex < 0 || descriptionIndex < 0 || (amountIndex < 0 && debitIndex < 0 && creditIndex < 0)) {
    throw new Error("Colunas obrigatórias não encontradas: data, descrição e valor (ou débito/crédito).");
  }

  const rows: ParsedBankStatementRow[] = [];
  for (const cells of cleaned.slice(headerIndex + 1)) {
    if (!cells.some((v) => String(v ?? "").trim())) continue;
    const postedAt = parseDate(cells[dateIndex]);
    const description = String(cells[descriptionIndex] ?? "").trim();
    let amountCents: number | null = null;
    if (debitIndex >= 0 || creditIndex >= 0) {
      const debit = debitIndex >= 0 ? parseBrazilianMoney(cells[debitIndex]) : null;
      const credit = creditIndex >= 0 ? parseBrazilianMoney(cells[creditIndex]) : null;
      amountCents = credit && credit !== 0 ? Math.abs(credit) : debit && debit !== 0 ? -Math.abs(debit) : null;
    } else {
      amountCents = parseBrazilianMoney(cells[amountIndex]);
      const type = typeIndex >= 0 ? normalize(cells[typeIndex]) : "";
      if (amountCents !== null && (/debito|saida|pagamento|d$/.test(type))) amountCents = -Math.abs(amountCents);
      if (amountCents !== null && (/credito|entrada|recebimento|c$/.test(type))) amountCents = Math.abs(amountCents);
    }
    const balanceCents = balanceIndex >= 0 ? parseBrazilianMoney(cells[balanceIndex]) : null;
    const values: Record<string, unknown> = {};
    headers.forEach((h, i) => { if (h) values[h] = cells[i] instanceof Date ? (cells[i] as Date).toISOString() : cells[i]; });
    const parsed = row(
      postedAt,
      description,
      amountCents,
      values,
      idIndex >= 0 ? String(cells[idIndex] ?? "") : null,
      referenceIndex >= 0 ? String(cells[referenceIndex] ?? "") : null,
      balanceCents,
    );
    if (parsed) rows.push(parsed);
  }
  if (!rows.length) throw new Error("Nenhuma movimentação válida encontrada no arquivo.");
  return rows;
}

function parseCsv(text: string): ParsedBankStatementRow[] {
  const sampleLines = text.split(/\r?\n/).filter((line) => line.trim()).slice(0, 10);
  const delimiters = [";", ",", "\t"];
  const delimiter = delimiters.map((candidate) => {
    const counts = sampleLines.map((line) => parseDelimitedLine(line, candidate).length);
    const frequencies = new Map<number, number>();
    counts.forEach((count) => frequencies.set(count, (frequencies.get(count) ?? 0) + 1));
    const consistency = Math.max(0, ...frequencies.values());
    const median = [...counts].sort((a, b) => a - b)[Math.floor(counts.length / 2)] ?? 1;
    return { candidate, score: consistency * 1000 + median };
  }).sort((a, b) => a.score - b.score).pop()?.candidate ?? ";";
  const matrix = text.split(/\r?\n/).filter((line) => line.trim()).map((line) => parseDelimitedLine(line, delimiter));
  return parseMatrix(matrix);
}

export async function extractStatementPdfLines(file: File): Promise<string[]> {
  if (file.size > 15 * 1024 * 1024) throw new Error("O arquivo excede 15 MB.");
  const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() });
  const pdf = await loadingTask.promise;
  const lines: string[] = [];
  try {
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const byY = new Map<number, { x: number; text: string }[]>();
    for (const item of content.items as unknown as Array<{ str?: string; transform?: number[] }>) {
      if (!item.str?.trim() || !item.transform) continue;
      const y = Math.round(item.transform[5]);
      const bucket = byY.get(y) ?? [];
      bucket.push({ x: item.transform[4], text: item.str });
      byY.set(y, bucket);
    }
    for (const [, cells] of [...byY.entries()].sort((a, b) => b[0] - a[0])) {
      lines.push(cells.sort((a, b) => a.x - b.x).map((c) => c.text).join(" ").replace(/\s+/g, " ").trim());
    }
  }

  return lines;
  } finally { await loadingTask.destroy(); }
}

async function parsePdf(file: File, preparedLines?: string[]): Promise<{ rows: ParsedBankStatementRow[]; warnings: string[]; opening?: number|null; closing?: number|null; accountIdentity: StatementAccountIdentity|null }> {
  const lines = preparedLines ?? await extractStatementPdfLines(file);
  if (isAcquirerReport(lines.slice(0,100).join("\n"))) throw new Error("Envie relatórios de adquirentes e Vloz na auditoria de adquirentes.");
  const layout = parseKnownBankPdf(lines);
  if (layout) {
    const rows = layout.rows.flatMap(r => {
      const parsed = row(r.date,r.description,r.amount,{sourceLine:r.source,bank:layout.bank},null,r.reference,r.balance);
      return parsed ? [parsed] : [];
    });
    return { rows, opening:layout.opening, closing:layout.closing, accountIdentity:extractHeaderIdentity(lines, layout.bank), warnings:[layout.bank+" — layout específico identificado.",...layout.warnings] };
  }
  const rows: ParsedBankStatementRow[] = [];
  const amountPattern = /-?\(?\d{1,3}(?:\.\d{3})*,\d{2}\)?|-?\d+,\d{2}/g;
  for (const lineText of lines) {
    const dateMatch = lineText.match(/\d{2}[-/.]\d{2}[-/.]\d{4}|\d{4}[-/.]\d{2}[-/.]\d{2}/);
    if (!dateMatch) continue;
    const postedAt = parseDate(dateMatch[0]);
    const amounts = [...lineText.matchAll(amountPattern)];
    if (!amounts.length) continue;
    // Extratos PDF frequentemente exibem "valor do movimento" seguido de "saldo".
    // Quando há duas colunas monetárias, a penúltima é tratada como movimento.
    const selected = amounts.length > 1 ? amounts[amounts.length - 2] : amounts[0];
    let amountCents = parseBrazilianMoney(selected[0]);
    if (amountCents === null) continue;
    const after = lineText.slice((selected.index ?? 0) + selected[0].length).trim();
    if (/^(D|DEB|DEBITO)\b/i.test(after)) amountCents = -Math.abs(amountCents);
    if (/^(C|CRED|CREDITO)\b/i.test(after)) amountCents = Math.abs(amountCents);
    const description = lineText
      .replace(dateMatch[0], " ")
      .replace(amountPattern, " ")
      .replace(/\s+/g, " ")
      .replace(/^[\s|:-]+|[\s|:-]+$/g, "");
    const balanceCents = amounts.length > 1 ? parseBrazilianMoney(amounts[amounts.length - 1][0]) : null;
    const parsed = row(postedAt, description, amountCents, { sourceLine: lineText }, null, null, balanceCents);
    if (parsed) rows.push(parsed);
  }
  if (!rows.length) throw new Error("Não consegui identificar movimentações no PDF. Prefira OFX, CSV ou Excel quando disponíveis.");
  return {
    rows,
    accountIdentity: extractHeaderIdentity(lines),
    warnings: ["Leitura de PDF é heurística: confira data, descrição e valor de cada linha antes de confirmar a importação."],
  };
}

function buildResult(format: BankStatementFormat, rows: ParsedBankStatementRow[], warnings: string[] = []): ParsedBankStatement {
  if (rows.length > 10000) throw new Error("O extrato contém mais de 10.000 movimentações. Divida o período em arquivos menores.");
  const dates = rows.map((r) => r.postedAt).sort();
  const balances = rows.filter((r) => r.balanceCents !== null);
  const descending = rows.length>1 && rows[0].postedAt > rows[rows.length-1].postedAt;
  return {
    format,
    accountIdentity: null,
    rows,
    periodStart: dates[0] ?? null,
    periodEnd: dates[dates.length - 1] ?? null,
    // O primeiro saldo da linha não é necessariamente o saldo de abertura.
    // Só persistimos o saldo final observado; saldo inicial fica para conferência manual.
    openingBalanceCents: null,
    closingBalanceCents: (descending ? balances[0] : balances[balances.length - 1])?.balanceCents ?? null,
    warnings,
  };
}

export async function parseBankStatementFile(file: File, preparedPdfLines?: string[]): Promise<ParsedBankStatement> {
  if (file.size > 15 * 1024 * 1024) throw new Error("O arquivo excede o limite de 15 MB.");
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "ofx" || extension === "qfx") {
    const text=await file.text();
    const identity=extractOfxIdentity(text);
    const result=buildResult("ofx",parseOfx(text));
    result.accountIdentity=identity;
    return result;
  }
  if (extension === "csv" || extension === "txt") {
    const text=await file.text();
    const result=buildResult("csv",parseCsv(text));
    result.accountIdentity=extractHeaderIdentity(text.split(/\r?\n/).slice(0,12));
    return result;
  }
  if (extension === "xls" || extension === "xlsx") {
    const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
    const firstSheet = workbook.SheetNames[0];
    if (!firstSheet) throw new Error("A planilha não contém abas.");
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[firstSheet], {
      header: 1,
      raw: true,
      defval: "",
    });
    const result=buildResult("xlsx",parseMatrix(matrix));
    result.accountIdentity=extractHeaderIdentity(matrix.slice(0,12).map(r=>r.map(String).join(" | ")));
    return result;
  }
  if (extension === "pdf") {
    const parsed = await parsePdf(file,preparedPdfLines);
    const result = buildResult("pdf", parsed.rows, parsed.warnings);
    result.accountIdentity=parsed.accountIdentity;
    if (parsed.opening !== undefined) result.openingBalanceCents = parsed.opening;
    if (parsed.closing !== undefined) result.closingBalanceCents = parsed.closing;
    return result;
  }
  throw new Error("Formato não suportado. Envie OFX, QFX, CSV, TXT, XLS, XLSX ou PDF.");
}

export async function sha256File(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

