"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const d=import("../src/features/accounts/erp-settlement-evidence.domain.ts");
const report={line:2,date:"2026-11-12",amount:123456,party:"Distribuidora São João",document:"00012345",taxId:"",bankReference:"001234-9"};
const candidate={entryId:"e",accountId:"a",accountName:"Conta A",date:report.date,amountCents:-123456,transactionId:"t",partyName:null,partyDocument:null,erpParty:"Distribuidora Sao Joao",erpDocument:"00012345",erpConflict:false,bankReference:"001234-9"};
test("payment dates and currency require valid dates and exact whole cents",(async()=>{
 const m=await d;
 for(const v of ["12/11/2026","2026-11-12"])assert.equal(m.parseSettlementDate(v),report.date);
 assert.equal(m.parseSettlementDate("31/11/2026"),null);assert.equal(m.parseSettlementDate("11/12/26"),null);
 for(const v of ["R$ 1.234,56","1234.56",1234.56,"-1.234,56"])assert.equal(m.parseSettlementAmount(v),123456);
 for(const v of ["1.234","1,234","0",1.001,"texto"])assert.equal(m.parseSettlementAmount(v),null);
}));
test("column mapping and month scope are explicit; text preserves identifiers",async()=>{
 const m=await d;
 const headers=["Data da baixa","Valor pago","Fornecedor","Documento ERP","CPF/CNPJ","Referência bancária"];
 const map=m.suggestFieldMap(headers);assert.equal(m.validFieldMap(map,6),true);
 assert.equal(m.validFieldMap({...map,party:0},6),false);
 assert.equal(m.suggestFieldMap(["Data","Valor"]).date,null);
 const r=m.parseSettlementGrid([["12/11/2026","1.234,56",report.party,report.document,"",report.bankReference],["01/12/2026","1.234,56",report.party],["12/11/2026","1.234,56","","","123",""],["","","","","",""]],map,"2026-11");
 assert.equal(r.valid.length,1);assert.equal(r.valid[0].document,"00012345");assert.equal(r.invalid.length,2);
});
test("coincidences require corroboration on ERP and bank sides and a scoped account",async()=>{
 const m=await d;
 const run=(r,c,a="a")=>m.compareSettlementEvidence([r],[c],a)[0];
 assert.equal(run(report,candidate).status,"coincidencias");
 assert.equal(run(report,candidate,null).status,"parcial");
 assert.equal(run(report,{...candidate,bankReference:null}).status,"parcial");
 assert.equal(run({...report,party:"",document:"001234-9",bankReference:""},candidate).status,"divergencia");
 assert.equal(run({...report,party:"",document:"",bankReference:""},candidate).status,"data-valor");
 assert.equal(run(report,{...candidate,erpConflict:true}).status,"divergencia");
 assert.equal(run(report,{...candidate,bankReference:"1234-9"}).status,"divergencia");
 assert.equal(run(report,{...candidate,accountId:"b"}).status,"sem-candidato");
 assert.equal(run(report,{...candidate,amountCents:123456}).status,"sem-candidato");
 assert.equal(run({...report,bankReference:"0000"},{...candidate,bankReference:"0000"}).status,"parcial");
});
test("duplicates and multiple candidates never corroborate",async()=>{
 const m=await d;
 assert.equal(m.compareSettlementEvidence([report],[candidate,{...candidate,entryId:"e2",accountId:"b"}],null)[0].status,"ambiguo");
 assert(m.compareSettlementEvidence([report,{...report,line:3}],[candidate],"a").every(r=>r.status==="ambiguo"&&r.entryId===null));
});
test("historical context and report comparison do not mutate financial data",()=>{
 const sql=fs.readFileSync("supabase/migrations/20261223130000_erp_batch_context.sql","utf8");
 assert.match(sql,/stable security invoker/g);assert.match(sql,/migration_stage.is_member/);assert.match(sql,/j.status='completed'/);assert.match(sql,/j.processed=j.total/);
 assert.match(sql,/occurrence:/);assert.match(sql,/extensions.digest/);assert.match(sql,/coalesce\(t.paid_at,t.date\)=e.posted_at/);
 assert.doesNotMatch(sql,/insert into|update public\.|delete from|security definer/i);
 assert.match(sql,/revoke all on function public.preview_erp_batch_context\(uuid,date\) from public, anon/);
 const panel=fs.readFileSync("src/features/accounts/erp-settlement-evidence-panel.tsx","utf8");
 assert.doesNotMatch(panel,/useServerFn|\.rpc\(|fetch\(|confirmBankBatch/);
});
test("optimized previews retain one-to-one matching and fingerprint identity without row mutations",()=>{
 const bank=fs.readFileSync("supabase/migrations/20261223130200_bank_batch_preview_performance.sql","utf8");
 const erp=fs.readFileSync("supabase/migrations/20261223130100_erp_batch_context_performance.sql","utf8");
 assert.match(bank,/linked as materialized/);assert.match(bank,/matched_transaction_id/);assert.match(bank,/fee_transaction_id/);
 assert.match(bank,/payment_date=e.posted_at and t.amount_cents=-e.amount_cents/);assert.match(bank,/entry_choices=1 and transaction_choices=1/);
 assert.match(erp,/hashes as materialized/);assert.match(erp,/t.fingerprint=r.fingerprint/);assert.match(erp,/occurrence=1/);
 for(const sql of [bank,erp]){assert.match(sql,/stable security invoker/);assert.match(sql,/is_member/);assert.doesNotMatch(sql,/insert into|update public\.|delete from|security definer/i);}
});
test("CSV preserves Brazilian accents and leading zeros in UTF-8 and Windows-1252",async()=>{
 const m=await d,XLSX=require("xlsx");
 const utf=new TextEncoder().encode("Fornecedor;Documento ERP\nSão João;00012345").buffer;
 const cp=Uint8Array.from(Buffer.from("Fornecedor;Documento ERP\nSão João;00012345","latin1")).buffer;
 for(const bytes of [utf,cp]){
  const wb=XLSX.read(m.decodeSettlementCsv(bytes),{type:"string",raw:true,cellDates:false});
  const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{header:1,raw:false,defval:""});
  assert.deepEqual(rows[1],["São João","00012345"]);
 }
});
