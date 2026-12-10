"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const dreDir = path.join(__dirname, "..", "src", "features", "dre");
const source = (relative) => fs.readFileSync(path.join(dreDir, relative), "utf8");
const compiled = ts.transpileModule(source("uncategorized-summary.domain.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(require, mod, mod.exports);
const { summarizeUncategorizedDre } = mod.exports;

test("separa os quatro registros sem categoria de 2026, sem compensar receita e despesa", () => {
  const report = summarizeUncategorizedDre([
    { kind: "expense", amount_cents: 1300000 },
    { kind: "expense", amount_cents: 700000 },
    { kind: "expense", amount_cents: 5871 },
    { kind: "revenue", amount_cents: 400000 },
  ]);
  assert.deepEqual(report, {
    count: 4,
    expenseCount: 3,
    revenueCount: 1,
    expenseCents: 2005871,
    revenueCents: 400000,
    totalCents: 2405871,
  });
});

test("ano sem lançamentos não gera alerta ou classificação presumida", () => {
  assert.deepEqual(summarizeUncategorizedDre([]), {
    count: 0, expenseCount: 0, revenueCount: 0,
    expenseCents: 0, revenueCents: 0, totalCents: 0,
  });
});

test("centavos não inteiros ou tipo desconhecido são rejeitados", () => {
  assert.throws(
    () => summarizeUncategorizedDre([{ kind: "expense", amount_cents: 1.9 }]),
    /centavos inválido/,
  );
  assert.throws(
    () => summarizeUncategorizedDre([{ kind: "supplier", amount_cents: 100 }]),
    /não reconhecido/,
  );
});

test("resumo autentica e isola por empresa, ano, exclusões e categoria sem escrever", () => {
  const fn = source("uncategorized-summary.functions.ts");
  assert.match(fn, /middleware\(\[requireSupabaseAuth\]\)/);
  assert.equal((fn.match(/\.eq\("company_id", data\.companyId\)/g) || []).length, 2);
  assert.equal((fn.match(/\.is\("deleted_at", null\)/g) || []).length, 2);
  assert.equal((fn.match(/\.is\("category_id", null\)/g) || []).length, 2);
  assert.match(fn, /\.gte\("competencia", start\)/);
  assert.match(fn, /\.lt\("competencia", end\)/);
  assert.match(fn, /\.is\("competencia", null\)/);
  assert.match(fn, /\.gte\("date", start\)/);
  assert.match(fn, /\.lt\("date", end\)/);
  assert.doesNotMatch(fn, /\.update\(|\.insert\(|\.delete\(/);
});

test("DRE apresenta alerta com valores separados e direciona à Auditoria, sem mudar o motor", () => {
  const page = source("dre-page.tsx");
  assert.match(page, /getDreUncategorizedSummary/);
  assert.match(page, /uncategorizedQuery\.data\.expenseCents/);
  assert.match(page, /uncategorizedQuery\.data\.revenueCents/);
  assert.match(page, /to="\/dre-auditoria"/);
  assert.doesNotMatch(page, /reassignCategory|upsertTransaction/);
});
