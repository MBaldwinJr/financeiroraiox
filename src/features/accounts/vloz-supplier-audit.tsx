import {useState,useEffect} from "react";
import {useServerFn} from "@tanstack/react-start";
import {useQuery,useMutation,useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Badge} from "@/components/ui/badge";
import {formatBRL} from "@/lib/money";
import {toast} from "sonner";
import {loadVlozSupplierAudit,confirmVlozSupplierEvidence,revokeVlozSupplierEvidence} from "./acquirer-reconciliation.functions";
import {remainingVlozEvidence,suggestSupplierTitles} from "./acquirer-reconciliation.domain";

const money=(v:number|null|undefined)=>v==null?"—":formatBRL(v);
const PAGE=15;
const cents=(s:string)=>/^\d+(?:[.,]\d{1,2})?$/.test(s.trim())?Math.round(Number(s.trim().replace(",","."))*100):0;
export function VlozSupplierAudit({companyId,period,scope}:{companyId:string;period:string;scope:string}){
  const qc=useQueryClient(),load=useServerFn(loadVlozSupplierAudit),confirm=useServerFn(confirmVlozSupplierEvidence),revoke=useServerFn(revokeVlozSupplierEvidence);
  const queryKey=["vloz-supplier-audit",companyId,period,scope];
  const q=useQuery({queryKey,queryFn:()=>load({data:{companyId,period,scope}}),enabled:!!period&&!!scope});
  const [filter,setFilter]=useState<"pending"|"complete"|"all">("pending"),[page,setPage]=useState(0);
  const [source,setSource]=useState(""),[titleId,setTitleId]=useState(""),[search,setSearch]=useState(""),[amount,setAmount]=useState(""),[reference,setReference]=useState(""),[checked,setChecked]=useState(false),[revoking,setRevoking]=useState("");
  const {usage=[],titles=[],allocations=[]}=q.data??{};
  const used=(key:string)=>allocations.filter(a=>a.source_key===key).reduce((n,a)=>n+a.applied_cents,0);
  const pending=usage.filter(u=>used(u.key)<u.credit.amount), complete=usage.filter(u=>used(u.key)>=u.credit.amount);
  const rows=filter==="pending"?pending:filter==="complete"?complete:usage;
  const u=usage.find(x=>x.key===source),t=titles.find(x=>x.id===titleId);
  const links=allocations.filter(a=>a.source_key===source);
  const remaining=u&&t?remainingVlozEvidence(u.key,t.id,u.credit.amount,t.amount,allocations):null;
  const isDuplicate=links.some(a=>a.title_id===titleId);
  const eligible=titles.filter(t=>!search.trim()||[t.description,t.notes,t.supplier,t.date,money(t.amount)].join(" ").toLowerCase().includes(search.toLowerCase().trim()));
  const suggested=u?suggestSupplierTitles([u.credit],titles)[0]?.candidates??[]:[];
  const value=cents(amount);
  const reset=()=>{setTitleId("");setSearch("");setAmount("");setReference("");setChecked(false);setRevoking("");};
  useEffect(()=>{setSource("");setPage(0);reset();},[companyId,period,scope]);
  const mutation=useMutation({mutationFn:()=>confirm({data:{companyId,period,scope,sourceKey:source,titleId,appliedCents:value,reference,confirmed:true}}),onSuccess:async()=>{toast.success("Evidência do abatimento registrada.");reset();await qc.invalidateQueries({queryKey});},onError:e=>{toast.error(e.message);setChecked(false);void qc.invalidateQueries({queryKey});}});
  const undo=useMutation({mutationFn:(linkId:string)=>revoke({data:{companyId,linkId,confirmed:true}}),onSuccess:async()=>{toast.success("Evidência revogada; histórico preservado.");setRevoking("");await qc.invalidateQueries({queryKey});},onError:e=>toast.error(e.message)});
  const busy=q.isFetching||mutation.isPending||undo.isPending;
  const total=usage.reduce((a,b)=>a+b.credit.amount,0), allocated=usage.reduce((a,b)=>a+used(b.key),0);
  const pages=Math.max(1,Math.ceil(rows.length/PAGE));
  const currentPage=Math.min(page,pages-1);
  return <section className="space-y-3">
    <p className="text-sm text-muted-foreground">O Saldo Vloz é crédito acumulado na Votorantim. Vincule o abatimento apenas ao título de compra que o documento comprovar. A confirmação não cria saída bancária, CMV, pagamento nem altera a situação do título.</p>
    {q.isLoading&&<p>Carregando abatimentos e títulos…</p>}
    {q.isError&&<p role="alert" className="text-destructive text-sm">Não foi possível carregar a conferência. <Button size="sm" variant="outline" onClick={()=>q.refetch()}>Tentar novamente</Button></p>}
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[["Abatimentos únicos",String(usage.length)],["Crédito utilizado",money(total)],["Evidência confirmada",money(allocated)],["A comprovar",money(total-allocated)]].map(([label,value])=><div className="rounded-lg border p-3" key={label}><div className="text-xs text-muted-foreground">{label}</div><div className="font-semibold">{value}</div></div>)}</div>
    <div className="flex flex-wrap gap-2">{([["pending","A conferir",pending.length],["complete","Comprovados",complete.length],["all","Todos",usage.length]] as const).map(([v,label,n])=><Button key={v} size="sm" variant={filter===v?"default":"outline"} onClick={()=>{setFilter(v);setPage(0);}}>{label} ({n})</Button>)}</div>
    <p className="text-xs text-muted-foreground">Transições repetidas ou sem utilização não somam novamente. Complemento não informado não equivale a zero. Valores inconsistentes ficam fora da vinculação até correção do relatório.</p>
    <div className="overflow-auto rounded-md border"><table className="w-full text-sm"><thead className="bg-muted/50 text-left text-xs"><tr><th className="p-2">Data / pedido / NF</th><th className="p-2 text-right">Vloz utilizado</th><th className="p-2 text-right">Complemento informado</th><th className="p-2 text-right">A comprovar</th><th className="p-2">Ação</th></tr></thead><tbody>
      {rows.slice(currentPage*PAGE,(currentPage+1)*PAGE).map(x=><tr key={x.key} className="border-t"><td className="p-2">{x.credit.date}<div className="text-xs text-muted-foreground">{x.credit.order||"Sem pedido"} · {x.invoices.join(", ")||"Sem NF"}</div></td><td className="p-2 text-right">{money(x.credit.amount)}</td><td className="p-2 text-right">{money(x.credit.complement)}</td><td className="p-2 text-right">{money(x.credit.amount-used(x.key))}</td><td className="p-2"><Button variant={source===x.key?"default":"outline"} size="sm" onClick={()=>{setSource(x.key);reset();}}>{used(x.key)>=x.credit.amount?"Ver vínculos":"Conferir"}</Button></td></tr>)}
      {!rows.length&&!q.isLoading&&<tr><td colSpan={5} className="p-4 text-center text-muted-foreground">Nenhum abatimento neste filtro.</td></tr>}</tbody></table></div>
    {pages>1&&<div className="flex justify-between items-center"><Button size="sm" variant="outline" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>Anterior</Button><span className="text-xs">Página {currentPage+1} de {pages}</span><Button size="sm" variant="outline" disabled={currentPage+1>=pages} onClick={()=>setPage(currentPage+1)}>Próxima</Button></div>}
    {u&&<div className="space-y-3 rounded-lg border border-primary/40 p-4">
      <div className="flex items-start justify-between gap-2"><div><h4 className="font-semibold">Conferência do abatimento · {money(u.credit.amount)}</h4><p className="text-xs text-muted-foreground">{u.credit.date} · Pedido {u.credit.order||"—"} · NF {u.invoices.join(", ")||"—"} · Restante {money(u.credit.amount-used(u.key))}</p></div><Button size="sm" variant="ghost" onClick={()=>{setSource("");reset();}}>Fechar</Button></div>
      {links.map(a=><div key={a.id} className="border rounded p-2 text-sm flex flex-wrap justify-between gap-2"><div><Badge>Confirmado</Badge> {money(a.applied_cents)} · {titles.find(t=>t.id===a.title_id)?.description??"Título vinculado"}<p className="text-xs text-muted-foreground">Documento: {a.reference}</p></div>{revoking===a.id?<div className="flex gap-1"><Button size="sm" variant="destructive" disabled={busy} onClick={()=>undo.mutate(a.id)}>Confirmar revogação</Button><Button size="sm" variant="ghost" onClick={()=>setRevoking("")}>Cancelar</Button></div>:<Button size="sm" variant="ghost" disabled={busy} onClick={()=>setRevoking(a.id)}>Revogar</Button>}</div>)}
      {used(u.key)<u.credit.amount&&<>
        <label className="block text-sm font-medium">Localizar título Votorantim</label>
        {suggested.length>0&&<p className="text-xs text-primary">Documento candidato encontrado. Confira antes de confirmar.</p>}
        <Input placeholder="Buscar descrição, NF, data ou valor" value={search} onChange={e=>setSearch(e.target.value)}/>
        <select aria-label="Título Votorantim" className="w-full rounded-md border bg-background p-2 text-sm" value={titleId} onChange={e=>{setTitleId(e.target.value);setAmount("");setChecked(false);}}>
          <option value="">Selecione o título ({eligible.length})</option>
          {eligible.map(t=><option key={t.id} value={t.id}>{suggested.some(s=>s.id===t.id)?"Documento candidato · ":""}{t.date} · {t.description} · {money(t.amount)} · {t.status==="paid"?"Pago":t.status}</option>)}
        </select>
        {t&&<div className="text-xs text-muted-foreground">{t.notes||"Sem referência nas observações do ERP."}<p>Disponível para evidência: {money(remaining?.maximum)}. {isDuplicate?"Este título já possui vínculo para o abatimento.":""}</p></div>}
        <div className="grid gap-2 sm:grid-cols-2"><label className="text-sm">Valor utilizado neste título (R$)<Input placeholder="0,00" inputMode="decimal" value={amount} onChange={e=>{setAmount(e.target.value);setChecked(false);}}/></label><label className="text-sm">NF, pedido ou comprovante verificado<Input maxLength={250} placeholder="Identificação do documento" value={reference} onChange={e=>{setReference(e.target.value);setChecked(false);}}/></label></div>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/>Conferi o documento e o valor aplicado. Registro somente a evidência, sem dar baixa no título.</label>
        <Button disabled={busy||q.isError||!t||!remaining||isDuplicate||!checked||reference.trim().length<5||!Number.isSafeInteger(value)||value<=0||value>(remaining?.maximum??0)} onClick={()=>mutation.mutate()}>Confirmar abatimento</Button>
      </>}
    </div>}
  </section>;
}
