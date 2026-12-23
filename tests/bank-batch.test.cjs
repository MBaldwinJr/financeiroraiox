"use strict";
const { test }=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const sql=fs.readFileSync(path.join(root,"supabase/migrations/20261223100000_bank_statement_batch.sql"),"utf8");
const reviewSql=fs.readFileSync(path.join(root,"supabase/migrations/20261223101000_bank_statement_batch_review.sql"),"utf8");
const source=name=>fs.readFileSync(path.join(root,"src/features/accounts",name),"utf8");
test("monthly matching requires eligible paid expenses and one-to-one exact amount and date across all accounts",()=>{
  assert.match(sql,/i\.status='imported'/);
  assert.match(sql,/e\.posted_at>=p_month[\s\S]*?interval '1 month'/);
  assert.match(sql,/t\.status='paid' and t\.kind='expense' and t\.deleted_at is null/);
  assert.match(sql,/t\.date=e\.posted_at and t\.amount_cents=-e\.amount_cents/);
  assert.match(sql,/entry_choices=1 and transaction_choices=1/);
  assert.match(sql,/x\.matched_transaction_id=t\.id or x\.fee_transaction_id=t\.id/);
  assert.match(sql,/state in \('ready','review'\)/);
  assert.match(sql,/transaction_id is not null and evidence is not null then 'ready'/);
  assert.match(sql,/transaction_id is not null then 'review'/);
  assert.match(sql,/fee_type is not null or fee_transaction_id is not null/);
});
test("confirmation is invoker-only, bounded, revalidated, all-or-nothing and never creates expenses",()=>{
  assert.match(sql,/volatile security invoker set search_path = ''/);
  assert.match(sql,/auth\.uid\(\) is null or not coalesce\(migration_stage\.can_write\(p_company_id\),false\)/);
  assert.match(sql,/n<1 or n>100/);
  assert.match(sql,/count\(distinct entry_id\)[\s\S]*count\(distinct transaction_id\)/);
  assert.match(sql,/for update of e[\s\S]*for update of t[\s\S]*preview:=public\.preview_bank_statement_batch/);
  assert.match(sql,/r->>'state'='ready'/);
  assert.match(sql,/update public\.transactions t set bank_account_id=pair\.bank_account_id/);
  assert.match(sql,/reconciliation_status='matched',matched_transaction_id=pair\.transaction_id/);
  assert.match(sql,/matched_by=auth\.uid\(\)/);
  assert.doesNotMatch(sql,/insert into public\.transactions|set amount_cents|security definer/i);
  assert.match(sql,/revoke all on function public\.confirm_bank_statement_batch\(uuid,date,jsonb\) from public, anon/);
});
test("selection starts empty, requires explicit confirmation and follows company-scoped authorization",()=>{
  const ui=source("bank-batch-panel.tsx"),fn=source("bank-batch.functions.ts");
  assert.match(ui,/useState<Set<string>>\(new Set\(\)\)/);
  assert.match(ui,/useState\(false\)/);
  assert.match(ui,/!confirmed\|\|!approved\.length/);
  assert.match(ui,/ready\.slice\(0,100\)/);
  assert.match(fn,/confirmed:z\.literal\(true\)/);
  assert.match(fn,/middleware\(\[requireSupabaseAuth\]\)/);
  assert.match(fn,/p_company_id: data\.companyId/);
});

test("manual review can be individually selected but cannot be mistaken for a strong candidate",()=>{
  assert.match(reviewSql,/r->>'state'='review' and x.reviewed is true/);
  assert.match(reviewSql,/case when pair.reviewed is true then 'manual' else 'suggested' end/);
  assert.match(source("bank-batch-panel.tsx"),/reviewed:r.state==="review"/);
  assert.match(source("bank-batch-panel.tsx"),/Não há seleção automática nesta aba/);
});
