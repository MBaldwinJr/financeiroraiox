"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const modules = Promise.all([
  import("../src/features/accounts/statement-pdf-layouts.ts"),
  import("../src/features/accounts/acquirer-reconciliation.domain.ts"),
]);
const period = "2026-01-01/2026-01-31";
const scope = "00000000000100";
const id = "11111111222233334444555555555555";
const report = (kind, extra = {}) => ({
  kind,
  scope,
  period,
  rows: [],
  events: [],
  credits: [],
  warnings: [],
  declaredCount: null,
  declaredNet: null,
  ...extra,
});
const event = (type, bucket, amount, ownRemittance = false) => ({
  id,
  date: "2026-01-05",
  time: "10:00:00",
  type,
  bucket,
  amount,
  source: "synthetic",
  ownRemittance,
});
const credit = (kind, amount, opening, closing, extra = {}) => ({
  date: "2026-01-05",
  kind,
  amount,
  opening,
  closing,
  order: "1234567890",
  invoice: "123456789-0",
  source: "synthetic",
  repeated: false,
  ...extra,
});
const sale = {
  id,
  date: "2026-01-05",
  merchant: scope,
  gross: 10000,
  fees: 250,
  net: 9750,
  split: 3900,
  bank: 5850,
  cashback: 0,
  category: "Venda",
  status: "reportado",
  source: "synthetic",
};
test("40% do líquido liberado não é taxa nem nova receita; cruza identificador e CNPJ", async () => {
  const [, d] = await modules;
  const pg = report("pagbank", {
    scope: scope + ":2",
    events: [
      event("VENDA", "A RECEBER", 10000),
      event("TAXA DE INTERMEDIACAO", "A RECEBER", -250),
      event("PAGAMENTO LIBERADO", "DISPONIVEL", 9750),
      event("SPLIT DE 40%", "DISPONIVEL", -3900),
    ],
  });
  const a = d.reconcileAcquirers([
    pg,
    report("vloz-sales", { rows: [sale] }),
    report("vloz-balance", { credits: [credit("plan", 3900, 1000, 4900)] }),
  ]);
  assert.equal(a.pg[0].expectedSplit, 3900);
  assert.equal(a.pg[0].fees, 250);
  assert.equal(a.matches[0].status, "conciliado");
  assert.equal(a.balanceReports[0].splitDifference, 0);
  assert.equal(
    d.reconcileAcquirers([
      pg,
      report("vloz-sales", { scope: "99999999999999", rows: [sale] }),
    ]).matches[0].status,
    "pendente",
  );
});
test("saldo restrito: cashback separado, abatimentos repetidos e divergência", async () => {
  const [, d] = await modules;
  const use = credit("use", 2000, 6000, 4000);
  const a = d.auditVloz(
    report("vloz-balance", {
      credits: [
        use,
        { ...use, repeated: true, invoice: "123456788-0" },
        credit("cashback", 500, 5500, 6000),
        credit("plan", 4500, 1000, 5500),
      ],
    }),
  );
  assert.equal(a.used, 2000);
  assert.equal(a.cashback, 500);
  assert.equal(a.repeated, 1);
  assert.equal(a.difference, 0);
  assert.equal(
    d.auditVloz(
      report("vloz-balance", {
        credits: [{ ...use, closing: 3999 }, credit("plan", 5000, 1000, 6000)],
      }),
    ).difference,
    -1,
  );
});
test("repasse próprio: somente sugestão exata; movimento não é reutilizado", async () => {
  const [, d] = await modules;
  const pg = report("pagbank", {
    events: [
      event("EMPRESA EXEMPLO", "DISPONIVEL", -5850, true),
      event("LIBERACAO DE SALDO EM CONTA", "DISPONIVEL", -5850),
    ],
  });
  const b = {
    bank: "Banco Teste",
    opening: null,
    closing: null,
    warnings: [],
    rows: [
      {
        date: "2026-01-05",
        description: "PAGBANK PIX " + scope,
        amount: 5850,
        balance: null,
        reference: null,
        source: "synthetic",
      },
    ],
  };
  const m = d.reconcileBankDeposits([pg], [b]);
  assert.equal(m.filter((x) => x.status === "sugestão exata").length, 1);
  assert.equal(m.filter((x) => x.status === "pendente").length, 1);
  assert.equal(
    d.reconcileBankDeposits([pg], [{ ...b, rows: [...b.rows, ...b.rows] }])[0]
      .status,
    "ambíguo",
  );
});
test("Cielo consolidado e individual não podem ser somados duas vezes", async () => {
  const [, d] = await modules;
  const row = { ...sale, status: "Pago", source: "synthetic Cielo" };
  const a = d.reconcileAcquirers([
    report("cielo", { scope: scope + ":ROOT", rows: [row] }),
    report("cielo", { scope: scope + ":12345", rows: [row] }),
  ]);
  assert.equal(a.sales.length, 1);
  assert.equal(a.warnings.length, 1);
});
test("Vloz não pode ser importado como extrato bancário; sinais monetários preservados", async () => {
  const [b] = await modules;
  assert.throws(() => b.parseKnownBankPdf(["RELATÓRIO SALDO"]), /adquirente/);
  assert.deepEqual(
    b.amounts("1.234,50D R$ 12,01 -40,00 10,00-").map((x) => x.value),
    [-123450, 1201, -4000, -1000],
  );
  assert.equal(b.nonOperatingMovement("RESGATE RDC"), true);
  assert.equal(b.nonOperatingMovement("SPLIT DE 40%"), true);
});
test("sugestão fornecedor exige código exato, sem baixa ou alteração de título", async () => {
  const [, d] = await modules;
  const c = credit("use", 2000, 4000, 2000);
  const t = {
    id: "synthetic",
    date: "2026-01-01",
    description: "NF 123456789-0",
    notes: null,
    supplier: "Votorantim",
    amount: 5000,
    status: "pending",
  };
  assert.equal(d.suggestSupplierTitles([c], [t])[0].candidates.length, 1);
  assert.equal(
    d.suggestSupplierTitles([c], [{ ...t, supplier: "Outro fornecedor" }])[0]
      .candidates.length,
    0,
  );
  assert.equal(
    d.suggestSupplierTitles([c], [t, { ...t, id: "another" }])[0].candidates
      .length,
    0,
  );
});
test("evidências privadas são append-only, isoladas por empresa e não lançam contabilidade", () => {
  const s = fs.readFileSync(
    path.join(
      __dirname,
      "../supabase/migrations/20261222170000_acquirer_reconciliation.sql",
    ),
    "utf8",
  );
  assert.match(s, /enable row level security/i);
  assert.match(s, /grant select, insert .* to authenticated/i);
  assert.match(s, /migration_stage\.is_member\(company_id\)/);
  assert.match(s, /migration_stage\.can_write\(company_id\)/);
  assert.doesNotMatch(s, /grant .* to anon|insert into public\.transactions/i);
});

