"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const history = import("../src/features/accounts/statement-history.ts");
const source = (p) => fs.readFileSync(path.join(__dirname, "..", "src/features/accounts", p), "utf8");

test("consulta mensal calcula limites corretos incluindo fevereiro bissexto e dezembro", async () => {
  const { statementMonthBounds, statementPeriodLabel } = await history;
  assert.deepEqual(statementMonthBounds("2024-02"), { start: "2024-02-01", end: "2024-02-29" });
  assert.deepEqual(statementMonthBounds("2026-02"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(statementMonthBounds("2026-12"), { start: "2026-12-01", end: "2026-12-31" });
  assert.throws(() => statementMonthBounds("2026-13"), /Mês inválido/);
  assert.throws(() => statementMonthBounds("2026-11%"), /Mês inválido/);
  assert.equal(statementPeriodLabel("2026-11-01", "2026-11-30"), "01/11/2026 a 30/11/2026");
});
test("lote mantém apenas pendentes e resumo leve recolhido, sem excluir o histórico", () => {
  const p = source("statement-intake-panel.tsx");
  assert.match(p, /const \[showCompleted, setShowCompleted\] = useState\(false\)/);
  assert.match(p, /if \(!items\.length\) setCompleted\(\[\]\)/);
  assert.match(p, /setItems\(\(prev\) => prev\.filter\(\(i\) => i\.hash !== item\.hash\)\)/);
  assert.match(p, /\{showCompleted && \(/);
  assert.match(p, /max-h-\[420px\]/);
  assert.match(p, /duplicate: result\.duplicateFile/);
  assert.match(p, /duplicate: result\.duplicate/);
  assert.match(p, /setCompleted\(\[\]\)/);
  assert.match(p, /setItems\(\(prev\) =>\s*prev\.map\([\s\S]*?Falha ao importar/);
  assert.doesNotMatch(p, /done:\s*true/);
  assert.doesNotMatch(p, /\.delete\(/);
});
test("histórico mensal é filtrado no banco e abertura de recibo antigo respeita conta/empresa", () => {
  const bank = source("bank-reconciliation.functions.ts");
  const acq = source("acquirer-reconciliation.functions.ts");
  const bankUi = source("bank-reconciliation-panel.tsx");
  const acqUi = source("acquirer-reconciliation-panel.tsx");
  assert.match(bank, /statementMonthBounds\(data\.month\)/);
  assert.match(bank, /\.lte\("period_start", end\)\.gte\("period_end", start\)/);
  assert.match(bank, /const base = \(\) => context\.supabase[\s\S]*?\.eq\("company_id", data\.companyId\)\s*\.eq\("bank_account_id", data\.bankAccountId\)/);
  assert.match(bank, /base\(\)\.eq\("id", data\.includeImportId\)/);
  assert.match(acq, /\.like\("period", data\.month \+ "-%"\)/);
  assert.match(bankUi, /Buscar extratos por mês e ano/);
  assert.match(acqUi, /Buscar relatórios por mês e ano/);
  assert.match(source("statement-intake-panel.tsx"), /onOpenAcquirers\(i\.period\)/);
});
