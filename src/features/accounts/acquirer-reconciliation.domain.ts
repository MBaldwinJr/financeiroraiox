import {
  amounts,
  clean,
  iso,
  nonOperatingMovement,
  type BankLayout,
} from "./statement-pdf-layouts.ts";

export type ReportKind =
  "pagbank" | "vloz-sales" | "vloz-balance" | "cielo" | "vero" | "banricompras";
export type Sale = {
  id: string;
  date: string;
  merchant: string;
  gross: number;
  fees: number;
  net: number;
  split: number;
  bank: number;
  cashback: number;
  category: string;
  status: string;
  source: string;
};
export type Event = {
  id: string;
  date: string;
  time: string;
  bucket: string;
  type: string;
  amount: number;
  source: string;
  ownRemittance?: boolean;
};
export type Credit = {
  date: string;
  kind: "plan" | "cashback" | "use";
  amount: number;
  complement?: number | null;
  opening: number;
  closing: number;
  order: string;
  invoice: string;
  source: string;
  repeated: boolean;
};
export type Report = {
  kind: ReportKind;
  scope: string;
  period: string;
  rows: Sale[];
  events: Event[];
  credits: Credit[];
  warnings: string[];
  declaredCount: number | null;
  declaredNet: number | null;
};
const uuid =
  /\b[0-9a-f]{32}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i;
