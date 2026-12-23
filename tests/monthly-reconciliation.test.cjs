"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const mod=import("../src/features/accounts/monthly-reconciliation.domain.ts");
const month="2026-11",period="2026-11-01/2026-11-30",scope="00000000000100";
const account={id:"a",name:"Banco teste",type:"bank"};
const blank={month,accounts:[account],imports:[],entries:[],reports:[],bankLinks:[],supplierLinks:[]};
const entry=(id,amount,extra={})=>({id,import_id:"i",bank_account_id:"a",posted_at:"2026-11-03",description:"MOVIMENTO",amount_cents:amount,balance_cents:null,reference:null,reconciliation_status:"unmatched",matched_transaction_id:null,fee_transaction_id:null,fee_type:null,...extra});
const file=(extra={})=>({id:"i",bank_account_id:"a",period_start:"2026-11-03",period_end:"2026-11-27",opening_balance_cents:10000,closing_balance_cents:10300,credit_total_cents:500,debit_total_cents:200,entries_count:2,duplicate_count:0,status:"imported",...extra});
const link=(extra={})=>({bank_entry_id:"e",source_key:"cielo|card|2026-11-03",scope,period,provider:"cielo",source_date:"2026-11-03",expected_cents:500,...extra});
const sale=(extra={})=>({id:"id",date:"2026-11-03",merchant:"est",gross:520,fees:20,net:500,split:0,bank:500,cashback:0,category:"Venda débito",status:"Pago",source:"synthetic",...extra});
const report=(kind,extra={})=>({kind,scope,period,rows:[],events:[],credits:[],warnings:[],declaredCount:null,declaredNet:null,...extra});
test("bank evidence and accounting matches are mutually exclusive; file balance is not full-month proof",async()=>{
 const d=await mod;
 const result=d.buildMonthlyReconciliation({...blank,imports:[file()],entries:[entry("e",500),entry("f",-200,{reconciliation_status:"matched",matched_transaction_id:"expense",fee_type:"bank_tariff"})],bankLinks:[link()]});
 const b=result.bank;
 assert.equal(b.totalEntries,2);
 assert.equal(b.credits,500);assert.equal(b.debits,200);assert.equal(b.net,300);
 assert.equal(b.totals.evidence.count,1);assert.equal(b.totals.matched.count,1);
 assert.equal(b.unresolved,0);assert.equal(b.balancedFiles,1);assert.equal(b.accounts[0].coverage,"verify-period");
 assert.equal(b.fees,200);assert.equal(b.feesPending,0);
});
test("conflicting active evidence and accounting link are not counted as confirmed",async()=>{
 const d=await mod;
 const b=d.buildMonthlyReconciliation({...blank,imports:[file()],entries:[entry("e",500,{reconciliation_status:"matched",matched_transaction_id:"other"}),entry("f",-200,{reconciliation_status:"ignored"})],bankLinks:[link()]}).bank;
 assert.equal(b.totals.matched.count,0);assert.equal(b.totals.evidence.count,0);assert.equal(b.totals.conflict.count,1);assert.equal(b.totals.ignored.count,1);
});
test("unknown balance, duplicate partial imports and nonbank accounts must not produce consolidated balances",async()=>{
 const d=await mod;
 const a=d.buildMonthlyReconciliation({...blank,accounts:[account,{id:"b",name:"Saldo Vloz",type:"bank"},{id:"c",name:"Banco sem extrato",type:"bank"},{id:"d",name:"Caixa",type:"cash"}],imports:[file(),file({id:"second",duplicate_count:1,opening_balance_cents:null})],entries:[entry("e",500),entry("f",-200),entry("s",100,{import_id:"second"})]}).bank;
 assert.equal(a.accounts.length,2);assert.equal(a.excludedAccounts,2);assert.equal(a.accountsWithoutStatements,1);
 assert.equal(a.accounts[0].arithmetic,"review");assert.equal(a.accounts[0].opening,null);assert.equal(a.accounts[0].closing,null);assert.equal(a.accounts[0].overlap,true);
 assert.equal(a.balancedFiles,1);assert.equal(a.unverifiableFiles,1);
});
test("failed imports and next-month rows cannot inflate current bank totals; next-month rows remain eligible evidence",async()=>{
 const d=await mod;
 const result=d.buildMonthlyReconciliation({...blank,imports:[file(),file({id:"failed",status:"failed"}),file({id:"next",period_start:"2026-12-01",period_end:"2026-12-01"})],entries:[entry("e",500),entry("f",-200),entry("g",300,{import_id:"failed"}),entry("h",1000,{import_id:"next",posted_at:"2026-12-01",description:"CIELO"})],reports:[{id:"cielo",report:report("cielo",{rows:[sale({date:"2026-11-30",net:1000})]})}]});
 assert.equal(result.bank.totalEntries,2);assert.equal(result.bank.unfinishedImports,1);assert.equal(result.bank.unimportedRows,1);assert.equal(result.bank.credits,500);
 assert.equal(result.acquirers.totals.ready.count,1);assert.equal(result.acquirers.totals.ready.cents,1000);
});
test("do not offer a bank deposit twice across different acquirer scopes",async()=>{
 const d=await mod;
 const x=d.buildMonthlyReconciliation({...blank,imports:[file()],entries:[entry("e",500,{description:"CIELO"}),entry("f",-200)],reports:[{id:"r1",report:report("cielo",{rows:[sale()]})},{id:"r2",report:report("cielo",{scope:"00000000000200",rows:[sale()]})}]});
 assert.equal(x.acquirers.totals.ready.count,0);assert.equal(x.acquirers.totals.pending.count,2);
});
test("existing valid acquirer evidence is counted once, changed links are flagged, partial report metadata is not summed",async()=>{
 const d=await mod;
 const args={...blank,imports:[file()],entries:[entry("e",500,{description:"CIELO"}),entry("f",-200)],reports:[{id:"r",report:report("cielo",{rows:[sale()]})}],reportMeta:[{kind:"cielo",period},{kind:"cielo",period:"2026-11-01/2026-11-15"},{kind:"vero",period:"2026-10-01/2026-10-31"}]};
 const x=d.buildMonthlyReconciliation({...args,bankLinks:[link()]});
 assert.equal(x.acquirers.totals.confirmed.count,1);assert.equal(x.acquirers.totals.ready.count,0);assert.equal(x.acquirers.conflicts,0);
 assert.equal(x.acquirers.partialCount,1);assert.deepEqual(x.acquirers.missingKinds,["vero"]);assert.equal(x.acquirers.feeRows[0].gross,520);
 const stale=d.buildMonthlyReconciliation({...args,bankLinks:[link({expected_cents:499})]});
 assert.equal(stale.acquirers.conflicts,1);assert.equal(stale.acquirers.totals.confirmed.count,0);assert.equal(stale.bank.totals.conflict.count,1);
});
test("Vloz allocations never add to bank debit and repeated usage does not inflate amounts",async()=>{
 const d=await mod;
 const c={date:"2026-11-03",kind:"use",amount:300,opening:1000,closing:700,order:"1234567890",invoice:"123456789-0",source:"synthetic",repeated:false};
 const x=d.buildMonthlyReconciliation({...blank,reports:[{id:"r",report:report("vloz-balance",{credits:[c,{...c,repeated:true}]})}],supplierLinks:[{source_key:[scope,c.date,c.order,c.opening,c.closing,c.amount].join("|"),source_date:c.date,applied_cents:100}]});
 assert.equal(x.acquirers.usageCount,1);assert.equal(x.acquirers.usageCents,300);assert.equal(x.acquirers.supplierAllocated,100);assert.equal(x.acquirers.supplierPending,200);assert.equal(x.bank.debits,0);
});
test("CSV cells guard formulas and preserve numeric negatives; server endpoint is read-only and scoped",async()=>{
 const d=await mod;
 assert.equal(d.closeCsvCell("=SUM(A1)"),"\"'=SUM(A1)\"");assert.equal(d.closeCsvCell(-123),"\"-123\"");assert.equal(d.closeCsvCell('a"b'),'"a""b"');
 const s=fs.readFileSync(path.join(__dirname,"../src/features/accounts/monthly-reconciliation.functions.ts"),"utf8");
 assert.match(s,/middleware\(\[requireSupabaseAuth\]\)/);assert.match(s,/\.eq\("company_id",companyId\)/);assert.match(s,/fetchAllRowsConcurrent/);assert.doesNotMatch(s,/\.(insert|update|upsert|delete|rpc)\(/);
});
