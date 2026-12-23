// Pure text layout adapters. No financial posting takes place here.
export const moneyPattern =
  /(?<!\d)(?:-\s*)?(?:R\$\s*)?-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?:\s*[CD](?![A-Za-z])|-)?/g;
export const clean = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
export const iso = (s: string) => {
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? m[3] + "-" + m[2] + "-" + m[1] : "";
};
export function cents(s: string) {
  const negative = /^\s*-/.test(s) || /[-D]\s*$/.test(s) || /R\$\s*-/.test(s);
  const value = Number(s.replace(/[^\d]/g, ""));
  return negative ? -value : value;
}
export const amounts = (s: string) =>
  [...s.matchAll(moneyPattern)].map((m) => ({
    value: cents(m[0]),
    index: m.index!,
    text: m[0],
  }));
export type LayoutRow = {
  date: string;
  description: string;
  amount: number;
  balance: number | null;
  reference: string | null;
  source: string;
  reconciliationStatus?: string;
  accountId?: string;
  importId?: string;
};
export type BankLayout = {
  bank: string;
  rows: LayoutRow[];
  opening: number | null;
  closing: number | null;
  warnings: string[];
};
export const isAcquirerReport = (text: string) =>
  /EXTRATO FINANCEIRO|RECEBIVEIS DETALHADO|EXTRATO BANRICOMPRAS|EXTRATO MENSAL[\s\S]*BANDEIRA:|RELATORIO (MINHAS VENDAS|SALDO)/.test(
    clean(text),
  );
export function nonOperatingMovement(description: string) {
  return /APLICACAO|RESGATE.*(?:CDB|RDC|INVEST)|BB RENDE FACIL|RDC AUTOMATICO|(?:APLIC|RESG).*INVEST FACIL|MESMA TIT|OUT IF.MSM|OUTRA IF MT|TRANSF.POUP|INTEGRALIZACAO|PLANO INT CAPITAL|OPERACAO DE CRED COM GARANTIA|LIBERACAO DE CREDITO|SPLIT|VLOZ/.test(
    clean(description),
  );
}