export const transactionKey = (x: string) => x.replace(/-/g, "").toUpperCase();
const dateRE = /\d{2}\/\d{2}\/\d{4}/;
const grossKinds = /VENDA|PIX/;
export function parseAcquirerReport(input: readonly string[]): Report {
  const lines = input.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const header = clean(lines.slice(0, 30).join("\n"));
  const kind: ReportKind = /RELATORIO MINHAS VENDAS/.test(header)
    ? "vloz-sales"
    : /RELATORIO SALDO/.test(header)
      ? "vloz-balance"
      : /EXTRATO FINANCEIRO/.test(header) && /PAGSEGURO|PAGBANK/.test(header)
        ? "pagbank"
        : /RECEBIVEIS DETALHADO/.test(header)
          ? "cielo"
          : /EXTRATO BANRICOMPRAS/.test(header)
            ? "banricompras"
            : /EXTRATO MENSAL/.test(header) && /BANDEIRA/.test(header)
              ? "vero"
              : (() => {
                  throw new Error("Relatório não reconhecido.");
                })();
  const cnpj =
    header
      .match(/(?:CPF\/CNPJ|CNPJS?):\s*([\d./-]+)/)?.[1]
      ?.replace(/\D/g, "") ?? "";
  const account = header.match(/CONTA CORRENTE\s+([\d-]+)/)?.[1] ?? "";
  const merchant = header.match(/ESTABELECIMENTO:\s*(\d+)/)?.[1] ?? "";
  const dates = (
    header.match(/(?:PERIODO|DATA DE PAGAMENTO):[^\n]*/)?.[0] ?? ""
  ).match(/\d{2}\/\d{2}\/\d{4}/g);
  let period =
    dates?.map(iso).join("/") ?? header.match(/PERIODO:\s*([^\n]+)/)?.[1] ?? "";
  const month = period.match(/^([A-Z]+)\/(\d{4})$/);
  if (month) {
    const n =
      [
        "JANEIRO",
        "FEVEREIRO",
        "MARCO",
        "ABRIL",
        "MAIO",
        "JUNHO",
        "JULHO",
        "AGOSTO",
        "SETEMBRO",
        "OUTUBRO",
        "NOVEMBRO",
        "DEZEMBRO",
      ].indexOf(month[1]) + 1;
    if (n) {
      const prefix = month[2] + "-" + String(n).padStart(2, "0") + "-";
      period =
        prefix +
        "01/" +
        prefix +
        String(new Date(Date.UTC(Number(month[2]), n, 0)).getUTCDate());
    }
  }
  if (!cnpj || !/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(period))
    throw new Error(
      "CNPJ ou período não identificado; não importe este arquivo.",
    );
  const result: Report = {
    kind,
    scope: [cnpj, account || (/RAIZ DE CPF/.test(header) ? "ROOT" : merchant)]
      .filter(Boolean)
      .join(":"),
    period,
    rows: [],
    events: [],
    credits: [],
    warnings: [],
    declaredCount: null,
    declaredNet: null,
  };
  let day = "",
    missed = 0;
  const owner = clean(lines[1] ?? "")
    .replace(/\s+\d.*$/, "")
    .trim();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      norm = clean(line),
      mon = amounts(line);
    const d = line.match(dateRE);
    if (kind === "pagbank") {
      const m = line.match(
        /^(\d{2}\/\d{2}\/\d{4})\s+(\d{2}:\d{2}:\d{2})\s+([0-9a-f-]{36})\s+(.+?)\s+(A receber|Disponível|Disponivel|Bloqueado)\s+(.+)$/i,
      );
      if (m && mon.length) {
        result.events.push({
          date: iso(m[1]),
          time: m[2],
          id: transactionKey(m[3]),
          type: clean(m[4]),
          bucket: clean(m[5]),
          amount: mon.at(-1)!.value,
          source: line,
          ownRemittance:
            owner.length >= 10 &&
            clean(m[4]).startsWith(owner) &&
            clean(m[5]) === "DISPONIVEL" &&
            mon.at(-1)!.value < 0,
        });
      } else if (/^\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}:\d{2}/.test(line))
        missed++;
    } else if (kind === "vloz-sales") {
      if (d && line.startsWith(d[0])) day = iso(d[0]);
      const id = line.match(uuid)?.[0];
      if (id && mon.length === 6 && day) {
        const [gross, fees, net, bank, split, cashback] = mon.map(
          (x) => x.value,
        );
        const category = line.slice(0, mon[0].index).replace(dateRE, "").trim();
        result.rows.push({
          id: transactionKey(id),
          date: day,
          merchant: cnpj,
          gross,
          fees,
          net,
          split,
          bank,
          cashback,
          category,
          status: "reportado",
          source: line,
        });
      } else if (id) missed++;
    } else if (kind === "vloz-balance") {
      if (!/^\d{14}\s+\d{2}\/\d{2}\/\d{4}/.test(line) || !d || mon.length < 3)
        continue;
      const opening = mon[0].value,
        closing = mon.at(-1)!.value;
      const kind = /\bSAIDA\b/.test(norm)
        ? "use"
        : /\bCASHBACK\b/.test(norm)
          ? "cashback"
          : "plan";
      const amount = kind === "use" ? mon.at(-2)!.value : mon[1].value;
      const [order = "", invoice = ""] =
        line.match(/\b\d{10}\b|\b\d{9}-\d\b/g) ?? [];
      // Several invoices may reference the same balance transition. Preserve every source row, count the transition once.
      const repeated =
        kind === "use" &&
        amount !== 0 &&
        result.credits.some(
          (x) =>
            x.kind === "use" &&
            x.date === iso(d[0]) &&
            x.order === order &&
            x.opening === opening &&
            x.closing === closing &&
            x.amount === amount,
        );
      result.credits.push({
        date: iso(d[0]),
        kind,
        amount,
        complement: kind === "use" && mon.length === 5 ? mon[2].value : null,
        opening,
        closing,
        order,
        invoice,
        source: line,
        repeated,
      });
      if ((kind === "use" ? opening - amount : opening + amount) !== closing)
        result.warnings.push("Movimentação Vloz não fecha: " + iso(d[0]));
    } else if (kind === "cielo") {
      if (
        /^\d+\s+R\$/.test(line) &&
        mon.length === 3 &&
        result.declaredCount === null
      ) {
        result.declaredCount = Number(line.match(/^\d+/)?.[0]);
        result.declaredNet = mon[2].value;
      }
      const match = line.match(
        /^(\d{2}\/\d{2}\/\d{4})\s+(\d{2}\/\d{2}\/\d{4})\s+(\d{10})\s+(.+)/,
      );
      if (!match) continue;
      if (mon.length !== 3) {
        missed++;
        continue;
      }
      const [gross, fee, net] = mon.map((x) => x.value);
      const category = line
        .slice(match[0].indexOf(match[4]), mon[0].index)
        .trim();
      const status = line.slice(mon[2].index + mon[2].text.length).trim();
      result.rows.push({
        id: "",
        date: iso(match[1]),
        merchant: match[3],
        gross,
        fees: -fee,
        net,
        split: 0,
        bank: net,
        cashback: 0,
        category,
        status,
        source: line,
      });
    } else {
      if (/^TOTAL\b/.test(norm) && mon.length >= 4) {
        result.declaredNet = mon[3].value;
        continue;
      }
      if (!d || !line.startsWith(d[0])) continue;
      if (mon.length < 4) {
        missed++;
        continue;
      }
      const [gross, mdr, communication, net, cancelled = 0] = mon.map(
        (x) => x.value,
      );
      const category = line.slice(d[0].length, mon[0].index).trim();
      result.rows.push({
        id: "",
        date: iso(d[0]),
        merchant: cnpj,
        gross,
        fees: mdr + communication,
        net,
        split: 0,
        bank: net,
        cashback: 0,
        category,
        status: cancelled ? "ajuste/cancelamento " + cancelled : "previsto",
        source: line,
      });
    }
  }
  if (missed)
    result.warnings.push(
      missed + " linhas reconhecidas mas incompletas; confira o arquivo.",
    );
  if (
    result.declaredCount !== null &&
    result.declaredCount !== result.rows.length
  )
    result.warnings.push(
      "Quantidade não confere com totalizador: " +
        result.declaredCount +
        " / " +
        result.rows.length,
    );
  if (
    result.declaredNet !== null &&
    result.declaredNet !== result.rows.reduce((s, r) => s + r.net, 0)
  )
    result.warnings.push("Valor líquido não confere com totalizador.");
  if (!result.rows.length && !result.events.length && !result.credits.length)
    throw new Error(
      "Layout identificado, mas não foram encontrados registros.",
    );
  return result;
}
export function auditPagbank(report: Report) {
  const grouped = new Map<string, Event[]>();
  for (const e of report.events) {
    const group = grouped.get(e.id) ?? [];
    group.push(e);
    grouped.set(e.id, group);
  }
  return [...grouped].map(([id, events]) => {
    const sum = (p: (e: Event) => boolean) =>
      events.filter(p).reduce((a, e) => a + e.amount, 0);
    const gross = sum(
      (e) =>
        e.bucket === "A RECEBER" && grossKinds.test(e.type) && e.amount > 0,
    );
    const fees = -sum((e) =>
      /TAXA DE INTERMEDIACAO|TAXA DE PARCELAMENTO|TAXA DE SERVICO DE|TAXA DE ANTECIPACAO/.test(
        e.type,
      ),
    );
    const released = sum(
      (e) =>
        e.bucket === "DISPONIVEL" &&
        /^PAGAMENTO LIBERADO/.test(e.type) &&
        e.amount > 0,
    );
    const split = -sum(
      (e) => e.bucket === "DISPONIVEL" && /^SPLIT DE 40/.test(e.type),
    );
    const remitted = -sum(
      (e) =>
        e.bucket === "DISPONIVEL" && /LIBERACAO DE SALDO EM CONTA/.test(e.type),
    );
    const ownRemitted = -sum((e) => e.ownRemittance === true);
    const reversed = events.some((e) =>
      /CANCELAMENTO|ESTORNO|CHARGEBACK|RECUPERACAO/.test(e.type),
    );
    const expectedSplit = Math.round(released * 0.4);
    const mismatch = split !== 0 && Math.abs(split - expectedSplit) > 1;
    return {
      id,
      gross,
      fees,
      released,
      split,
      remitted,
      ownRemitted,
      reversed,
      expectedSplit,
      mismatch,
      date:
        events.find(
          (e) =>
            e.bucket === "DISPONIVEL" && /^PAGAMENTO LIBERADO/.test(e.type),
        )?.date ?? events[0].date,
      events,
    };
  });
}

