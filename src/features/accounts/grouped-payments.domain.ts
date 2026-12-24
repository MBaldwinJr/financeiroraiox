import { normalizedName, type SettlementRow } from "./erp-settlement-evidence.domain.ts";
export type GroupTitle = { id:string;description:string;amount:number;party:string|null;paidDate:string;note:string|null };
export type GroupHistory = { transactionId:string; conflict:boolean; partyName:string|null; document:string|null; erpCode:string|null };
export type GroupReport = { titles:readonly SettlementRow[]; accountId:string|null };
export type GroupOption = { ids:string[]; source:"Mesmo fornecedor"|"Combinação por valor"; sum:number };
const exactReference=(s:string|null)=>String(s??"").normalize("NFKC").toUpperCase().trim().replace(/\s+/g," ");

// Evidence is matched to existing titles, not to a bank debit. A duplicated
// document/amount/party or conflicting import is not corroboration.
export function matchGroupedReport(titles:readonly GroupTitle[], history:readonly GroupHistory[], report:GroupReport|null, accountId:string) {
  const result=new Map<string,SettlementRow>();
  if(!report||(report.accountId&&report.accountId!==accountId))return result;
  const historyById=new Map(history.map(r=>[r.transactionId,r]));
  const reportByKey=new Map<string,SettlementRow[]>();
  const evidenceKey=(date:string,amount:number,document:string)=>JSON.stringify([date,amount,exactReference(document)]);
  for(const row of report.titles){
    if(!row.document)continue;
    const key=evidenceKey(row.date,row.amount,row.document);
    const list=reportByKey.get(key)??[];list.push(row);reportByKey.set(key,list);
  }
  const claims=new Map<number,string[]>();
  const rows=new Map<number,SettlementRow>();
  for(const t of titles){
    const h=historyById.get(t.id);
    if(!h||h.conflict||!h.document)continue;
    const names=[t.party,h.partyName].filter((v):v is string=>!!v).map(normalizedName);
    if(!names.length)continue;
    const matches=(reportByKey.get(evidenceKey(t.paidDate,t.amount,h.document))??[]).filter(r=>!!r.party&&names.every(n=>n===normalizedName(r.party)));
    if(matches.length!==1)continue;
    const row=matches[0];rows.set(row.line,row);claims.set(row.line,[...(claims.get(row.line)??[]),t.id]);
  }
  for(const [line,ids] of claims)if(ids.length===1)result.set(ids[0],rows.get(line)!);
  return result;
}

// Deliberately bounded suggestions; this is not proof of uniqueness. Manual
// selection supports up to 100 titles, including mixed suppliers.
export function suggestGroupedPayments(titles:readonly GroupTitle[],target:number,history:readonly GroupHistory[]=[],limit=12,allowTriples=true){
  if(!Number.isSafeInteger(target)||target<=0)return {options:[] as GroupOption[],limited:false};
  const eligible=titles.filter(t=>Number.isSafeInteger(t.amount)&&t.amount>0&&t.amount<target);
  const byId=new Map(eligible.map(t=>[t.id,t]));
  if(byId.size!==eligible.length)return {options:[] as GroupOption[],limited:true};
  const h=new Map(history.filter(x=>!x.conflict).map(x=>[x.transactionId,x]));
  const out:GroupOption[]=[],seen=new Set<string>();
  let limited=false;
  const add=(ids:string[],source:GroupOption["source"])=>{
    if(ids.length<2||ids.length>100||new Set(ids).size!==ids.length)return;
    const key=[...ids].sort().join("|");
    if(seen.has(key))return;
    const sum=ids.reduce((total,id)=>total+(byId.get(id)?.amount??0),0);
    if(sum!==target)return;
    seen.add(key);
    if(out.length>=limit){limited=true;return;}
    out.push({ids,source,sum});
  };
  const suppliers=new Map<string,string[]>();
  for(const t of eligible){
    const name=normalizedName(t.party??h.get(t.id)?.partyName);
    if(!name)continue;
    suppliers.set(name,[...(suppliers.get(name)??[]),t.id]);
  }
  for(const ids of suppliers.values())add(ids,"Mesmo fornecedor");
  const amounts=new Map<number,number[]>();
  eligible.forEach((t,i)=>amounts.set(t.amount,[...(amounts.get(t.amount)??[]),i]));
  // Exact pairs. Stop after cap; no arbitrary choice is made.
  outer:for(let i=0;i<eligible.length;i++)for(const j of amounts.get(target-eligible[i].amount)??[]){
    if(j<=i)continue;
    add([eligible[i].id,eligible[j].id],"Combinação por valor");
    if(limited)break outer;
  }
  // Triples only on bounded candidate lists; the manual picker remains usable.
  if(allowTriples&&eligible.length<=120&&!limited){
    outer:for(let i=0;i<eligible.length;i++)for(let j=i+1;j<eligible.length;j++){
      for(const k of amounts.get(target-eligible[i].amount-eligible[j].amount)??[]){
        if(k<=j)continue;
        add([eligible[i].id,eligible[j].id,eligible[k].id],"Combinação por valor");
        if(limited)break outer;
      }
    }
  }else if(eligible.length>120||!allowTriples)limited=true;
  return {options:out,limited};
}

export function groupedSelection(titles:readonly GroupTitle[],ids:ReadonlySet<string>,target:number){
  const rows=titles.filter(t=>ids.has(t.id)), sum=rows.reduce((total,t)=>total+t.amount,0);
  return {rows,sum,difference:target-sum,exact:ids.size===rows.length&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.length>=2&&rows.length<=100&&Number.isSafeInteger(sum)&&sum===target};
}
