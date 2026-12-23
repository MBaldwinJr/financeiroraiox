import {buildVlozUsageUnits,reconcileAcquirers,reconcileBankDeposits,summarizeAcquirerFees,type Report} from "./acquirer-reconciliation.domain.ts";
import {nonOperatingMovement,type BankLayout} from "./statement-pdf-layouts.ts";
import {statementMonthBounds} from "./statement-history.ts";

export type CloseAccount={id:string;name:string;type:string};
export type CloseImport={id:string;bank_account_id:string;period_start:string|null;period_end:string|null;opening_balance_cents:number|null;closing_balance_cents:number|null;entries_count:number;duplicate_count:number;credit_total_cents:number;debit_total_cents:number;status:string};
export type CloseEntry={id:string;import_id:string;bank_account_id:string;posted_at:string;description:string;amount_cents:number;balance_cents:number|null;reference:string|null;reconciliation_status:string;grouped_transaction_count?:number;matched_transaction_id:string|null;fee_transaction_id:string|null;fee_type:string|null};
export type CloseReport={id:string;report:Report};
export type CloseReportMeta={kind:Report["kind"];period:string};
export type CloseBankLink={bank_entry_id:string;source_key:string;period:string;scope:string;provider:string;source_date:string;expected_cents:number};
export type CloseSupplierLink={source_key:string;source_date:string;applied_cents:number};

export const isBankAccount=(a:CloseAccount)=>a.type!=="cash"&&a.type!=="supplier_credit"&&!/\bvloz\b/i.test(a.name);
const shift=(date:string,n:number)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);
const validDate=(v:string|null):v is string=>!!v&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v));
const add=(arr:readonly number[])=>arr.reduce((a,b)=>a+b,0);
const periodOverlaps=(period:string,start:string,end:string)=>{
  const [a,b]=period.split("/");
  return validDate(a)&&validDate(b)&&a<=end&&b>=start&&a<=b;
};
type CountValue={count:number;cents:number};
type BankState="matched"|"evidence"|"ignored"|"pending"|"conflict";
type AcqState="confirmed"|"ready"|"review"|"pending"|"destination"|"adjustment";
function bucket<T extends string>(keys:readonly T[]):Record<T,CountValue>{return Object.fromEntries(keys.map(k=>[k,{count:0,cents:0}])) as Record<T,CountValue>;}
function increment<T extends string>(b:Record<T,CountValue>,k:T,v:number){b[k].count++;b[k].cents+=v;}
const BANK_STATES=["matched","evidence","ignored","pending","conflict"] as const;
const ACQ_STATES=["confirmed","ready","review","pending","destination","adjustment"] as const;

