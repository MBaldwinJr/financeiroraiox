import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeftRight, Plus, Wallet, ClipboardCheck } from "lucide-react";

import { useCompanyStore } from "@/stores/company-store";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { createBankAccount, listBankAccounts } from "@/features/catalog/catalog.functions";
import { formatBRL, toCents } from "@/lib/money";
import { MonthlyReconciliationPanel } from "./monthly-reconciliation-panel";
import { BankBatchPanel } from "./bank-batch-panel";
import { AcquirerReconciliationPanel } from "./acquirer-reconciliation-panel";
import { StatementIntakePanel } from "./statement-intake-panel";
import { BankReconciliationPanel } from "@/features/accounts/bank-reconciliation-panel";

export function BankAccountsPage() {
  const companyId = useCompanyStore((s) => s.activeCompanyId);
  const list = useServerFn(listBankAccounts);
  const create = useServerFn(createBankAccount);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [acquirersOpen,setAcquirersOpen]=useState(false);
  const [batchOpen,setBatchOpen]=useState(false);
  const [closingOpen,setClosingOpen]=useState(false);
  const [closingMonth,setClosingMonth]=useState<string|undefined>();
  const [batchMonth,setBatchMonth]=useState<string|undefined>();
  const [selectedAcquirerTab,setSelectedAcquirerTab]=useState<"bank"|"supplier"|undefined>();
  const [selectedAcquirerPeriod,setSelectedAcquirerPeriod]=useState<string|undefined>();
  const [name, setName] = useState("");
  const [balance, setBalance] = useState("0");
  const [reconciliationAccountId, setReconciliationAccountId] = useState<string | null>(null);
  const [selectedImportId,setSelectedImportId]=useState<string|undefined>();
  const reconciliationRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{setReconciliationAccountId(null);setSelectedImportId(undefined);setAcquirersOpen(false);setSelectedAcquirerPeriod(undefined);setSelectedAcquirerTab(undefined);setBatchOpen(false);setClosingOpen(false);setClosingMonth(undefined);setBatchMonth(undefined);},[companyId]);
  useEffect(()=>{if(reconciliationAccountId||acquirersOpen||batchOpen||closingOpen)reconciliationRef.current?.scrollIntoView({behavior:"smooth",block:"start"});},[reconciliationAccountId,acquirersOpen,selectedImportId,selectedAcquirerPeriod,batchOpen,closingOpen]);
  const openBank=(id:string,importId?:string)=>{setClosingOpen(false);setBatchOpen(false);setAcquirersOpen(false);setSelectedImportId(importId);setReconciliationAccountId(id);};
  const openAcquirers=(period?:string,tab?:"bank"|"supplier")=>{setClosingOpen(false);setSelectedAcquirerTab(tab);setBatchOpen(false);setReconciliationAccountId(null);setSelectedImportId(undefined);setSelectedAcquirerPeriod(period);setAcquirersOpen(true);};
  const openBatch=(month?:string)=>{setClosingOpen(false);setBatchMonth(month);setBatchOpen(true);setAcquirersOpen(false);setReconciliationAccountId(null);};
  const openClosing=()=>{setClosingOpen(true);setBatchOpen(false);setAcquirersOpen(false);setReconciliationAccountId(null);};

  const accounts = useQuery({
    queryKey: ["bank-accounts", companyId],
    queryFn: () => list({ data: { companyId: companyId! } }),
    enabled: !!companyId,
  });

  const mut = useMutation({
    mutationFn: () =>
      create({
        data: {
          companyId: companyId!,
          name,
          type: "bank",
          initialBalance: toCents(Number(balance) || 0),
        },
      }),
    onSuccess: () => {
      toast.success("Conta criada");
      setOpen(false);
      setName("");
      setBalance("0");
      qc.invalidateQueries({ queryKey: ["bank-accounts", companyId] });
    },
  });

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Contas Bancárias</h1>
          <p className="text-sm text-muted-foreground">
            Importe extratos, identifique contas e confira a conciliação bancária e de adquirentes.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Button variant={closingOpen?"default":"outline"} onClick={()=>closingOpen?setClosingOpen(false):openClosing()}><ClipboardCheck className="mr-2 h-4 w-4"/> Fechamento mensal</Button>
        <Button variant={batchOpen?"default":"outline"} onClick={()=>batchOpen?setBatchOpen(false):openBatch()}><ArrowLeftRight className="mr-2 h-4 w-4"/> Conciliação em lote</Button>
        <Button variant={acquirersOpen?"default":"outline"} onClick={()=>acquirersOpen?setAcquirersOpen(false):openAcquirers()}><ArrowLeftRight className="mr-2 h-4 w-4"/> Conciliação de adquirentes e Vloz</Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button variant="outline">
              <Plus className="mr-2 h-4 w-4" /> Nova conta manual
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Nova conta</DialogTitle>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                mut.mutate();
              }}
            >
              <div className="space-y-1.5">
                <Label>Nome</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Nubank"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Saldo inicial (R$)</Label>
                <Input
                  type="number"
                  step="0.01"
                  value={balance}
                  onChange={(e) => setBalance(e.target.value)}
                />
              </div>
              <Button type="submit" className="w-full" disabled={mut.isPending || !name}>
                {mut.isPending ? "Salvando…" : "Criar conta"}
              </Button>
            </form>
          </DialogContent>
        </Dialog>
        </div>
      </header>

      {companyId&&<StatementIntakePanel key={companyId} companyId={companyId} accounts={accounts.data??[]} onOpenBank={openBank} onOpenAcquirers={openAcquirers}/>}
      {accounts.isError&&<p className="text-sm text-destructive">Não foi possível carregar as contas. Recarregue a página.</p>}
      <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">Contas cadastradas</h2><span className="text-sm text-muted-foreground">{accounts.data?.length??0} contas</span></div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(accounts.data ?? []).map((a) => (
          <Card key={a.id} className="glass-card">
            <CardHeader className="flex flex-row items-center gap-3 pb-2">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-info/15 text-info">
                <Wallet className="h-5 w-5" />
              </div>
              <CardTitle className="text-base">{a.name}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">Saldo inicial</p>
              <p className="numeric mt-1 text-xl font-bold">
                {a.statement_opening_known===false?"Não informado":formatBRL(a.initial_balance_cents)}
              </p>
              <p className="mt-2 text-xs uppercase text-muted-foreground">{/\bvloz\b/i.test(a.name)?"Crédito de fornecedor":a.type==="bank"?"Banco":a.type==="cash"?"Caixa":a.type}</p>
              {a.statement_holder&&<p className="mt-1 text-xs text-muted-foreground">{a.statement_holder}</p>}
              {a.statement_bank&&<p className="mt-1 text-xs text-muted-foreground">Ag. {a.statement_branch} · Conta …{a.statement_last4}</p>}
              {/\bvloz\b/i.test(a.name) && <p className="text-xs text-amber-500">Crédito vinculado a fornecedor — não é caixa livre</p>}
              {/\bvloz\b/i.test(a.name) ? <Button size="sm" variant="outline" className="mt-4 w-full" onClick={()=>openAcquirers()}>Conciliar Saldo Vloz</Button> : a.type !== "cash" && (
                <Button
                  size="sm"
                  variant={reconciliationAccountId === a.id ? "default" : "outline"}
                  className="mt-4 w-full"
                  onClick={() => reconciliationAccountId===a.id?setReconciliationAccountId(null):openBank(a.id)}
                >
                  <ArrowLeftRight className="mr-2 h-3.5 w-3.5" />
                  {reconciliationAccountId === a.id ? "Fechar conciliação" : "Conciliar extrato"}
                </Button>
              )}
            </CardContent>
          </Card>
        ))}
        {accounts.data && accounts.data.length === 0 && (
          <p className="text-sm text-muted-foreground">Nenhuma conta cadastrada.</p>
        )}
      </section>
      <div ref={reconciliationRef} className="scroll-mt-4" />
      {closingOpen && companyId && <MonthlyReconciliationPanel key={companyId} companyId={companyId} initialMonth={closingMonth} onMonth={setClosingMonth} onClose={()=>setClosingOpen(false)} onOpenBank={openBank} onOpenBatch={openBatch} onOpenAcquirers={openAcquirers}/>}
      {batchOpen && companyId && <BankBatchPanel key={companyId+":"+(batchMonth??"latest")} companyId={companyId} initialMonth={batchMonth} onClose={()=>setBatchOpen(false)} onOpenBank={openBank}/>}
      {acquirersOpen && companyId && <AcquirerReconciliationPanel key={companyId+":"+(selectedAcquirerPeriod??"latest")+":"+(selectedAcquirerTab??"fees")} companyId={companyId} initialPeriod={selectedAcquirerPeriod} initialTab={selectedAcquirerTab} onClose={()=>setAcquirersOpen(false)}/>}
      {reconciliationAccountId && companyId && (
        <BankReconciliationPanel
          key={reconciliationAccountId+":"+(selectedImportId??"latest")}
          initialImportId={selectedImportId}
          companyId={companyId}
          account={{
            id: reconciliationAccountId,
            name: (accounts.data ?? []).find((account) => account.id === reconciliationAccountId)?.name ?? "Conta bancária",
          }}
          onClose={() => setReconciliationAccountId(null)}
        />
      )}
    </div>
  );
}