test("repasse identificado em evidência privada bloqueia receita duplicada", async () => {
  const [, d] = await modules;
  const pg = report("pagbank", {
    events: [event("EMPRESA EXEMPLO", "DISPONIVEL", -5850, true)],
  });
  const check = d.ownRemittanceMatcher([pg]);
  const movement = {
    posted_at: "2026-01-05",
    amount_cents: 5850,
    description: "PIX RECEBIDO " + scope,
  };
  assert.equal(check(movement), true);
  assert.equal(check({ ...movement, amount_cents: 5851 }), false);
  assert.equal(
    check({ ...movement, description: "PIX RECEBIDO OUTRO CLIENTE" }),
    false,
  );
});

test("Vloz localiza quebras entre saldos e discrepâncias internas sem gerar ajustes", async () => {
  const [, d] = await modules;
  const rows = [
    credit("plan", 300, 1400, 1700, { date: "2026-01-12" }),
    credit("use", 200, 1700, 1500, { date: "2026-01-10" }),
    credit("use", 200, 1700, 1500, { date: "2026-01-10", repeated: true }),
    credit("plan", 500, 1200, 1700, { date: "2026-01-08" }),
    credit("cashback", 100, 1000, 1100, { date: "2026-01-07" }),
  ];
  const audit = d.auditVloz(report("vloz-balance", { credits: rows }));
  assert.equal(audit.repeated, 1);
  assert.equal(audit.gaps.length, 2);
  assert.equal(audit.gapDifference, 0);
  assert.equal(audit.gaps[0].difference, -100);
  assert.equal(audit.gaps[1].difference, 100);
  assert.equal(audit.difference, 0);
  assert.equal(audit.unexplainedDifference, 0);
  const invalid = d.auditVloz(
    report("vloz-balance", {
      credits: [credit("plan", 100, 1000, 1097)],
    }),
  );
  assert.equal(invalid.rowDifference, -3);
  assert.equal(invalid.inconsistentRows.length, 1);
  assert.equal(invalid.difference, -3);
  assert.equal(invalid.unexplainedDifference, 0);
});

