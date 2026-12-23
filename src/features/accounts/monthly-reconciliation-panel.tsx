import {useState} from "react";
import {useServerFn} from "@tanstack/react-start";
import {useQuery} from "@tanstack/react-query";
import {Download,RefreshCw,ArrowRight} from "lucide-react";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Badge} from "@/components/ui/badge";
import {formatBRL} from "@/lib/money";
import {STATEMENT_MONTH_PATTERN,statementPeriodLabel} from "./statement-history";
import {loadMonthlyReconciliation} from "./monthly-reconciliation.functions";
import {closeCsvCell,type buildMonthlyReconciliation} from "./monthly-reconciliation.domain";

type Result=ReturnType<typeof buildMonthlyReconciliation>;
type Value={count:number;cents:number};
const money=(v:number|null|undefined)=>v==null?"—":formatBRL(v);
const n=(v:number)=>v.toLocaleString("pt-BR");
const providerName=(s:string)=>({cielo:"Cielo — cartões",pagbank:"PagBank",vero:"Vero",banricompras:"Banricompras","vloz-balance":"Vloz — saldo","vloz-sales":"Vloz — vendas"}[s]??s);
const bankStatus=(s:string)=>({balanced:"Saldo do arquivo confere",difference:"Diferença no arquivo",review:"Saldos a revisar",missing:"Sem extrato"}[s]??s);
const countValue=(v:Value)=><><span className="font-medium tabular-nums">{n(v.count)}</span><div className="text-xs text-muted-foreground whitespace-nowrap">{money(v.cents)}</div></>;
function Metric({label,value,detail}:{label:string;value:string;detail?:string}){return <div className="rounded-lg border bg-card/40 p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>{detail&&<div className="text-xs text-muted-foreground mt-1">{detail}</div>}</div>;}
function exportDiagnostic(data:Result){
  const rows:(string|number|null)[][]=[["Mês","Seção","Item","Indicador","Quantidade","Valor (centavos)","Observação"]];
  const row=(section:string,item:string,metric:string,count:number|null,cents:number|null,note="")=>rows.push([data.month,section,item,metric,count,cents,note]);
  row("Bancos","Movimentos","Créditos",null,data.bank.credits,"Movimentação bruta; não equivale a receita");
  row("Bancos","Movimentos","Débitos",null,data.bank.debits,"Movimentação bruta; não equivale a despesa");
  row("Bancos","Movimentos","Variação",data.bank.totalEntries,data.bank.net);
  const bankLabels={matched:"Vínculo financeiro",evidence:"Evidência adquirente",ignored:"Ignorado",pending:"Pendente",conflict:"Conflito"};
  for(const a of data.bank.accounts){
    row("Banco",a.name,"Movimentação líquida",a.rows,a.net,bankStatus(a.arithmetic));
    row("Banco",a.name,"Créditos",null,a.credit);
    row("Banco",a.name,"Débitos",null,a.debit);
    for(const [k,v] of Object.entries(a.states))row("Banco",a.name,bankLabels[k as keyof typeof bankLabels],v.count,v.cents,"Valor absoluto das movimentações");
    for(const f of a.files){const label=statementPeriodLabel(f.start,f.end);row("Banco",a.name,"Saldo inicial do arquivo",null,f.opening,label);row("Banco",a.name,"Saldo final do arquivo",null,f.closing,label);row("Banco",a.name,"Diferença aritmética do arquivo",null,f.difference,label+"; não atesta cobertura integral do mês");}
    row("Tarifas bancárias",a.name,"Detectadas em débitos",null,a.bankFees);row("Tarifas bancárias",a.name,"Sem vínculo financeiro",null,a.pendingFee);
  }
  const acqLabels={confirmed:"Evidência válida",ready:"Sugestão forte",review:"Revisão individual",pending:"Pendente/conflito",destination:"Saldo liberado sem destino",adjustment:"Ajuste líquido/nulo"};
  for(const p of data.acquirers.providers)for(const [k,v] of Object.entries(p.states))row("Adquirentes",providerName(p.provider),acqLabels[k as keyof typeof acqLabels],v.count,v.cents,"Evidência de liquidação; não somar aos créditos bancários");
  for(const f of data.acquirers.feeRows){row("Taxas adquirentes",providerName(f.provider),"Base de vendas",null,f.gross);row("Taxas adquirentes",providerName(f.provider),"Taxas de vendas",null,f.fees);row("Taxas adquirentes",providerName(f.provider),"Taxas de ajustes",null,f.adjustmentFees);}
  data.acquirers.vloz.forEach((v,i)=>{const item="Saldo Vloz "+(i+1);row("Vloz",item,"Saldo inicial",null,v.opening);row("Vloz",item,"Split",null,v.plan);row("Vloz",item,"Cashback",null,v.cashback);row("Vloz",item,"Abatimentos",null,v.used);row("Vloz",item,"Saldo final",null,v.closing);row("Vloz",item,"Diferença aritmética do extrato de crédito",null,v.difference);row("Vloz",item,"Diferença split PagBank",null,v.splitDifference);});
  row("Vloz","Fornecedores","Abatimentos únicos elegíveis",data.acquirers.usageCount,data.acquirers.usageCents);
  row("Vloz","Fornecedores","Evidência confirmada",null,data.acquirers.supplierAllocated);
  row("Vloz","Fornecedores","A comprovar",null,data.acquirers.supplierPending,"Não representa saída de caixa");
  row("Controle","Cobertura","Extratos com diferença",data.bank.differentFiles,null);
  row("Controle","Cobertura","Extratos sem verificação",data.bank.unverifiableFiles,null);
  row("Controle","Cobertura","Contas sem extrato",data.bank.accountsWithoutStatements,null);
  row("Controle","Cobertura","Importações incompletas",data.bank.unfinishedImports,null);
  row("Controle","Cobertura","Movimentos fora de importação elegível",data.bank.unimportedRows,null);
  row("Controle","Adquirentes","Relatórios fora do mês exato",data.acquirers.partialCount,null);
  row("Controle","Adquirentes","Vínculos a revisar",data.acquirers.conflicts,null);
  row("Controle","Vloz","Vínculos a revisar",data.acquirers.supplierConflicts,null);
  row("Controle","Cobertura","Fontes históricas ausentes",data.acquirers.missingKinds.length,null,data.acquirers.missingKinds.join(", "));
  for(const warning of data.acquirers.warnings)row("Controle","Adquirentes","Aviso",null,null,warning);
  row("Controle","Fechamento","Diagnóstico",null,null,"Não bloqueia o mês; não certifica cobertura documental nem altera DRE ou lançamentos");
  const csv="\uFEFF"+rows.map(r=>r.map(closeCsvCell).join(";")).join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="diagnostico-fechamento-"+data.month+".csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function MonthlyReconciliationPanel({companyId,initialMonth,onMonth,onClose,onOpenBank,onOpenBatch,onOpenAcquirers}:{companyId:string;initialMonth?:string;onMonth:(month:string)=>void;onClose:()=>void;onOpenBank:(accountId:string,importId?:string)=>void;onOpenBatch:(month:string)=>void;onOpenAcquirers:(period:string,tab?:"bank"|"supplier")=>void}){
  const load=useServerFn(loadMonthlyReconciliation);
  const [month,setMonth]=useState(initialMonth);
  const q=useQuery({queryKey:["monthly-reconciliation",companyId,month??"latest"],queryFn:()=>load({data:{companyId,month}}),staleTime:0,refetchOnMount:"always",refetchOnWindowFocus:false});
  const data=q.data;
  const b=data?.bank,a=data?.acquirers;
  const needsReview=!!data&&(b!.unresolved>0||b!.totals.ignored.count>0||b!.accountsWithoutStatements>0||b!.unverifiableFiles>0||b!.differentFiles>0||b!.unfinishedImports>0||b!.unimportedRows>0||a!.partialCount>0||a!.warnings.length>0||a!.missingKinds.length>0||a!.conflicts>0||a!.supplierConflicts>0||a!.splitSalesPending>0||a!.supplierPending>0||a!.vloz.some(v=>v.difference!==0||v.splitDifference!==0||v.gaps>0||v.inconsistentRows>0)||a!.totals.ready.count+a!.totals.review.count+a!.totals.pending.count+a!.totals.destination.count>0);
  const remember=()=>{if(data)onMonth(data.month);};
  return <Card className="glass-card">
    <CardHeader className="flex flex-wrap flex-row items-start justify-between gap-3">
      <div><CardTitle>Fechamento mensal · conciliação</CardTitle><p className="text-sm text-muted-foreground mt-1">Diagnóstico consolidado para conferência de bancos, adquirentes, taxas e crédito Vloz.</p></div>
      <Button variant="outline" onClick={onClose}>Fechar</Button>
    </CardHeader>
    <CardContent className="space-y-5">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-sm space-y-1">Mês de referência<Input type="month" value={month??data?.month??""} onChange={e=>{if(STATEMENT_MONTH_PATTERN.test(e.target.value)){setMonth(e.target.value);onMonth(e.target.value);}}}/></label>
        <Button variant="outline" disabled={q.isFetching} onClick={()=>void q.refetch()}><RefreshCw className="mr-2 h-4 w-4"/>{q.isFetching?"Atualizando…":"Atualizar"}</Button>
        <Button variant="outline" disabled={!data||q.isFetching||q.isError} onClick={()=>data&&exportDiagnostic(data)}><Download className="mr-2 h-4 w-4"/>Exportar diagnóstico CSV</Button>
      </div>
      {q.isError&&<p role="alert" className="text-sm text-destructive">Não foi possível carregar todos os dados do mês: {q.error.message}. Nenhum resultado parcial será apresentado.</p>}
      {q.isLoading&&<p className="text-sm text-muted-foreground">Consolidando os extratos e evidências…</p>}
      {data&&b&&a&&!q.isError&&<>
        <div className="rounded-lg border p-3 flex flex-wrap items-center justify-between gap-3">
          <div><Badge variant="outline" className={needsReview?"text-amber-500":""}>{!b.fileCount&&!a.reports?"Sem dados no mês":needsReview?"Fechamento em conferência":"Revisar cobertura documental"}</Badge><p className="text-sm mt-1 text-muted-foreground">Este painel não fecha ou bloqueia a competência e não comprova sozinho que todos os extratos foram recebidos.</p></div>
          <p className="text-xs text-muted-foreground">Atualizado {new Date(q.dataUpdatedAt).toLocaleString("pt-BR")}</p>
        </div>
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold">Movimentação bancária</h3><Button size="sm" variant="outline" onClick={()=>{remember();onOpenBatch(data.month);}}>Conciliar em lote <ArrowRight className="ml-2 h-4 w-4"/></Button></div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <Metric label="Créditos nos extratos" value={money(b.credits)}/>
            <Metric label="Débitos nos extratos" value={money(b.debits)}/>
            <Metric label="Variação líquida" value={money(b.net)}/>
            <Metric label="Movimentações" value={n(b.totalEntries)} detail={b.fileCount+" extratos importados"}/>
            <Metric label="Com vínculo financeiro" value={n(b.totals.matched.count)} detail={money(b.totals.matched.cents)+" em valores absolutos"}/>
            <Metric label="Com evidência de adquirente" value={n(b.totals.evidence.count)} detail={money(b.totals.evidence.cents)}/>
            <Metric label="Pendentes / conflitos" value={n(b.unresolved)} detail={money(b.totals.pending.cents+b.totals.conflict.cents)+" em valores absolutos"}/>
            <Metric label="Ignorados" value={n(b.totals.ignored.count)} detail="Não são conciliações financeiras"/>
          </div>
          <p className="text-xs text-muted-foreground">Créditos e débitos brutos incluem transferências, repasses e aplicações. Não são receitas ou despesas do DRE. Cada movimento é contado uma vez; evidência de adquirente é separada de vínculo financeiro.</p>
          {b.totalEntries>0&&<div><div className="h-2 flex rounded-full overflow-hidden bg-muted" aria-label="Distribuição das movimentações">{([["matched","bg-primary"],["evidence","bg-sky-500"],["ignored","bg-slate-400"],["pending","bg-amber-500"],["conflict","bg-destructive"]] as const).map(([key,cls])=><div key={key} className={cls} style={{width:b.totals[key].count/b.totalEntries*100+"%"}}/>)}</div><p className="text-xs text-muted-foreground mt-1">{((b.totals.matched.count+b.totals.evidence.count)/b.totalEntries*100).toLocaleString("pt-BR",{maximumFractionDigits:1})}% vinculadas a lançamento ou evidência (não equivale a fechamento contábil)</p></div>}
          <div className="rounded-lg border p-3 text-sm space-y-1">
            <p><strong>{b.balancedFiles}/{b.fileCount}</strong> arquivos fecham aritmeticamente · {b.differentFiles} com diferença · {b.unverifiableFiles} sem verificação possível.</p>
            <p className="text-xs text-muted-foreground">{b.accountsWithoutStatements} contas bancárias sem extrato · {b.unfinishedImports} importações incompletas · {b.unimportedRows} movimentos excluídos de importações não elegíveis. Caixa físico e crédito de fornecedor não entram nos totais bancários.</p>
            <p className="text-xs text-muted-foreground">As datas armazenadas delimitam movimentos importados, não garantem cobertura de todo o mês. Saldos de arquivos com datas diferentes não são somados; verifique o período original.</p>
          </div>
          <div className="overflow-x-auto rounded-lg border"><table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs"><tr><th className="p-3">Conta / arquivo</th><th className="p-3 text-right">Créditos</th><th className="p-3 text-right">Débitos</th><th className="p-3 text-right">Saldo final do arquivo</th><th className="p-3 text-right">Pendências</th><th className="p-3">Conferência</th></tr></thead>
            <tbody>{b.accounts.map(x=><tr key={x.id} className="border-t align-top">
              <td className="p-3"><div className="font-medium">{x.name}</div><div className="text-xs text-muted-foreground">{n(x.rows)} movimentos · {x.files.length} arquivo(s)</div>{x.files.length>0&&<details className="mt-1 text-xs"><summary className="cursor-pointer text-primary">Detalhar saldos dos arquivos</summary>{x.files.map(f=><div key={f.id} className="mt-2 border-l pl-2 space-y-1"><p>{statementPeriodLabel(f.start,f.end)}</p><p>Inicial {money(f.opening)} · Final {money(f.closing)}</p><p>Diferença: {money(f.difference)} {f.duplicateCount>0?"· "+f.duplicateCount+" duplicidades excluídas":""}</p><Button variant="ghost" size="sm" onClick={()=>{remember();onOpenBank(x.id,f.id);}}>Abrir extrato</Button></div>)}</details>}</td>
              <td className="p-3 text-right whitespace-nowrap">{money(x.credit)}</td><td className="p-3 text-right whitespace-nowrap">{money(x.debit)}</td><td className="p-3 text-right whitespace-nowrap">{money(x.closing)}</td><td className="p-3 text-right">{n(x.states.pending.count+x.states.conflict.count)}{x.states.ignored.count>0&&<div className="text-xs text-muted-foreground">{x.states.ignored.count} ignoradas</div>}</td>
              <td className="p-3"><Badge variant="outline" className={x.arithmetic!=="balanced"?"text-amber-500":"text-primary"}>{bankStatus(x.arithmetic)}</Badge>{x.overlap&&<p className="text-xs text-amber-500">Arquivos sobrepostos</p>}<Button variant="ghost" size="sm" className="block" onClick={()=>{remember();onOpenBank(x.id,x.files.length===1?x.files[0].id:undefined);}}>Conciliar</Button></td>
            </tr>)}</tbody></table></div>
        </section>
        <section className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold">Adquirentes · liquidação</h3><Button variant="outline" size="sm" onClick={()=>{remember();onOpenAcquirers(a.period,"bank");}}>Conferir créditos <ArrowRight className="ml-2 h-4 w-4"/></Button></div>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            <Metric label="Evidências confirmadas" value={money(a.totals.confirmed.cents)} detail={n(a.totals.confirmed.count)+" grupos"}/>
            <Metric label="Sugestões fortes" value={money(a.totals.ready.cents)} detail={n(a.totals.ready.count)+" grupos a confirmar"}/>
            <Metric label="Revisão individual" value={money(a.totals.review.cents)} detail={n(a.totals.review.count)+" grupos"}/>
            <Metric label="Pendências de liquidação" value={money(a.totals.pending.cents)} detail={n(a.totals.pending.count)+" grupos"}/>
            <Metric label="Saldo liberado sem destino" value={money(a.totals.destination.cents)} detail="Necessita extrato da conta PagBank"/>
          </div>
          <p className="text-xs text-muted-foreground">{a.reports} relatórios do mês integral · {a.scopes} titular(es) · {a.partialCount} relatório(s) de período parcial/sobreposto excluído(s) das somas. Os valores não devem ser somados aos créditos bancários. Ajustes líquidos ou nulos: {n(a.totals.adjustment.count)} ({money(a.totals.adjustment.cents)}).</p>
          {a.conflicts>0&&<p role="alert" className="text-sm text-amber-500">{a.conflicts} evidências já gravadas divergem da análise atual; revise antes do fechamento.</p>}
          {!!a.missingKinds.length&&<p className="text-sm text-amber-500">Fontes de meses anteriores não presentes neste mês: {a.missingKinds.map(providerName).join(", ")}.</p>}
          <div className="overflow-x-auto rounded-lg border"><table className="w-full text-sm"><thead className="bg-muted/50 text-left text-xs"><tr><th className="p-3">Adquirente</th><th className="p-3 text-right">Confirmado</th><th className="p-3 text-right">Sugestão forte</th><th className="p-3 text-right">Revisão</th><th className="p-3 text-right">Pendente</th><th className="p-3 text-right">Destino a comprovar</th></tr></thead>
            <tbody>{a.providers.map(p=><tr key={p.provider} className="border-t"><td className="p-3 font-medium">{providerName(p.provider)}</td>{(["confirmed","ready","review","pending","destination"] as const).map(k=><td key={k} className="p-3 text-right">{countValue(p.states[k])}</td>)}</tr>)}{!a.providers.length&&<tr><td colSpan={6} className="text-center text-muted-foreground p-4">Nenhum relatório mensal elegível.</td></tr>}</tbody></table></div>
          {a.warnings.length>0&&<details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm">Avisos de fonte e duplicidade ({a.warnings.length})</summary><ul className="pl-4 text-xs text-muted-foreground list-disc mt-2 space-y-1">{a.warnings.map(w=><li key={w}>{w}</li>)}</ul></details>}
        </section>
        <section className="space-y-3 border-t pt-4">
          <h3 className="text-lg font-semibold">Taxas e tarifas</h3>
          <div className="grid sm:grid-cols-3 gap-2"><Metric label="Tarifas detectadas em débitos bancários" value={money(b.fees)}/><Metric label="Tarifas sem vínculo financeiro" value={money(b.feesPending)}/><Metric label="Taxas sobre vendas nos relatórios" value={money(a.feeRows.reduce((s,f)=>s+f.fees,0))}/></div>
          <p className="text-xs text-muted-foreground">Taxas de adquirente e tarifas bancárias são apuradas separadamente. Valores reportados não são lançamentos confirmados; confira a origem antes de contabilizá-los.</p>
          <div className="overflow-x-auto rounded-lg border"><table className="w-full text-sm"><thead className="bg-muted/50 text-left text-xs"><tr><th className="p-3">Origem</th><th className="p-3 text-right">Base de vendas</th><th className="p-3 text-right">Taxa de vendas</th><th className="p-3 text-right">Taxa efetiva</th><th className="p-3 text-right">Taxas de ajustes</th></tr></thead><tbody>{a.feeRows.map(f=><tr key={f.provider} className="border-t"><td className="p-3">{providerName(f.provider)}</td><td className="p-3 text-right">{money(f.gross)}</td><td className="p-3 text-right">{money(f.fees)}</td><td className="p-3 text-right">{f.gross>0?(100*f.fees/f.gross).toLocaleString("pt-BR",{maximumFractionDigits:2})+"%":"—"}</td><td className="p-3 text-right">{money(f.adjustmentFees)}</td></tr>)}</tbody></table></div>
        </section>
        <section className="space-y-3 border-t pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-lg font-semibold">Saldo Vloz · crédito de fornecedor</h3><Button variant="outline" size="sm" onClick={()=>{remember();onOpenAcquirers(a.period,"supplier");}}>Conferir abatimentos <ArrowRight className="ml-2 h-4 w-4"/></Button></div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2"><Metric label="Abatimentos únicos elegíveis" value={money(a.usageCents)} detail={n(a.usageCount)+" transições"}/><Metric label="Valor vinculado a títulos" value={money(a.supplierAllocated)}/><Metric label="Abatimentos a comprovar" value={money(a.supplierPending)}/><Metric label="Vendas split a revisar" value={n(a.splitSalesPending)} detail={n(a.splitSales)+" vendas no relatório"}/></div>
          {a.vloz.map((v,i)=><div key={v.scope+":"+i} className="rounded-lg border p-3 space-y-2"><p className="font-medium text-sm">Titular …{v.scope.slice(-4)}</p><div className="grid grid-cols-2 lg:grid-cols-4 gap-2">{[["Saldo inicial",v.opening],["Crédito split",v.plan],["Cashback",v.cashback],["Saldo utilizado",v.used],["Saldo final informado",v.closing],["Diferença do saldo",v.difference],["Diferença split PagBank",v.splitDifference]].map(([label,value])=><Metric key={String(label)} label={String(label)} value={money(value as number|null)}/>)}</div><p className="text-xs text-muted-foreground">{v.gaps} quebra(s) entre saldos · {v.inconsistentRows} linhas inconsistentes. Não ajustar automaticamente.</p></div>)}
          {!a.vloz.length&&<p className="text-sm text-muted-foreground">Sem relatório mensal do saldo Vloz.</p>}
          {a.supplierConflicts>0&&<p className="text-sm text-amber-500">{a.supplierConflicts} vínculos de abatimentos precisam de revisão.</p>}
          <p className="text-xs text-muted-foreground">Saldo Vloz não é caixa livre. Uso do crédito em cimento não gera nova saída bancária, nem altera título ou CMV neste painel.</p>
        </section>
      </>}
    </CardContent>
  </Card>;
}
