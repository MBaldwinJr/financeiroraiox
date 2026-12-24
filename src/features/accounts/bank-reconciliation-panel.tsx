import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  FileUp,
  Loader2,
  PlusCircle,
  Receipt,
  RefreshCw,
  Unlink,
} from "lucide-react";
import { toast } from "sonner";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { listCategories } from "@/features/catalog/catalog.functions";
import {
  createBankStatementImport,
  listBankStatementEntries,
  listBankStatementImports,
  matchBankStatementEntry,
  matchBankStatementEntryWithFee,
  unmatchBankStatementEntry,
  createTransactionFromBankEntry,
  updateBankStatementFeeBase,
  ignoreBankStatementEntry,
} from "@/features/accounts/bank-reconciliation.functions";
import {
  parseBankStatementFile,
  sha256File,
  type ParsedBankStatement,
} from "@/features/accounts/bank-statement-parser";
import { nonOperatingMovement } from "./statement-pdf-layouts";
import { STATEMENT_MONTH_PATTERN, statementPeriodLabel } from "./statement-history";
import { expectedFeeCents, feeRateBps } from "@/features/accounts/bank-reconciliation.domain";
import { formatBRL, toCents } from "@/lib/money";

interface Props {
  companyId: string;
  account: { id: string; name: string };
  onClose: () => void;
  initialImportId?: string;
}

type Entry = {
  assetTransfer?: boolean;
  acquirerConfirmed?:string|null;
  id: string;
  posted_at: string;
  description: string;
  amount_cents: number;
  fee_type: string | null;
  fee_provider: string | null;
  fee_amount_cents: number;
  fee_transaction_id: string | null;
  fee_base_amount_cents: number | null;
  expected_rate_bps: number | null;
  reconciliation_status: string;
  grouped_transaction_count: number;
  matched_transaction_id: string | null;
  match_confidence: number | null;
  suggestions: {
    transaction: { id: string; date: string; description: string; amount_cents: number; kind: "revenue" | "expense" };
    score: number;
    reason: string;
    requiresFee: boolean;
    feeAmountCents: number;
    feeRateBps: number;
  }[];
};

const FEE_LABELS: Record<string, string> = {
  bank_tariff: "Tarifas bancárias",
  pix_fee: "Taxas PIX",
  transfer_fee: "TED / transferências",
  card_mdr: "Taxas de cartão (MDR)",
  anticipation: "Antecipação de recebíveis",
  iof: "IOF",
  interest: "Juros e encargos",
  other_fee: "Outras taxas",
};

function signedBRL(cents: number): string {
  return (cents > 0 ? "+" : "") + formatBRL(cents);
}

function defaultFeeCategory(categories: { id: string; name: string; kind: string }[]): string | null {
  return categories.find((item) =>
    item.kind === "expense" && normalizeCategory(item.name).includes("despesas financeiras"),
  )?.id ?? null;
}

