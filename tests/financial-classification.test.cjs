"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.join(__dirname, "..");
function loadTs(relativePath) {
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", compiled)(require, mod, mod.exports);
  return mod.exports;
}

const dreEngine = loadTs("src/features/dre/dre-engine/dre-engine.domain.ts");
const accounting = loadTs("src/features/catalog/category-accounting.domain.ts");
const suggestions = loadTs("src/features/dre/category-suggestions.domain.ts");

test("resultado financeiro líquido subtrai juros pagos e soma juros recebidos", () => {
  const stored = dreEngine.aggregateByDreLine([
    {
      competencia: "2026-12-01",
      amount_cents: 100000,
      kind: "revenue",
      category: { account_class: "revenue", dre_line: "receita_bruta", is_balance_sheet: false },
    },
    {
      competencia: "2026-12-01",
      amount_cents: 10000,
      kind: "expense",
      category: { account_class: "financial_result", dre_line: "resultado_financeiro", is_balance_sheet: false },
    },
    {
      competencia: "2026-12-01",
      amount_cents: 3000,
      kind: "revenue",
      category: { account_class: "financial_result", dre_line: "resultado_financeiro", is_balance_sheet: false },
    },
    {
      competencia: "2026-12-01",
      amount_cents: 200000,
      kind: "revenue",
      category: { account_class: "balance_sheet", dre_line: "nao_aplicavel", is_balance_sheet: true },
    },
  ]);

  assert.equal(stored.receita_bruta.total, 100000);
  assert.equal(stored.resultado_financeiro.total, 7000);
  const matrix = dreEngine.buildDreMatrix(stored);
  assert.equal(matrix.ebit.total, 100000);
  assert.equal(matrix.lair.total, 93000);
});

test("sinal financeiro compartilhado também é usado pelo detalhe da linha", () => {
  assert.equal(dreEngine.signedDreAmount("resultado_financeiro", "expense", 10000), 10000);
  assert.equal(dreEngine.signedDreAmount("resultado_financeiro", "revenue", 3000), -3000);
  assert.equal(dreEngine.signedDreAmount("receita_bruta", "revenue", 3000), 3000);

  const breakdown = fs.readFileSync(path.join(root, "src/features/dre/dre-line.functions.ts"), "utf8");
  assert.match(breakdown, /signedDreAmount\(data\.line, r\.kind, r\.amount_cents\)/);
});

test("empréstimo recebido ou devolvido é patrimonial e não entra na DRE", () => {
  const result = dreEngine.aggregateByDreLine([
    {
      competencia: "2026-12-01",
      amount_cents: 500000,
      kind: "revenue",
      category: { account_class: "balance_sheet", dre_line: "nao_aplicavel", is_balance_sheet: true },
    },
  ]);
  assert.equal(result.receita_bruta.total, 0);
  assert.equal(result.resultado_financeiro.total, 0);
});

test("categoria financeira e patrimonial geram metadados contábeis corretos", () => {
  assert.deepEqual(accounting.resolveCategoryAccounting("expense", "financial_result"), {
    dreLine: "resultado_financeiro",
    isBalanceSheet: false,
  });
  assert.deepEqual(accounting.resolveCategoryAccounting("revenue", "balance_sheet"), {
    dreLine: "nao_aplicavel",
    isBalanceSheet: true,
  });
  assert.throws(
    () => accounting.resolveCategoryAccounting("revenue", "selling_expense"),
    /não é compatível/,
  );
});

