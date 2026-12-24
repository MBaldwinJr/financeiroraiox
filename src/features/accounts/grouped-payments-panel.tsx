import { useEffect,useMemo,useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery,useMutation,useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBRL } from "@/lib/money";
import { toast } from "sonner";
import { normalizedName } from "./erp-settlement-evidence.domain";
import { groupedSelection,matchGroupedReport,suggestGroupedPayments,type GroupHistory,type GroupReport } from "./grouped-payments.domain";
import { previewGroupedPayment,confirmGroupedPayment,revokeGroupedPayment } from "./grouped-payments.functions";
import { GroupedPaymentsQueue } from "./grouped-payments-queue";
import { freshQueueSelection,type QueueDebit } from "./grouped-payments-queue.domain";

type Debit={entryId:string;accountId:string;accountName:string;importId:string;date:string;description:string;amountCents:number;state:string;groupedCount:number};
const dateLabel=(d:string)=>d.split("-").reverse().join("/");
const keys=["bank-batch","bank-accounts","bank-statement-imports","bank-statement-entries","transactions","acquirer-bank-evidence","monthly-reconciliation","grouped-bank-payment","grouped-bank-queue"];
const pending=(d:Debit)=>["ready","review","ambiguous","unmatched"].includes(d.state);
export function GroupedPaymentsPanel({companyId,month,debits,history,report,disabled,onOpenBank}:{companyId:string;month:string;debits:Debit[];history:GroupHistory[];report:GroupReport|null;disabled:boolean;onOpenBank:(accountId:string,importId:string)=>void}){
  const preview=useServerFn(previewGroupedPayment),confirm=useServerFn(confirmGroupedPayment),revoke=useServerFn(revokeGroupedPayment),qc=useQueryClient();
  const [expanded,setExpanded]=useState(false);
  const [mode,setMode]=useState<"queue"|"pending"|"matched">("queue"),[entryId,setEntryId]=useState(""),[search,setSearch]=useState(""),[titleSearch,setTitleSearch]=useState("");
  const [selected,setSelected]=useState<Set<string>>(new Set()),[reviewed,setReviewed]=useState(false),[note,setNote]=useState(""),[page,setPage]=useState(0);
  const [requested,setRequested]=useState<{entryId:string;ids:string[];started:number}|null>(null);
  const [queueDebit,setQueueDebit]=useState<Debit|null>(null);
  const eligible=debits.filter(d=>mode==="pending"?pending(d):d.groupedCount>0);
  const chosen=debits.find(d=>d.entryId===entryId)??(queueDebit?.entryId===entryId?queueDebit:undefined);
  const filtered=eligible.filter(d=>normalizedName([d.accountName,d.description,dateLabel(d.date),d.date,formatBRL(-d.amountCents)].join(" ")).includes(normalizedName(search)));
  const debitOptions=filtered.slice(0,200);
  if(chosen&&!debitOptions.some(d=>d.entryId===chosen.entryId))debitOptions.push(chosen);
  const query=useQuery({queryKey:["grouped-bank-payment",companyId,entryId],queryFn:()=>preview({data:{companyId,entryId}}),enabled:expanded&&mode!=="queue"&&!!entryId,refetchOnMount:"always",refetchOnWindowFocus:false,staleTime:0});
  const data=query.data;
  const titles=data?.titles??[];
  const historyMap=useMemo(()=>new Map(history.map(h=>[h.transactionId,h])),[history]);
  const evidence=useMemo(()=>matchGroupedReport(titles,history,report,chosen?.accountId??""),[titles,history,report,chosen?.accountId]);
  const suggestions=useMemo(()=>suggestGroupedPayments(titles,data?.amount??0,history),[titles,data?.amount,history]);
  const rankedOptions=[...suggestions.options].sort((a,b)=>Number(b.ids.every(id=>evidence.has(id)))-Number(a.ids.every(id=>evidence.has(id))));
  const selection=groupedSelection(titles,selected,data?.amount??0);
  useEffect(()=>{setSelected(new Set());setReviewed(false);setNote("");setTitleSearch("");setPage(0);},[entryId,query.dataUpdatedAt]);
  useEffect(()=>{
    if(!requested||requested.entryId!==entryId||query.isFetching||query.dataUpdatedAt<requested.started||!data)return;
    const fresh=data.state==="pending"?freshQueueSelection(data.titles,requested.ids,data.amount):null;
    if(fresh){setSelected(fresh);setReviewed(false);setNote("");}
    else toast.warning("A sugestão mudou. Confira os títulos disponíveis novamente.");
    setRequested(null);
  },[requested,entryId,query.isFetching,query.dataUpdatedAt,data]);
  useEffect(()=>setReviewed(false),[report]);
  const reviewQueue=(debit:QueueDebit,ids:string[])=>{
    setSelected(new Set());setReviewed(false);setNote("");setSearch("");
    setQueueDebit({...debit,amountCents:-debit.amount,state:"unmatched",groupedCount:0});
    setRequested({entryId:debit.entryId,ids,started:Date.now()});setEntryId(debit.entryId);setMode("pending");
  };
  const changeMode=(next:"queue"|"pending"|"matched")=>{setMode(next);setEntryId("");setSearch("");setRequested(null);setQueueDebit(null);};
  const visible=titles.filter(t=>normalizedName([t.description,t.party,historyMap.get(t.id)?.partyName,historyMap.get(t.id)?.document,formatBRL(t.amount),evidence.get(t.id)?.document].join(" ")).includes(normalizedName(titleSearch)));
  const refresh=async()=>{setReviewed(false);setSelected(new Set());setNote("");await Promise.all(keys.map(k=>qc.invalidateQueries({queryKey:[k,companyId]})));};
  const mutation=useMutation({
    mutationFn:()=>confirm({data:{companyId,entryId,transactionIds:[...selected],reviewNote:note,confirmed:true}}),
    onSuccess:async r=>{toast.success(`${r.count} títulos conciliados com um único débito.`);await refresh();if(queueDebit?.entryId===entryId)changeMode("queue");else setMode("matched");},
    onError:e=>{toast.error(e.message);void query.refetch();setReviewed(false);}
  });
  const undo=useMutation({mutationFn:()=>revoke({data:{companyId,entryId,confirmed:true}}),onSuccess:async r=>{toast.success(`Grupo desfeito. ${r.count} títulos liberados.`);await refresh();setMode("pending");},onError:e=>{toast.error(e.message);void query.refetch();}});
  const busy=disabled||query.isFetching||mutation.isPending||undo.isPending;
  return <details open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)} className="rounded-xl border border-primary/40 bg-background/40 p-3">
    <summary className="cursor-pointer font-semibold text-sm">Pagamentos agrupados · um débito, vários títulos</summary>
    <div className="space-y-3 pt-3">
      <p className="text-xs text-muted-foreground">Selecione uma saída bancária e duas ou mais despesas existentes, pagas na mesma data. A soma deve ser exata. Confira os títulos e o comprovante antes de confirmar.</p>
      {report&&<p className="text-xs text-primary">Relatório de baixas conferido disponível para comparar documentos e favorecidos{report.accountId?" da conta selecionada no relatório":""}.</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={mode==="queue"?"default":"outline"} disabled={busy} onClick={()=>changeMode("queue")}>Sugestões do mês</Button>
        <Button size="sm" variant={mode==="pending"?"default":"outline"} disabled={busy} onClick={()=>changeMode("pending")}>Montar grupo ({debits.filter(pending).length})</Button>
        <Button size="sm" variant={mode==="matched"?"default":"outline"} disabled={busy} onClick={()=>changeMode("matched")}>Grupos confirmados ({debits.filter(d=>d.groupedCount>0).length})</Button>
      </div>
      {mode==="queue"?expanded&&<GroupedPaymentsQueue companyId={companyId} month={month} report={report} disabled={disabled} onReview={reviewQueue}/>:<>
      <div className="grid gap-2 md:grid-cols-2">
        <label className="text-xs space-y-1">Buscar débito<Input placeholder="Conta, data, descrição ou valor" value={search} onChange={e=>{setSearch(e.target.value);setEntryId("");setRequested(null);setQueueDebit(null);}} disabled={busy}/></label>
        <label className="text-xs space-y-1">Movimentação<select className="block w-full rounded-md border bg-background p-2 text-sm" value={entryId} disabled={busy} onChange={e=>{setEntryId(e.target.value);setRequested(null);setQueueDebit(null);}}><option value="">Escolha um débito</option>{debitOptions.map(d=><option key={d.entryId} value={d.entryId}>{dateLabel(d.date)} · {formatBRL(-d.amountCents)} · {d.accountName} · {d.description}</option>)}</select></label>
      </div>
      {filtered.length>200&&<p className="text-xs text-muted-foreground">Mostrando 200 de {filtered.length} movimentos. Restrinja a busca.</p>}
      {chosen&&<div className="rounded border p-3 flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><p className="text-sm font-medium">{chosen.description}</p><p className="text-xs text-muted-foreground">{dateLabel(chosen.date)} · {chosen.accountName}</p></div><div className="flex gap-2 items-center"><strong className="numeric">{formatBRL(-chosen.amountCents)}</strong><Button size="sm" variant="ghost" disabled={busy} onClick={()=>onOpenBank(chosen.accountId,chosen.importId)}>Abrir extrato</Button></div></div>}
      {query.isFetching&&<p className="text-xs text-muted-foreground">Consultando títulos disponíveis…</p>}
      {query.isError&&<p role="alert" className="text-sm text-destructive">{query.error.message}</p>}
      {data&&!query.isError&&chosen&&data.state==="ineligible"&&<p className="text-sm text-amber-500">Esta movimentação não é elegível. Atualize a análise ou utilize o conciliador específico.</p>}
      {data&&!query.isError&&chosen&&data.state==="matched"&&<div className="space-y-2">
        <p className="text-sm font-medium text-primary">{titles.length} títulos vinculados · {formatBRL(data.amount)}</p>
        <ul className="divide-y rounded border">{titles.map(t=><li key={t.id} className="flex justify-between gap-2 p-2 text-sm"><div>{t.description}<p className="text-xs text-muted-foreground">{t.party??""} {historyMap.get(t.id)?.document??""}</p></div><span className="numeric whitespace-nowrap">{formatBRL(t.amount)}</span></li>)}</ul>
        <p className="text-xs text-muted-foreground">Conferência: {titles[0]?.note}</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={()=>{if(window.confirm("Desfazer o grupo inteiro? Os títulos e o débito voltarão à conciliação."))undo.mutate();}}>Desfazer grupo</Button>
      </div>}
      {data&&!query.isError&&chosen&&data.state==="pending"&&<div className="space-y-3">
        {queueDebit?.entryId===entryId&&!requested&&selection.rows.length>0&&<p className="rounded border border-primary/40 p-2 text-xs text-primary">Combinação recarregada da fila: {selection.rows.length} títulos · {formatBRL(selection.sum)}. Confira os documentos antes de confirmar.</p>}
        {suggestions.options.length>0&&<div className="rounded border p-3 space-y-2">
          <p className="text-sm font-medium">Sugestões de soma exata ({suggestions.options.length}{suggestions.limited?"+":""})</p>
          <p className="text-xs text-muted-foreground">As combinações são hipóteses, não confirmação. Escolha para revisar ou monte manualmente.</p>
          <div className="max-h-64 overflow-y-auto divide-y">{rankedOptions.map((o,i)=><div key={o.ids.join("|")} className="flex justify-between items-center gap-2 py-2"><div className="min-w-0 text-xs"><strong>{o.source} · {o.ids.length} títulos{o.ids.every(id=>evidence.has(id))?" · documentos no relatório":""}</strong><p className="truncate text-muted-foreground" title={o.ids.map(id=>titles.find(t=>t.id===id)?.description).join(" + ")}>{o.ids.map(id=>titles.find(t=>t.id===id)?.description).join(" + ")}</p></div><Button size="sm" variant="outline" disabled={busy} onClick={()=>{setSelected(new Set(o.ids));setReviewed(false);}}>Revisar {i+1}</Button></div>)}</div>
        </div>}
        {(suggestions.limited||!suggestions.options.length)&&<p className="text-xs text-amber-500">{suggestions.limited?"A busca de combinações é limitada; podem existir outras somas.":"Não foram encontradas sugestões automáticas."} Selecione manualmente até 100 títulos do dia.</p>}
        <label className="block text-xs space-y-1">Pesquisar títulos<Input placeholder="Fornecedor, documento ou valor" value={titleSearch} onChange={e=>{setTitleSearch(e.target.value);setPage(0);}} disabled={busy}/></label>
        <div className="overflow-x-auto rounded border"><table className="w-full text-xs"><thead className="bg-muted/40"><tr><th className="p-2 text-left">Selecionar</th><th className="p-2 text-left">Título / fornecedor</th><th className="p-2 text-right">Valor pago</th></tr></thead><tbody>
          {visible.slice(page*15,page*15+15).map(t=>{const h=historyMap.get(t.id),r=evidence.get(t.id);return <tr key={t.id} className="border-t"><td className="p-2"><input type="checkbox" aria-label={"Selecionar "+t.description} checked={selected.has(t.id)} disabled={busy||(!selected.has(t.id)&&selected.size>=100)} onChange={e=>{setSelected(prev=>{const next=new Set(prev);if(e.target.checked)next.add(t.id);else next.delete(t.id);return next;});setReviewed(false);}}/></td><td className="p-2"><p className="font-medium">{t.description}</p><p className="text-muted-foreground">{t.party??h?.partyName??"Fornecedor não identificado"}{h?.document?" · "+h.document:""}</p>{h?.conflict&&<p className="text-amber-500">Histórico ERP conflitante</p>}{r&&<p className="text-primary">Relatório: documento e fornecedor coincidem · linha {r.line}</p>}</td><td className="p-2 text-right numeric whitespace-nowrap">{formatBRL(t.amount)}</td></tr>;})}
        </tbody></table>{!visible.length&&<p className="p-3 text-xs text-muted-foreground">Nenhum título disponível no filtro.</p>}</div>
        {visible.length>15&&<div className="flex justify-between items-center"><Button size="sm" variant="outline" disabled={page===0||busy} onClick={()=>setPage(p=>p-1)}>Anterior</Button><span className="text-xs">{page+1} de {Math.ceil(visible.length/15)}</span><Button size="sm" variant="outline" disabled={(page+1)*15>=visible.length||busy} onClick={()=>setPage(p=>p+1)}>Próxima</Button></div>}
        {selection.rows.length>0&&<div className="space-y-2 rounded border border-primary/40 p-3">
          <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{selection.rows.length} títulos · {formatBRL(selection.sum)}</span><span className={selection.exact?"text-primary":"text-amber-500"}>Diferença: {formatBRL(selection.difference)}</span><Button size="sm" variant="ghost" onClick={()=>{setSelected(new Set());setReviewed(false);}} disabled={busy}>Limpar</Button></div>
          <ul className="max-h-40 overflow-y-auto text-xs divide-y">{selection.rows.map(t=><li className="flex justify-between py-1 gap-2" key={t.id}><span>{t.description}</span><span className="whitespace-nowrap">{formatBRL(t.amount)}</span></li>)}</ul>
          <label className="block text-xs space-y-1">Referência do comprovante ou justificativa<Input maxLength={280} value={note} onChange={e=>{setNote(e.target.value);setReviewed(false);}} placeholder="Ex.: lote de pagamentos 1234, conferido no ERP" disabled={busy}/></label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={reviewed} disabled={busy||!selection.exact||note.trim().length<3} onChange={e=>setReviewed(e.target.checked)}/>Conferi o comprovante original e todos os títulos. Confirmo a associação, sem criar novas despesas nem alterar valores, datas ou baixas.</label>
          <Button disabled={busy||!selection.exact||!reviewed||note.trim().length<3} onClick={()=>mutation.mutate()}>{mutation.isPending?"Confirmando…":"Confirmar pagamento agrupado"}</Button>
        </div>}
      </div>}
      </>}
    </div>
  </details>;
}