export function auditVloz(report: Report) {
  // The Vloz statement is normally reverse chronological. Preserve the source
  // ordering within each day (timestamps are absent); exclude only explicitly
  // repeated balance transitions, never silently repair a gap.
  const sourceRows = report.credits.filter((r) => !r.repeated);
  const ascending =
    sourceRows.length > 1 && sourceRows[0].date < sourceRows.at(-1)!.date;
  const rows = ascending ? [...sourceRows].reverse() : sourceRows;
  const opening = rows.at(-1)?.opening ?? 0,
    closing = rows[0]?.closing ?? 0;
  const gaps: {
    previousDate: string;
    nextDate: string;
    previousClosing: number;
    nextOpening: number;
    difference: number;
  }[] = [];
  const inconsistentRows: {
    date: string;
    opening: number;
    closing: number;
    amount: number;
    kind: Credit["kind"];
    difference: number;
  }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const next = rows[i];
    const previous = rows[i + 1];
    if (previous && next.opening !== previous.closing) {
      gaps.push({
        previousDate: previous.date,
        nextDate: next.date,
        previousClosing: previous.closing,
        nextOpening: next.opening,
        difference: next.opening - previous.closing,
      });
    }
    const expectedClosing =
      next.opening + (next.kind === "use" ? -next.amount : next.amount);
    if (next.closing !== expectedClosing)
      inconsistentRows.push({
        date: next.date,
        opening: next.opening,
        closing: next.closing,
        amount: next.amount,
        kind: next.kind,
        difference: next.closing - expectedClosing,
      });
  }
  const gapDifference = gaps.reduce((s, row) => s + row.difference, 0);
  const rowDifference = inconsistentRows.reduce(
    (s, row) => s + row.difference,
    0,
  );
  const total = (kind: Credit["kind"]) =>
    rows
      .filter((x) => x.kind === kind && !x.repeated)
      .reduce((a, x) => a + x.amount, 0);
  const plan = total("plan"),
    cashback = total("cashback"),
    used = total("use"),
    calculated = opening + plan + cashback - used;
  return {
    opening,
    closing,
    plan,
    cashback,
    used,
    calculated,
    difference: closing - calculated,
    repeated: report.credits.filter((x) => x.repeated).length,
    gaps,
    inconsistentRows,
    gapDifference,
    rowDifference,
    unexplainedDifference: closing - calculated - gapDifference - rowDifference,
  };
}

