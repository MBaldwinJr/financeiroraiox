"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const mod=import("../src/features/accounts/agne-540.domain.ts");
const c=(x,text)=>({x,text:String(text)});
const at=(seq,party,document,installment,gross,net,day="12",kind="N P")=>[c(19.9,"DPL"),c(51.4,seq),c(79.4,party),c(239.2,document),...(installment===""?[]:[c(272.1,installment)]),c(292,"08/10/2026"),c(340.2,"12/11/2026"),c(396.9,day+"/11/2026"),c(456,gross),c(513,net),c(553,kind)];
const head=[c(19.9,"Doc"),c(34,"Sequência"),c(79.4,"Fornecedor/Banco"),c(232.5,"Número"),c(275,"D"),c(292,"Emissão"),c(340.2,"Dt.Vencto"),c(396.9,"Dt.Pagto"),c(441.7,"Valor Bruto"),c(497.1,"Valor Líquido"),c(547.1,"Tp"),c(561.3,"TpPg")];
const title=[c(19.9,"Relatório de Duplicatas Pagas"),c(397,"Período: 01/11/2026 à 30/11/2026")];
const footer=[c(19.9,"Relatório: [540]"),c(272,"Usuário: TESTE")];
const company=[c(19.9,"Empresa: TODAS")];
const cheque=[c(19.9,"CHQ"),c(79.4,"(756)777-FORNECEDOR SINTÉTICO"),c(251,"0007"),c(292,"15/10/2026"),c(340.2,"20/11/2026"),c(403,"250,00"),c(439,"_________"),c(486,"0,00"),c(513,"250,00")];
const total=(gross,net)=>[c(283,"Total Geral"),c(440,gross),c(497,net)];
const base=[title,head,company,at("00001","100 - FORNECEDOR TESTE","001234","1","1.100,00","1.000,00"),at("00002","200 - FORNECEDOR B","222","A","300,00","305,00","13"),cheque,total("1.650,00","1.555,00"),footer];

