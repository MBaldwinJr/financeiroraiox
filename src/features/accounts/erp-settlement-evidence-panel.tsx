import {useMemo,useState} from "react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {formatBRL} from "@/lib/money";
import {FIELD_LABELS,decodeSettlementCsv,compareSettlementEvidence,parseSettlementGrid,suggestFieldMap,validFieldMap,type CandidateForEvidence,type FieldMap,type SettlementField,type SettlementComparison,type EvidenceState} from "./erp-settlement-evidence.domain";
import {Agne540ReviewPanel} from "./agne-540-review-panel";
import type {GroupReport} from "./grouped-payments.domain";
import type {AgneReport,ReportDebit} from "./agne-540.domain";
import {closeCsvCell} from "./monthly-reconciliation.domain";

const labels:Record<EvidenceState,string>={coincidencias:"Coincidências nos dois lados",parcial:"Identificação parcial","data-valor":"Somente data e valor",divergencia:"Divergência",ambiguo:"Ambíguo","sem-candidato":"Sem candidato"};
export const settlementEvidenceLabel=(state:EvidenceState)=>labels[state];
const selectClass="w-full rounded-md border bg-background px-2 py-2 text-sm";
type Sheet={name:string;grid:unknown[][]};

export function ErpSettlementEvidencePanel({month,candidates,debits,onOpenBank,onResult,onGroupedReport,disabled}:{month:string;candidates:CandidateForEvidence[];debits:ReportDebit[];onOpenBank:(accountId:string,importId:string)=>void;onResult:(rows:SettlementComparison[])=>void;onGroupedReport:(report:GroupReport|null)=>void;disabled:boolean}){
  const [agne,setAgne]=useState<AgneReport|null>(null);
  const [sheets,setSheets]=useState<Sheet[]>([]),[filename,setFilename]=useState(""),[sheet,setSheet]=useState(0),[header,setHeader]=useState(1);
  const [map,setMap]=useState<FieldMap>(suggestFieldMap([])),[account,setAccount]=useState(""),[confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState(""),[loading,setLoading]=useState(false),[analyzed,setAnalyzed]=useState(false),[results,setResults]=useState<SettlementComparison[]>([]),[page,setPage]=useState(0);
  const grid=sheets[sheet]?.grid??[];
  const headers=grid[header-1]??[];
  const accounts=useMemo(()=>Array.from(new Map(candidates.map(c=>[c.accountId,c.accountName])).entries()).sort((a,b)=>a[1].localeCompare(b[1])),[candidates]);
  const mapped=validFieldMap(map,headers.length);
  const parsed=useMemo(()=>mapped?parseSettlementGrid(grid.slice(header),map,month,header+1):{valid:[],invalid:[]},[grid,header,map,month,mapped]);
  function clear(){setConfirmed(false);setAnalyzed(false);setResults([]);setPage(0);onResult([]);onGroupedReport(null);}
  function selectSheet(next:number,head=1){setSheet(next);setHeader(head);setMap(suggestFieldMap(sheets[next]?.grid[head-1]??[]));clear();}
  async function readFile(file:File|undefined){
    clear();setError("");setSheets([]);setAgne(null);setFilename("");setAccount("");
    if(!file)return;
    if(file.size>5*1024*1024||! /\.(pdf|csv|xlsx|xls)$/i.test(file.name)){setError("Selecione PDF, CSV, XLS ou XLSX de até 5 MB.");return;}
    setLoading(true);
    try{
      if(/\.pdf$/i.test(file.name)){const {readAgne540}=await import("./agne-540-pdf");const report=await readAgne540(file,month);setAgne(report);setFilename(file.name);return;}
      const XLSX=await import("xlsx");
      const bytes=await file.arrayBuffer();
      const wb=/\.csv$/i.test(file.name)?XLSX.read(decodeSettlementCsv(bytes),{type:"string",raw:true,cellDates:false}):XLSX.read(bytes,{type:"array",raw:true,cellDates:false});
      if(wb.SheetNames.length>20)throw new Error("Arquivo com mais de 20 abas. Exporte somente as baixas.");
      const loaded=wb.SheetNames.map(name=>{
        const ws=wb.Sheets[name],range=ws["!ref"]?XLSX.utils.decode_range(ws["!ref"]):null;
        if(range&&(range.e.r>=10001||range.e.c>=80))throw new Error("Limite de 10.000 baixas e 80 colunas por aba.");
        return {name,grid:XLSX.utils.sheet_to_json<unknown[]>(ws,{header:1,defval:"",raw:false,dateNF:"yyyy-mm-dd",blankrows:true,range:0})};
      }).filter(x=>x.grid.length>1);
      if(!loaded.length)throw new Error("Nenhuma aba com cabeçalho e dados.");
      const head=Math.max(1,loaded[0].grid.findIndex(r=>r.some(v=>String(v??"").trim()))+1);
      setSheets(loaded);setSheet(0);setHeader(head);setMap(suggestFieldMap(loaded[0].grid[head-1]??[]));setFilename(file.name);
    }catch(e){setError(e instanceof Error?e.message:"Não foi possível ler o arquivo.");}finally{setLoading(false);}
  }
  function analyze(){
    if(!confirmed||!mapped||!parsed.valid.length||disabled)return;
    const next=compareSettlementEvidence(parsed.valid,candidates,account||null);
    setResults(next);setAnalyzed(true);setPage(0);onResult(next);onGroupedReport({titles:parsed.valid,accountId:account||null});
  }
  function exportReview(){
    const byId=new Map(candidates.map(c=>[c.entryId,c]));
    const lines=[["Linha","Data","Valor pago (centavos)","Fornecedor no relatório","Documento ERP no relatório","Referência bancária no relatório","Conta candidata","Documento ERP recuperado","Referência do extrato","Resultado","Coincidências","Divergências"],...results.map(r=>{
      const c=r.entryId?byId.get(r.entryId):undefined;
      return [r.source.line,r.source.date,r.source.amount,r.source.party,r.source.document,r.source.bankReference,c?.accountName??"",c?.erpDocument??"",c?.bankReference??"",labels[r.status],r.matches.join(", "),r.conflicts.join(", ")];
    }),...parsed.invalid.map(r=>[r.line,"","","","","","","","","Linha não analisada","",r.reason])];
    const url=URL.createObjectURL(new Blob(["\ufeff"+lines.map(r=>r.map(closeCsvCell).join(";")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download="cruzamento-baixas-AGNE-"+month+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  const counts=Object.keys(labels).map(status=>[labels[status as EvidenceState],results.filter(r=>r.status===status).length] as const);
  const reviewPages=Math.max(1,Math.ceil((results.length+parsed.invalid.length)/15));
  const reviewRows=[...results.map(r=>({line:r.source.line,r})),...parsed.invalid.map(r=>({line:r.line,error:r.reason}))].sort((a,b)=>a.line-b.line);
  return <details className="rounded-lg border border-primary/30 p-3">
    <summary className="cursor-pointer font-medium text-sm">Cruzar relatório de baixas AGNE</summary>
    <div className="space-y-3 pt-3">
      <p className="text-xs text-muted-foreground">Preferencialmente envie o PDF Duplicatas Pagas (540), com o mês completo. Ele é reconhecido automaticamente e utiliza o valor líquido. Os demais formatos exigem mapear as colunas. A leitura é local, sem armazenar o arquivo nem criar lançamentos. Referência do banco e número do título ERP são campos diferentes. Use datas DD/MM/AAAA ou AAAA-MM-DD e valores em reais com até duas casas decimais. Confira os identificadores (inclusive zeros à esquerda).</p>
      <Input type="file" accept=".pdf,.csv,.xls,.xlsx" disabled={disabled||loading} onChange={e=>{void readFile(e.target.files?.[0]);e.target.value="";}}/>
      {loading&&<p className="text-sm">Lendo arquivo…</p>}
      {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
      {agne&&<><p className="text-xs text-muted-foreground break-all">{filename}</p><Agne540ReviewPanel report={agne} debits={debits} candidates={candidates} onResult={onResult} onGroupedReport={onGroupedReport} onOpenBank={onOpenBank} disabled={disabled}/></>}
      {!!sheets.length&&<>
        <p className="text-xs text-muted-foreground break-all">{filename}</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">Aba<select className={selectClass} value={sheet} disabled={disabled} onChange={e=>selectSheet(Number(e.target.value))}>{sheets.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</select></label>
          <label className="space-y-1 text-xs">Linha do cabeçalho<select className={selectClass} value={header} disabled={disabled} onChange={e=>selectSheet(sheet,Number(e.target.value))}>{grid.slice(0,Math.min(grid.length-1,Math.max(30,header))).map((_,i)=><option key={i} value={i+1}>{i+1}</option>)}</select></label>
          <label className="space-y-1 text-xs">Conta bancária do relatório<select className={selectClass} value={account} disabled={disabled} onChange={e=>{setAccount(e.target.value);clear();}}><option value="">Várias contas / não identificada</option>{accounts.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{(Object.keys(FIELD_LABELS) as SettlementField[]).map(k=><label className="space-y-1 text-xs" key={k}>{FIELD_LABELS[k]}{k==="date"||k==="amount"?" *":""}<select className={selectClass} value={map[k]??""} disabled={disabled} onChange={e=>{setMap(x=>({...x,[k]:e.target.value===""?null:Number(e.target.value)}));clear();}}><option value="">Não informado</option>{headers.map((h,i)=><option key={i} value={i}>{i+1} — {String(h??"").slice(0,90)||"(sem título)"}</option>)}</select></label>)}</div>
        {!mapped&&<p className="text-xs text-amber-500">Indique data, valor pago e ao menos uma identificação. Não use a mesma coluna em campos diferentes.</p>}
        {mapped&&<><p className="text-xs text-muted-foreground">{parsed.valid.length} baixas válidas no mês · {parsed.invalid.length} linhas ignoradas (veja os motivos após analisar).</p>
          {parsed.valid.length>0&&<div className="overflow-x-auto rounded border"><table className="w-full text-xs"><thead><tr>{["Linha","Data da baixa","Valor pago","Fornecedor","Documento ERP","CPF/CNPJ","Referência bancária"].map(x=><th key={x} className="p-2 text-left">{x}</th>)}</tr></thead><tbody>{parsed.valid.slice(0,3).map(r=><tr key={r.line} className="border-t">{[r.line,r.date,formatBRL(r.amount),r.party||"—",r.document||"—",r.taxId?"••••"+r.taxId.slice(-4):"—",r.bankReference||"—"].map((v,i)=><td key={i} className="p-2">{v}</td>)}</tr>)}</tbody></table></div>}
        </>}
        <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed} disabled={disabled||!mapped} onChange={e=>{setConfirmed(e.target.checked);if(!e.target.checked){setAnalyzed(false);setResults([]);onResult([]);onGroupedReport(null);}}}/>Conferi o tipo de relatório, o mês, a conta e o significado das colunas. Os valores correspondem a pagamentos efetivos de fornecedores.</label>
        <Button size="sm" disabled={disabled||!confirmed||!mapped||!parsed.valid.length} onClick={analyze}>Analisar baixas</Button>
        {analyzed&&<div className="space-y-2 rounded-lg border p-3">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">{counts.map(([name,n])=><div key={name} className="rounded border p-2"><div className="text-xs text-muted-foreground">{name}</div><div className="font-semibold">{n}</div></div>)}</div>
          <p className="text-xs text-amber-500">Nenhum resultado confirma ou seleciona vínculos automaticamente. Confira o comprovante original. Sem conta informada, as coincidências permanecem parciais.</p>
          <div className="overflow-x-auto rounded border"><table className="w-full text-xs"><thead><tr>{["Linha","Data / valor","Fornecedor / título","Resultado","Detalhe"].map(x=><th key={x} className="p-2 text-left">{x}</th>)}</tr></thead><tbody>{reviewRows.slice(page*15,page*15+15).map(row=><tr key={row.line} className="border-t"><td className="p-2">{row.line}</td>{"r" in row?<><td className="p-2 whitespace-nowrap">{row.r.source.date} · {formatBRL(row.r.source.amount)}</td><td className="p-2">{[row.r.source.party,row.r.source.document].filter(Boolean).join(" · ")||"—"}</td><td className="p-2">{labels[row.r.status]}</td><td className="p-2">{row.r.conflicts.length?"Diverge: "+row.r.conflicts.join(", "):row.r.matches.join(", ")||"—"}</td></>:<td colSpan={4} className="p-2 text-amber-500">Não analisada: {row.error}</td>}</tr>)}</tbody></table></div>
          <div className="flex flex-wrap items-center justify-between gap-2"><Button size="sm" variant="outline" onClick={()=>setPage(x=>x-1)} disabled={page===0}>Anterior</Button><span className="text-xs">Página {page+1} de {reviewPages}</span><Button size="sm" variant="outline" onClick={()=>setPage(x=>x+1)} disabled={page+1>=reviewPages}>Próxima</Button><Button size="sm" variant="outline" onClick={exportReview}>Exportar análise CSV</Button></div>
        </div>}
      </>}
    </div>
  </details>;
}