/** Compare sources, never create financial transactions. Scope and date must agree. */
export function reconcileAcquirers(reports: readonly Report[]) {
  const warnings: string[] = [];
  // Cielo root coverage supersedes individual reports only when the actual rows overlap for the same period and CNPJ.
  const selected = reports.filter((r, i) => {
    if (r.kind !== "cielo" || r.scope.endsWith(":ROOT")) return true;
    const parent = reports.find(
      (p, j) =>
        i !== j &&
        p.kind === "cielo" &&
        p.scope.endsWith(":ROOT") &&
        p.scope.split(":")[0] === r.scope.split(":")[0] &&
        p.period === r.period &&
        r.rows.every((x) =>
          p.rows.some(
            (y) => y.merchant === x.merchant && y.source === x.source,
          ),
        ),
    );
    if (parent) {
      warnings.push("Cielo individual já contido no consolidado; não somado.");
      return false;
    }
    // Even if layout text differs, do not sum overlapping establishments without reviewing.
    const overlap = reports.some(
      (p) =>
        p.kind === "cielo" &&
        p !== r &&
        p.scope.endsWith(":ROOT") &&
        p.scope.split(":")[0] === r.scope.split(":")[0] &&
        p.period === r.period &&
        r.rows.some((x) => p.rows.some((y) => y.merchant === x.merchant)),
    );
    if (overlap) {
      warnings.push(
        "Cielo individual com estabelecimento sobreposto: excluído da soma até revisão.",
      );
      return false;
    }
    return true;
  });
  const seen = new Set<string>();
  const sales = selected
    .filter((r) => ["cielo", "vero", "banricompras"].includes(r.kind))
    .flatMap((r) => {
      const key = r.kind + "|" + r.scope + "|" + r.period;
      if (seen.has(key)) {
        warnings.push(
          "Relatórios do mesmo escopo/período: revise duplicidade; somente o primeiro totalizado.",
        );
        return [];
      }
      seen.add(key);
      return r.rows.map((s) => ({ ...s, provider: r.kind }));
    });
  const pg = selected
    .filter((r) => r.kind === "pagbank")
    .flatMap((r) => {
      const key = r.kind + "|" + r.scope + "|" + r.period;
      if (seen.has(key)) {
        warnings.push("PagBank: relatório de mesmo escopo/período não somado.");
        return [];
      }
      seen.add(key);
      return auditPagbank(r).map((t) => ({
        ...t,
        scope: r.scope,
        period: r.period,
        hasSplit: r.events.some((e) => /^SPLIT DE 40/.test(e.type)),
      }));
    });
  const uniqueVlozSales = new Map<
    string,
    Sale & { scope: string; period: string }
  >();
  for (const r of selected.filter((r) => r.kind === "vloz-sales"))
    for (const s of r.rows) {
      const key = r.scope + "|" + s.id;
      if (uniqueVlozSales.has(key)) {
        warnings.push(
          "Venda Vloz repetida entre arquivos; mantida a primeira ocorrência.",
        );
        continue;
      }
      uniqueVlozSales.set(key, { ...s, scope: r.scope, period: r.period });
    }
  const vlozSales = [...uniqueVlozSales.values()];
  const matches = vlozSales.map((s) => {
    const candidates = pg.filter(
      (t) =>
        t.id === s.id &&
        t.scope.split(":")[0] === s.scope.split(":")[0] &&
        t.period === s.period &&
        t.hasSplit,
    );
    const hit = candidates.length === 1 ? candidates[0] : null;
    return {
      id: s.id,
      date: s.date,
      gross: s.gross,
      expected: s.split,
      actual: hit?.split ?? null,
      status: !hit
        ? "pendente"
        : hit.reversed
          ? "estorno a revisar"
          : hit.gross !== s.gross ||
              hit.fees !== s.fees ||
              hit.released !== s.net ||
              hit.split !== s.split ||
              s.bank + s.split !== s.net
            ? "divergente"
            : "conciliado",
    };
  });
  const balanceReports = selected
    .filter((r) => r.kind === "vloz-balance")
    .filter((r) => {
      const key = r.kind + "|" + r.scope + "|" + r.period;
      if (seen.has(key)) {
        warnings.push(
          "Saldo Vloz: relatório de mesmo escopo/período não somado.",
        );
        return false;
      }
      seen.add(key);
      return true;
    })
    .map((r) => {
      const totals = auditVloz(r);
      const applicable = pg.filter(
        (t) =>
          t.scope.split(":")[0] === r.scope.split(":")[0] &&
          t.period === r.period &&
          t.hasSplit,
      );
      const recorded = applicable.reduce((a, t) => a + t.split, 0);
      return {
        ...totals,
        scope: r.scope,
        period: r.period,
        pagbankSplit: applicable.length ? recorded : null,
        splitDifference: applicable.length ? totals.plan - recorded : null,
      };
    });
  return { sales, pg, matches, balanceReports, warnings };
}
export type SettlementStatus = "sugestão exata" | "revisão individual" | "ambíguo" | "pendente" | "sem crédito disponível" | "ajuste líquido" | "vínculo bancário existente" | "saldo liberado — destino a comprovar";
type SettlementUnit = {
  key: string;
  provider: string;
  channel: "card" | "pix" | "remittance" | "own-remittance" | "wallet-release";
  date: string;
  expected: number;
  sourceCount: number;
  cnpj?: string;
};
type BankEvidenceRow = BankLayout["rows"][number] & { key: string; bank: string };
export function reconcileBankDeposits(reports: readonly Report[], banks: readonly BankLayout[]) {
  const audit = reconcileAcquirers(reports);
  const units = new Map<string, SettlementUnit>();
  const add = (unit: Omit<SettlementUnit, "sourceCount">) => {
    const previous = units.get(unit.key);
    units.set(unit.key, { ...unit, expected: unit.expected + (previous?.expected ?? 0), sourceCount: (previous?.sourceCount ?? 0) + 1 });
  };
  let pixIndex = 0;
  for (const r of audit.sales) {
    // Cielo's PIX transactions frequently reach the bank individually as customer PIX.
    // A credit of assigned receivables (gravame) is not assumed to be spendable cash.
    if (!/^(PAGO|PREVISTO|AJUSTE\/CANCELAMENTO)/i.test(r.status)) continue;
    const category = clean(r.category);
    if (r.provider === "cielo" && /^VENDA PIX/.test(category)) {
      if (r.net > 0) add({ key: "cielo|pix|" + r.date + "|" + r.merchant + "|" + pixIndex++, provider: "Cielo PIX", channel: "pix", date: r.date, expected: r.net });
      continue;
    }
    if (r.provider === "cielo" && /CREDITO DE RECEBIVEIS.*GRAVAME/.test(category)) continue;
    if (r.provider === "vero" && /BANRIC\s*ARD/.test(category)) {
      add({ key: "vero|banricard|" + r.date, provider: "Banricard (Vero)", channel: "card", date: r.date, expected: r.net });
      continue;
    }
    add({ key: r.provider + "|card|" + r.date, provider: r.provider, channel: "card", date: r.date, expected: r.net });
  }
  for (const r of audit.pg) {
    const released = new Map<string, number>();
    for (const e of r.events) {
      if (e.bucket === "DISPONIVEL" && e.amount > 0 && /PAGAMENTO LIBERADO/.test(e.type)) {
        const key = e.date + "|" + e.time + "|" + e.amount;
        released.set(key, (released.get(key) ?? 0) + 1);
      }
    }
    for (const e of r.events) {
      if (e.amount >= 0 || e.bucket !== "DISPONIVEL") continue;
      if (e.ownRemittance === true) {
        add({ key: "pagbank|own|" + r.scope + "|" + e.date + "|" + r.id, provider: r.hasSplit ? "PagBank Votoran (repasse)" : "PagBank (repasse próprio)", channel: "own-remittance", date: e.date, expected: -e.amount, cnpj: r.scope.split(":")[0] });
      } else if (/LIBERACAO DE SALDO EM CONTA/.test(e.type)) {
        const pair = e.date + "|" + e.time + "|" + (-e.amount);
        if ((released.get(pair) ?? 0) > 0) {
          released.set(pair, released.get(pair)! - 1);
          add({ key: "pagbank|wallet|" + r.scope + "|" + e.date, provider: r.hasSplit ? "PagBank Votoran — saldo liberado" : "PagBank — saldo liberado", channel: "wallet-release", date: e.date, expected: -e.amount });
          continue;
        }
        add({ key: "pagbank|remittance|" + r.scope + "|" + e.date, provider: r.hasSplit ? "PagBank Votoran" : "pagbank", channel: "remittance", date: e.date, expected: -e.amount, cnpj: r.scope.split(":")[0] });
      }
    }
  }
  const movements: BankEvidenceRow[] = banks.flatMap((b, i) => b.rows.map((r, j) => ({ ...r, key: i + ":" + j, bank: b.bank }))).filter(r => r.amount > 0);
  const pattern = (provider: string) => provider === "Banricard (Vero)" ? /BANRIC\s*ARD/ : provider === "banricompras" ? /BANRICOMPRAS/ : provider === "vero" ? /\bVERO\b|BANRISUL CARTOES/ : /^cielo/i.test(provider) ? /\bCIELO\b/ : /PAGBANK|PAGSEGURO|PAG SEGURO/;
  const labeledProvider = /\bCIELO\b|PAGBANK|PAGSEGURO|PAG SEGURO|\bVERO\b|BANRICOMPRAS|BANRICARD|BANRISUL CARTOES/;
  const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86400000;
  const values = [...units.values()].sort((a,b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  const strong = new Map<string, BankEvidenceRow[]>();
  const strongClaims = new Map<string, number>();
  const ownReservations = new Set<string>();
  // Owner-document remittances outrank provider-label suggestions. Reserve every
  // competing movement for that stronger class, even when the class is ambiguous.
  for (const unit of [...values.filter(u=>u.channel==="own-remittance"),...values.filter(u=>u.channel!=="own-remittance")]) {
    if (unit.expected <= 0 || unit.channel === "wallet-release") continue;
    const options = movements.filter(m => {
      if (m.amount !== unit.expected) return false;
      const lag = days(unit.date,m.date);
      if (unit.channel === "own-remittance") return lag === 0 && unit.cnpj?.length === 14 && m.description.replace(/\D/g,"").includes(unit.cnpj);
      if (ownReservations.has(m.key)) return false;
      if (lag < 0 || lag > (unit.channel === "pix" ? 0 : 3) || !pattern(unit.provider).test(clean(m.description))) return false;
      return !nonOperatingMovement(m.description);
    });
    strong.set(unit.key, options);
    if (unit.channel==="own-remittance") options.forEach(m=>ownReservations.add(m.key));
    options.forEach(m => strongClaims.set(m.key,(strongClaims.get(m.key)??0)+1));
  }
  const weak = new Map<string, BankEvidenceRow[]>();
  const weakClaims = new Map<string, number>();
  for (const unit of values) {
    if (unit.expected <= 0 || unit.channel === "wallet-release" || strong.get(unit.key)?.length) continue;
    const options = movements.filter(m => {
      if (m.amount !== unit.expected || m.date !== unit.date || strongClaims.has(m.key) || labeledProvider.test(clean(m.description))) return false;
      if (unit.channel === "pix") return /PIX RECEBIDO|RECEBIMENTO PIX|PIX REC[. ]|CREDITO PIX/.test(clean(m.description)) && !nonOperatingMovement(m.description);
      // A credit with the same owner's document but no acquirer identity can be
      // a different interbank transfer. Show it only for individual review.
      if (unit.channel === "remittance") return unit.cnpj?.length === 14 && m.description.replace(/\D/g,"").includes(unit.cnpj);
      return false;
    });
    weak.set(unit.key,options);
    options.forEach(m=>weakClaims.set(m.key,(weakClaims.get(m.key)??0)+1));
  }
  return values.map(unit => {
    const s = strong.get(unit.key)??[], w = weak.get(unit.key)??[];
    const exact = s.length===1 && strongClaims.get(s[0].key)===1;
    const review = !s.length && w.length===1 && weakClaims.get(w[0].key)===1;
    const hit = exact?s[0]:review?w[0]:null;
    let status: SettlementStatus = unit.channel==="wallet-release"?"saldo liberado — destino a comprovar":unit.expected===0?"sem crédito disponível":unit.expected<0?"ajuste líquido":exact?"sugestão exata":review?"revisão individual":s.length||w.length?"ambíguo":"pendente";
    if (hit?.reconciliationStatus && hit.reconciliationStatus !== "unmatched") status = "vínculo bancário existente";
    return {
      ...unit,
      bank: hit?.bank??null,
      bankDate: hit?.date??null,
      bankAmount: hit?.amount??null,
      bankDescription: hit?.description??null,
      bankEntryId: hit?.source??null,
      candidateCount: s.length || w.length,
      status,
      evidence: unit.channel === "wallet-release" ? "Contrapartida de liberação no próprio relatório; necessário extrato da conta PagBank para confirmar destino." : exact ? (unit.channel === "own-remittance" ? "Documento do titular, data e valor" : "Adquirente, valor e data (até 3 dias corridos)") : review ? "Somente data e valor; confira o comprovante" : null,
    };
  });
}

/** Fee base excludes movements unrelated to sales; do not classify gravame as a fee. */
export function summarizeAcquirerFees(audit: ReturnType<typeof reconcileAcquirers>) {
  const sums = new Map<string,{gross:number; fees:number; adjustments:number; adjustmentFees:number; net:number; feeBreakdown:Record<string,number>}>();
  const add=(key:string,gross:number,fees:number,net:number,adjustments:number,adjustmentFees:number,breakdown:Record<string,number>={})=>{
    const s=sums.get(key)??{gross:0,fees:0,adjustments:0,adjustmentFees:0,net:0,feeBreakdown:{}};
    s.gross+=gross;s.fees+=fees;s.net+=net;s.adjustments+=adjustments;s.adjustmentFees+=adjustmentFees;
    for(const [k,v] of Object.entries(breakdown))s.feeBreakdown[k]=(s.feeBreakdown[k]??0)+v;
    sums.set(key,s);
  };
  for(const r of audit.sales){
    const category=clean(r.category);
    const sale=r.gross>0 && !/CANCELAMENTO|AJUSTE|GRAVAME|ALUGUEL|ESTORNO/.test(category)
      && (r.provider==="banricompras"||r.provider==="vero"||/^VENDA/.test(category));
    const provider=r.provider==="cielo"&&/^VENDA PIX/.test(category)?"Cielo PIX":r.provider;
    add(provider,sale?r.gross:0,sale?r.fees:0,r.net,sale?0:r.net,sale?0:r.fees);
  }
  for(const r of audit.pg){
    const provider=r.hasSplit?"PagBank Votoran":"PagBank";
    const breakdown:Record<string,number>={};
    for(const e of r.events){
      const label=/TAXA DE INTERMEDIACAO/.test(e.type)?"Intermediação":/TAXA DE PARCELAMENTO/.test(e.type)?"Parcelamento":/TAXA DE ANTECIPACAO/.test(e.type)?"Antecipação":/TAXA DE SERVICO DE/.test(e.type)?"Serviço":null;
      if(label)breakdown[label]=(breakdown[label]??0)-e.amount;
    }
    const sale=r.gross>0&&!r.reversed;
    add(provider,sale?r.gross:0,sale?r.fees:0,r.released,sale?0:r.released,sale?0:r.fees,sale?breakdown:{});
  }
  return [...sums.entries()];
}

export function cieloSettlementBreakdown(audit: ReturnType<typeof reconcileAcquirers>) {
  let sales=0,pix=0,gravameDebit=0,gravameCredit=0,cardAdjustments=0;
  for(const r of audit.sales.filter(r=>r.provider==="cielo")){
    const c=clean(r.category);
    if(/^VENDA PIX/.test(c))pix+=r.net;
    else if(/DEBITO DE RECEBIVEIS.*GRAVAME/.test(c))gravameDebit+=r.net;
    else if(/CREDITO DE RECEBIVEIS.*GRAVAME/.test(c))gravameCredit+=r.net;
    else if(/^VENDA/.test(c))sales+=r.net;
    else cardAdjustments+=r.net;
  }
  return {sales,pix,gravameDebit,gravameCredit,cardAdjustments,expectedCard:sales+gravameDebit+cardAdjustments};
}

export type SupplierTitle = {
  id: string;
  date: string;
  description: string;
  notes: string | null;
  supplier: string | null;
  amount: number;
  status: string;
};
export function suggestSupplierTitles(
  credits: readonly Credit[],
  titles: readonly SupplierTitle[],
) {
  return credits
    .filter((c) => c.kind === "use")
    .map((c) => {
      const candidates = (c.repeated||c.amount<=0?[]:titles).filter((t) => {
        if (
          !/VOTORANTIM|VOTORAN/.test(
            clean((t.supplier ?? "") + " " + t.description),
          )
        )
          return false;
        const refs =
          (t.description + " " + (t.notes ?? "")).match(
            /\b\d{9,10}(?:-\d)?\b/g,
          ) ?? [];
        // Only complete document identifiers, not truncated/suffix-only numbers.
        const identifiers=[c.invoice,c.order].filter(Boolean).map(ref=>ref.replace(/\D/g,""));
        return t.amount>=c.amount && refs.some(ref=>identifiers.includes(ref.replace(/\D/g,"")));
      });
      return {
        ...c,
        candidates: candidates.length === 1 ? candidates : [],
        review: c.repeated
          ? "Transição repetida"
          : c.amount === 0
            ? "Sem abatimento"
            : candidates.length === 1
              ? "Título sugerido — conferir"
              : candidates.length > 1
                ? "Mais de um título — conferir"
                : "Título a conferir",
      };
    });
}

/** Exact CNPJ/date/value in PagBank own-account evidence: do not post as a new sale. */
export function ownRemittanceMatcher(reports: readonly Report[]) {
  const keys = new Map<string, Set<string>>();
  for (const r of reports) {
    if (r.kind !== "pagbank" || !Array.isArray(r.events)) continue;
    const cnpj = r.scope.split(":")[0];
    if (cnpj.length !== 14) continue;
    for (const t of auditPagbank(r)) {
      const byDate=new Map<string,number>();
      for(const e of t.events)if(e.ownRemittance===true&&e.bucket==="DISPONIVEL"&&e.amount<0)byDate.set(e.date,(byDate.get(e.date)??0)-e.amount);
      for(const [date,amount] of byDate){
        const key=date+"|"+amount;
        const identifiers=keys.get(key)??new Set<string>();
        identifiers.add(cnpj);keys.set(key,identifiers);
      }
    }
  }
  return (entry: {
    posted_at: string;
    amount_cents: number;
    description: string;
  }) => {
    if (entry.amount_cents <= 0) return false;
    const digits = entry.description.replace(/\D/g, "");
    return [
      ...(keys.get(entry.posted_at + "|" + entry.amount_cents) ?? []),
    ].some((cnpj) => digits.includes(cnpj));
  };
}
export function ownRemittanceEvidence(
  reports: readonly Report[],
  entry: { posted_at: string; amount_cents: number; description: string },
) {
  return ownRemittanceMatcher(reports)(entry);
}

/** Canonical balance transition, not the invoice row or import filename. */
export function vlozUsageKey(scope:string,c:Credit){
  return [scope.split(":")[0],c.date,c.order,c.opening,c.closing,c.amount].join("|");
}
export function buildVlozUsageUnits(records:readonly {id:string;report:Report}[]){
  const units=new Map<string,{key:string;reportId:string;creditIndex:number;credit:Credit;invoices:string[]}>();
  for(const {id,report} of records){
    if(report.kind!=="vloz-balance")continue;
    report.credits.forEach((c,creditIndex)=>{
      if(c.kind!=="use"||c.amount<=0||c.opening-c.amount!==c.closing||!Number.isSafeInteger(c.amount))return;
      const key=vlozUsageKey(report.scope,c);
      const previous=units.get(key);
      if(previous){
        if(c.invoice&&!previous.invoices.includes(c.invoice))previous.invoices.push(c.invoice);
      }else if(!c.repeated){
        units.set(key,{key,reportId:id,creditIndex,credit:c,invoices:c.invoice?[c.invoice]:[]});
      }
    });
  }
  return [...units.values()].sort((a,b)=>a.credit.date.localeCompare(b.credit.date)||a.key.localeCompare(b.key));
}
export function remainingVlozEvidence(sourceKey:string,titleId:string,sourceCents:number,titleCents:number,allocations:readonly {source_key:string;title_id:string;applied_cents:number}[]){
  const sourceRemaining=sourceCents-allocations.filter(a=>a.source_key===sourceKey).reduce((n,a)=>n+a.applied_cents,0);
  const titleRemaining=titleCents-allocations.filter(a=>a.title_id===titleId).reduce((n,a)=>n+a.applied_cents,0);
  return {sourceRemaining,titleRemaining,maximum:Math.max(0,Math.min(sourceRemaining,titleRemaining))};
}