test("Cielo card settlement subtracts debit gravame, excludes credit gravame and separates individual PIX", async()=>{
  const [,d]=await modules;
  const row=(category,net)=>({...sale,category,net,bank:net,gross:net,fees:0,status:"Pago"});
  const cielo=report("cielo",{rows:[row("Venda débito",10000),row("Débito de recebíveis dados como garantia (gravame)",-7500),row("Crédito de recebíveis dados como garantia (gravame)",7500),row("Venda Pix QR Code",833)]});
  const bank={bank:"Banco Teste",opening:null,closing:null,warnings:[],rows:[
    {date:"2026-01-07",amount:2500,description:"PIX RECEBIDO — CIELO",source:"card",balance:null,reference:null},
    {date:"2026-01-05",amount:833,description:"RECEBIMENTO PIX CLIENTE",source:"pix",balance:null,reference:null},
  ]};
  const matches=d.reconcileBankDeposits([cielo],[bank]);
  const card=matches.find(m=>m.channel==="card"),pix=matches.find(m=>m.channel==="pix");
  assert.equal(card.expected,2500); assert.equal(card.bankDate,"2026-01-07"); assert.equal(card.status,"sugestão exata");
  assert.equal(pix.status,"revisão individual"); assert.equal(pix.bankEntryId,"pix");
  assert.deepEqual(d.cieloSettlementBreakdown(d.reconcileAcquirers([cielo])),{sales:10000,pix:833,gravameDebit:-7500,gravameCredit:7500,cardAdjustments:0,expectedCard:2500});
  const amb=d.reconcileBankDeposits([cielo],[{...bank,rows:[...bank.rows,{...bank.rows[0],source:"duplicate"}]}]).find(m=>m.channel==="card");
  assert.equal(amb.status,"ambíguo");
  const existing=d.reconcileBankDeposits([cielo],[{...bank,rows:bank.rows.map(r=>({...r,reconciliationStatus:"matched"}))}]).find(m=>m.channel==="card");
  assert.equal(existing.status,"vínculo bancário existente");
});
test("a single bank PIX cannot be claimed by two equal reported PIX; weak evidence is never exact",async()=>{
  const [,d]=await modules;
  const row={...sale,category:"Venda Pix QR Code",net:9750,status:"Pago"};
  const bank={bank:"Banco Teste",opening:null,closing:null,warnings:[],rows:[{date:row.date,amount:row.net,description:"RECEBIMENTO PIX",source:"one",balance:null,reference:null}]};
  const m=d.reconcileBankDeposits([report("cielo",{rows:[row,{...row,source:"another"}]})],[bank]);
  assert.equal(m.length,2);assert.ok(m.every(x=>x.status==="ambíguo"&&x.bankEntryId===null));
});
test("PagBank matching uses the actual remittance event date instead of the sale release date",async()=>{
  const [,d]=await modules;
  const pg=report("pagbank",{events:[event("PAGAMENTO LIBERADO","DISPONIVEL",10000),{...event("LIBERACAO DE SALDO EM CONTA","DISPONIVEL",-10000),date:"2026-01-08"}]});
  const b={bank:"Banco Teste",opening:null,closing:null,warnings:[],rows:[{date:"2026-01-08",amount:10000,description:"PAGBANK",source:"deposit",balance:null,reference:null}]};
  const r=d.reconcileBankDeposits([pg],[b])[0];assert.equal(r.date,"2026-01-08");assert.equal(r.status,"sugestão exata");
});
test("fee rates exclude gravame and adjustments and include uncategorized Vero sale rows",async()=>{
  const [,d]=await modules;
  const rows=[{...sale,category:"Venda crédito",gross:10000,fees:200,net:9800,status:"Pago"},{...sale,category:"Crédito de recebíveis dados como garantia (gravame)",gross:5000,fees:0,net:5000,status:"Pago"},{...sale,category:"Cancelamento de venda",gross:-1000,fees:-20,net:-980,status:"Pago"}];
  const a=d.reconcileAcquirers([report("cielo",{rows}),report("banricompras",{rows:[{...sale,category:"",gross:5000,fees:100,net:4900,status:"previsto"}]})]);
  const summary=new Map(d.summarizeAcquirerFees(a));
  assert.equal(summary.get("cielo").gross,10000);assert.equal(summary.get("cielo").fees,200);assert.equal(summary.get("cielo").adjustmentFees,-20);
  assert.equal(summary.get("banricompras").gross,5000);
});
test("acquirer evidence has RLS, reversible history, uniqueness and posting guards",()=>{
  const sql=fs.readFileSync(path.join(__dirname,"../supabase/migrations/20261223110000_acquirer_bank_links.sql"),"utf8");
  assert.match(sql,/enable row level security/);
  assert.match(sql,/create unique index acquirer_bank_links_active_entry[\s\S]*?where revoked_at is null/);
  assert.match(sql,/create unique index acquirer_bank_links_active_source/);
  assert.match(sql,/grant update\(revoked_at,revoked_by\)/);
  assert.match(sql,/migration_stage\.can_write\(company_id\)/);
  assert.match(sql,/for update of b/);
  assert.match(sql,/before insert on public\.transactions/);
  assert.doesNotMatch(sql,/security definer|insert into public\.transactions/i);
  const f=fs.readFileSync(path.join(__dirname,"../src/features/accounts/acquirer-reconciliation.functions.ts"),"utf8");
  assert.match(f,/confirmed:z.literal\(true\)/);
  assert.match(f,/status==="sugestão exata"&&x.channel!=="pix"/);
  assert.match(f,/\.insert\(rows\)/);
});

