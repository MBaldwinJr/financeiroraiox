import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeftRight, Plus, Wallet, ClipboardCheck, Search, Landmark, HandCoins } from "lucide-react";

import { useCompanyStore } from "@/stores/company-store";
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
import { cn } from "@/lib/utils";
import { accountDisplayName, accountGroup, accountMatches } from "./account-list-view";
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
  const [accountSearch, setAccountSearch] = useState("");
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
  useEffect(()=>{setAccountSearch("");setReconciliationAccountId(null);setSelectedImportId(undefined);setAcquirersOpen(false);setSelectedAcquirerPeriod(undefined);setSelectedAcquirerTab(undefined);setBatchOpen(false);setClosingOpen(false);setClosingMonth(undefined);setBatchMonth(undefined);},[companyId]);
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

  const accountRows = accounts.data ?? [];
  const visibleAccounts = accountRows.filter((account) => accountMatches(account, accountSearch));
  const accountGroups = [
    { key: "bank", label: "Contas bancárias", icon: Landmark },
    { key: "cash", label: "Caixa", icon: Wallet },
    { key: "supplier", label: "Crédito de fornecedor", icon: HandCoins },
    { key: "other", label: "Outras contas", icon: Wallet },
  ] as const;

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
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Contas Bancárias</h1>
          <p className="text-sm text-muted-foreground">
            Importe extratos, identifique contas e confira a conciliação bancária e de adquirentes.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={closingOpen?"default":"outline"} onClick={()=>closingOpen?setClosingOpen(false):openClosing()}><ClipboardCheck className="mr-2 h-4 w-4"/> Fechamento mensal</Button>
        <Button size="sm" variant={batchOpen?"default":"outline"} onClick={()=>batchOpen?setBatchOpen(false):openBatch()}><ArrowLeftRight className="mr-2 h-4 w-4"/> Conciliação em lote</Button>
        <Button size="sm" variant={acquirersOpen?"default":"outline"} onClick={()=>acquirersOpen?setAcquirersOpen(false):openAcquirers()}><ArrowLeftRight className="mr-2 h-4 w-4"/> Adquirentes e Vloz</Button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline">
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
      <section className="overflow-hidden rounded-xl border border-border bg-card" aria-labelledby="registered-accounts-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <h2 id="registered-accounts-heading" className="text-base font-semibold">Contas cadastradas</h2>
            {accounts.data && <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {visibleAccounts.length === accountRows.length ? accountRows.length : visibleAccounts.length + " de " + accountRows.length}
            </span>}
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Buscar conta, agência ou titular"
              placeholder="Buscar conta ou titular"
              value={accountSearch}
              onChange={(e) => setAccountSearch(e.target.value)}
              className="h-8 pl-9 text-sm"
            />
          </div>
        </div>
        {accounts.isPending && companyId && <p className="border-t px-4 py-4 text-sm text-muted-foreground">Carregando contas…</p>}
        {!companyId && <p className="border-t px-4 py-4 text-sm text-muted-foreground">Selecione uma empresa para visualizar as contas.</p>}
        {accounts.data && accountRows.length === 0 && <p className="border-t px-4 py-4 text-sm text-muted-foreground">Nenhuma conta cadastrada. Importe um extrato para identificar a conta.</p>}
        {accountRows.length > 0 && visibleAccounts.length === 0 && <p className="border-t px-4 py-4 text-sm text-muted-foreground">Nenhuma conta encontrada.</p>}
        {visibleAccounts.length > 0 && (
          <>
            <div className="hidden grid-cols-[minmax(0,1fr)_minmax(8rem,auto)_11rem] items-center gap-3 border-t bg-muted/30 px-4 py-2 text-xs font-medium text-muted-foreground md:grid">
              <span>Conta e titular</span><span className="text-right">Saldo inicial</span><span className="text-right">Conciliação</span>
            </div>
            {accountGroups.map((group) => {
              const rows = visibleAccounts.filter((account) => accountGroup(account) === group.key);
              if (!rows.length) return null;
              return (
                <div key={group.key}>
                  <h3 className={cn("flex flex-wrap items-center gap-2 border-t bg-muted/20 px-4 py-2 text-xs font-medium", group.key === "supplier" ? "text-amber-500" : "text-muted-foreground")}>
                    <group.icon className="h-3.5 w-3.5" /> {group.label} <span className="font-normal">· {rows.length}</span>
                    {group.key === "supplier" && <span className="font-normal">— não é caixa livre</span>}
                  </h3>
                  <ul className="divide-y divide-border">
                    {rows.map((a) => {
                      const active = reconciliationAccountId === a.id;
                      const displayName = accountDisplayName(a);
                      return (
                        <li key={a.id} className={cn(
                          "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-2.5 transition-colors hover:bg-muted/20 md:grid-cols-[minmax(0,1fr)_minmax(8rem,auto)_11rem]",
                          active && "bg-primary/5",
                        )}>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="text-sm font-semibold">{displayName}</span>
                              {a.statement_bank && (a.statement_branch || a.statement_last4) && (
                                <span className="text-xs text-muted-foreground">
                                  {a.statement_branch && "Ag. " + a.statement_branch}
                                  {a.statement_branch && a.statement_last4 && " · "}
                                  {a.statement_last4 && "Conta …" + a.statement_last4}
                                </span>
                              )}
                            </div>
                            {a.statement_holder && <p className="truncate text-xs text-muted-foreground" title={a.statement_holder}>{a.statement_holder}</p>}
                          </div>
                          <div className="text-right">
                            <p className="mb-0.5 text-[11px] text-muted-foreground md:hidden">{group.key === "supplier" ? "Crédito inicial" : "Saldo inicial"}</p>
                            <p className={cn("numeric whitespace-nowrap text-sm font-semibold", a.statement_opening_known === false ? "text-muted-foreground" : a.initial_balance_cents < 0 ? "text-destructive" : group.key === "supplier" ? "text-amber-500" : "text-foreground")}>
                              {a.statement_opening_known === false ? "Não informado" : formatBRL(a.initial_balance_cents)}
                            </p>
                          </div>
                          <div className="col-span-2 flex justify-end md:col-span-1">
                            {group.key === "supplier" ? (
                              <Button size="sm" variant="outline" onClick={() => openAcquirers(undefined, "supplier")}>
                                <ArrowLeftRight className="h-3.5 w-3.5" /> Conciliar Saldo Vloz
                              </Button>
                            ) : a.type !== "cash" ? (
                              <Button
                                size="sm"
                                variant={active ? "default" : "outline"}
                                onClick={() => active ? setReconciliationAccountId(null) : openBank(a.id)}
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" />
                                {active ? "Fechar conciliação" : "Conciliar extrato"}
                              </Button>
                            ) : <span className="text-xs text-muted-foreground" aria-label="Conta caixa sem conciliação por extrato">—</span>}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </>
        )}
      </section>
      <div ref={reconciliationRef} className="scroll-mt-16" />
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