export function summarizeBankMonth(args:{month:string;accounts:readonly CloseAccount[];imports:readonly CloseImport[];entries:readonly CloseEntry[];bankLinks:readonly CloseBankLink[]}){
  const {start,end}=statementMonthBounds(args.month);
  const bankAccounts=args.accounts.filter(isBankAccount);
  const accountIds=new Set(bankAccounts.map(a=>a.id));
  const imports=args.imports.filter(i=>accountIds.has(i.bank_account_id)&&i.status==="imported");
  const byImport=new Map(imports.map(i=>[i.id,i]));
  const bankEntries=args.entries.filter(e=>byImport.get(e.import_id)?.bank_account_id===e.bank_account_id);
  const monthEntries=bankEntries.filter(e=>e.posted_at>=start&&e.posted_at<=end);
  const seen=new Set<string>(), repeated=new Set<string>();
  for(const e of monthEntries){if(seen.has(e.id))repeated.add(e.id);seen.add(e.id);}
  if(repeated.size)throw new Error("Movimentos repetidos durante a consulta. Atualize o fechamento.");
  const links=new Map(args.bankLinks.map(l=>[l.bank_entry_id,l]));
  const classify=(e:CloseEntry):BankState=>{
    const link=links.get(e.id);
    const posted=e.reconciliation_status==="matched";
    if(link){
      // Evidence is separate from an accounting match; never count a bank row twice.
      if(posted||e.reconciliation_status!=="unmatched"||e.matched_transaction_id||e.fee_transaction_id||link.expected_cents!==e.amount_cents||e.amount_cents<=0)return "conflict";
      return "evidence";
    }
    if(posted)return (e.matched_transaction_id||e.fee_transaction_id||(e.grouped_transaction_count??0)>=2)?"matched":"conflict";
    if(e.reconciliation_status==="ignored"&&!e.matched_transaction_id&&!e.fee_transaction_id)return "ignored";
    if(e.reconciliation_status!=="unmatched"||e.matched_transaction_id||e.fee_transaction_id)return "conflict";
    return "pending";
  };
  const totals=bucket(BANK_STATES);
  let credits=0,debits=0,fees=0,feesPending=0;
  const accounts=bankAccounts.map(a=>{
    const rows=monthEntries.filter(e=>e.bank_account_id===a.id);
    const fileIds=new Set(rows.map(e=>e.import_id));
    const files=imports.filter(i=>i.bank_account_id===a.id&&(fileIds.has(i.id)||validDate(i.period_start)&&validDate(i.period_end)&&i.period_start<=end&&i.period_end>=start));
    const states=bucket(BANK_STATES);
    let credit=0,debit=0,bankFees=0,pendingFee=0,special=0;
    for(const e of rows){
      const state=classify(e);
      increment(states,state,Math.abs(e.amount_cents));increment(totals,state,Math.abs(e.amount_cents));
      if(e.amount_cents>0)credit+=e.amount_cents;else debit-=e.amount_cents;
      if(e.amount_cents<0&&e.fee_type){bankFees-=e.amount_cents;if(state!=="matched")pendingFee-=e.amount_cents;}
      if(state==="pending"&&nonOperatingMovement(e.description))special++;
    }
    credits+=credit;debits+=debit;fees+=bankFees;feesPending+=pendingFee;
    // The stored dates are first/last movement dates, not always the declared
    // statement window. Balance check applies only to the imported file(s).
    const relevantFiles=files.map(i=>{
      const inside=validDate(i.period_start)&&validDate(i.period_end)&&i.period_start>=start&&i.period_end<=end;
      const storedRows=rows.filter(e=>e.import_id===i.id);
      const valuesKnown=i.opening_balance_cents!=null&&i.closing_balance_cents!=null;
      // Imported totals and row totals must agree. Duplicates or boundary-spanning
      // imports make a month-only balance check unsafe.
      const rowCredit=add(storedRows.filter(e=>e.amount_cents>0).map(e=>e.amount_cents));
      const rowDebit=add(storedRows.filter(e=>e.amount_cents<0).map(e=>-e.amount_cents));
      const complete=inside&&i.duplicate_count===0&&storedRows.length===i.entries_count&&rowCredit===i.credit_total_cents&&rowDebit===i.debit_total_cents;
      const difference=complete&&valuesKnown?i.closing_balance_cents!-i.opening_balance_cents!-rowCredit+rowDebit:null;
      return {id:i.id,start:i.period_start,end:i.period_end,opening:complete?i.opening_balance_cents:null,closing:complete?i.closing_balance_cents:null,difference,complete,duplicateCount:i.duplicate_count};
    });
    const single=relevantFiles.length===1?relevantFiles[0]:null;
    const multi=relevantFiles.length>1;
    const overlap=multi&&relevantFiles.some((f,j)=>relevantFiles.some((g,k)=>j!==k&&(!f.start||!f.end||!g.start||!g.end||f.start<=g.end&&g.start<=f.end)));
    // Do not add different period balances across accounts or across files.
    // Multi-file accounts always require reviewing continuity, even if files
    // close individually.
    return {id:a.id,name:a.name,files:relevantFiles,rows:rows.length,credit,debit,net:credit-debit,states,bankFees,pendingFee,special,
      opening:single?.opening??null,closing:single?.closing??null,arithmetic:files.length===0?"missing":relevantFiles.some(f=>f.difference!==null&&f.difference!==0)?"difference":multi?"review":single?.difference===0?"balanced":"review",
      overlap,coverage:single?.start===start&&single?.end===end?"movement-bounds":"verify-period"};
  });
  const unresolved=accounts.reduce((n,a)=>n+a.states.pending.count+a.states.conflict.count,0);
  const fileCount=accounts.reduce((n,a)=>n+a.files.length,0);
  const unimportedRows=args.entries.filter(e=>e.posted_at>=start&&e.posted_at<=end&&!byImport.has(e.import_id)).length;
  const unfinishedImports=args.imports.filter(i=>accountIds.has(i.bank_account_id)&&i.status!=="imported"&&(validDate(i.period_start)&&validDate(i.period_end)&&i.period_start<=end&&i.period_end>=start||args.entries.some(e=>e.import_id===i.id&&e.posted_at>=start&&e.posted_at<=end))).length;
  return {accounts,totals,credits,debits,net:credits-debits,fees,feesPending,totalEntries:monthEntries.length,unresolved,fileCount,unimportedRows,unfinishedImports,
    accountsWithoutStatements:accounts.filter(a=>!a.files.length).length,balancedFiles:accounts.flatMap(a=>a.files).filter(f=>f.difference===0).length,
    differentFiles:accounts.flatMap(a=>a.files).filter(f=>f.difference!==null&&f.difference!==0).length,
    unverifiableFiles:accounts.flatMap(a=>a.files).filter(f=>f.difference===null).length,
    excludedAccounts:args.accounts.filter(a=>!isBankAccount(a)).length,
    // Only completed imports are candidate evidence, with the three-day lag.
    bankLayouts:bankAccounts.map(a=>({bank:a.name,opening:null,closing:null,warnings:[],rows:bankEntries.filter(e=>e.bank_account_id===a.id&&e.posted_at>=start&&e.posted_at<=shift(end,3)).map(e=>({date:e.posted_at,description:e.description,amount:e.amount_cents,balance:e.balance_cents,reference:e.reference,source:e.id,accountId:a.id,importId:e.import_id,reconciliationStatus:e.reconciliation_status}))} satisfies BankLayout)).filter(b=>b.rows.length),
  };
}

