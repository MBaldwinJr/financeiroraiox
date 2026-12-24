import { groupedSelection,suggestGroupedPayments,type GroupHistory,type GroupOption,type GroupTitle } from "./grouped-payments.domain.ts";

export type QueueDebit={entryId:string;importId:string;accountId:string;accountName:string;date:string;description:string;amount:number};
export type QueueTitle=GroupTitle&{accountId:string|null};
export type QueueOption=GroupOption&{shared:boolean};
export type QueueRow={debit:QueueDebit;options:QueueOption[];directAlternative:boolean;competing:boolean;limited:boolean};
export type GroupedQueue={rows:QueueRow[];eligible:number;limited:number;skipped:number;optionCount:number;competing:number;};
const MAX_DEBIT_CANDIDATES=1000;
const TRIPLE_BUDGET=3_000_000;

// Bounded monthly analysis; all proposals are reloaded and validated using
// the ordinary, atomic grouped-payment workflow before the user can confirm.
export function buildGroupedQueue(debits:readonly QueueDebit[],titles:readonly QueueTitle[],history:readonly GroupHistory[]):GroupedQueue{
  const byDay=new Map<string,QueueTitle[]>();
  const ids=new Set<string>();
  for(const t of titles){
    if(ids.has(t.id))throw new Error("Títulos repetidos na fila. Atualize a análise.");
    ids.add(t.id);
    const list=byDay.get(t.paidDate)??[];list.push(t);byDay.set(t.paidDate,list);
  }
  if(new Set(debits.map(d=>d.entryId)).size!==debits.length)throw new Error("Débitos repetidos na fila. Atualize a análise.");
  const groupClaims=new Map<string,Set<string>>();
  const directClaims=new Map<string,Set<string>>();
  const claim=(map:Map<string,Set<string>>,id:string,entryId:string)=>{
    const set=map.get(id)??new Set<string>();set.add(entryId);map.set(id,set);
  };
  const h=new Map(history.map(r=>[r.transactionId,r]));
  const preliminary:{debit:QueueDebit;options:GroupOption[];directAlternative:boolean;limited:boolean}[]=[];
  let budget=TRIPLE_BUDGET,limitedCount=0,skipped=0,optionCount=0;
  for(const d of debits){
    const available=(byDay.get(d.date)??[]).filter(t=>
      Number.isSafeInteger(t.amount)&&t.amount>0&&t.amount<=d.amount&&(!t.accountId||t.accountId===d.accountId));
    const direct=available.filter(t=>t.amount===d.amount);
    for(const t of direct)claim(directClaims,t.id,d.entryId);
    const candidates=available.filter(t=>t.amount<d.amount);
    if(candidates.length>MAX_DEBIT_CANDIDATES){skipped++;limitedCount++;continue;}
    const n=candidates.length,estimated=Math.floor(n*(n-1)/2);
    const allowTriples=n<=120&&estimated<=budget;
    if(allowTriples)budget-=estimated;
    const relevantHistory=candidates.flatMap(t=>{const row=h.get(t.id);return row?[row]:[];});
    const suggestions=suggestGroupedPayments(candidates,d.amount,relevantHistory,12,allowTriples);
    if(suggestions.limited)limitedCount++;
    if(!suggestions.options.length)continue;
    for(const o of suggestions.options)for(const id of o.ids)claim(groupClaims,id,d.entryId);
    optionCount+=suggestions.options.length;
    preliminary.push({debit:d,options:suggestions.options,directAlternative:direct.length>0,limited:suggestions.limited});
  }
  const otherClaim=(map:Map<string,Set<string>>,id:string,entryId:string)=>{
    const set=map.get(id);return !!set&&(set.size>1||!set.has(entryId));
  };
  const rows=preliminary.map(r=>{
    const options=r.options.map(o=>({...o,shared:o.ids.some(id=>otherClaim(groupClaims,id,r.debit.entryId)||otherClaim(directClaims,id,r.debit.entryId))}));
    return {...r,options,competing:r.directAlternative||r.limited||options.length>1||options.some(o=>o.shared)};
  });
  return {rows,eligible:debits.length,limited:limitedCount,skipped,optionCount,competing:rows.filter(r=>r.competing).length};
}

// Only checks the fresh single-debit preview, not the monthly snapshot.
export function freshQueueSelection(titles:readonly GroupTitle[],ids:readonly string[],amount:number){
  const set=new Set(ids);
  return set.size===ids.length&&groupedSelection(titles,set,amount).exact?set:null;
}
export function rankQueueOptions(options:readonly QueueOption[],evidenceIds:ReadonlySet<string>){
  return [...options].sort((a,b)=>Number(a.shared)-Number(b.shared)||
    Number(b.ids.every(id=>evidenceIds.has(id)))-Number(a.ids.every(id=>evidenceIds.has(id)))||
    b.ids.filter(id=>evidenceIds.has(id)).length-a.ids.filter(id=>evidenceIds.has(id)).length||
    a.ids.length-b.ids.length||a.ids.join("|").localeCompare(b.ids.join("|")));
}
