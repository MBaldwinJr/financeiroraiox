import { useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, FileUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatBRL } from "@/lib/money";
import { STATEMENT_MONTH_PATTERN } from "./statement-history";
import { extractStatementPdfLines, sha256File } from "./bank-statement-parser";
import {
  parseAcquirerReport,
  reconcileAcquirers,
  reconcileBankDeposits,
  suggestSupplierTitles,
  type Report,
} from "./acquirer-reconciliation.domain";
import {
  saveAcquirerReport,
  listAcquirerReports,
  loadAcquirerReports,
  loadBankEvidence,
  loadSupplierTitles,
} from "./acquirer-reconciliation.functions";

const names: Record<string, string> = {
  pagbank: "PagBank",
  cielo: "Cielo",
  vero: "Vero",
  banricompras: "Banricompras",
  "vloz-sales": "Vloz — vendas",
  "vloz-balance": "Vloz — saldo",
};
type Pending = { name: string; hash: string; lines: string[]; report: Report };
const money = (n: number | null) => (n === null ? "—" : formatBRL(n));
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="numeric mt-1 text-lg font-semibold">{value}</p>
    </div>
  );
}
function exportRows(
  rows: Record<string, string | number | null>[],
  name: string,
) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    let s = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const csv =
    "\ufeff" +
    [
      headers.map(cell).join(";"),
      ...rows.map((r) => headers.map((h) => cell(r[h])).join(";")),
    ].join("\r\n");
  const url = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AcquirerReconciliationPanel({
  companyId,
  onClose,
  initialPeriod,
}: {
  companyId: string;
  onClose: () => void;
  initialPeriod?: string;
}) {
  const qc = useQueryClient();
  const save = useServerFn(saveAcquirerReport),
    list = useServerFn(listAcquirerReports),
    load = useServerFn(loadAcquirerReports),
    loadBanks = useServerFn(loadBankEvidence),
    loadTitles = useServerFn(loadSupplierTitles);
  const [pending, setPending] = useState<Pending[]>([]);
  const [running, setRunning] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [period, setPeriod] = useState(initialPeriod ?? "");
  const [historyMonth, setHistoryMonth] = useState(
    initialPeriod?.slice(0, 7) ?? "",
  );
  const [scope, setScope] = useState("");
  const [rates, setRates] = useState<Record<string, string>>({});
  const [onlyPending, setOnlyPending] = useState(true);
  const listQ = useQuery({
    queryKey: ["acquirer-reports", companyId, historyMonth],
    queryFn: () =>
      list({ data: { companyId, month: historyMonth || undefined } }),
  });
  const periods = [...new Set((listQ.data ?? []).map((r) => r.period))]
    .sort()
    .reverse();
  const activePeriod = periods.includes(period) ? period : (periods[0] ?? "");
  const reportsQ = useQuery({
    queryKey: ["acquirer-report-detail", companyId, activePeriod],
    queryFn: () => load({ data: { companyId, period: activePeriod } }),
    enabled: !!activePeriod,
  });
  const allReports = reportsQ.data ?? [];
  const scopes = [
    ...new Set(allReports.map((r) => r.report.scope.split(":")[0])),
  ];
  const activeScope = scopes.includes(scope) ? scope : (scopes[0] ?? "");
  const reports = useMemo(
    () =>
      allReports
        .filter((r) => r.report.scope.split(":")[0] === activeScope)
        .map((r) => r.report),
    [allReports, activeScope],
  );
  const audit = useMemo(() => reconcileAcquirers(reports), [reports]);
  const [start, end] = activePeriod.split("/");
  const bankQ = useQuery({
    queryKey: ["acquirer-bank-evidence", companyId, start, end],
    queryFn: () => loadBanks({ data: { companyId, start, end } }),
    enabled: !!start && !!end,
  });
  const bankMatches = useMemo(
    () => reconcileBankDeposits(reports, bankQ.data ?? []),
    [reports, bankQ.data],
  );
  const titleQ = useQuery({
    queryKey: ["acquirer-supplier-titles", companyId, start, end],
    queryFn: () => loadTitles({ data: { companyId, start, end } }),
    enabled: !!start && !!end && reports.some((r) => r.kind === "vloz-balance"),
  });
  const supplierMatches = useMemo(
    () =>
      suggestSupplierTitles(
        reports.flatMap((r) => r.credits),
        titleQ.data ?? [],
      ),
    [reports, titleQ.data],
  );
  const fees = useMemo(() => {
    const sums = new Map<
      string,
      { gross: number; fees: number; net: number; adjustments: number }
    >();
    const add = (key: string, g: number, f: number, n: number, adj = 0) => {
      const s = sums.get(key) ?? { gross: 0, fees: 0, net: 0, adjustments: 0 };
      s.gross += g;
      s.fees += f;
      s.net += n;
      s.adjustments += adj;
      sums.set(key, s);
    };
    for (const r of audit.sales) {
      const sale =
        /VENDA|BANRIC|CART[AÃ]O|PARC[E ]|VOUCHER|A VISTA|PRE-DAT/i.test(
          r.category,
        ) &&
        r.gross > 0 &&
        !/CANCELAMENTO|AJUSTE|GRAVAME|ALUGUEL/i.test(r.category);
      add(r.provider, sale ? r.gross : 0, r.fees, r.net, sale ? 0 : r.net);
    }
    for (const r of audit.pg)
      add(
        r.hasSplit ? "PagBank Votoran" : "PagBank",
        r.gross,
        r.fees,
        r.released,
      );
    return [...sums.entries()];
  }, [audit]);

  async function readFiles(files: FileList | null) {
    if (!files?.length) return;
    setRunning(true);
    setConfirmed(false);
    const accepted: Pending[] = [];
    for (const f of Array.from(files).slice(0, 20)) {
      try {
        const [lines, hash] = await Promise.all([
          extractStatementPdfLines(f),
          sha256File(f),
        ]);
        const report = parseAcquirerReport(lines);
        accepted.push({ name: f.name, hash, lines, report });
      } catch (e) {
        toast.error(
          f.name +
            ": " +
            (e instanceof Error ? e.message : "Não foi possível ler"),
        );
      }
    }
    setPending((old) =>
      [
        ...old,
        ...accepted.filter((x) => !old.some((y) => y.hash === x.hash)),
      ].filter((x, i, a) => a.findIndex((y) => y.hash === x.hash) === i),
    );
    setRunning(false);
  }
  async function persist() {
    if (!confirmed || running) return;
    setRunning(true);
    for (const p of pending) {
      try {
        const response = await save({
          data: {
            companyId,
            fileName: p.name,
            fileHash: p.hash,
            lines: p.lines,
          },
        });
        setPending((prev) => prev.filter((x) => x.hash !== p.hash));
        toast.success(
          response.duplicate ? p.name + " já importado" : p.name + " salvo",
        );
      } catch (e) {
        toast.error(
          p.name + ": " + (e instanceof Error ? e.message : "Falha ao salvar"),
        );
      }
    }
    setConfirmed(false);
    setRunning(false);
    void qc.invalidateQueries({ queryKey: ["acquirer-reports", companyId] });
    void qc.invalidateQueries({
      queryKey: ["acquirer-report-detail", companyId],
    });
  }
  const visibleMatches = audit.matches.filter(
    (m) => !onlyPending || m.status !== "conciliado",
  );
  return (
    <Card className="glass-card border-primary/30">
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>Conciliação de adquirentes e Saldo Vloz</CardTitle>
          <p className="text-sm text-muted-foreground mt-1">
            Compare as vendas, taxas, repasses e crédito vinculado a fornecedor.
            Nenhuma receita ou despesa é criada automaticamente.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Fechar
        </Button>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-2">
          <label className="text-sm font-medium">
            Importar relatórios PDF (até 20 arquivos por seleção)
          </label>
          <Input
            type="file"
            multiple
            accept=".pdf"
            disabled={running}
            onChange={(e) => {
              void readFiles(e.target.files);
              e.currentTarget.value = "";
            }}
          />
          <p className="text-xs text-muted-foreground">
            PagBank, PagBank Votoran, Cielo, Vero, Banricompras, vendas Vloz e
            movimentações do saldo.
          </p>
        </div>
        {running && (
          <p className="flex items-center gap-2 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" /> Processando relatórios…
          </p>
        )}
        {pending.length > 0 && (
          <div className="space-y-3 rounded-lg border p-3">
            {pending.map((p) => (
              <div
                key={p.hash}
                className="flex items-start justify-between gap-2 border-b pb-2"
              >
                <div>
                  <p className="text-sm font-medium">{p.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {names[p.report.kind]} · {p.report.scope} ·{" "}
                    {p.report.period} ·{" "}
                    {p.report.rows.length +
                      p.report.events.length +
                      p.report.credits.length}{" "}
                    registros
                  </p>
                  {p.report.warnings.map((w, i) => (
                    <p key={i} className="text-xs text-amber-500">
                      {w}
                    </p>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={running}
                  onClick={() =>
                    setPending((prev) => prev.filter((x) => x.hash !== p.hash))
                  }
                >
                  Remover
                </Button>
              </div>
            ))}
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{" "}
              Confirmei que todos os relatórios pertencem à empresa selecionada
              e ao CNPJ indicado.
            </label>
            <Button
              disabled={!confirmed || running}
              onClick={() => void persist()}
            >
              <FileUp className="mr-2 h-4 w-4" />
              Salvar evidências privadas
            </Button>
          </div>
        )}
        {(listQ.isError || reportsQ.isError || bankQ.isError) && (
          <p className="text-sm text-destructive">
            <AlertTriangle className="inline h-4 w-4" /> Não foi possível
            consultar todos os dados.{" "}
            {String(
              listQ.error?.message ??
                reportsQ.error?.message ??
                bankQ.error?.message ??
                "",
            )}{" "}
            Confira a instalação da migration e as permissões.
          </p>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">
            Buscar pelo mês inicial do relatório
            <Input
              type="month"
              className="mt-1 w-auto min-w-40"
              aria-label="Buscar relatórios por mês e ano"
              value={historyMonth}
              onChange={(e) => {
                const month = e.target.value;
                if (month && !STATEMENT_MONTH_PATTERN.test(month)) return;
                setHistoryMonth(month);
                setPeriod("");
                setScope("");
                setRates({});
              }}
            />
          </label>
          {historyMonth && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setHistoryMonth("");
                setPeriod("");
                setScope("");
                setRates({});
              }}
            >
              Mais recentes
            </Button>
          )}
          <p className="pb-2 text-xs text-muted-foreground">
            {historyMonth
              ? "Relatórios do mês selecionado"
              : "Relatórios dos períodos mais recentes"}
          </p>
        </div>
        {listQ.isLoading && (
          <p className="text-xs text-muted-foreground">
            Consultando histórico…
          </p>
        )}
        {listQ.isSuccess && !periods.length && (
          <p className="text-xs text-muted-foreground">
            {historyMonth
              ? "Nenhum relatório encontrado para esse mês."
              : "Nenhum relatório importado."}
          </p>
        )}
        {periods.length > 0 && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                Período
                <select
                  className="mt-1 block w-full rounded-md border bg-background p-2"
                  value={activePeriod}
                  onChange={(e) => {
                    setPeriod(e.target.value);
                    setScope("");
                    setRates({});
                  }}
                >
                  {periods.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                CNPJ
                <select
                  className="mt-1 block w-full rounded-md border bg-background p-2"
                  value={activeScope}
                  onChange={(e) => {
                    setScope(e.target.value);
                    setRates({});
                  }}
                >
                  {scopes.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
            <details className="rounded-lg border p-3">
              <summary className="cursor-pointer text-sm font-medium">
                Relatórios salvos ({reports.length})
              </summary>
              {allReports
                .filter((x) => x.report.scope.split(":")[0] === activeScope)
                .map((r) => (
                  <div key={r.id} className="mt-2 text-xs">
                    <strong>{r.name}</strong> · {names[r.report.kind]}{" "}
                    {r.report.warnings.map((w, i) => (
                      <p className="text-amber-500" key={i}>
                        {w}
                      </p>
                    ))}
                  </div>
                ))}
            </details>
            {audit.warnings.map((w, i) => (
              <p key={i} className="text-sm text-amber-500">
                {w}
              </p>
            ))}
            <Tabs defaultValue="fees">
              <TabsList className="flex h-auto flex-wrap">
                <TabsTrigger value="fees">Taxas</TabsTrigger>
                <TabsTrigger value="split">Split/Vloz</TabsTrigger>
                <TabsTrigger value="bank">Créditos bancários</TabsTrigger>
                <TabsTrigger value="supplier">Fornecedores</TabsTrigger>
              </TabsList>
              <TabsContent value="fees" className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Base de vendas positiva separada de gravames e ajustes.
                  Valores de recebíveis e vendas podem pertencer a competências
                  diferentes; taxa contratada é informativa.
                </p>
                <div className="overflow-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left">
                        <th>Adquirente</th>
                        <th>Base bruta</th>
                        <th>Taxas</th>
                        <th>Taxa efetiva</th>
                        <th>Contratada %</th>
                        <th>Diferença estimada</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fees.map(([provider, s]) => {
                        const rate = rates[provider] ?? "";
                        const expected =
                          rate !== "" &&
                          Number(rate) >= 0 &&
                          Number(rate) <= 100
                            ? Math.round((s.gross * Number(rate)) / 100)
                            : null;
                        return (
                          <tr className="border-t" key={provider}>
                            <td className="p-2">
                              {names[provider] ?? provider}
                            </td>
                            <td>{money(s.gross)}</td>
                            <td>{money(s.fees)}</td>
                            <td>
                              {s.gross
                                ? ((s.fees / s.gross) * 100).toFixed(2) + "%"
                                : "—"}
                            </td>
                            <td>
                              <Input
                                className="w-24"
                                type="number"
                                min="0"
                                max="100"
                                step=".01"
                                value={rate}
                                onChange={(e) =>
                                  setRates((old) => ({
                                    ...old,
                                    [provider]: e.target.value,
                                  }))
                                }
                              />
                            </td>
                            <td>
                              {money(
                                expected === null ? null : s.fees - expected,
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    exportRows(
                      fees.map(([provider, s]) => ({
                        adquirente: provider,
                        bruto_centavos: s.gross,
                        taxas_centavos: s.fees,
                        liquido_centavos: s.net,
                        ajustes_centavos: s.adjustments,
                      })),
                      "taxas-adquirentes.csv",
                    )
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  Exportar taxas
                </Button>
              </TabsContent>
              <TabsContent value="split" className="space-y-3">
                {audit.balanceReports.map((b, i) => (
                  <div key={i} className="space-y-2 rounded-lg border p-3">
                    <Badge variant="outline">
                      Ativo restrito — adiantamento a fornecedor
                    </Badge>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <Metric label="Saldo inicial" value={money(b.opening)} />
                      <Metric
                        label="Créditos do plano (40%)"
                        value={money(b.plan)}
                      />
                      <Metric
                        label="Cashback separado"
                        value={money(b.cashback)}
                      />
                      <Metric
                        label="Utilizações ajustadas"
                        value={money(b.used)}
                      />
                      <Metric label="Saldo oficial" value={money(b.closing)} />
                      <Metric
                        label="Saldo calculado"
                        value={money(b.calculated)}
                      />
                      <Metric
                        label="Diferença de saldo"
                        value={money(b.difference)}
                      />
                      <Metric
                        label="Diferença split × Vloz"
                        value={money(b.splitDifference)}
                      />
                    </div>
                    {(b.gaps.length > 0 || b.inconsistentRows.length > 0) && (
                      <div className="space-y-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                          <div>
                            <p className="text-sm font-semibold">
                              Divergências na sequência de saldo
                            </p>
                            <p className="text-xs text-muted-foreground">
                              O saldo inicial de uma movimentação deve coincidir
                              com o saldo final da anterior. As diferenças
                              abaixo são evidências para revisão, não ajustes
                              financeiros.
                            </p>
                          </div>
                        </div>
                        <div className="grid gap-2 sm:grid-cols-3">
                          <Metric
                            label="Quebras entre movimentos"
                            value={money(b.gapDifference)}
                          />
                          <Metric
                            label="Diferença interna das linhas"
                            value={money(b.rowDifference)}
                          />
                          <Metric
                            label="Diferença não localizada"
                            value={money(b.unexplainedDifference)}
                          />
                        </div>
                        {!!b.gaps.length && (
                          <div className="max-h-64 overflow-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-background">
                                <tr>
                                  <th className="p-2 text-left">Entre datas</th>
                                  <th className="p-2 text-right">
                                    Saldo final anterior
                                  </th>
                                  <th className="p-2 text-right">
                                    Saldo inicial seguinte
                                  </th>
                                  <th className="p-2 text-right">Diferença</th>
                                </tr>
                              </thead>
                              <tbody>
                                {b.gaps.map((g, j) => (
                                  <tr key={j} className="border-t">
                                    <td className="p-2">
                                      {g.previousDate} → {g.nextDate}
                                    </td>
                                    <td className="p-2 text-right">
                                      {money(g.previousClosing)}
                                    </td>
                                    <td className="p-2 text-right">
                                      {money(g.nextOpening)}
                                    </td>
                                    <td className="p-2 text-right font-medium text-amber-500">
                                      {money(g.difference)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {!!b.inconsistentRows.length && (
                          <div className="max-h-64 overflow-auto">
                            <table className="w-full text-xs">
                              <thead className="sticky top-0 bg-background">
                                <tr>
                                  <th className="p-2 text-left">Data</th>
                                  <th className="p-2 text-right">
                                    Saldo inicial
                                  </th>
                                  <th className="p-2 text-right">
                                    Movimentação
                                  </th>
                                  <th className="p-2 text-right">
                                    Saldo final
                                  </th>
                                  <th className="p-2 text-right">Diferença</th>
                                </tr>
                              </thead>
                              <tbody>
                                {b.inconsistentRows.map((r, j) => (
                                  <tr key={j} className="border-t">
                                    <td className="p-2">{r.date}</td>
                                    <td className="p-2 text-right">
                                      {money(r.opening)}
                                    </td>
                                    <td className="p-2 text-right">
                                      {money(
                                        r.kind === "use" ? -r.amount : r.amount,
                                      )}
                                    </td>
                                    <td className="p-2 text-right">
                                      {money(r.closing)}
                                    </td>
                                    <td className="p-2 text-right font-medium text-amber-500">
                                      {money(r.difference)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            exportRows(
                              [
                                ...b.gaps.map((g) => ({
                                  tipo: "entre movimentos",
                                  data_anterior: g.previousDate,
                                  data_seguinte: g.nextDate,
                                  saldo_anterior_centavos: g.previousClosing,
                                  saldo_seguinte_centavos: g.nextOpening,
                                  valor_movimentacao_centavos: null,
                                  diferenca_centavos: g.difference,
                                })),
                                ...b.inconsistentRows.map((r) => ({
                                  tipo: "linha",
                                  data_anterior: r.date,
                                  data_seguinte: r.date,
                                  saldo_anterior_centavos: r.opening,
                                  saldo_seguinte_centavos: r.closing,
                                  valor_movimentacao_centavos:
                                    r.kind === "use" ? -r.amount : r.amount,
                                  diferenca_centavos: r.difference,
                                })),
                              ],
                              "divergencias-saldo-vloz.csv",
                            )
                          }
                        >
                          <Download className="mr-2 h-4 w-4" /> Exportar
                          divergências
                        </Button>
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">
                      O saldo não compõe caixa livre. {b.repeated} transições
                      repetidas preservadas no relatório e excluídas do total
                      provisório; confirmar documentos antes de ajustar.
                    </p>
                  </div>
                ))}
                <div className="grid gap-2 sm:grid-cols-3">
                  <Metric
                    label="Vendas analisadas"
                    value={String(audit.matches.length)}
                  />
                  <Metric
                    label="Conciliadas por código"
                    value={String(
                      audit.matches.filter((x) => x.status === "conciliado")
                        .length,
                    )}
                  />
                  <Metric
                    label="Pendências/estornos"
                    value={String(
                      audit.matches.filter((x) => x.status !== "conciliado")
                        .length,
                    )}
                  />
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={onlyPending}
                    onChange={(e) => setOnlyPending(e.target.checked)}
                  />{" "}
                  Apenas pendências
                </label>
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-background">
                      <tr>
                        <th className="text-left">Data / Código</th>
                        <th>Split esperado</th>
                        <th>Split real</th>
                        <th>Situação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleMatches.map((m) => (
                        <tr className="border-t" key={m.id}>
                          <td className="p-2">
                            {m.date}
                            <br />
                            {m.id}
                          </td>
                          <td>{money(m.expected)}</td>
                          <td>{money(m.actual)}</td>
                          <td>{m.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    exportRows(audit.matches, "conciliacao-vloz.csv")
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  Exportar conciliação Vloz
                </Button>
              </TabsContent>
              <TabsContent value="bank" className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Sugestões de crédito por data, valor e adquirente nos extratos
                  bancários já importados. A confirmação de cada liquidação e
                  taxas permanece no módulo bancário. Não soma repasses como
                  novas vendas.
                </p>
                {bankQ.isLoading && <p>Carregando extratos bancários…</p>}
                {bankQ.isError && (
                  <p className="text-sm text-destructive">
                    Não foi possível carregar os extratos. Nenhuma pendência
                    abaixo representa confirmação de falta de pagamento.
                  </p>
                )}
                {bankQ.isSuccess && (
                  <div className="rounded-md border p-3 text-sm">
                    <p className="font-medium">
                      {(bankQ.data ?? []).length} conta(s) com movimentações
                      importadas no período
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {(bankQ.data ?? []).length
                        ? "As sugestões utilizam somente os extratos disponíveis. Importe todas as contas de recebimento antes de concluir que um repasse não foi recebido."
                        : "Nenhum extrato bancário disponível para cruzamento. Importe as contas de recebimento."}
                    </p>
                    {!!bankQ.data?.length && (
                      <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                        {bankQ.data.map((b) => (
                          <li key={b.bank}>
                            {b.bank}: {b.rows.length} movimentações
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
                <div className="grid gap-2 sm:grid-cols-3">
                  <Metric
                    label="Sugestões exatas"
                    value={String(
                      bankMatches.filter((m) => m.status === "sugestão exata")
                        .length,
                    )}
                  />
                  <Metric
                    label="Pendências"
                    value={String(
                      bankMatches.filter((m) => m.status === "pendente").length,
                    )}
                  />
                  <Metric
                    label="Repasses próprios PagBank Votoran"
                    value={money(
                      audit.pg.reduce((a, r) => a + r.ownRemitted, 0),
                    )}
                  />
                </div>
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-background">
                      <tr>
                        <th>Data</th>
                        <th>Adquirente</th>
                        <th>Previsto líquido</th>
                        <th>Conta candidata</th>
                        <th>Situação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bankMatches.map((m, i) => (
                        <tr className="border-t" key={i}>
                          <td className="p-2">{m.date}</td>
                          <td>{names[m.provider] ?? m.provider}</td>
                          <td>{money(m.expected)}</td>
                          <td>{m.bank ?? "—"}</td>
                          <td>{m.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    exportRows(bankMatches, "liquidacoes-adquirentes.csv")
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  Exportar liquidações
                </Button>
              </TabsContent>
              <TabsContent value="supplier" className="space-y-3">
                {titleQ.isError && (
                  <p className="text-sm text-destructive">
                    Não foi possível consultar os títulos. Confira manualmente.
                  </p>
                )}
                {titleQ.isLoading && <p>Carregando títulos…</p>}
                <p className="text-xs text-muted-foreground">
                  Abatimentos Votorantim por pedido e NF; ausência de débito
                  bancário não significa ausência de pagamento. Vincule os
                  títulos antes de dar baixa. Nenhum CMV é gerado por este
                  relatório.
                </p>
                <div className="max-h-80 overflow-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-background">
                      <tr>
                        <th>Data</th>
                        <th>Pedido</th>
                        <th>NF</th>
                        <th>Vloz utilizado</th>
                        <th>Complemento informado</th>
                        <th>Conferência / título candidato</th>
                      </tr>
                    </thead>
                    <tbody>
                      {supplierMatches.map((c, i) => (
                        <tr key={i} className="border-t">
                          <td className="p-2">{c.date}</td>
                          <td>{c.order}</td>
                          <td>{c.invoice}</td>
                          <td>{money(c.amount)}</td>
                          <td>{money(c.complement ?? null)}</td>
                          <td>
                            {c.review}
                            {c.candidates.map((t) => (
                              <p
                                className="text-xs text-muted-foreground"
                                key={t.id}
                              >
                                {t.description} · {money(t.amount)} ·{" "}
                                {t.status === "paid" ? "Pago" : "Pendente"}
                              </p>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    exportRows(
                      reports.flatMap((r) =>
                        r.credits
                          .filter((c) => c.kind === "use")
                          .map((c) => ({
                            data: c.date,
                            pedido: c.order,
                            nf: c.invoice,
                            valor_centavos: c.amount,
                            complemento_centavos: c.complement ?? null,
                            repetida: String(c.repeated),
                          })),
                      ),
                      "abatimentos-vloz.csv",
                    )
                  }
                >
                  <Download className="mr-2 h-4 w-4" />
                  Exportar abatimentos
                </Button>
              </TabsContent>
            </Tabs>
          </>
        )}
      </CardContent>
    </Card>
  );
}