export function summarizeAcquirerMonth(args:{month:string;reports:readonly CloseReport[];reportMeta?:readonly CloseReportMeta[];banks:readonly BankLayout[];bankLinks:readonly CloseBankLink[];supplierLinks:readonly CloseSupplierLink[]}){
  const {start,end}=statementMonthBounds(args.month),period=start+"/"+end;
  const meta=args.reportMeta??args.reports.map(r=>({kind:r.report.kind,period:r.report.period}));
  const exact=args.reports.filter(r=>r.report.period===period);
  const partialCount=meta.filter(r=>periodOverlaps(r.period,start,end)&&r.period!==period).length;
  const scopes=[...new Set(exact.map(r=>r.report.scope.split(":")[0]))];
  const scopeAudit=scopes.map(scope=>{
    const sources=exact.filter(r=>r.report.scope.split(":")[0]===scope);
    const reports=sources.map(r=>r.report);
    const audit=reconcileAcquirers(reports);
    const matches=reconcileBankDeposits(reports,args.banks).filter(m=>m.date>=start&&m.date<=end);
    return {scope,audit,matches,sources,fees:summarizeAcquirerFees(audit)};
  });
  // The same bank credit can never be offered twice across CNPJ scopes.
  const claimCount=new Map<string,number>();
  for(const s of scopeAudit)for(const m of s.matches)if(m.bankEntryId)claimCount.set(m.bankEntryId,(claimCount.get(m.bankEntryId)??0)+1);
  const activeBySource=new Map(args.bankLinks.filter(l=>l.period===period).map(l=>[l.scope+"|"+l.source_key,l]));
  const usedIds=new Set(args.bankLinks.map(l=>l.bank_entry_id));
  const validLinks=new Set<string>();
  const totals=bucket(ACQ_STATES);
  const providerMap=new Map<string,Record<AcqState,CountValue>>();
  const addProvider=(provider:string,state:AcqState,value:number)=>{
    const b=providerMap.get(provider)??bucket(ACQ_STATES);
    increment(b,state,value);increment(totals,state,value);providerMap.set(provider,b);
  };
  for(const s of scopeAudit)for(const m of s.matches){
    const key=s.scope+"|"+m.key,link=activeBySource.get(key);
    if(link&&m.expected===link.expected_cents&&m.bankEntryId===link.bank_entry_id&&m.status==="sugestão exata"&&m.channel!=="pix"&&m.channel!=="wallet-release"&&claimCount.get(link.bank_entry_id)===1){
      validLinks.add(key);addProvider(m.provider,"confirmed",m.expected);continue;
    }
    let state:AcqState;
    if(m.channel==="wallet-release")state="destination";
    else if(m.expected<=0)state="adjustment";
    else if(link)state="pending";
    else if(m.bankEntryId&&(claimCount.get(m.bankEntryId)!>1||usedIds.has(m.bankEntryId)))state="pending";
    else if(m.status==="sugestão exata"&&m.channel!=="pix"&&m.bankEntryId)state="ready";
    else if(m.status==="revisão individual"||m.status==="sugestão exata"&&m.channel==="pix")state="review";
    else state="pending";
    addProvider(m.provider,state,m.expected);
  }
  const conflicts=[...activeBySource.keys()].filter(k=>!validLinks.has(k)).length;
  const feeMap=new Map<string,{gross:number;fees:number;adjustments:number;adjustmentFees:number}>();
  for(const s of scopeAudit)for(const [name,f] of s.fees){const x=feeMap.get(name)??{gross:0,fees:0,adjustments:0,adjustmentFees:0};x.gross+=f.gross;x.fees+=f.fees;x.adjustments+=f.adjustments;x.adjustmentFees+=f.adjustmentFees;feeMap.set(name,x);}
  const usage=buildVlozUsageUnits(exact);
  const supplierLinks=args.supplierLinks.filter(l=>l.source_date>=start&&l.source_date<=end);
  const allocations=new Map<string,number>();
  for(const l of supplierLinks)allocations.set(l.source_key,(allocations.get(l.source_key)??0)+l.applied_cents);
  const usageKeys=new Set(usage.map(u=>u.key));
  const allocated=usage.reduce((n,u)=>n+Math.min(u.credit.amount,allocations.get(u.key)??0),0);
  const supplierConflicts=[...allocations].filter(([key,cents])=>!usageKeys.has(key)||cents>(usage.find(u=>u.key===key)?.credit.amount??0)).length;
  const vloz=scopeAudit.flatMap(s=>s.audit.balanceReports.map(b=>({scope:s.scope,opening:b.opening,closing:b.closing,plan:b.plan,cashback:b.cashback,used:b.used,difference:b.difference,splitDifference:b.splitDifference,gaps:b.gaps.length,inconsistentRows:b.inconsistentRows.length})));
  const vlozSaleMatches=scopeAudit.flatMap(s=>s.audit.matches);
  const warnings=[...scopeAudit.flatMap(s=>s.audit.warnings),...exact.flatMap(s=>s.report.warnings)];
  return {period,reports:exact.length,partialCount,scopes:scopes.length,providers:[...providerMap].map(([provider,states])=>({provider,states})),totals,conflicts,
    feeRows:[...feeMap].map(([provider,f])=>({provider,...f})),warnings:[...new Set(warnings)],
    vloz,usageCount:usage.length,usageCents:add(usage.map(u=>u.credit.amount)),supplierAllocated:allocated,supplierConflicts,
    supplierPending:add(usage.map(u=>u.credit.amount))-allocated,splitSales:vlozSaleMatches.length,splitSalesPending:vlozSaleMatches.filter(x=>x.status!=="conciliado").length,
    sourceKinds:[...new Set(exact.map(r=>r.report.kind))],
    missingKinds:[...new Set(meta.filter(r=>r.period.split("/")[0]<start).map(r=>r.kind))].filter(k=>!exact.some(r=>r.report.kind===k)),
  };
}

export function buildMonthlyReconciliation(args:{month:string;accounts:readonly CloseAccount[];imports:readonly CloseImport[];entries:readonly CloseEntry[];reports:readonly CloseReport[];reportMeta?:readonly CloseReportMeta[];bankLinks:readonly CloseBankLink[];supplierLinks:readonly CloseSupplierLink[]}){
  const {bankLayouts,...bank}=summarizeBankMonth(args);
  const acquirers=summarizeAcquirerMonth({...args,banks:bankLayouts});
  // This is a diagnostic, not an accounting lock or a certification of coverage.
  return {month:args.month,bank,acquirers};
}

export function closeCsvCell(value:string|number|null){
  const raw=value==null?"":typeof value==="string"&&/^[\s]*[=+\-@\t\r]/.test(value)?"'"+value:String(value);
  return '"'+raw.replace(/"/g,'""')+'"';
}