function normalizeCategory(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function BankReconciliationPanel({ companyId, account, onClose, initialImportId }: Props) {
  const qc = useQueryClient();
  const [parsed, setParsed] = useState<ParsedBankStatement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileHash, setFileHash] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [selectedImportId, setSelectedImportId] = useState<string | null>(initialImportId??null);
  const [historyMonth, setHistoryMonth] = useState("");
  const [includedImportId, setIncludedImportId] = useState(initialImportId);
  const [filter, setFilter] = useState("unmatched");
  const [categoryByEntry, setCategoryByEntry] = useState<Record<string, string>>({});
  const [baseByEntry, setBaseByEntry] = useState<Record<string, string>>({});
  const [rateByEntry, setRateByEntry] = useState<Record<string, string>>({});
  const [feeCategoryByEntry, setFeeCategoryByEntry] = useState<Record<string, string>>({});

  const importsFn = useServerFn(listBankStatementImports);
  const entriesFn = useServerFn(listBankStatementEntries);
  const categoriesFn = useServerFn(listCategories);
  const createImportFn = useServerFn(createBankStatementImport);
  const matchFn = useServerFn(matchBankStatementEntry);
  const matchWithFeeFn = useServerFn(matchBankStatementEntryWithFee);
  const unmatchFn = useServerFn(unmatchBankStatementEntry);
  const createTransactionFn = useServerFn(createTransactionFromBankEntry);
  const saveFeeFn = useServerFn(updateBankStatementFeeBase);
  const ignoreFn = useServerFn(ignoreBankStatementEntry);

  const importsQ = useQuery({
    queryKey: ["bank-statement-imports", companyId, account.id, historyMonth, includedImportId],
    queryFn: () => importsFn({ data: { companyId, bankAccountId: account.id, limit: historyMonth ? 50 : 30, month: historyMonth || undefined, includeImportId: includedImportId } }),
  });
  const categoriesQ = useQuery({
    queryKey: ["categories", companyId],
    queryFn: () => categoriesFn({ data: { companyId } }),
  });
  const entriesQ = useQuery({
    queryKey: ["bank-statement-entries", companyId, account.id, selectedImportId],
    queryFn: () => entriesFn({ data: { companyId, bankAccountId: account.id, importId: selectedImportId! } }),
    enabled: !!selectedImportId,
  });

  useEffect(() => {
    if (!selectedImportId && importsQ.data?.length) {
      const latest = importsQ.data.find((item) => item.status === "imported") ?? importsQ.data[0];
      setSelectedImportId(latest.id);
    }
  }, [selectedImportId, importsQ.data]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["bank-statement-imports", companyId, account.id] });
    void qc.invalidateQueries({ queryKey: ["bank-statement-entries", companyId, account.id] });
    void qc.invalidateQueries({ queryKey: ["transactions", companyId] });
    void qc.invalidateQueries({ queryKey: ["bank-batch", companyId] });
    void qc.invalidateQueries({ queryKey: ["monthly-reconciliation", companyId] });
    void qc.invalidateQueries({ queryKey: ["grouped-bank-payment", companyId] });
    void qc.invalidateQueries({ queryKey: ["grouped-bank-queue", companyId] });
  };

  const importMut = useMutation({
    mutationFn: async () => {
      if (!parsed || !selectedFile || !fileHash) throw new Error("Selecione e confira um extrato antes de importar.");
      return createImportFn({
        data: {
          companyId,
          bankAccountId: account.id,
          accountIdentity: parsed.accountIdentity??undefined,
          fileName: selectedFile.name,
          fileHash,
          fileFormat: parsed.format,
          periodStart: parsed.periodStart,
          periodEnd: parsed.periodEnd,
          openingBalanceCents: parsed.openingBalanceCents,
          closingBalanceCents: parsed.closingBalanceCents,
          rows: parsed.rows.map((item) => ({
            postedAt: item.postedAt,
            description: item.description,
            amountCents: item.amountCents,
            externalId: item.externalId,
            reference: item.reference,
            balanceCents: item.balanceCents,
            feeType: item.feeType,
            feeProvider: item.feeProvider,
            rawData: item.rawData,
          })),
        },
      });
    },
    onSuccess: (result) => {
      setSelectedImportId(result.importId);
      setIncludedImportId(result.importId);
      setHistoryMonth("");
      setParsed(null);
      setSelectedFile(null);
      setFileHash(null);
      invalidate();
      toast.success(result.duplicateFile
        ? "Este arquivo já havia sido importado. Abrindo o extrato existente."
        : "Extrato importado e pronto para conciliação.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao importar extrato."),
  });

  const matchMut = useMutation({
    mutationFn: (input: { entryId: string; transactionId: string }) =>
      matchFn({ data: { companyId, entryId: input.entryId, transactionId: input.transactionId } }),
    onSuccess: () => {
      invalidate();
      toast.success("Movimentação conciliada.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Não foi possível conciliar."),
  });
  const matchWithFeeMut = useMutation({
    mutationFn: (input: { entryId: string; transactionId: string; feeCategoryId: string }) =>
      matchWithFeeFn({ data: { companyId, entryId: input.entryId, transactionId: input.transactionId, feeCategoryId: input.feeCategoryId } }),
    onSuccess: (result) => {
      invalidate();
      toast.success("Receita conciliada. Taxa retida de " + formatBRL(result.feeAmountCents) + " registrada como despesa.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao conciliar taxa retida."),
  });
  const unmatchMut = useMutation({
    mutationFn: (entryId: string) => unmatchFn({ data: { companyId, entryId } }),
    onSuccess: () => {
      invalidate();
      toast.success("Conciliação desfeita.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao desfazer conciliação."),
  });
  const createTxMut = useMutation({
    mutationFn: (input: { entryId: string; categoryId: string }) =>
      createTransactionFn({ data: { companyId, entryId: input.entryId, categoryId: input.categoryId } }),
    onSuccess: () => {
      invalidate();
      toast.success("Lançamento criado e conciliado com o extrato.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao criar lançamento."),
  });
  const feeMut = useMutation({
    mutationFn: (input: { entryId: string; baseAmountCents: number | null; expectedRateBps: number | null }) =>
      saveFeeFn({ data: { companyId, entryId: input.entryId, baseAmountCents: input.baseAmountCents, expectedRateBps: input.expectedRateBps } }),
    onSuccess: () => {
      invalidate();
      toast.success("Base e taxa esperada salvas.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao salvar taxa."),
  });
  const ignoreMut = useMutation({
    mutationFn: (entryId: string) => ignoreFn({ data: { companyId, entryId } }),
    onSuccess: () => {
      invalidate();
      toast.success("Movimentação marcada como ignorada.");
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Falha ao ignorar movimentação."),
  });

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setParsing(true);
    setConfirmed(false);
    setFileHash(null);
    setParsed(null);
    setSelectedFile(file);
    try {
      const [statement, hash] = await Promise.all([parseBankStatementFile(file), sha256File(file)]);
      setParsed(statement);
      setFileHash(hash);
      toast.success(statement.rows.length + " movimentações reconhecidas.");
    } catch (error) {
      setSelectedFile(null);
      toast.error(error instanceof Error ? error.message : "Não foi possível ler o extrato.");
    } finally {
      setParsing(false);
    }
  }

  const entries = (entriesQ.data ?? []) as Entry[];
  const categories = categoriesQ.data ?? [];
  const feeRows = entries.filter((entry) => entry.fee_type || entry.fee_amount_cents > 0);
  const matchedCount = entries.filter((entry) => entry.reconciliation_status === "matched"||!!entry.acquirerConfirmed).length;
  const ignoredCount = entries.filter((entry) => entry.reconciliation_status === "ignored").length;
  const unmatchedCount = entries.filter((entry) => entry.reconciliation_status === "unmatched"&&!entry.acquirerConfirmed).length;
  const totalFeesCents = feeRows.reduce((sum, entry) => sum + (entry.fee_amount_cents > 0 ? entry.fee_amount_cents : Math.abs(entry.amount_cents)), 0);
  const creditsCents = entries.reduce((sum, entry) => sum + Math.max(0, entry.amount_cents), 0);
  const debitsCents = entries.reduce((sum, entry) => sum + Math.max(0, -entry.amount_cents), 0);

  const feeSummary = useMemo(() => {
    const grouped = new Map<string, { count: number; totalCents: number }>();
    feeRows.forEach((entry) => {
      const type = entry.fee_type ?? "card_mdr";
      const current = grouped.get(type) ?? { count: 0, totalCents: 0 };
      current.count++;
      current.totalCents += entry.fee_amount_cents > 0 ? entry.fee_amount_cents : Math.abs(entry.amount_cents);
      grouped.set(type, current);
    });
    return [...grouped.entries()].sort((a, b) => b[1].totalCents - a[1].totalCents);
  }, [feeRows]);

  const visibleEntries = entries.filter((entry) => {
    if (filter === "unmatched") return entry.reconciliation_status === "unmatched" && !entry.acquirerConfirmed && !entry.fee_type;
    if (filter === "matched") return entry.reconciliation_status === "matched"||!!entry.acquirerConfirmed;
    if (filter === "fees") return !!entry.fee_type || entry.fee_amount_cents > 0;
    if (filter === "ignored") return entry.reconciliation_status === "ignored";
    return true;
  });

  const defaultExpenseCategoryId = defaultFeeCategory(categories);

  return (
    <Card className="glass-card border-primary/30">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <ArrowLeftRight className="h-4 w-4" /> Conciliação bancária — {account.name}
          </CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Importe OFX, CSV, Excel ou PDF, compare com os lançamentos e apure as tarifas identificadas.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>Fechar</Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 md:grid-cols-[1fr_auto]">
          <div className="space-y-2">
            <label className="text-sm font-medium">Importar extrato bancário</label>
            <Input
              type="file"
              accept=".ofx,.qfx,.csv,.txt,.xls,.xlsx,.pdf"
              disabled={parsing || importMut.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                void handleFile(file);
                event.currentTarget.value = "";
              }}
            />
            <p className="text-xs text-muted-foreground">
              Formatos: OFX/QFX, CSV/TXT, XLS/XLSX e PDF. Limite de 15 MB.
            </p>
          </div>
          <div className="flex items-end">
            <Button
              onClick={() => importMut.mutate()}
              disabled={!parsed || !confirmed || importMut.isPending || parsing}
              className="w-full md:w-auto"
            >
              {parsing || importMut.isPending
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : <FileUp className="mr-2 h-4 w-4" />}
              {importMut.isPending ? "Importando…" : "Importar extrato"}
            </Button>
          </div>
        </div>

        {parsed && (
          <div className="rounded-xl border border-border/60 bg-secondary/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">{selectedFile?.name}</p>
                <p className="text-xs text-muted-foreground">
                  {parsed.format.toUpperCase()} · {parsed.rows.length} movimentações · {parsed.periodStart ?? "—"} a {parsed.periodEnd ?? "—"}
                </p>
              </div>
              <Badge variant="secondary">Prévia — ainda não gravado</Badge>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <div><p className="text-xs text-muted-foreground">Créditos</p><p className="numeric font-semibold text-emerald-500">{formatBRL(parsed.rows.reduce((sum, row) => sum + Math.max(0, row.amountCents), 0))}</p></div>
              <div><p className="text-xs text-muted-foreground">Débitos</p><p className="numeric font-semibold text-destructive">{formatBRL(parsed.rows.reduce((sum, row) => sum + Math.max(0, -row.amountCents), 0))}</p></div>
              <div><p className="text-xs text-muted-foreground">Taxas detectadas</p><p className="numeric font-semibold">{parsed.rows.filter((row) => row.feeType).length}</p></div>
            </div>
            {parsed.warnings.map((warning) => (
              <p key={warning} className="flex items-start gap-2 text-xs text-amber-500">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {warning}
              </p>
            ))}
            <div className="max-h-44 overflow-auto rounded-lg border border-border/50">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-secondary">
                  <tr><th className="p-2 text-left">Data</th><th className="p-2 text-left">Descrição</th><th className="p-2 text-right">Valor</th><th className="p-2 text-left">Classificação</th></tr>
                </thead>
                <tbody>
                  {parsed.rows.map((row, index) => (
                    <tr key={index} className="border-t border-border/40">
                      <td className="p-2 whitespace-nowrap">{row.postedAt}</td>
                      <td className="p-2">{row.description}</td>
                      <td className="p-2 text-right numeric">{signedBRL(row.amountCents)}</td>
                      <td className="p-2">{row.feeType ? FEE_LABELS[row.feeType] : "Movimento"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <p className="text-xs">Saldo inicial: {parsed.openingBalanceCents===null?"Não identificado":formatBRL(parsed.openingBalanceCents)}</p>
              <p className="text-xs">Saldo final: {parsed.closingBalanceCents===null?"Não identificado":formatBRL(parsed.closingBalanceCents)}</p>
              <p className="text-xs">Diferença: {parsed.openingBalanceCents===null||parsed.closingBalanceCents===null?"A conferir":formatBRL(parsed.closingBalanceCents-parsed.openingBalanceCents-parsed.rows.reduce((n,r)=>n+r.amountCents,0))}</p>
            </div>
            <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> Confirmei conta, período, lançamentos e saldos; importar apenas para conferência.</label>
          </div>
        )}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-sm font-medium">Histórico de extratos</label>
            <Button size="sm" variant="outline" onClick={() => invalidate()} disabled={importsQ.isFetching}>
              <RefreshCw className={"mr-2 h-3.5 w-3.5 " + (importsQ.isFetching ? "animate-spin" : "")} /> Atualizar
            </Button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs text-muted-foreground">
              Buscar mês/ano
              <Input type="month" className="mt-1 w-auto min-w-40" aria-label="Buscar extratos por mês e ano" value={historyMonth}
                onChange={(e) => {
                  const month=e.target.value;
                  if (month && !STATEMENT_MONTH_PATTERN.test(month)) return;
                  setSelectedImportId(null); setIncludedImportId(undefined); setHistoryMonth(month);
                }}/>
            </label>
            {historyMonth && <Button size="sm" variant="ghost" onClick={() => {setSelectedImportId(null);setIncludedImportId(undefined);setHistoryMonth("");}}>Mais recentes</Button>}
            <p className="text-xs text-muted-foreground pb-2">{historyMonth ? "Extratos que abrangem o mês selecionado" : "Últimos 30 extratos, por período"}</p>
          </div>
          {importsQ.isError ? (
            <p className="text-sm text-destructive">Não foi possível consultar o histórico. Tente atualizar.</p>
          ) : importsQ.isLoading ? (
            <p className="text-xs text-muted-foreground">Carregando histórico…</p>
          ) : importsQ.data?.length ? (
            <Select value={selectedImportId ?? ""} onValueChange={setSelectedImportId}>
              <SelectTrigger><SelectValue placeholder="Selecione um extrato" /></SelectTrigger>
              <SelectContent>
                {importsQ.data.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {statementPeriodLabel(item.period_start, item.period_end)} · {item.file_name} · {item.entries_count} mov. · {item.status === "imported" ? "Importado" : item.status === "failed" ? "Falhou" : "Processando"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <p className="text-xs text-muted-foreground">{historyMonth ? "Nenhum extrato encontrado para esse mês." : "Nenhum extrato importado para esta conta."}</p>
          )}
        </div>

        {selectedImportId && entriesQ.isLoading && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Carregando movimentações…</p>
        )}

        {selectedImportId && entries.length > 0 && (
          <>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Movimentações</p><p className="numeric text-lg font-semibold">{entries.length}</p></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Conciliadas</p><p className="numeric text-lg font-semibold text-emerald-500">{matchedCount}</p></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Pendentes</p><p className="numeric text-lg font-semibold text-amber-500">{unmatchedCount}</p></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Taxas detectadas</p><p className="numeric text-lg font-semibold">{formatBRL(totalFeesCents)}</p></div>
              <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">Saldo líquido do extrato</p><p className="numeric text-lg font-semibold">{formatBRL(creditsCents - debitsCents)}</p></div>
            </div>

            <Tabs defaultValue="movements">
              <TabsList>
                <TabsTrigger value="movements">Movimentações ({entries.length})</TabsTrigger>
                <TabsTrigger value="fees">Apuração de taxas ({feeRows.length})</TabsTrigger>
              </TabsList>
              <TabsContent value="movements" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">{matchedCount} conciliadas · {unmatchedCount} pendentes · {ignoredCount} ignoradas</p>
                  <Select value={filter} onValueChange={setFilter}>
                    <SelectTrigger className="w-[190px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unmatched">Pendentes sem taxa</SelectItem>
                      <SelectItem value="matched">Conciliadas</SelectItem>
                      <SelectItem value="fees">Taxas identificadas</SelectItem>
                      <SelectItem value="ignored">Ignoradas</SelectItem>
                      <SelectItem value="all">Todas</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="max-h-[560px] overflow-auto rounded-lg border border-border/60">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 z-10 bg-secondary text-muted-foreground">
                      <tr>
                        <th className="p-2 text-left">Data</th>
                        <th className="p-2 text-left">Movimentação</th>
                        <th className="p-2 text-right">Valor</th>
                        <th className="p-2 text-left">Situação</th>
                        <th className="p-2 text-left">Conciliação / ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleEntries.map((entry) => {
                        const isFee = !!entry.fee_type;
                        const kind = entry.amount_cents > 0 ? "revenue" : "expense";
                        const categoryId = categoryByEntry[entry.id] ?? (isFee ? defaultExpenseCategoryId ?? "" : "");
                        const categoryOptions = categories.filter((category) => category.kind === kind);
                        const feeCategoryOptions = categories.filter((category) => category.kind === "expense");
                        const feeCategoryId = feeCategoryByEntry[entry.id] ?? defaultExpenseCategoryId ?? "";
                        return (
                          <tr key={entry.id} className="border-t border-border/40 align-top">
                            <td className="p-2 whitespace-nowrap">{entry.posted_at}</td>
                            <td className="p-2 min-w-[220px]">
                              <p className="font-medium">{entry.description}</p>
                              {entry.fee_type && <Badge variant="outline" className="mt-1">{FEE_LABELS[entry.fee_type] ?? entry.fee_type}</Badge>}
                              {entry.fee_provider && <p className="mt-1 text-[10px] text-muted-foreground">{entry.fee_provider}</p>}
                              {entry.fee_amount_cents > 0 && <p className="mt-1 text-[10px] text-amber-500">Taxa retida: {formatBRL(entry.fee_amount_cents)}</p>}
                            </td>
                            <td className={"p-2 text-right numeric whitespace-nowrap " + (entry.amount_cents > 0 ? "text-emerald-500" : "text-destructive")}>{signedBRL(entry.amount_cents)}</td>
                            <td className="p-2">
                              {entry.acquirerConfirmed ? <Badge className="bg-emerald-600">Adquirente confirmado</Badge> : entry.reconciliation_status === "matched"
                                ? <Badge className="bg-emerald-600"><CheckCircle2 className="mr-1 h-3 w-3" /> {entry.grouped_transaction_count>0?`Grupo · ${entry.grouped_transaction_count} títulos`:"Conciliado"}</Badge>
                                : entry.reconciliation_status === "ignored"
                                  ? <Badge variant="secondary">Ignorado</Badge>
                                  : <Badge variant="outline">Pendente</Badge>}
                            </td>
                            <td className="p-2 min-w-[260px]">
                              {entry.acquirerConfirmed ? <span className="text-muted-foreground">{entry.acquirerConfirmed} · evidência confirmada. Revogue em “Créditos bancários” se necessário.</span> : entry.reconciliation_status === "matched" ? (
                                <Button size="sm" variant="outline" onClick={() => {if(entry.grouped_transaction_count>0&&!window.confirm("Desfazer o grupo inteiro e voltar o débito e todos os títulos à conciliação?"))return;unmatchMut.mutate(entry.id);}} disabled={unmatchMut.isPending}>
                                  <Unlink className="mr-1 h-3 w-3" /> {entry.grouped_transaction_count>0?"Desfazer grupo":"Desvincular"}
                                </Button>
                              ) : entry.reconciliation_status === "ignored" ? (
                                <span className="text-muted-foreground">Não entra na conciliação.</span>
                              ) : (
                                <div className="space-y-2">
                                  {entry.suggestions?.length > 0 && (
                                    <div className="space-y-1">
                                      <p className="text-[10px] text-muted-foreground">Sugestões por valor e proximidade da data:</p>
                                      {entry.suggestions.map((suggestion) => (
                                        <div key={suggestion.transaction.id} className="space-y-1 rounded-md border border-border/50 p-2">
                                          <p className="font-medium">{suggestion.transaction.date} · {suggestion.transaction.description}</p>
                                          <p className="text-[10px] text-muted-foreground">{suggestion.reason} · confiança {suggestion.score}%</p>
                                          {suggestion.requiresFee ? (
                                            <>
                                              <p className="text-[10px] text-amber-500">
                                                Receita bruta {formatBRL(suggestion.transaction.amount_cents)} · taxa estimada {formatBRL(suggestion.feeAmountCents)}
                                              </p>
                                              <Select value={feeCategoryId} onValueChange={(value) => setFeeCategoryByEntry((prev) => ({ ...prev, [entry.id]: value }))}>
                                                <SelectTrigger className="h-8"><SelectValue placeholder="Categoria da taxa retida" /></SelectTrigger>
                                                <SelectContent>
                                                  {feeCategoryOptions.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                                                </SelectContent>
                                              </Select>
                                              <Button
                                                size="sm"
                                                variant="outline"
                                                className="w-full"
                                                disabled={matchWithFeeMut.isPending || !feeCategoryId}
                                                onClick={() => matchWithFeeMut.mutate({ entryId: entry.id, transactionId: suggestion.transaction.id, feeCategoryId })}
                                              >
                                                <CheckCircle2 className="mr-1.5 h-3 w-3" />
                                                Conciliar e registrar taxa retida ({(suggestion.feeRateBps / 100).toFixed(2)}%)
                                              </Button>
                                            </>
                                          ) : (
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              className="w-full justify-start"
                                              disabled={matchMut.isPending}
                                              onClick={() => matchMut.mutate({ entryId: entry.id, transactionId: suggestion.transaction.id })}
                                            >
                                              <CheckCircle2 className="mr-1.5 h-3 w-3" /> Vincular lançamento
                                            </Button>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                  <div className="space-y-1">
                                    {(entry.assetTransfer||nonOperatingMovement(entry.description)) && <p className="text-xs text-amber-500">Movimento patrimonial: não criar receita/despesa.</p>}
                                    <Select value={categoryId} onValueChange={(value) => setCategoryByEntry((prev) => ({ ...prev, [entry.id]: value }))}>
                                      <SelectTrigger className="h-8"><SelectValue placeholder="Categoria para novo lançamento" /></SelectTrigger>
                                      <SelectContent>
                                        {categoryOptions.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
                                      </SelectContent>
                                    </Select>
                                    <div className="flex flex-wrap gap-1">
                                      <Button size="sm" variant="outline" disabled={createTxMut.isPending || !categoryId || entry.assetTransfer || nonOperatingMovement(entry.description) || (entry.amount_cents>0&&/cielo|pagbank|pag seguro|pagseguro|vero|banricompras|banricard|votoran/i.test(entry.description))} onClick={() => createTxMut.mutate({ entryId: entry.id, categoryId })}>
                                        <PlusCircle className="mr-1 h-3 w-3" /> Criar lançamento
                                      </Button>
                                      <Button size="sm" variant="ghost" onClick={() => ignoreMut.mutate(entry.id)} disabled={ignoreMut.isPending}>Ignorar</Button>
                                    </div>
                                  </div>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {!visibleEntries.length && <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">Nenhuma movimentação neste filtro.</td></tr>}
                    </tbody>
                  </table>
                </div>
              </TabsContent>
              <TabsContent value="fees" className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  {feeSummary.map(([type, summary]) => (
                    <div key={type} className="rounded-lg border p-3">
                      <p className="text-xs text-muted-foreground">{FEE_LABELS[type] ?? type}</p>
                      <p className="numeric text-lg font-semibold">{formatBRL(summary.totalCents)}</p>
                      <p className="text-[10px] text-muted-foreground">{summary.count} cobrança(s)</p>
                    </div>
                  ))}
                  {!feeSummary.length && <p className="text-sm text-muted-foreground">Nenhuma tarifa identificada automaticamente neste extrato.</p>}
                </div>
                <div className="rounded-lg border border-border/60">
                  <div className="border-b p-3">
                    <p className="text-sm font-semibold flex items-center gap-2"><Receipt className="h-4 w-4" /> Conferência de taxas</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Informe o valor bruto da operação e a taxa contratada para calcular o percentual efetivamente cobrado e a diferença.
                    </p>
                  </div>
                  <div className="max-h-[520px] overflow-auto">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-secondary text-muted-foreground">
                        <tr><th className="p-2 text-left">Data / descrição</th><th className="p-2 text-right">Taxa cobrada</th><th className="p-2 text-right">Base bruta</th><th className="p-2 text-right">Taxa esperada</th><th className="p-2 text-right">Taxa efetiva / diferença</th><th className="p-2"></th></tr>
                      </thead>
                      <tbody>
                        {feeRows.map((entry) => {
                          const baseText = baseByEntry[entry.id] ?? (entry.fee_base_amount_cents ? (entry.fee_base_amount_cents / 100).toFixed(2) : "");
                          const rateText = rateByEntry[entry.id] ?? (entry.expected_rate_bps !== null ? (entry.expected_rate_bps / 100).toFixed(2) : "");
                          const parsedBase = Number(baseText.replace(",", "."));
                          const parsedRate = Number(rateText.replace(",", "."));
                          const baseCents = baseText.trim() && Number.isFinite(parsedBase) && parsedBase > 0
                            ? toCents(parsedBase)
                            : null;
                          const rateBps = rateText.trim() && Number.isFinite(parsedRate) && parsedRate >= 0 && parsedRate <= 100
                            ? Math.round(parsedRate * 100)
                            : null;
                          const feeAmountCents = entry.fee_amount_cents > 0 ? entry.fee_amount_cents : Math.abs(entry.amount_cents);
                          const actualRate = baseCents && baseCents > 0 ? feeRateBps(feeAmountCents, baseCents) : null;
                          const expectedCents = baseCents && rateBps !== null ? expectedFeeCents(baseCents, rateBps) : null;
                          const difference = expectedCents === null ? null : feeAmountCents - expectedCents;
                          return (
                            <tr key={entry.id} className="border-t border-border/40">
                              <td className="p-2 min-w-[190px]">
                                <p>{entry.posted_at}</p>
                                <p className="font-medium">{entry.description}</p>
                                {entry.fee_provider && <p className="text-[10px] text-muted-foreground">{entry.fee_provider}</p>}
                              </td>
                              <td className="p-2 text-right numeric text-destructive">{formatBRL(feeAmountCents)}</td>
                              <td className="p-2">
                                <Input className="h-8 w-28 text-right" type="number" min="0" step="0.01" placeholder="R$ bruto" value={baseText} onChange={(event) => setBaseByEntry((prev) => ({ ...prev, [entry.id]: event.target.value }))} />
                              </td>
                              <td className="p-2">
                                <Input className="h-8 w-24 text-right" type="number" min="0" max="100" step="0.01" placeholder="%" value={rateText} onChange={(event) => setRateByEntry((prev) => ({ ...prev, [entry.id]: event.target.value }))} />
                              </td>
                              <td className="p-2 text-right">
                                <p className="numeric">{actualRate === null ? "—" : (actualRate / 100).toFixed(2) + "%"}</p>
                                {difference !== null && <p className={"numeric text-[10px] " + (difference > 0 ? "text-destructive" : "text-emerald-500")}>{difference > 0 ? "Acima: " : "Diferença: "}{formatBRL(difference)}</p>}
                              </td>
                              <td className="p-2">
                                <Button size="sm" variant="outline" disabled={feeMut.isPending} onClick={() => feeMut.mutate({
                                  entryId: entry.id,
                                  baseAmountCents: baseCents,
                                  expectedRateBps: rateBps,
                                })}>Salvar</Button>
                              </td>
                            </tr>
                          );
                        })}
                        {!feeRows.length && <tr><td colSpan={6} className="p-6 text-center text-muted-foreground">Sem taxas identificadas neste extrato.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  O sistema soma as cobranças encontradas no extrato. A comparação percentual só é calculada quando a base bruta e a taxa contratada são informadas; não presume taxas de contrato.
                </p>
              </TabsContent>
            </Tabs>
          </>
        )}
      </CardContent>
    </Card>
  );
}