export function parseKnownBankPdf(input: readonly string[]): BankLayout | null {
  const lines = input.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = clean(lines.slice(0, 100).join("\n"));
  if (isAcquirerReport(text))
    throw new Error(
      "Relatório de adquirente/Vloz: utilize a auditoria de adquirentes, não o extrato bancário.",
    );
  const bank = /B A N R I S U L|MOVIMENTOS DA CONTA CORRENTE/.test(text)
    ? "Banrisul"
    : /CONSULTAS - EXTRATO DE CONTA CORRENTE|DT\. BALANCETE/.test(text)
      ? "Banco do Brasil"
      : /SICOOB|SISBR/.test(text)
        ? "Sicoob"
        : /ASSOCIADO:.*\nCOOPERATIVA:|SICREDI/.test(text)
          ? "Sicredi"
          : /EXTRATO MENSAL \/ POR PERIODO/.test(text)
            ? "Bradesco"
            : null;
  if (!bank) return null;
  const rows: LayoutRow[] = [];
  const warnings: string[] = [];
  let opening: number | null = null,
    closing: number | null = null,
    date = "",
    active = bank !== "Banrisul" && bank !== "Bradesco";
  let year =
    (text.match(/(?:PERIODO|EXTRATO DE:)[^\n]*?\d{2}\/\d{2}\/(\d{4})/) ??
      text.match(/\d{2}\/\d{2}\/(\d{4})/))?.[1] ?? "";
  const monthNames = [
    "JAN",
    "FEV",
    "MAR",
    "ABR",
    "MAI",
    "JUN",
    "JUL",
    "AGO",
    "SET",
    "OUT",
    "NOV",
    "DEZ",
  ];
  let month = "";
  let last: LayoutRow | null = null,
    pending = "";
  const add = (
    description: string,
    amount: number,
    balance: number | null,
    reference: string | null,
    source: string,
  ) => {
    if (!date || !description.trim() || !amount) return;
    last = {
      date,
      description: description.trim(),
      amount,
      balance,
      reference,
      source,
    };
    rows.push(last);
    if (balance !== null) closing = balance;
  };
  const continueLast = (s: string) => {
    if (last) {
      last.description = (last.description + " — " + s).slice(0, 500);
      last.source += "\n" + s;
    }
  };
  const checkpoints: { at: number; balance: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      norm = clean(line),
      m = amounts(line);
    if (bank === "Banrisul") {
      if (/MOVIMENTOS DA CONTA CORRENTE/.test(norm)) {
        active = true;
        continue;
      }
      if (!active) continue;
      const period = norm.match(/MOVIMENTOS ([A-Z]{3})\/(\d{4})/);
      if (period) {
        year = period[2];
        month = String(monthNames.indexOf(period[1]) + 1).padStart(2, "0");
        continue;
      }
      if (/SALDO ANT EM/.test(norm) && m.length) {
        opening = m.at(-1)!.value;
        continue;
      }
      if (/EXTRATO EMITIDO/.test(norm)) break;
      const day = line.match(/^(\d{2})\s+(?=\D)/);
      if (day && month) {
        date = year + "-" + month + "-" + day[1];
      }
      if (/SALDO NA DATA/.test(norm) && m.length) {
        closing = m.at(-1)!.value;
        checkpoints.push({ at: rows.length, balance: closing });
        continue;
      }
      const movement = (day ? line.slice(day[0].length) : line).match(
        /^(.+?)\s+([A-Z0-9]{6})\s+(.+,\d{2}-?)$/,
      );
      if (movement && m.length)
        add(movement[1], m.at(-1)!.value, null, movement[2], line);
      else if (/^NOME:/.test(norm)) continueLast(line);
    } else if (bank === "Banco do Brasil") {
      const d = line.match(
        /^(\d{2}\/\d{2}\/\d{4})(?:\s+\d{2}\/\d{2}\/\d{4})?\s+\d{4}\s+\d{5}\s+\d{3}\s+(.+)/,
      );
      if (d && m.length) {
        date = iso(d[1]);
        const tail = d[2];
        const a = amounts(tail);
        if (/SALDO ANTERIOR/.test(norm)) {
          opening = a.at(-1)!.value;
          continue;
        }
        if (/S A L D O/.test(norm)) {
          closing = a.at(-1)!.value;
          checkpoints.push({ at: rows.length, balance: closing });
          break;
        }
        if (!a.length) continue;
        const before = tail.slice(0, a[0].index).trim();
        const ref = before.match(/([\d.]+)$/);
        add(
          ref ? before.slice(0, ref.index).trim() : before,
          a[0].value,
          a[1]?.value ?? null,
          ref?.[0] ?? null,
          line,
        );
        if (a[1]) checkpoints.push({ at: rows.length, balance: a[1].value });
      } else if (
        /^TAR\. AGRUPADAS|RENDE FACIL/.test(norm) ||
        (last &&
          !m.length &&
          !/^\d|^DT\.|^LANCAMENTOS|^HISTORICO|^CLIENTE|^CONSULTAS|^AGENCIA|^CONTA CORRENTE|^PERIODO|^OBSERVACOES|^TRANSACAO EFETUADA|^SERVICO|^OUVIDORIA|^PARA DEFICIENTES/.test(
            norm,
          ) &&
          norm.length < 100)
      )
        continueLast(line);
    } else if (bank === "Sicredi") {
      if (/LANCAMENTOS FUTUROS/.test(norm)) break;
      if (/^SALDO ANTERIOR/.test(norm) && m.length) {
        opening = m.at(-1)!.value;
        continue;
      }
      const d = line.match(/^(\d{2}\/\d{2}\/\d{4})\s+/);
      if (!d || m.length !== 2) continue;
      date = iso(d[1]);
      const before = line.slice(d[0].length, m[0].index).trim();
      const ref = before.match(/\S+$/);
      add(
        ref ? before.slice(0, ref.index).trim() : before,
        m[0].value,
        m[1].value,
        ref?.[0] ?? null,
        line,
      );
      checkpoints.push({ at: rows.length, balance: m[1].value });
    } else if (bank === "Sicoob") {
      if (/^RESUMO$/.test(norm)) break;
      const d = line.match(/^(\d{2})\/(\d{2})\s+(.+)/);
      // Compact Colombo layout may put the amount immediately before the date and the C/D on the next line.
      const previous = lines[i - 1] ?? "",
        next = lines[i + 1] ?? "";
      let a = m.at(-1);
      if (d && !a && /^R\$/.test(next) && amounts(next).length === 1)
        a = amounts(next)[0];
      if (
        d &&
        !a &&
        amounts(previous).length === 1 &&
        /^[-\d.R$ ,]+$/.test(previous)
      )
        a = amounts(previous)[0];
      if (!d || !a) {
        const prior = rows.at(-1);
        if (prior && /^DOC\.:/.test(norm)) {
          prior.reference = line.slice(5).trim();
          continueLast(line);
        } else if (
          prior &&
          /^(PIX |REM\.:|FAV\.:|PAGAMENTO |RECEBIMENTO )/.test(norm)
        )
          continueLast(line);
        continue;
      }
      date = year + "-" + d[2] + "-" + d[1];
      let value = a.value;
      if (!/[CD]$/.test(a.text) && /^[CD]$/.test(next))
        value = next === "D" ? -Math.abs(value) : Math.abs(value);
      if (/SALDO BLOQ/.test(norm)) continue;
      if (/SALDO ANTERIOR/.test(norm)) {
        opening = value;
        break;
      }
      if (/SALDO DO DIA/.test(norm)) {
        if (closing === null) closing = value;
        checkpoints.push({ at: rows.length, balance: value });
        continue;
      }
      let desc = d[3]
        .replace(moneyPattern, "")
        .replace(/R\$\s*$/, "")
        .trim();
      add(desc, value, null, null, line);
    } else {
      if (/ULTIMOS LANCAMENTOS|SALDO INVEST FACIL/.test(norm)) break;
      if (/^DATA LANCAMENTO DCTO\./.test(norm)) {
        active = true;
        continue;
      }
      if (!active) continue;
      if (/^TOTAL\b/.test(norm)) {
        if (m.length) closing = m.at(-1)!.value;
        break;
      }
      const d = line.match(/^(\d{2}\/\d{2}\/\d{4})\s+/);
      if (d) date = iso(d[1]);
      if (/SALDO ANTERIOR/.test(norm) && m.length) {
        opening = m.at(-1)!.value;
        continue;
      }
      const body = d ? line.slice(d[0].length) : line;
      const b = amounts(body);
      if (b.length === 2 && /^(?:.*?\s)?\d+\s+/.test(body)) {
        const ref = body.slice(0, b[0].index).trim().match(/\d+$/)?.[0] ?? null;
        if (!ref) continue;
        const inline = body
          .slice(0, b[0].index)
          .trim()
          .replace(/\d+$/, "")
          .trim();
        const desc = inline || pending || "Movimentação Bradesco";
        const value = b[0].value,
          balance = b[1].value;
        add(desc, value, balance, ref, line);
        checkpoints.push({ at: rows.length, balance });
        pending = "";
      } else if (/^(REM:|DES:|CONTR |DOC |FAV:)/.test(norm)) continueLast(line);
      else if (
        !m.length &&
        !d &&
        !/^FOLHA|^EXTRATO|^NOME DO|^DATA DA|^PEIXOTO|^COLOMBO|^AGENCIA|^OS DADOS|^CNPJ/.test(
          norm,
        )
      )
        pending = line;
    }
  }
  if (bank === "Sicoob") {
    // Reports may be reverse-day ordered with the closing checkpoint after the day's movements.
    rows.reverse();
  } else if (opening !== null) {
    let position = 0,
      balance = opening,
      mismatches = 0;
    for (const checkpoint of checkpoints) {
      for (; position < checkpoint.at; position++)
        balance += rows[position].amount;
      if (balance !== checkpoint.balance) mismatches++;
      balance = checkpoint.balance;
    }
    if (mismatches)
      warnings.push(
        mismatches +
          " pontos de saldo divergem: revise os lançamentos originais.",
      );
  }
  if (!rows.length)
    throw new Error("Layout " + bank + " reconhecido, sem movimentos válidos.");
  if (opening !== null && closing !== null) {
    const diff = closing - opening - rows.reduce((a, r) => a + r.amount, 0);
    if (diff)
      warnings.push(
        "Diferença de saldo: " +
          (diff / 100).toFixed(2) +
          " BRL; não ajuste automaticamente.",
      );
  } else
    warnings.push(
      "Saldo inicial ou final não identificado: conferência manual obrigatória.",
    );
  return { bank, rows, opening, closing, warnings };
}
