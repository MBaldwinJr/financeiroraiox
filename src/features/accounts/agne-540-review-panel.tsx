import {useMemo,useState} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {formatBRL} from "@/lib/money";
import {agneBankLabels,compareAgne540,type AgneReport,type AgneBankReview,type AgneBankStatus,type ReportDebit} from "./agne-540.domain";
import {normalizedName,type CandidateForEvidence,type SettlementComparison} from "./erp-settlement-evidence.domain";
import type {GroupReport} from "./grouped-payments.domain";
import {closeCsvCell} from "./monthly-reconciliation.domain";

const dateLabel=(d:string)=>d.split("-").reverse().join("/");
const moneyDelta=(n:number)=>n>0?"+"+formatBRL(n):formatBRL(n);
const pageSize=20;
export function Agne540ReviewPanel({report,debits,candidates,onResult,onGroupedReport,onOpenBank,disabled}:{report:AgneReport;debits:ReportDebit[];candidates:CandidateForEvidence[];onResult:(v:SettlementComparison[])=>void;onGroupedReport:(report:GroupReport|null)=>void;onOpenBank:(accountId:string,importId:string)=>void;disabled:boolean}){
 const [account,setAccount]=useState(""),[confirmed,setConfirmed]=useState(false),[result,setResult]=useState<AgneBankReview[]|null>(null);
 const [status,setStatus]=useState<AgneBankStatus|"">(""),[adjustments,setAdjustments]=useState(false),[search,setSearch]=useState(""),[page,setPage]=useState(0);
 const accounts=useMemo(()=>Array.from(new Map(debits.map(r=>[r.accountId,r.accountName])).entries()).sort((a,b)=>a[1].localeCompare(b[1])),[debits]);
 function reset(){setConfirmed(false);setResult(null);setPage(0);setSearch("");setStatus("");setAdjustments(false);onResult([]);onGroupedReport(null);}
 function analyze(){
  if(!confirmed||disabled)return;
  const r=compareAgne540(report,debits,candidates,account||null);
  setResult(r);setPage(0);setStatus("");setSearch("");setAdjustments(false);
  onResult(r.flatMap(x=>x.evidence?[x.evidence]:[]));
  onGroupedReport({titles:report.titles.filter(t=>t.amount>0),accountId:account||null});
 }
 const filtered=useMemo(()=>result?.filter(r=>(!status||r.status===status)&&(!adjustments||r.title.gross!==r.title.amount)&&(!search||normalizedName([r.title.party,r.title.supplierCode,r.title.sequence,r.title.document,r.title.installment,r.title.date,formatBRL(r.title.amount),r.bank?.accountName,r.bank?.description].join(" ")).includes(normalizedName(search))))??[],[result,status,adjustments,search]);
 const pages=Math.max(1,Math.ceil(filtered.length/pageSize));
 const counts=Object.keys(agneBankLabels).map(k=>[k, result?.filter(r=>r.status===k).length??0] as const);
 function exportReview(){
  if(!result)return;
  const header=["Tipo","Linha","Página","Sequência AGNE","Código fornecedor","Fornecedor","Documento","Parcela","Emissão","Vencimento","Data baixa","Bruto (centavos)","Líquido (centavos)","Variação (centavos)","Tipo de pagamento","Banco cheque (código)","Conta candidata","Descrição bancária","Referência bancária","Resultado","Coincidências ERP","Divergências ERP","Débitos possíveis","Títulos concorrentes"];
  const lines=[header,...result.map(r=>{const t=r.title,b=r.bank;return ["DPL",t.line,t.page,t.sequence,t.supplierCode,t.party,t.document,t.installment,t.issuedAt,t.dueAt,t.date,t.gross,t.amount,t.amount-t.gross,t.paymentType,"",b?.accountName??"",b?.description??"",b?.bankReference??"",agneBankLabels[r.status],r.evidence?.matches.join(", ")??"",r.evidence?.conflicts.join(", ")??"",r.possibleDebits,r.possibleTitles];}),...report.cheques.map(c=>["CHQ",c.line,c.page,"","",c.supplier,c.number,"",c.issuedAt,c.dueAt,"",c.nominal,c.net,c.net-c.nominal,"",c.bankCode,"","","","Cheque sem data de baixa — conferir","","","",""])];
  const url=URL.createObjectURL(new Blob(["\ufeff"+lines.map(r=>r.map(closeCsvCell).join(";")).join("\r\n")],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download="AGNE-540-analise-"+report.start.slice(0,7)+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }
 return <div className="space-y-3 rounded-lg border p-3">
  <div className="flex flex-wrap gap-2 justify-between items-baseline"><h3 className="font-medium">AGNE · Duplicatas Pagas (540)</h3><span className="text-xs text-primary">Totais conferidos com o PDF</span></div>
  <p className="text-xs text-muted-foreground">{dateLabel(report.start)} a {dateLabel(report.end)} · Empresa no relatório: {report.companyScope} · {report.titles.length} duplicatas · {report.cheques.length} cheques.</p>
  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{[["Bruto declarado",report.gross],["Líquido declarado",report.net],["Reduções",report.reductions],["Acréscimos",report.additions]].map(([name,v])=><div key={name} className="rounded border p-2"><div className="text-xs text-muted-foreground">{name}</div><div className="font-semibold tabular-nums">{formatBRL(Number(v))}</div></div>)}</div>
  <p className="text-xs text-muted-foreground">{report.adjusted} duplicatas com variação entre bruto e líquido. A diferença não é classificada como desconto, juros ou taxa automaticamente. Somente o líquido registrado é pesquisado no extrato; o relatório não comprova a saída da conta.</p>
  {report.cheques.length>0&&<details className="rounded border border-amber-500/40 p-2"><summary className="cursor-pointer text-sm">{report.cheques.length} cheques para conferência · {formatBRL(report.cheques.reduce((s,c)=>s+c.net,0))}</summary>
   <p className="text-xs text-amber-500 pt-2">O relatório não informa uma data de baixa válida para estes cheques. Não foram incluídos na busca automática por data e valor. O código bancário não identifica uma conta.</p>
   <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr>{["Cheque","Fornecedor","Código banco","Emissão","Vencimento","Valor"].map(x=><th key={x} className="p-2 text-left">{x}</th>)}</tr></thead><tbody>{report.cheques.map(c=><tr key={c.line} className="border-t">{[c.number,c.supplier,c.bankCode,dateLabel(c.issuedAt),dateLabel(c.dueAt),formatBRL(c.net)].map((v,i)=><td key={i} className="p-2">{v}</td>)}</tr>)}</tbody></table></div>
  </details>}
  <label className="block text-xs space-y-1">Restringir busca a uma conta (opcional)<select className="block w-full rounded border bg-background p-2 text-sm" value={account} disabled={disabled} onChange={e=>{setAccount(e.target.value);reset();}}><option value="">Todas as contas importadas</option>{accounts.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
  <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed} disabled={disabled} onChange={e=>{if(!e.target.checked)reset();else setConfirmed(true);}}/>Conferi que o período e a seleção de empresas do relatório correspondem à empresa atual. Se escolhi uma conta, conferi seu escopo. Entendo que o valor líquido é evidência do ERP, não confirmação bancária.</label>
  <Button size="sm" disabled={disabled||!confirmed} onClick={analyze}>Analisar pagamentos no extrato</Button>
  {result&&<div className="space-y-3">
    <p className="text-xs text-muted-foreground">Compara somente uma data e um valor exatos em todos os débitos importados da conta/empresa selecionada. Ocorrências concorrentes, movimentos especiais e cheques não são conciliados. Nenhuma despesa é criada ou alterada.</p>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{counts.map(([key,n])=><div className="rounded border p-2" key={key}><div className="text-xs text-muted-foreground">{agneBankLabels[key as AgneBankStatus]}</div><div className="font-semibold">{n}</div></div>)}</div>
    <div className="flex flex-wrap items-end gap-2"><label className="text-xs space-y-1 flex-1 min-w-[200px]">Pesquisar título, favorecido, sequência ou banco<Input value={search} onChange={e=>{setSearch(e.target.value);setPage(0);}} placeholder="Pesquisar"/></label>
      <label className="text-xs space-y-1">Resultado<select className="block rounded border bg-background p-2 text-sm" value={status} onChange={e=>{setStatus(e.target.value as AgneBankStatus|"");setPage(0);}}><option value="">Todos</option>{Object.entries(agneBankLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
      <label className="flex items-center gap-2 text-xs py-2"><input type="checkbox" checked={adjustments} onChange={e=>{setAdjustments(e.target.checked);setPage(0);}}/>Só bruto ≠ líquido</label></div>
    <div className="overflow-x-auto rounded border"><table className="w-full text-xs"><thead><tr>{["Seq. / documento","Fornecedor / baixa","Bruto","Líquido","Variação","Extrato e resultado"].map(x=><th key={x} className="p-2 text-left">{x}</th>)}</tr></thead><tbody>{filtered.slice(page*pageSize,(page+1)*pageSize).map(r=><tr className="border-t" key={r.title.sequence}><td className="p-2">{r.title.sequence}<div className="text-muted-foreground">{r.title.document}{r.title.installment?" / "+r.title.installment:""}</div></td><td className="p-2">{r.title.supplierCode} · {r.title.party}<div className="text-muted-foreground">{dateLabel(r.title.date)}</div></td><td className="p-2 whitespace-nowrap">{formatBRL(r.title.gross)}</td><td className="p-2 whitespace-nowrap font-medium">{formatBRL(r.title.amount)}</td><td className="p-2 whitespace-nowrap">{moneyDelta(r.title.amount-r.title.gross)}</td><td className="p-2"><div className="font-medium">{agneBankLabels[r.status]}</div>{r.status==="ambiguo"&&<div className="text-muted-foreground">{r.possibleDebits} débitos · {r.possibleTitles} títulos</div>}{r.bank&&<><div className="text-muted-foreground">{r.bank.accountName} · {r.bank.description}</div><Button size="sm" variant="ghost" disabled={disabled} onClick={()=>onOpenBank(r.bank!.accountId,r.bank!.importId)}>Abrir extrato</Button></>}{r.evidence?.conflicts.length?<div className="text-amber-500">Divergências de identificação ERP: {r.evidence.conflicts.join(", ")}</div>:r.evidence?.matches.length?<div className="text-muted-foreground">Identificações coincidentes no ERP: {r.evidence.matches.join(", ")}</div>:null}</td></tr>)}</tbody></table>{!filtered.length&&<p className="p-3 text-xs text-muted-foreground">Nenhuma linha no filtro selecionado.</p>}</div>
    <div className="flex flex-wrap justify-between gap-2 items-center"><Button variant="outline" size="sm" onClick={()=>setPage(p=>p-1)} disabled={page===0}>Anterior</Button><span className="text-xs">{filtered.length} títulos · Página {page+1} de {pages}</span><Button variant="outline" size="sm" onClick={()=>setPage(p=>p+1)} disabled={page+1>=pages}>Próxima</Button><Button size="sm" variant="outline" onClick={exportReview}>Exportar análise CSV</Button></div>
  </div>}
 </div>;
}
