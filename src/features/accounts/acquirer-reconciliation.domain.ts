import {
  amounts,
  clean,
  iso,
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
export function reconcileBankDeposits(
  reports: readonly Report[],
  banks: readonly BankLayout[],
) {
  // Exact amount/date and provider are merely suggestions. Never reuse a bank movement.
  const audit = reconcileAcquirers(reports);
  const groups = new Map<string, number>();
  for (const r of audit.sales) {
    if (/^(PAGO|PREVISTO)$/i.test(r.status)) {
      const k = r.provider + "|" + r.date;
      groups.set(k, (groups.get(k) ?? 0) + r.net);
    }
  }
  for (const r of audit.pg) {
    if (r.remitted > 0) {
      const k = "pagbank|" + r.date;
      groups.set(k, (groups.get(k) ?? 0) + r.remitted);
    }
  }
  const movements = banks.flatMap((b, i) =>
    b.rows.map((r, j) => ({ ...r, key: i + ":" + j, bank: b.bank })),
  );
  const used = new Set<string>();
  const transfers = audit.pg
    .filter((r) => r.ownRemitted > 0)
    .map((r) => {
      const cnpj = r.scope.split(":")[0];
      const options = movements.filter(
        (m) =>
          !used.has(m.key) &&
          m.amount === r.ownRemitted &&
          m.date === r.date &&
          m.description.replace(/\D/g, "").includes(cnpj),
      );
      if (options.length === 1) used.add(options[0].key);
      return {
        provider: "PagBank Votoran (repasse)",
        date: r.date,
        expected: r.ownRemitted,
        bank: options.length === 1 ? options[0].bank : null,
        status: options.length === 1 ? "sugestão exata" : "pendente",
      };
    });
  return [
    ...transfers,
    ...[...groups].map(([key, expected]) => {
      const [provider, date] = key.split("|");
      const pattern =
        provider === "banricompras"
          ? /BANRICOMPRAS/
          : provider === "vero"
            ? /VERO|BANRICARD|BANRISUL CARTOES/
            : provider === "cielo"
              ? /CIELO/
              : /PAGBANK|PAGSEGURO|PAG SEGURO/;
      const candidates = movements.filter(
        (m) =>
          !used.has(m.key) &&
          m.date === date &&
          m.amount > 0 &&
          pattern.test(clean(m.description)),
      );
      const exact = candidates.filter((m) => m.amount === expected);
      const grouped =
        expected > 0 &&
        candidates.length > 1 &&
        candidates.reduce((s, m) => s + m.amount, 0) === expected;
      const selected =
        exact.length === 1 && !grouped
          ? exact
          : exact.length === 0 && grouped
            ? candidates
            : [];
      selected.forEach((m) => used.add(m.key));
      return {
        provider,
        date,
        expected,
        bank: selected.length
          ? [...new Set(selected.map((m) => m.bank))].join(", ")
          : null,
        status: selected.length ? "sugestão exata" : "pendente",
      };
    }),
  ];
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
      const candidates = titles.filter((t) => {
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
        return refs.some((ref) => ref === c.invoice || ref === c.order);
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
      if (t.ownRemitted <= 0) continue;
      const key = t.date + "|" + t.ownRemitted;
      const identifiers = keys.get(key) ?? new Set<string>();
      identifiers.add(cnpj);
      keys.set(key, identifiers);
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