test("report 540 recognizes full month, gross/net, sequence and separate cheques",async()=>{
 const m=await mod,r=m.parseAgne540([base],"2026-11");
 assert.equal(r.titles.length,2);assert.equal(r.cheques.length,1);assert.equal(r.gross,165000);assert.equal(r.net,155500);
 assert.equal(r.reductions,10000);assert.equal(r.additions,500);assert.equal(r.adjusted,2);
 assert.equal(r.titles[0].amount,100000);assert.equal(r.titles[0].gross,110000);
 assert.equal(r.titles[0].sequence,"00001");assert.equal(r.titles[0].document,"001234");assert.equal(r.titles[0].bankReference,"");
 assert.equal(r.cheques[0].number,"0007");assert.equal(r.cheques[0].dueAt,"2026-11-20");assert.equal(r.cheques[0].bankCode,"756");assert(!("date" in r.cheques[0]));
});
test("merged supplier/document, blank installment, and zero net are handled without guessing payment dates",async()=>{
 const m=await mod;
 let merged=at("1","200 - COOPERATIVA TESTE123456 (2/12)","", "2","100,00","0,00").filter(x=>x.x!==239.2);
 const row=at("2","300 - EMPRESA TESTE","00003","","100,00","110,00");
 const r=m.parseAgne540([[title,head,company,merged,row,total("200,00","110,00"),footer]],"2026-11");
 assert.equal(r.titles[0].party,"COOPERATIVA TESTE");assert.equal(r.titles[0].document,"123456 (2/12)");assert.equal(r.titles[0].amount,0);
 assert.equal(r.titles[1].installment,"");
});
test("rejects bad totals, incomplete period, repeated sequence, wrong layout and wrong report",async()=>{
 const m=await mod;
 assert.throws(()=>m.parseAgne540([base],"2026-10"),/período/);
 assert.throws(()=>m.parseAgne540([base.filter(r=>r!==base[5])],"2026-11"),/total geral/);
 assert.throws(()=>m.parseAgne540([[...base.slice(0,6),total("1.650,01","1.555,00"),footer]],"2026-11"),/total geral/);
 const duplicated=[title,head,company,base[3],base[3],total("2.200,00","2.000,00"),footer];
 assert.throws(()=>m.parseAgne540([duplicated],"2026-11"),/repetida/);
 const wrongHead=head.map((x,i)=>i===3?{...x,x:260}:x);
 assert.throws(()=>m.parseAgne540([[title,wrongHead,...base.slice(2)]],"2026-11"),/posição/);
 assert.throws(()=>m.parseAgne540([base.slice(0,-1)],"2026-11"),/540/);
});
const debit=(id,date,amount,state="review",accountId="a")=>({entryId:id,accountId,accountName:"Banco teste",importId:"i",date,description:"DEBITO",amountCents:-amount,bankReference:null,state});
const candidate=(b)=>({...b,transactionId:"tx",partyName:null,partyDocument:null,erpParty:"FORNECEDOR TESTE",erpDocument:"001234",erpConflict:false});
test("searches net only across every imported debit; bank-only evidence never becomes an ERP link",async()=>{
 const m=await mod,r=m.parseAgne540([base],"2026-11"),a=debit("a","2026-11-12",100000),b=debit("b","2026-11-13",30500,"unmatched");
 const results=m.compareAgne540(r,[a,b,debit("gross","2026-11-12",110000)],[candidate(a)],null);
 assert.equal(results[0].status,"revisar");assert.equal(results[0].evidence.status,"parcial");
 assert.equal(results[1].status,"sem-vinculo-erp");assert.equal(results[1].evidence,null);
 assert.equal(m.compareAgne540(r,[debit("gross","2026-11-12",110000)],[],null)[0].status,"sem-debito");
 assert.equal(m.compareAgne540(r,[debit("special","2026-11-12",100000,"special")],[],null)[0].status,"especial");
 assert.equal(m.compareAgne540(r,[debit("matched","2026-11-12",100000,"matched")],[],null)[0].status,"ja-conciliado");
});
test("ambiguity includes unmatched, special and already-conciliated debits, and competing titles",async()=>{
 const m=await mod,r=m.parseAgne540([base],"2026-11"),a=debit("a","2026-11-12",100000);
 assert.equal(m.compareAgne540(r,[a,debit("same","2026-11-12",100000,"special","b")],[candidate(a)],null)[0].status,"ambiguo");
 assert.equal(m.compareAgne540({...r,titles:[r.titles[0],{...r.titles[0],sequence:"99"}]},[a],[candidate(a)],"a")[0].status,"ambiguo");
 assert.equal(m.compareAgne540(r,[a,debit("same","2026-11-12",100000,"special","b")],[candidate(a)],"a")[0].status,"revisar");
});
test("PDF is local and debit inventory is authenticated, read-only, company scoped",()=>{
 const sql=fs.readFileSync("supabase/migrations/20261223163000_agne_540_debit_preview.sql","utf8");
 assert.match(sql,/stable security invoker/);assert.match(sql,/is_member\(p_company_id\)/);assert.match(sql,/e.company_id=p_company_id/);assert.match(sql,/i.status='imported'/);
 assert.match(sql,/'debits',[\s\S]*?filter\(where amount_cents<0\)/);assert.match(sql,/supplier_credit/);assert.doesNotMatch(sql,/insert into|update public\.|delete from|security definer/i);
 const ui=fs.readFileSync("src/features/accounts/agne-540-review-panel.tsx","utf8");
 assert.doesNotMatch(ui,/useServerFn|\.rpc\(|fetch\(|confirmBankBatch/);
 const pdf=fs.readFileSync("src/features/accounts/agne-540-pdf.ts","utf8");assert.match(pdf,/stopAtErrors:true/);assert.match(pdf,/task.destroy\(\)/);
});
