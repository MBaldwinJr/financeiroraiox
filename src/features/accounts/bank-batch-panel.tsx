import { useEffect,useMemo,useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery,useMutation,useQueryClient } from "@tanstack/react-query";
import { Card,CardContent,CardHeader,CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBRL } from "@/lib/money";
import { toast } from "sonner";
import { confirmBankBatch,previewBankBatch } from "./bank-batch.functions";
import { ErpSettlementEvidencePanel,settlementEvidenceLabel } from "./erp-settlement-evidence-panel";
import { normalizedName,type SettlementComparison } from "./erp-settlement-evidence.domain";
import { GroupedPaymentsPanel } from "./grouped-payments-panel";
import type { GroupReport } from "./grouped-payments.domain";
import { STATEMENT_MONTH_PATTERN } from "./statement-history";

const PAGE_SIZE=20;
export function BankBatchPanel({companyId,initialMonth,onClose,onOpenBank}:{companyId:string;initialMonth?:string;onClose:()=>void;onOpenBank:(accountId:string,importId:string)=>void}) {
  const preview=useServerFn(previewBankBatch), confirm=useServerFn(confirmBankBatch), qc=useQueryClient();
  const [month,setMonth]=useState<string|undefined>(initialMonth);
  const [tab,setTab]=useState<"ready"|"review">("ready");
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [confirmed,setConfirmed]=useState(false);
  const [search,setSearch]=useState(""),[account,setAccount]=useState(""),[comparisonOnly,setComparisonOnly]=useState(false);
  const [comparison,setComparison]=useState<SettlementComparison[]>([]);
  const [groupReport,setGroupReport]=useState<GroupReport|null>(null);

  const query=useQuery({queryKey:["bank-batch",companyId,month??"latest"],queryFn:()=>preview({data:{companyId,month}}),staleTime:0,refetchOnWindowFocus:false});
  const data=query.data;
  useEffect(()=>setGroupReport(null),[companyId,data?.month]);
  useEffect(()=>{setSelected(new Set());setConfirmed(false);setPage(0);setComparison([]);setComparisonOnly(false);setSearch("");setAccount("");},[data,month,companyId]); 
  useEffect(()=>{setPage(0);setSelected(new Set());setConfirmed(false);},[search,account,comparisonOnly,tab,comparison]);
  useEffect(()=>{if(!comparison.length)setComparisonOnly(false);},[comparison]);
  const comparisonByEntry=useMemo(()=>new Map(comparison.flatMap(r=>r.entryId?[[r.entryId,r] as const]:[])),[comparison]);
  const accounts=useMemo(()=>Array.from(new Map(data?.rows.map(r=>[r.accountId,r.accountName])??[]).entries()).sort((a,b)=>a[1].localeCompare(b[1])),[data]);
  const filtered=useMemo(()=>data?.rows.filter(r=>(!account||r.accountId===account)&&(!comparisonOnly||comparisonByEntry.has(r.entryId))&&(!search||normalizedName([r.description,r.transactionDescription,r.partyName,r.erpParty,r.erpDocument,r.bankReference,r.erpCode,r.accountName,r.date,formatBRL(Math.abs(r.amountCents))].join(" ")).includes(normalizedName(search))))??[],[data,account,comparisonOnly,comparisonByEntry,search]);
  const rows=filtered.filter(r=>r.state===tab);
  const ready=filtered.filter(r=>r.state==="ready");
  const approved=data?.rows.filter(r=>selected.has(r.entryId))??[];
  const pages=Math.max(1,Math.ceil(rows.length/PAGE_SIZE));
  const mutation=useMutation({
    mutationFn:()=>confirm({data:{companyId,month:data!.month,pairs:approved.map(r=>({entryId:r.entryId,transactionId:r.transactionId,reviewed:r.state==="review"})),confirmed:true}}),
    onSuccess:async result=>{
      toast.success(`${result.matched} movimentações conciliadas. Nenhum lançamento foi criado.`);
      setSelected(new Set()); setConfirmed(false);
      await Promise.all(["bank-batch","bank-accounts","bank-statement-imports","bank-statement-entries","transactions","acquirer-bank-evidence","monthly-reconciliation","grouped-bank-payment","grouped-bank-queue"].map(k=>qc.invalidateQueries({queryKey:[k,companyId]})));
    },
    onError:e=>{toast.error(e.message);setSelected(new Set());setConfirmed(false);void query.refetch();}
  });
  const toggle=(id:string,checked:boolean)=>{setConfirmed(false);setSelected(prev=>{const next=new Set(prev);if(checked&&next.size<100)next.add(id);else if(!checked)next.delete(id);return next;});};
  const disabled=query.isFetching||mutation.isPending;
  return <Card className="glass-card">
    <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
      <div><CardTitle>Conciliação bancária em lote</CardTitle>
        <p className="mt-1 text-sm text-muted-foreground">Analise todas as contas do mês. Associe despesas já pagas com data e valor exatos. Sugestões fortes podem ser selecionadas em grupo; as demais exigem conferência individual.</p></div>
      <Button variant="outline" onClick={onClose} disabled={mutation.isPending}>Fechar</Button>
    </CardHeader>
    <CardContent className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1 text-sm">Mês de referência<Input type="month" value={month??data?.month??""} onChange={e=>{if(STATEMENT_MONTH_PATTERN.test(e.target.value))setMonth(e.target.value);}} disabled={mutation.isPending}/></label>
        <Button variant="outline" disabled={disabled} onClick={()=>void query.refetch()}> {query.isFetching?"Analisando…":"Atualizar análise"}</Button>
      </div>
      {query.isError?<p role="alert" className="text-sm text-destructive">Não foi possível analisar os extratos: {query.error.message}</p>:null}
      {data&&!query.isError&&<>
        <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
          {[["Movimentos no mês",data.counts.total],["Conciliados",data.counts.matched],["Sugestões fortes",data.counts.ready],["Identificação pendente",data.counts.review],["Ambíguos",data.counts.ambiguous],["Sem correspondência",data.counts.unmatched],["Créditos, taxas e especiais",data.counts.special],["Ignorados",data.counts.ignored]].map(([label,n])=><div key={label} className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="text-xl font-semibold tabular-nums">{n}</div></div>)}
        </div>
        <p className="text-xs text-muted-foreground">Créditos, taxas, repasses, split e Vloz permanecem nos conciliadores específicos. Casos sem identificação forte exigem marcar individualmente após conferir o favorecido; coincidência de valor e data não é prova de pagamento.</p>
        <div className="rounded-lg border p-3 space-y-1">
          <div className="font-medium text-sm">Histórico AGNE recuperado</div>
          <p className="text-sm">{data.erpContext.recovered} de {data.erpContext.eligible} títulos · {data.erpContext.withParty} com favorecido · {data.erpContext.withDocument} com documento ERP{data.erpContext.conflicts>0?` · ${data.erpContext.conflicts} conflitantes`:""}</p>
          <p className="text-xs text-muted-foreground">Referências recuperadas dos arquivos já importados. Identificação do ERP, isoladamente, não comprova saída bancária.</p>
        </div>
        <ErpSettlementEvidencePanel key={companyId+":"+data.month+":"+query.dataUpdatedAt} month={data.month} candidates={data.rows} debits={data.debits} onOpenBank={onOpenBank} onResult={setComparison} onGroupedReport={setGroupReport} disabled={disabled}/>
        <GroupedPaymentsPanel key={companyId+":"+data.month} companyId={companyId} month={data.month} debits={data.debits} history={data.groupHistory} report={groupReport} disabled={disabled} onOpenBank={onOpenBank}/>
        <div className="flex flex-wrap gap-2 items-end">
          <label className="space-y-1 text-xs flex-1 min-w-[220px]">Pesquisar extrato, favorecido ou documento<Input placeholder="Nome, referência, valor ou data" value={search} onChange={e=>setSearch(e.target.value)} disabled={disabled}/></label>
          <label className="space-y-1 text-xs">Conta<select className="block rounded-md border bg-background p-2 text-sm" value={account} onChange={e=>setAccount(e.target.value)} disabled={disabled}><option value="">Todas as contas</option>{accounts.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
          {comparison.length>0&&<label className="flex gap-2 items-center text-xs p-2"><input type="checkbox" checked={comparisonOnly} onChange={e=>setComparisonOnly(e.target.checked)} disabled={disabled}/>Só analisados pelo relatório</label>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={tab==="ready"?"default":"outline"} onClick={()=>{setTab("ready");setPage(0);}}>Sugestões fortes ({ready.length})</Button>
          <Button size="sm" variant={tab==="review"?"default":"outline"} onClick={()=>{setTab("review");setPage(0);}}>Revisão individual ({filtered.filter(r=>r.state==="review").length})</Button>
        </div>
        {tab==="ready"&&<div className="flex flex-wrap gap-2 items-center"><Button size="sm" variant="outline" disabled={disabled||!ready.length} onClick={()=>{setSelected(new Set(ready.slice(0,100).map(r=>r.entryId)));setConfirmed(false);}}>Selecionar até 100 sugestões</Button><Button size="sm" variant="ghost" disabled={disabled||!selected.size} onClick={()=>{setSelected(new Set());setConfirmed(false);}}>Limpar seleção</Button></div>}
        {tab==="review"&&<p className="text-sm text-amber-500">Confira cada favorecido com o comprovante ou o ERP antes de marcar. Não há seleção automática nesta aba.</p>}
        {!rows.length?<p className="py-5 text-sm text-muted-foreground">Nenhum caso nesta categoria.</p>:<div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm"><thead className="bg-muted/50 text-left text-xs text-muted-foreground"><tr><th className="p-3">Marcar</th><th className="p-3">Extrato</th><th className="p-3 text-right">Valor</th><th className="p-3">Lançamento existente</th><th className="p-3">Evidência</th><th className="p-3">Conferir</th></tr></thead>
          <tbody>{rows.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(r=><tr key={r.entryId} className="border-t">
            <td className="p-3"><input type="checkbox" aria-label={`${tab==="review"?"Conferi individualmente":"Selecionar"} ${r.description}`} checked={selected.has(r.entryId)} disabled={disabled||(!selected.has(r.entryId)&&selected.size>=100)} onChange={e=>toggle(r.entryId,e.target.checked)}/></td>
            <td className="p-3"><div className="font-medium">{r.description}</div><div className="text-xs text-muted-foreground">{r.date.split("-").reverse().join("/")} · {r.accountName}</div>{r.bankReference&&<div className="text-xs text-muted-foreground">Ref. banco: {r.bankReference}</div>}</td>
            <td className="p-3 text-right whitespace-nowrap tabular-nums">{formatBRL(Math.abs(r.amountCents))}</td><td className="p-3">{r.transactionDescription}{r.partyName&&<div className="text-xs text-muted-foreground">Cadastro: {r.partyName}</div>}{r.erpParty&&<div className="text-xs text-muted-foreground">Histórico AGNE: {r.erpParty}</div>}{r.erpDocument&&<div className="text-xs text-muted-foreground">Documento ERP: {r.erpDocument}</div>}{r.erpCode&&<div className="text-xs text-muted-foreground">Código ERP: {r.erpCode}</div>}<div className="text-xs text-muted-foreground">Baixa: {r.paymentDate.split("-").reverse().join("/")}</div>{r.erpConflict&&<div className="text-xs text-amber-500">Histórico conflitante</div>}</td>
            <td className="p-3 text-xs">{r.evidence??"Somente data e valor"}{comparisonByEntry.has(r.entryId)&&<div className="mt-1 text-amber-500">Relatório: {settlementEvidenceLabel(comparisonByEntry.get(r.entryId)!.status)}<div>{[...comparisonByEntry.get(r.entryId)!.matches,...comparisonByEntry.get(r.entryId)!.conflicts.map(c=>"Diverge: "+c)].join(" · ")}</div></div>}</td>
            <td className="p-3"><Button size="sm" variant="ghost" disabled={mutation.isPending} onClick={()=>onOpenBank(r.accountId,r.importId)}>Abrir extrato</Button></td>
          </tr>)}</tbody></table></div>}
        {pages>1&&<div className="flex items-center justify-between"><Button size="sm" variant="outline" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Anterior</Button><span className="text-xs text-muted-foreground">Página {page+1} de {pages}</span><Button size="sm" variant="outline" disabled={page+1>=pages} onClick={()=>setPage(p=>p+1)}>Próxima</Button></div>}
        {selected.size>0&&<div className="rounded-lg border border-primary/40 p-4 space-y-3">
          <p className="font-medium">{approved.length} selecionadas · {formatBRL(approved.reduce((sum,r)=>sum+Math.abs(r.amountCents),0))}</p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} disabled={disabled} onChange={e=>setConfirmed(e.target.checked)} className="mt-1"/>Revisei os vínculos selecionados, inclusive cada sugestão sem identificação forte que marquei manualmente. Confirmo apenas a associação aos lançamentos existentes, sem criar despesas ou alterar valores.</label>
          <Button disabled={disabled||!confirmed||!approved.length} onClick={()=>mutation.mutate()}>{mutation.isPending?"Conciliando…":`Confirmar ${approved.length} vínculos`}</Button>
        </div>}
      </>}
    </CardContent>
  </Card>;
}