test("PagBank mirrored release is not proof of external bank deposit",async()=>{
  const [,d]=await modules;
  const pg=report("pagbank",{events:[event("PAGAMENTO LIBERADO","DISPONIVEL",10000),event("LIBERACAO DE SALDO EM CONTA","DISPONIVEL",-10000)]});
  const bank={bank:"Banco",opening:null,closing:null,warnings:[],rows:[{date:"2026-01-05",amount:10000,description:"PAGBANK",source:"bank",balance:null,reference:null}]};
  const [m]=d.reconcileBankDeposits([pg],[bank]);assert.equal(m.channel,"wallet-release");assert.equal(m.expected,10000);assert.equal(m.bankEntryId,null);assert.equal(m.status,"saldo liberado — destino a comprovar");
});
test("Vero Banricard is separately identified, without treating other forecast rows as the same credit",async()=>{
  const [,d]=await modules;
  const rows=[{...sale,category:"BANRIC ARD Voucher",status:"previsto",net:6935},{...sale,category:"Mastercard",status:"previsto",net:14756}];
  const bank={bank:"Banco",opening:null,closing:null,warnings:[],rows:[{date:sale.date,amount:6935,description:"BANRICARD",source:"voucher",balance:null,reference:null}]};
  const m=d.reconcileBankDeposits([report("vero",{rows})],[bank]);assert.equal(m.length,2);assert.equal(m.find(x=>x.provider==="Banricard (Vero)").bankEntryId,"voucher");assert.equal(m.find(x=>x.provider==="vero").status,"pendente");
});
test("Vloz use is deduplicated across overlapping reports and repeated invoice rows",async()=>{
  const [,d]=await modules;
  const c=credit("use",300,1000,700);
  const units=d.buildVlozUsageUnits([{id:"one",report:report("vloz-balance",{credits:[c,{...c,repeated:true,invoice:"123456789-1"},credit("use",999,1000,700)]})},{id:"two",report:report("vloz-balance",{period:"2026-01-05/2026-01-10",credits:[c]})}]);
  assert.equal(units.length,1);assert.equal(units[0].reportId,"one");assert.equal(units[0].invoices.length,2);
  assert.deepEqual(d.remainingVlozEvidence(units[0].key,"t",300,200,[{source_key:units[0].key,title_id:"another",applied_cents:100},{source_key:"previous",title_id:"t",applied_cents:150}]),{sourceRemaining:200,titleRemaining:50,maximum:50});
});
test("Vloz evidence guards immutable source, supplier and amount, without posting",()=>{
 const sql=fs.readFileSync(path.join(__dirname,"../supabase/migrations/20261223120000_vloz_supplier_evidence.sql"),"utf8");
 for(const pattern of [/enable row level security/,/migration_stage\.can_write/,/pg_advisory_xact_lock/,/for update of x/,/applied_cents\+source_used/,/applied_cents\+title_used/,/grant update\(revoked_at,revoked_by\)/]) assert.match(sql,pattern);
 assert.doesNotMatch(sql,/security definer|insert into public\.transactions|update public\.transactions/i);
});
