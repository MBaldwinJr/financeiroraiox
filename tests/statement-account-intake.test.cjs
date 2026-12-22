"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");
const modules =
  import("../src/features/accounts/statement-account-identity.ts");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
test("PDFs reconhecem banco, agência, conta e titular; não inferem pelo nome do arquivo", async () => {
  const m = await modules;
  const samples = [
    [
      [
        "B A N R I S U L",
        "AGENCIA: 0012 - TESTE",
        "CONTA..: 00.123456.7-8",
        "NOME...: EMPRESA EXEMPLO",
      ],
      "041",
    ],
    [
      [
        "Consultas - Extrato de conta corrente",
        "Agência 0001-2",
        "Conta corrente 12345-6EMPRESA EXEMPLO",
      ],
      "001",
    ],
    [
      [
        "Extrato Mensal / Por Período",
        "EMPRESA EXEMPLO | CNPJ: 00.000.000/0000-00",
        "Extrato de: Ag: 0001 | CC: 0001234-5 | Entre 01/01/2026 e 31/01/2026",
      ],
      "237",
    ],
    [
      [
        "SICOOB",
        "COOP.: 0012-3 / SICOOB TESTE",
        "CONTA: 12.345-6 / EMPRESA EXEMPLO",
      ],
      "756",
    ],
    [
      [
        "SISTEMA DE COOPERATIVAS DE CRÉDITO DO BRASIL",
        "Cooperativa: 0012-3 / SICOOB TESTE",
        "Conta: 12.345-6 / EMPRESA EXEMPLO",
      ],
      "756",
    ],
    [
      [
        "Associado: EMPRESA EXEMPLO",
        "Cooperativa: 0012",
        "12345-6",
        "Conta:",
        "Extrato (Período de 01/01/2026 a 31/01/2026)",
      ],
      "748",
    ],
  ];
  for (const [lines, code] of samples) {
    const identity = m.extractHeaderIdentity(lines);
    assert.ok(identity, code);
    assert.equal(m.normalizeStatementIdentity(identity).institution, code);
    assert.equal(identity.holder, "EMPRESA EXEMPLO");
  }
  assert.equal(
    m.extractHeaderIdentity([
      "Data;Descrição;Valor",
      "01/01/2026;PIX Banco do Brasil Conta 12345;10,00",
    ]),
    null,
  );
  assert.equal(
    m.extractHeaderIdentity([
      "EXTRATO FINANCEIRO",
      "PAGBANK",
      "AGENCIA: 0012",
      "CONTA: 12345-6",
    ]),
    null,
  );
});
test("mesma identidade normalizada reutiliza a conta; agências, bancos ou contas diferentes ficam distintas", async () => {
  const m = await modules;
  const a = m.normalizeStatementIdentity({
    institution: "Sicoob",
    branch: "0012-3",
    account: "00.12345-6",
  });
  const b = m.normalizeStatementIdentity({
    institution: "756",
    branch: "12",
    account: "000123456",
  });
  assert.equal(a.key, b.key);
  for (const x of [
    { institution: "748", branch: "12", account: "123456" },
    { institution: "756", branch: "13", account: "123456" },
    { institution: "756", branch: "12", account: "123457" },
  ]) {
    assert.notEqual(a.key, m.normalizeStatementIdentity(x).key);
  }
  assert.equal(
    m.normalizeStatementIdentity({
      institution: "Sicoob",
      branch: "",
      account: "12345",
    }),
    null,
  );
});
test("OFX lê BANKACCTFROM, não mistura duas contas, e não presume agência", async () => {
  const m = await modules;
  const ofx =
    "<BANKACCTFROM><BANKID>756<BRANCHID>0012<ACCTID>000123456</BANKACCTFROM>";
  assert.equal(
    m.normalizeStatementIdentity(m.extractOfxIdentity(ofx)).key,
    "756|12|123456",
  );
  assert.throws(
    () => m.extractOfxIdentity(ofx + ofx.replace("000123456", "000123457")),
    /contas diferentes/,
  );
  assert.equal(
    m.extractOfxIdentity(
      "<BANKACCTFROM><BANKID>756<ACCTID>123456</BANKACCTFROM>",
    ),
    null,
  );
});
test("importação principal envia identidade, confirmação e roteia adquirentes separadamente", () => {
  const page = read("src/features/accounts/accounts-page.tsx"),
    panel = read("src/features/accounts/statement-intake-panel.tsx"),
    server = read("src/features/accounts/bank-reconciliation.functions.ts"),
    sql = read(
      "supabase/migrations/20261222180000_statement_account_identity.sql",
    );
  assert.match(page, /<StatementIntakePanel/);
  assert.match(panel, /accountIdentity:\s*identityOf\(item\)/);
  assert.match(panel, /!confirmed\s*\|\|\s*!canImport/);
  assert.match(panel, /await importAcquirer/);
  assert.match(server, /resolveStatementAccount\(client,\s*data\)/);
  assert.match(
    server,
    /createHash\("sha256"\)\.update\(data.companyId\s*\+\s*"\|"\s*\+\s*identity.key\)/,
  );
  assert.match(sql, /bank_accounts\(company_id,\s*statement_identity_key\)/);
  assert.match(sql, /bank_statement_imports\(company_id,\s*file_sha256\)/);
  assert.doesNotMatch(sql, /insert into public\.transactions/i);
});
