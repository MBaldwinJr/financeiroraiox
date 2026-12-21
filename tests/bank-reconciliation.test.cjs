"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
const migration = read("supabase/migrations/20261221141500_bank_statement_reconciliation.sql");
const parser = read("src/features/accounts/bank-statement-parser.ts");
const functions = read("src/features/accounts/bank-reconciliation.functions.ts");
const domain = read("src/features/accounts/bank-reconciliation.domain.ts");
const panel = read("src/features/accounts/bank-reconciliation-panel.tsx");
const accounts = read("src/features/accounts/accounts-page.tsx");

test("extratos ficam separados dos lançamentos contábeis e guardam valores em centavos", () => {
  assert.match(migration, /create table if not exists public\.bank_statement_imports/i);
  assert.match(migration, /create table if not exists public\.bank_statement_entries/i);
  assert.match(migration, /amount_cents bigint not null check \(amount_cents <> 0\)/i);
  assert.match(migration, /unique \(bank_account_id, file_sha256\)/i);
  assert.match(migration, /duplicate_count integer not null default 0/i);
  assert.match(migration, /unique \(import_id, fingerprint\)/i);
  assert.match(migration, /unique index if not exists bank_statement_entries_account_fingerprint_unique/i);
});

test("tabelas de extrato exigem RLS e não concedem acesso anônimo", () => {
  assert.match(migration, /alter table public\.bank_statement_imports enable row level security/i);
  assert.match(migration, /alter table public\.bank_statement_entries enable row level security/i);
  assert.match(migration, /migration_stage\.is_member\(company_id\)/i);
  assert.match(migration, /migration_stage\.can_write\(company_id\)/i);
  assert.match(migration, /revoke all on public\.bank_statement_imports from anon/i);
  assert.match(migration, /revoke all on public\.bank_statement_entries from anon/i);
  assert.doesNotMatch(migration, /grant .* to anon/i);
});

test("conciliação impede vincular o mesmo lançamento a duas movimentações", () => {
  assert.match(migration, /unique index if not exists bank_statement_entries_one_match_per_transaction/i);
  assert.match(migration, /fee_transaction_id uuid references public\.transactions/i);
  assert.match(migration, /fee_amount_cents bigint not null default 0/i);
  assert.match(migration, /matched_transaction_id is null[\s\S]*?t\.company_id = bank_statement_entries\.company_id/i);
});

test("parser declara OFX, CSV, Excel e PDF e preserva os sinais dos movimentos", () => {
  for (const format of ["ofx", "csv", "xlsx", "pdf"]) {
    assert.match(parser, new RegExp('"' + format + '"'));
  }
  assert.match(parser, /<STMTTRN>/i);
  assert.match(parser, /parseDelimitedLine/);
  assert.match(parser, /sheet_to_json/);
  assert.match(parser, /getDocument/);
  assert.match(parser, /amountCents >= 0/);
  assert.match(parser, /15 \* 1024 \* 1024/);
  assert.match(parser, /crypto\.subtle\.digest/);
});

test("taxas são classificadas e podem ser comparadas com base bruta e taxa contratada", () => {
  for (const type of ["bank_tariff", "pix_fee", "transfer_fee", "card_mdr", "anticipation", "iof", "interest"]) {
    assert.ok(parser.includes('"' + type + '"'));
  }
  assert.match(domain, /feeRateBps/);
  assert.match(domain, /expectedFeeCents/);
  assert.match(functions, /fee_base_amount_cents/);
  assert.match(functions, /expected_rate_bps/);
  assert.match(functions, /matchBankStatementEntryWithFee/);
  assert.match(functions, /diferença excede 30%/);
  assert.match(domain, /requiresFee/);
  assert.match(functions, /stableUuid\("bank-statement-fee:" \+ entry\.id\)/);
});

test("importação e conciliação usam sessão autenticada e validam empresa/conta", () => {
  assert.match(functions, /middleware\(\[requireSupabaseAuth\]\)/);
  assert.match(functions, /\.eq\("company_id", data\.companyId\)/);
  assert.match(functions, /bank_accounts/);
  assert.match(functions, /file_sha256/);
  assert.match(functions, /onConflict: "bank_account_id,fingerprint"/);
  assert.doesNotMatch(functions, /SUPABASE_SERVICE_ROLE_KEY|supabaseAdmin/);
});

test("vínculo valida valor, natureza, conta e duplicidade", () => {
  assert.match(functions, /transaction\.amount_cents !== Math\.abs\(entry\.amount_cents\)/);
  assert.match(functions, /transaction\.kind !== expectedKind/);
  assert.match(functions, /transaction\.bank_account_id !== entry\.bank_account_id/);
  assert.match(functions, /alreadyLinked/);
});

test("criar lançamento a partir do extrato é idempotente por UUID determinístico", () => {
  assert.match(functions, /stableUuid\("bank-statement-entry:" \+ entry\.id\)/);
  assert.match(functions, /alreadyCreated/);
  assert.match(functions, /match_method: "created"/);
});

test("a tela de Contas Bancárias expõe a conciliação e a apuração de taxas", () => {
  assert.match(accounts, /BankReconciliationPanel/);
  assert.match(accounts, /Conciliar extrato/);
  assert.match(panel, /OFX\/QFX, CSV\/TXT, XLS\/XLSX e PDF/);
  assert.match(panel, /Apuração de taxas/);
  assert.match(panel, /taxa contratada/);
  assert.match(panel, /Conciliar e registrar taxa retida/);
  assert.match(panel, /Criar lançamento/);
  assert.match(panel, /Desvincular/);
});


test("dados originais do extrato são imutáveis por privilégios de coluna", () => {
  const privileges = read("supabase/migrations/20261221160000_bank_statement_source_immutability.sql");
  assert.match(privileges, /revoke update on table public\.bank_statement_entries from authenticated/i);
  assert.match(privileges, /grant update \([\s\S]*reconciliation_status[\s\S]*matched_transaction_id/i);
  assert.match(privileges, /grant update \([\s\S]*status[\s\S]*entries_count[\s\S]*updated_at/i);
  for (const field of ["posted_at", "description", "amount_cents", "raw_data", "fingerprint", "file_name", "file_sha256", "created_by"]) {
    assert.doesNotMatch(privileges, new RegExp("^\\s*" + field + ",?$", "m"));
  }
});

test("taxa retida preserva histórico quando uma conciliação é refeita com outra receita", () => {
  assert.match(functions, /const feeSeed = "bank-statement-fee:" \+ entry\.id \+ ":" \+ grossTransaction\.id \+ ":" \+ feeAmountCents/);
  assert.match(functions, /const feeTransactionId = stableUuid\(feeSeed\)/);
  assert.match(parser, /value\.includes\("votoran"\)/);
  assert.match(domain, /votoran/);
});
