import { useEffect,useMemo,useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBRL } from "@/lib/money";
import { normalizedName } from "./erp-settlement-evidence.domain";
import { matchGroupedReport,type GroupReport } from "./grouped-payments.domain";
import { rankQueueOptions,type QueueDebit } from "./grouped-payments-queue.domain";
import { previewGroupedQueue } from "./grouped-payments.functions";

const PAGE_SIZE=12;
const dateLabel=(d:string)=>d.split("-").reverse().join("/");
const emptyIds=new Set<string>();
export function GroupedPaymentsQueue({companyId,month,report,disabled,onReview}:{companyId:string;month:string;report:GroupReport|null;disabled:boolean;onReview:(debit:QueueDebit,ids:string[])=>void}){
  const preview=useServerFn(previewGroupedQueue);
  const query=useQuery({queryKey:["grouped-bank-queue",companyId,month],queryFn:()=>preview({data:{companyId,month}}),
    enabled:!disabled,refetchOnMount:"always",refetchOnWindowFocus:false,staleTime:0,retry:false});
  const data=query.data;
  const [search,setSearch]=useState(""),[account,setAccount]=useState(""),[status,setStatus]=useState<"all"|"document"|"attention">("all"),[page,setPage]=useState(0);
  const titleById=useMemo(()=>new Map(data?.titles.map(t=>[t.id,t])??[]),[data]);
  const evidence=useMemo(()=>{
    if(!data||!report)return emptyIds;
    const candidates=data.titles.filter(t=>!report.accountId||!t.accountId||t.accountId===report.accountId);
    return new Set(matchGroupedReport(candidates,data.history,report,report.accountId??"").keys());
  },[data,report]);
  const ranked=useMemo(()=>(data?.rows??[]).map(row=>{
    const ids=report?.accountId&&row.debit.accountId!==report.accountId?emptyIds:evidence;
    const options=rankQueueOptions(row.options,ids);
    const best=options[0];
    const documented=!!best&&best.ids.every(id=>ids.has(id));
    return {...row,options,best,documented,evidenceCount:best?.ids.filter(id=>ids.has(id)).length??0};
  }).sort((a,b)=>Number(a.competing)-Number(b.competing)||Number(b.documented)-Number(a.documented)||
    b.evidenceCount-a.evidenceCount||a.debit.date.localeCompare(b.debit.date)||a.debit.entryId.localeCompare(b.debit.entryId)),[data,evidence,report?.accountId]);
  const accounts=useMemo(()=>Array.from(new Map(ranked.map(r=>[r.debit.accountId,r.debit.accountName]))).sort((a,b)=>a[1].localeCompare(b[1])),[ranked]);
  const filtered=ranked.filter(r=>(!account||r.debit.accountId===account)&&
    (status==="all"||status==="document"&&r.documented||status==="attention"&&r.competing)&&
    normalizedName([r.debit.description,r.debit.accountName,r.debit.date,dateLabel(r.debit.date),formatBRL(r.debit.amount),
      ...r.options.flatMap(o=>o.ids.map(id=>titleById.get(id)?.description??""))].join(" ")).includes(normalizedName(search)));
  const pages=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  const actualPage=Math.min(page,pages-1);
  useEffect(()=>setPage(0),[search,account,status,report]);
  useEffect(()=>{if(!report&&status==="document")setStatus("all");},[report,status]);
  const busy=disabled||query.isFetching;
  return <div className="space-y-3">
    <div className="flex flex-wrap justify-between items-center gap-2">
      <div><p className="text-sm font-medium">Fila mensal de combinações</p><p className="text-xs text-muted-foreground">Busca em todas as contas do mês selecionado, sem gravar vínculos.</p></div>
      <Button size="sm" variant="outline" disabled={busy} onClick={()=>void query.refetch()}>{query.isFetching?"Analisando mês…":"Atualizar fila"}</Button>
    </div>
    {query.isPending&&!query.isError&&<p className="text-xs text-muted-foreground">Consultando os débitos e títulos disponíveis…</p>}
    {query.isError&&<p role="alert" className="text-sm text-destructive">Não foi possível analisar a fila: {query.error.message}. Você ainda pode utilizar Montar grupo manualmente.</p>}
    {data&&!query.isError&&<>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        {[[data.eligible,"Débitos elegíveis"],[data.rows.length,"Com sugestões"],[data.optionCount,"Combinações encontradas"],[data.competing,"Exigem atenção"]].map(([value,label])=>
          <div key={label} className="rounded-md border px-3 py-2"><p className="text-xs text-muted-foreground">{label}</p><strong className="numeric text-lg">{value}</strong></div>)}
      </div>
      <p className="text-xs text-muted-foreground">Busca pares, trios em conjuntos menores e grupos completos do mesmo fornecedor. Não explora todas as combinações possíveis de quatro ou mais títulos. {data.eligible-data.rows.length} débitos ficaram sem sugestão nesta busca.
        {data.limited>0&&<> Busca limitada em {data.limited} débito(s){data.skipped>0?`, incluindo ${data.skipped} acima do limite individual de candidatos`:""}.</>}
      </p>
      {report&&<p className="text-xs text-primary">{ranked.filter(r=>r.documented).length} sugestão(ões) com todos os títulos identificados no relatório. Isso não comprova a saída bancária.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs space-y-1 flex-1 min-w-[160px]">Pesquisar<Input value={search} disabled={busy} onChange={e=>setSearch(e.target.value)} placeholder="Conta, título, data ou valor"/></label>
        <label className="text-xs space-y-1">Conta<select className="block max-w-[220px] rounded border bg-background p-2 text-xs" value={account} disabled={busy} onChange={e=>setAccount(e.target.value)}><option value="">Todas</option>{accounts.map(([id,n])=><option key={id} value={id}>{n}</option>)}</select></label>
        <label className="text-xs space-y-1">Filtro<select className="block rounded border bg-background p-2 text-xs" value={status} disabled={busy} onChange={e=>setStatus(e.target.value as typeof status)}><option value="all">Todas as sugestões</option><option value="document" disabled={!report}>Com evidência do relatório</option><option value="attention">Exigem atenção</option></select></label>
      </div>
      {!!filtered.length&&<div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="bg-muted/40"><tr><th className="p-2 text-left">Débito</th><th className="p-2 text-right">Valor</th><th className="p-2 text-left">Combinação sugerida</th><th className="p-2 text-right">Revisar</th></tr></thead>
          <tbody>{filtered.slice(actualPage*PAGE_SIZE,(actualPage+1)*PAGE_SIZE).map(r=>{
            const o=r.best;
            return <tr className="border-t" key={r.debit.entryId}>
              <td className="p-2 min-w-[130px]"><p className="font-medium">{r.debit.description}</p><p className="text-muted-foreground">{dateLabel(r.debit.date)} · {r.debit.accountName}</p></td>
              <td className="p-2 text-right numeric whitespace-nowrap">{formatBRL(r.debit.amount)}</td>
              <td className="p-2 max-w-[360px]"><p className="font-medium">{o.ids.length} títulos · {o.source}{r.options.length>1?` · ${r.options.length} opções`:""}</p>
                <p className="truncate text-muted-foreground" title={o.ids.map(id=>titleById.get(id)?.description).join(" + ")}>{o.ids.map(id=>titleById.get(id)?.description).join(" + ")}</p>
                {r.documented&&<p className="text-primary">Documentos do relatório coincidem</p>}
                {r.directAlternative&&<p className="text-amber-500">Existe título individual do mesmo valor</p>}
                {r.options.some(x=>x.shared)&&<p className="text-amber-500">Título também candidato a outro débito</p>}
                {r.options.length>1&&<p className="text-amber-500">Mais de uma combinação encontrada</p>}
                {r.limited&&<p className="text-amber-500">Busca limitada</p>}
              </td>
              <td className="p-2 text-right"><Button size="sm" variant="outline" disabled={busy} onClick={()=>onReview(r.debit,o.ids)}>Revisar</Button></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {!filtered.length&&<p className="py-3 text-sm text-muted-foreground">{data.rows.length?"Nenhuma sugestão no filtro selecionado.":"Nenhuma combinação encontrada pela busca mensal. Use Montar grupo manualmente para pesquisar outros títulos."}</p>}
      {pages>1&&<div className="flex items-center justify-between gap-2"><Button size="sm" variant="outline" disabled={busy||actualPage===0} onClick={()=>setPage(actualPage-1)}>Anterior</Button><span className="text-xs text-muted-foreground">{filtered.length} débitos · {actualPage+1}/{pages}</span><Button size="sm" variant="outline" disabled={busy||actualPage+1>=pages} onClick={()=>setPage(actualPage+1)}>Próxima</Button></div>}
      <p className="text-xs text-muted-foreground">A fila é indicativa. Ao revisar, os títulos são consultados novamente; só uma confirmação explícita com comprovante grava o grupo.</p>
    </>}
  </div>;
}
