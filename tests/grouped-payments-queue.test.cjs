const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const queue=import("../src/features/accounts/grouped-payments-queue.domain.ts");
const date="2026-11-09";
const d=(entryId,amount,accountId="a",day=date)=>({entryId,amount,accountId,accountName:accountId,date:day,description:entryId,importId:"import"});
const t=(id,amount,accountId=null,day=date,party="Fornecedor A")=>({id,amount,accountId,paidDate:day,party,description:id,note:null});
test("monthly queue finds exact multiple-title candidates without matching accounts/date incorrectly",async()=>{
 const {buildGroupedQueue}=await queue;
 const result=buildGroupedQueue([d("one",300),d("two",400,"b"),d("three",500,"a","2026-11-10")],
   [t("1",100,"a"),t("2",200,"a"),t("3",400,"b"),t("4",200,"a","2026-11-10"),t("5",300,"a","2026-11-10")],[]);
 assert.equal(result.eligible,3);
 assert.deepEqual(result.rows.map(r=>r.debit.entryId),["one","three"]);
 for(const r of result.rows){assert.equal(r.options.length,1);assert.equal(r.options[0].sum,r.debit.amount);assert.equal(r.competing,false);}
});
test("monthly queue flags competing group claims across accounts and a direct alternative",async()=>{
 const {buildGroupedQueue}=await queue;
 const rows=[d("one",300),d("two",300,"b"),d("single",100,"a")];
 const titles=[t("1",100),t("2",200),t("3",300,"a")];
 const r=buildGroupedQueue(rows,titles,[]);
 assert.equal(r.rows.length,2);
 assert.equal(r.competing,2);
 assert.ok(r.rows.every(row=>row.options.some(o=>o.shared)));
 assert.equal(r.rows.find(row=>row.debit.entryId==="one").directAlternative,true);
 assert.equal(r.rows.find(row=>row.debit.entryId==="two").directAlternative,false);
});
test("monthly queue alerts truncated and oversized candidate sets instead of suggesting exhaustive uniqueness",async()=>{
 const {buildGroupedQueue}=await queue;
 const a=buildGroupedQueue([d("e",20)],[...Array.from({length:150},(_,i)=>t(String(i),10))],[]);
 assert.equal(a.rows[0].limited,true);assert.equal(a.rows[0].options.length,12);assert.equal(a.competing,1);
 const b=buildGroupedQueue([d("e",20)],Array.from({length:1001},(_,i)=>t(String(i),10)),[]);
 assert.equal(b.rows.length,0);assert.equal(b.skipped,1);assert.equal(b.limited,1);
 assert.throws(()=>buildGroupedQueue([d("e",20)],[t("x",10),t("x",10)],[]),/repetidos/);
});
test("fresh preview must still contain the exact selection; no stale proposal can preselect",async()=>{
 const {freshQueueSelection}=await queue;
 assert.equal(freshQueueSelection([t("a",10),t("b",20)],["a","b"],30)?.size,2);
 assert.equal(freshQueueSelection([t("a",10)],["a","b"],30),null);
 assert.equal(freshQueueSelection([t("a",10),t("b",21)],["a","b"],30),null);
 assert.equal(freshQueueSelection([t("a",10)],["a","a"],20),null);
});
test("queue ranks non-competing options then corroborated titles; never confirms",async()=>{
 const {rankQueueOptions}=await queue;
 const base={source:"Combinação por valor",sum:30};
 const options=[{...base,ids:["a","b"],shared:true},{...base,ids:["c","d"],shared:false},{...base,ids:["e","f"],shared:false}];
 assert.deepEqual(rankQueueOptions(options,new Set(["a","b","e","f"])).map(o=>o.ids.join("")),["ef","cd","ab"]);
 const migration=fs.readFileSync("supabase/migrations/20261224163003_grouped_payments_monthly_queue.sql","utf8");
 assert.match(migration,/security invoker/);
 assert.match(migration,/migration_stage.is_member\(p_company_id\)/);
 assert.match(migration,/migration_stage.group_payment_eligible\(p_company_id,e.id\)/);
 assert.match(migration,/l.revoked_at is null/);
 assert.doesNotMatch(migration,/\b(insert into|update public|delete from)\b/i);
});
