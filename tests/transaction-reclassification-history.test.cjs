"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const migration = fs.readFileSync(
  path.join(__dirname, "..", "supabase", "migrations", "20261219_transaction_reclassification_history.sql"),
  "utf8",
);

test("histórico é criado com snapshots da classificação anterior e nova", () => {
  for (const column of [
    "previous_category_id",
    "previous_category_name",
    "previous_dre_group",
    "previous_dre_line",
    "previous_account_class",
    "previous_is_balance_sheet",
    "new_category_id",
    "new_category_name",
    "new_dre_group",
    "new_dre_line",
    "new_account_class",
    "new_is_balance_sheet",
    "changed_by",
    "changed_at",
  ]) {
    assert.match(migration, new RegExp("\\b" + column + "\\b"));
  }
});

test("gatilho registra somente alterações reais de categoria", () => {
  assert.match(migration, /after update of category_id on public\.transactions/i);
  assert.match(migration, /old\.category_id is distinct from new\.category_id/i);
  assert.match(migration, /auth\.uid\(\)/i);
  assert.match(migration, /auth\.jwt\(\)/i);
});

test("histórico é acessível somente a membros e não aceita mutações", () => {
  assert.match(migration, /enable row level security/i);
  assert.match(migration, /migration_stage\.is_member\(company_id\)/i);
  assert.match(migration, /revoke all privileges on table/i);
  assert.match(migration, /before update or delete/i);
  assert.match(migration, /before truncate/i);
  assert.match(migration, /o histórico de reclassificações é imutável/i);
});

test("snapshots não dependem de FKs que poderiam apagar o histórico em cascata", () => {
  assert.doesNotMatch(migration, /references\s+public\.(transactions|categories|companies)/i);
  assert.doesNotMatch(migration, /on delete cascade/i);
});
