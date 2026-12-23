import {useEffect,useMemo,useState} from "react";
import {useServerFn} from "@tanstack/react-start";
import {useMutation,useQuery,useQueryClient} from "@tanstack/react-query";
import {Button} from "@/components/ui/button";
import {Badge} from "@/components/ui/badge";
import {formatBRL} from "@/lib/money";
import {toast} from "sonner";
import {confirmAcquirerBankLinks,listAcquirerBankLinks,revokeAcquirerBankLink} from "./acquirer-reconciliation.functions";
import type {reconcileBankDeposits} from "./acquirer-reconciliation.domain";
import type {BankLayout} from "./statement-pdf-layouts";

type Match=ReturnType<typeof reconcileBankDeposits>[number];
type Props={companyId:string;period:string;scope:string;matches:Match[];banks:BankLayout[];loading:boolean;error:boolean;onExport:(rows:Record<string,string|number|null>[])=>void};
const PAGE=20;
const money=(v:number|null)=>v===null?"—":formatBRL(v);
const date=(v:string|null)=>v?v.split("-").reverse().join("/"):"—";
export function AcquirerBankAudit({companyId,period,scope,matches,banks,loading,error,onExport}:Props){
  const qc=useQueryClient(), list=useServerFn(listAcquirerBankLinks), confirm=useServerFn(confirmAcquirerBankLinks), revoke=useServerFn(revokeAcquirerBankLink);
  const links=useQuery({queryKey:["acquirer-bank-links",companyId,period,scope],queryFn:()=>list({data:{companyId,period,scope}}),enabled:!!period&&!!scope});
  const [filter,setFilter]=useState<"ready"|"review"|"pending"|"destination"|"confirmed"|"all">("ready");
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<Set<string>>(new Set());
  const [checked,setChecked]=useState(false);
  const [revoking,setRevoking]=useState<string|null>(null);
  const active=useMemo(()=>new Map((links.data??[]).filter(x=>x.period===period&&x.scope===scope).map(x=>[x.source_key,x])),[links.data,period,scope]);
  const used=useMemo(()=>new Set((links.data??[]).map(x=>x.bank_entry_id)),[links.data]);
  const bankById=useMemo(()=>new Map(banks.flatMap(b=>b.rows.map(r=>[r.source,{...r,bank:b.bank}] as const))),[banks]);
  const confirmedRows=[...active.values()];
  const changedLinks=confirmedRows.filter(l=>!matches.some(m=>m.key===l.source_key&&m.expected===l.expected_cents&&m.bankEntryId===l.bank_entry_id));
  const classified=matches.filter(m=>!active.has(m.key));
  const ready=classified.filter(m=>m.status==="sugestão exata"&&m.channel!=="pix"&&m.channel!=="wallet-release"&&m.bankEntryId&&!used.has(m.bankEntryId));
  const review=classified.filter(m=>m.status==="revisão individual"||m.status==="sugestão exata"&&m.channel==="pix");
  const destination=classified.filter(m=>m.channel==="wallet-release");
  const pending=classified.filter(m=>!ready.includes(m)&&!review.includes(m)&&!destination.includes(m)&&m.expected>0);
  const readyIds=new Set(ready.map(m=>m.key));
  const rows=(filter==="ready"?ready:filter==="review"?review:filter==="pending"?pending:filter==="destination"?destination:filter==="confirmed"?[]:matches);
  const total=filter==="confirmed"?confirmedRows.length:rows.length;
  const pages=Math.max(1,Math.ceil(total/PAGE));
  const approved=ready.filter(m=>selected.has(m.key));
  useEffect(()=>{setSelected(new Set());setChecked(false);setPage(0);setRevoking(null);},[period,scope,links.data,matches]);
  const invalidate=()=>Promise.all(["acquirer-bank-links","acquirer-bank-evidence","bank-statement-entries","bank-statement-imports"].map(k=>qc.invalidateQueries({queryKey:[k,companyId]})));
  const mutation=useMutation({mutationFn:()=>confirm({data:{companyId,period,scope,confirmed:true,pairs:approved.map(m=>({key:m.key,bankEntryId:m.bankEntryId!}))}}),onSuccess:async r=>{toast.success(r.confirmed+" créditos confirmados como evidência.");setSelected(new Set());setChecked(false);await invalidate();},onError:e=>{toast.error(e.message);setSelected(new Set());setChecked(false);void invalidate();}});
  const undo=useMutation({mutationFn:(linkId:string)=>revoke({data:{companyId,linkId,confirmed:true}}),onSuccess:async()=>{toast.success("Vínculo revogado; histórico preservado.");setRevoking(null);await invalidate();},onError:e=>toast.error(e.message)});
  const busy=loading||links.isFetching||mutation.isPending||undo.isPending;
  const disabled=busy||error||links.isError||!links.isSuccess;
  const tabs=[["ready","Confirmáveis",ready.length],["review","Revisão individual",review.length],["pending","Pendências",pending.length],["destination","Saldo liberado",destination.length],["confirmed","Confirmados",active.size],["all","Todos",matches.length]] as const;
  const visible=rows.slice(page*PAGE,(page+1)*PAGE);
  const totalValue=(r:Match[])=>r.reduce((n,m)=>n+m.expected,0);
  return <section className="space-y-3">
    <p className="text-sm text-muted-foreground">Cartões e repasses identificados são separados de PIX individuais e gravames. A confirmação registra somente a evidência de recebimento: não cria receita, não altera DRE nem dá baixa em vendas.</p>
    {(loading||links.isLoading)&&<p className="text-xs">Carregando evidências…</p>}
    {(error||links.isError)&&<p role="alert" className="text-sm text-destructive">Não foi possível carregar todas as evidências. Confirmação indisponível; atualize a análise.</p>}
    {changedLinks.length>0&&<p role="alert" className="text-sm text-amber-500">{changedLinks.length} vínculo(s) confirmado(s) não coincidem mais com a análise atual; confira o histórico e revogue somente após revisar.</p>}
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
      {[["Sugestões identificadas",ready.length+" · "+money(totalValue(ready))],["Revisão individual",review.length+" · "+money(totalValue(review))],["Créditos confirmados",active.size+" · "+money(confirmedRows.reduce((n,m)=>n+m.expected_cents,0))],["Pendências / conflitos",String(pending.length)],["Saldo liberado · destino a comprovar",money(totalValue(destination))]].map(([label,value])=><div className="rounded-lg border p-3" key={label}><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold mt-1">{value}</p></div>)}
    </div>
    <p className="text-xs text-muted-foreground">{banks.length} contas com extrato importado. Para repasses identificados, busca de até três dias corridos após a data do relatório; PIX e repasses próprios exigem a mesma data. A ausência de correspondência não significa falta de pagamento.</p>
    <div className="flex flex-wrap gap-2">{tabs.map(([key,label,count])=><Button size="sm" variant={filter===key?"default":"outline"} key={key} onClick={()=>{setFilter(key);setPage(0);}}>{label} ({count})</Button>)}<Button variant="outline" size="sm" onClick={()=>onExport([
      ...matches.map(m=>({adquirente:m.provider,canal:m.channel,data:m.date,valor_centavos:m.expected,conta:m.bank,data_banco:m.bankDate,evidencia:m.evidence,situacao:active.has(m.key)?"Confirmado":m.bankEntryId&&used.has(m.bankEntryId)?"Crédito já utilizado":m.status,registro_banco:active.get(m.key)?.bank_entry_id??m.bankEntryId})),
      ...confirmedRows.filter(l=>!matches.some(m=>m.key===l.source_key)).map(l=>({adquirente:l.provider,canal:"",data:l.source_date,valor_centavos:l.expected_cents,conta:bankById.get(l.bank_entry_id)?.bank??null,data_banco:bankById.get(l.bank_entry_id)?.date??null,evidencia:"Vínculo histórico: conferir",situacao:"Confirmado",registro_banco:l.bank_entry_id}))
    ])}>Exportar evidências</Button></div>
    {filter==="destination"&&<p className="text-sm text-amber-500">Pagamentos liberados com contrapartida no próprio relatório PagBank. Não são depósitos bancários comprovados. Importe o extrato de movimentações da conta PagBank para confirmar o destino.</p>}
    {filter==="pending"&&<p className="text-xs text-muted-foreground">Vero e Banricompras: datas previstas de liquidação precisam de comprovante de crédito efetivo; ausência de vínculo não significa inadimplência.</p>}
    {filter==="review"&&<p className="text-sm text-amber-500">Coincidência de data e valor não prova a origem de um PIX. Confira comprovante ou identificador no ERP. Essas linhas não podem ser confirmadas em lote.</p>}
    {filter==="ready"&&<div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={disabled||!ready.length} onClick={()=>{setSelected(new Set(ready.slice(0,100).map(m=>m.key)));setChecked(false);}}>Selecionar até 100</Button><Button size="sm" variant="ghost" disabled={busy||!selected.size} onClick={()=>{setSelected(new Set());setChecked(false);}}>Limpar seleção</Button></div>}
    <div className="overflow-x-auto rounded-lg border"><table className="w-full text-sm">
      <thead className="bg-muted/50 text-left text-xs"><tr>{filter==="ready"&&<th className="p-2">Selecionar</th>}<th className="p-2">Origem / data</th><th className="p-2 text-right">Valor</th><th className="p-2">Banco / data do crédito</th><th className="p-2">Situação</th></tr></thead>
      <tbody>
        {filter==="confirmed"?confirmedRows.slice(page*PAGE,(page+1)*PAGE).map(l=>{const b=bankById.get(l.bank_entry_id);return <tr className="border-t" key={l.id}><td className="p-2">{l.provider}<div className="text-xs text-muted-foreground">{date(l.source_date)}</div></td><td className="p-2 text-right whitespace-nowrap">{money(l.expected_cents)}</td><td className="p-2">{b?.bank??"Extrato vinculado"}<div className="text-xs text-muted-foreground">{date(b?.date??null)} · {b?.description}</div></td><td className="p-2"><Badge>Confirmado</Badge>{revoking===l.id?<div className="flex flex-wrap gap-1"><Button size="sm" variant="destructive" disabled={busy} onClick={()=>undo.mutate(l.id)}>Confirmar revogação</Button><Button size="sm" variant="ghost" onClick={()=>setRevoking(null)}>Cancelar</Button></div>:<Button size="sm" variant="ghost" disabled={busy} onClick={()=>setRevoking(l.id)}>Revogar</Button>}</td></tr>}):visible.map(m=>{
          const existing=active.get(m.key);
          const provider=m.provider==="cielo"?"Cielo — cartões":m.provider==="pagbank"?"PagBank":m.provider==="vero"?"Vero":m.provider==="banricompras"?"Banricompras":m.provider;
          const status=existing?"Confirmado":m.bankEntryId&&used.has(m.bankEntryId)?"Crédito já utilizado":m.status;
          return <tr key={m.key} className="border-t">{filter==="ready"&&<td className="p-2"><input type="checkbox" checked={selected.has(m.key)} aria-label={"Selecionar "+provider+" "+date(m.date)} disabled={disabled||!readyIds.has(m.key)||(!selected.has(m.key)&&selected.size>=100)} onChange={e=>{setChecked(false);setSelected(prev=>{const next=new Set(prev);if(e.target.checked)next.add(m.key);else next.delete(m.key);return next;});}}/></td>}
            <td className="p-2">{provider}<div className="text-xs text-muted-foreground">{date(m.date)} · {m.sourceCount} registro(s)</div></td><td className="p-2 text-right whitespace-nowrap tabular-nums">{money(m.expected)}</td><td className="p-2">{m.bank??"—"}<div className="text-xs text-muted-foreground">{date(m.bankDate)} {m.bankDescription&&"· "+m.bankDescription}</div></td><td className="p-2"><Badge variant={status==="Confirmado"?"default":"outline"}>{status}</Badge>{m.evidence&&<div className="text-xs text-muted-foreground">{m.evidence}</div>}</td></tr>;
        })}
        {!total&&<tr><td className="p-4 text-center text-muted-foreground" colSpan={filter==="ready"?5:4}>Nenhuma movimentação neste filtro.</td></tr>}
      </tbody></table></div>
    {pages>1&&<div className="flex items-center justify-between"><Button variant="outline" size="sm" disabled={page===0} onClick={()=>setPage(p=>p-1)}>Anterior</Button><span className="text-xs">Página {page+1} de {pages}</span><Button variant="outline" size="sm" disabled={page+1>=pages} onClick={()=>setPage(p=>p+1)}>Próxima</Button></div>}
    {!!selected.size&&<div className="space-y-3 rounded-md border border-primary/40 p-3"><p className="font-medium">{approved.length} vínculos selecionados · {money(totalValue(approved))}</p><label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>setChecked(e.target.checked)}/>Conferi a origem dos créditos. Confirmo somente a evidência bancária, sem criar ou alterar lançamentos.</label><Button disabled={disabled||!checked||!approved.length} onClick={()=>mutation.mutate()}>{mutation.isPending?"Confirmando…":"Confirmar "+approved.length+" vínculos"}</Button></div>}
  </section>;
}