test("sugere comissão, juros, empréstimo recebido e devolução sem reclassificar", () => {
  const categories = [
    { id: "commission", name: "Comissões", kind: "expense", account_class: "selling_expense", dre_line: "despesa_comercial", is_balance_sheet: false },
    { id: "financial", name: "Despesas Financeiras", kind: "expense", account_class: "financial_result", dre_line: "resultado_financeiro", is_balance_sheet: false },
    { id: "financial-income", name: "Receitas Financeiras", kind: "revenue", account_class: "financial_result", dre_line: "resultado_financeiro", is_balance_sheet: false },
    { id: "loan-in", name: "Empréstimos Recebidos", kind: "revenue", account_class: "balance_sheet", dre_line: "nao_aplicavel", is_balance_sheet: true },
    { id: "loan-return", name: "Devolução de Empréstimos", kind: "revenue", account_class: "balance_sheet", dre_line: "nao_aplicavel", is_balance_sheet: true },
  ];

  const commission = suggestions.suggestTransactionCategory({
    kind: "expense",
    description: "COMISSAO VENDA COND. INFINITY",
  }, categories);
  assert.equal(commission.categoryId, "commission");
  assert.equal(commission.reason, "commission");

  const interest = suggestions.suggestTransactionCategory({
    kind: "expense",
    description: "JUROS DE EMPRESTIMO",
    category: { id: "principal", name: "Parcelas de Empréstimos", account_class: "balance_sheet", is_balance_sheet: true },
  }, categories);
  assert.equal(interest.categoryId, "financial");
  assert.equal(interest.reason, "financial_interest");

  const interestIncome = suggestions.suggestTransactionCategory({
    kind: "revenue",
    description: "JUROS RECEBIDOS APLICACAO",
    category: { id: "other-revenue", name: "Outras Receitas", account_class: "revenue", is_balance_sheet: false },
  }, categories);
  assert.equal(interestIncome.categoryId, "financial-income");
  assert.equal(suggestions.semanticAuditReason(interestIncome), "possivel_receita_financeira_fora_financeiro");

  const loanProceeds = suggestions.suggestTransactionCategory({
    kind: "revenue",
    description: "PAGAMENTO AV: APORTE DE EMPRESTIMOS",
    category: { id: "other-revenue", name: "Outras Receitas", account_class: "revenue", is_balance_sheet: false },
  }, categories);
  assert.equal(loanProceeds.categoryId, "loan-in");
  assert.equal(suggestions.semanticAuditReason(loanProceeds), "possivel_emprestimo_como_receita");

  const loanReturn = suggestions.suggestTransactionCategory({
    kind: "revenue",
    description: "DEVOLUCAO EMPRESTIMO FABRICA",
  }, categories);
  assert.equal(loanReturn.categoryId, "loan-return");
  assert.equal(loanReturn.reason, "loan_return");
});

test("não sugere classificação quando a descrição é ambígua", () => {
  const categories = [
    { id: "commission", name: "Comissões", kind: "expense", account_class: "selling_expense", dre_line: "despesa_comercial", is_balance_sheet: false },
    { id: "financial", name: "Despesas Financeiras", kind: "expense", account_class: "financial_result", dre_line: "resultado_financeiro", is_balance_sheet: false },
  ];
  assert.equal(suggestions.suggestTransactionCategory({ kind: "expense", description: "Hist:" }, categories), null);
  assert.equal(suggestions.suggestTransactionCategory({ kind: "expense", description: "MAO DE OBRA PISO - AIMI" }, categories), null);
});

test("auditoria carrega categorias da mesma empresa e mantém as sugestões sem escrita automática", () => {
  const source = fs.readFileSync(path.join(root, "src/features/dre/dre-audit.functions.ts"), "utf8");
  const auditHandler = source.slice(source.indexOf("export const getDreAudit ="), source.indexOf("export const getDreAuditMutationAccess"));
  assert.match(auditHandler, /\.from\("categories"\)/);
  assert.match(auditHandler, /\.eq\("company_id", data\.companyId\)/);
  assert.match(auditHandler, /suggestTransactionCategory/);
  assert.match(auditHandler, /semanticAuditReason/);
  assert.doesNotMatch(auditHandler, /\.update\(|\.insert\(|\.delete\(/);
});

test("detalhe da linha financeira informa e exibe o sinal líquido", () => {
  const page = fs.readFileSync(path.join(root, "src/features/dre/dre-line-detail-page.tsx"), "utf8");
  assert.match(page, /line === "resultado_financeiro"/);
  assert.match(page, /t\.kind === "revenue" \? "Receita" : "Despesa"/);
  assert.match(page, /formatBRL\(t\.amount_cents\)/);
  assert.match(page, /grandTotal !== 0/);
});

test("criação de categoria grava classe, linha contábil e sinal patrimonial", () => {
  const source = fs.readFileSync(path.join(root, "src/features/catalog/catalog.functions.ts"), "utf8");
  assert.match(source, /account_class: data\.accountClass/);
  assert.match(source, /dre_line: accounting\.dreLine/);
  assert.match(source, /is_balance_sheet: accounting\.isBalanceSheet/);
});
