const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");

test("navigation preserves every original authenticated module exactly once", () => {
  const shell = fs.readFileSync(path.join(root, "src/components/layout/app-shell.tsx"), "utf8");
  const inventory = [...shell.matchAll(/\{ to: "(\/[^"]+)", label:/g)].map((m) => m[1]);
  const routes = fs.readdirSync(path.join(root, "src/routes/_authenticated"))
    .filter((file) => file.endsWith(".tsx") && !file.includes("$") && !["route.tsx", "index.tsx"].includes(file))
    .map((file) => "/" + file.replace(/\.tsx$/, ""));
  assert.equal(inventory.length, new Set(inventory).size);
  assert.deepEqual(inventory.sort(), routes.sort());
  assert.match(shell, /aria-expanded=\{open\}/);
  assert.match(shell, /SheetContent side="left"/);
});

test("account presentation keeps Vloz outside banking and cash and preserves custom names", async () => {
  const { accountGroup, accountDisplayName, accountMatches } = await import("../src/features/accounts/account-list-view.ts");
  const bank = {type:"bank",name:"Sicoob • Ag 3074 • Cc …5370",statement_bank:"Sicoob",statement_branch:"3074",statement_last4:"5370",statement_holder:"Colômbó Materiais"};
  assert.equal(accountGroup(bank), "bank");
  assert.equal(accountGroup({name:"Saldo Vloz",type:"bank"}), "supplier");
  assert.equal(accountGroup({name:"Caixa",type:"cash"}), "cash");
  assert.equal(accountGroup({name:"Carteira",type:"other"}), "other");
  assert.equal(accountDisplayName(bank), "Sicoob");
  assert.equal(accountDisplayName({...bank,name:"Sicoob Colombo"}), "Sicoob Colombo");
  assert.equal(accountMatches(bank,"colombo 5370"), true);
  assert.equal(accountMatches(bank,"3074"), true);
  assert.equal(accountMatches(bank,""), true);
  assert.equal(accountMatches(bank,"Peixoto"), false);
});

test("compact accounts keep reconciliation actions and distinguish unknown initial balance", () => {
  const page = fs.readFileSync(path.join(root, "src/features/accounts/accounts-page.tsx"), "utf8");
  for (const component of ["StatementIntakePanel", "MonthlyReconciliationPanel", "BankBatchPanel", "AcquirerReconciliationPanel", "BankReconciliationPanel"]) assert.ok(page.includes("<" + component));
  assert.match(page, /statement_opening_known === false \? "Não informado"/);
  assert.match(page, /openAcquirers\(undefined, "supplier"\)/);
  assert.match(page, /não é caixa livre/);
});
