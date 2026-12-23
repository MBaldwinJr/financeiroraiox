import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  FileUp,
  Loader2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { formatBRL } from "@/lib/money";
import { createBankStatementImport } from "./bank-reconciliation.functions";
import { saveAcquirerReport } from "./acquirer-reconciliation.functions";
import {
  parseAcquirerReport,
  type Report,
} from "./acquirer-reconciliation.domain";
import { isAcquirerReport } from "./statement-pdf-layouts";
import {
  extractStatementPdfLines,
  parseBankStatementFile,
  sha256File,
  type ParsedBankStatement,
} from "./bank-statement-parser";
import {
  institutionName,
  normalizeStatementIdentity,
  type StatementAccountIdentity,
} from "./statement-account-identity";

type BankAccount = {
  id: string;
  name: string;
  type: string;
  statement_bank?: string | null;
};
type StatementResult = {
  bankAccountId: string;
  importId: string;
  accountCreated: boolean;
  duplicateFile: boolean;
  entriesCount: number;
};
type Base = { name: string; hash: string; error?: string };
type BankPending = Base & {
  kind: "bank";
  statement: ParsedBankStatement;
  manual: StatementAccountIdentity;
  selectedAccountId: string;
};
type AcquirerPending = Base & {
  kind: "acquirer";
  report: Report;
  lines: string[];
};
type Pending = BankPending | AcquirerPending;
type Completed = {
  name: string;
  hash: string;
  period: string;
  duplicate: boolean;
} & (
  | { kind: "bank"; result: StatementResult }
  | { kind: "acquirer"; provider: string }
);
type Props = {
  companyId: string;
  accounts: BankAccount[];
  onOpenBank: (accountId: string, importId: string) => void;
  onOpenAcquirers: (period?: string) => void;
};
const emptyIdentity: StatementAccountIdentity = {
  institution: "",
  branch: "",
  account: "",
  holder: "",
};
const reportNames: Record<string, string> = {
  pagbank: "PagBank",
  cielo: "Cielo",
  vero: "Vero",
  banricompras: "Banricompras",
  "vloz-balance": "Movimentações Saldo Vloz",
  "vloz-sales": "Vendas Vloz",
};
const eligible = (a: BankAccount) =>
  a.type !== "cash" &&
  a.type !== "supplier_credit" &&
  !/\bvloz\b/i.test(a.name);
function identityOf(item: BankPending) {
  return (
    item.statement.accountIdentity ??
    (normalizeStatementIdentity(item.manual) ? item.manual : null)
  );
}

export function StatementIntakePanel({
  companyId,
  accounts,
  onOpenBank,
  onOpenAcquirers,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const importBank = useServerFn(createBankStatementImport);
  const importAcquirer = useServerFn(saveAcquirerReport);
  const [items, setItems] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [completed, setCompleted] = useState<Completed[]>([]);
  const [showCompleted, setShowCompleted] = useState(false);
  const waiting = items;
  const duplicates = completed.filter((i) => i.duplicate).length;
  const newAccounts = completed.filter(
    (i) => i.kind === "bank" && i.result.accountCreated,
  ).length;
  const movementCount = completed.reduce(
    (n, i) =>
      n + (i.kind === "bank" && !i.duplicate ? i.result.entriesCount : 0),
    0,
  );
  const canImport =
    waiting.length > 0 &&
    waiting.every(
      (i) => i.kind === "acquirer" || !!identityOf(i) || !!i.selectedAccountId,
    );
  async function readFiles(files: FileList | null) {
    if (!files?.length || busy) return;
    if (files.length + items.length > 20) {
      toast.error("O lote pode ter até 20 arquivos pendentes.");
      return;
    }
    setBusy(true);
    setConfirmed(false);
    setErrors([]);
    setShowCompleted(false);
    // Starting a fresh batch clears only the local receipt, not database history.
    if (!items.length) setCompleted([]);
    const next: Pending[] = [];
    const failures: string[] = [];
    for (const file of Array.from(files)) {
      try {
        if (file.size > 15 * 1024 * 1024)
          throw new Error("Limite de 15 MB por arquivo.");
        const hash = await sha256File(file);
        if (
          items.some((i) => i.hash === hash) ||
          (items.length > 0 && completed.some((i) => i.hash === hash)) ||
          next.some((i) => i.hash === hash)
        )
          continue;
        const lines = /\.pdf$/i.test(file.name)
          ? await extractStatementPdfLines(file)
          : undefined;
        if (lines && isAcquirerReport(lines.slice(0, 100).join("\n"))) {
          next.push({
            name: file.name,
            hash,
            kind: "acquirer",
            report: parseAcquirerReport(lines),
            lines,
          });
        } else {
          const statement = await parseBankStatementFile(file, lines);
          if (!statement.rows.length)
            throw new Error("Nenhuma movimentação reconhecida.");
          next.push({
            name: file.name,
            hash,
            kind: "bank",
            statement,
            manual: { ...emptyIdentity },
            selectedAccountId: "",
          });
        }
      } catch (e) {
        failures.push(
          file.name +
            ": " +
            (e instanceof Error
              ? e.message
              : "Não foi possível ler o arquivo."),
        );
      }
    }
    setItems((prev) => [...prev, ...next]);
    setErrors(failures);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
  }
  function patch(hash: string, changes: Partial<BankPending>) {
    setConfirmed(false);
    setItems((prev) =>
      prev.map((i) =>
        i.hash === hash && i.kind === "bank" ? { ...i, ...changes } : i,
      ),
    );
  }
  async function persist() {
    if (busy || !confirmed || !canImport) return;
    setBusy(true);
    setConfirmed(false);
    setShowCompleted(false);
    // Earlier statements in the same batch establish the initial balance; later ones
    // never overwrite the balance of an existing account.
    const ordered = [...waiting].sort((a, b) =>
      a.kind === "bank" && b.kind === "bank"
        ? (a.statement.periodStart ?? "").localeCompare(
            b.statement.periodStart ?? "",
          )
        : a.kind === "bank"
          ? -1
          : b.kind === "bank"
            ? 1
            : 0,
    );
    let imported = 0;
    let alreadyImported = 0;
    for (const item of ordered) {
      try {
        if (item.kind === "bank") {
          const s = item.statement;
          const result = await importBank({
            data: {
              companyId,
              bankAccountId: item.selectedAccountId || undefined,
              accountIdentity: identityOf(item) ?? undefined,
              fileName: item.name,
              fileHash: item.hash,
              fileFormat: s.format,
              periodStart: s.periodStart,
              periodEnd: s.periodEnd,
              openingBalanceCents: s.openingBalanceCents,
              closingBalanceCents: s.closingBalanceCents,
              rows: s.rows,
            },
          });
          setCompleted((prev) => [
            ...prev,
            {
              name: item.name,
              hash: item.hash,
              kind: "bank",
              period: (s.periodStart ?? "—") + " a " + (s.periodEnd ?? "—"),
              duplicate: result.duplicateFile,
              result,
            },
          ]);
          if (result.duplicateFile) alreadyImported++;
          else imported++;
        } else {
          const result = await importAcquirer({
            data: {
              companyId,
              fileName: item.name,
              fileHash: item.hash,
              lines: item.lines,
            },
          });
          setCompleted((prev) => [
            ...prev,
            {
              name: item.name,
              hash: item.hash,
              kind: "acquirer",
              period: item.report.period,
              duplicate: result.duplicate,
              provider: reportNames[item.report.kind] ?? item.report.kind,
            },
          ]);
          if (result.duplicate) alreadyImported++;
          else imported++;
        }
        // Remove full parsed rows/PDF lines only after durable success. Failed
        // files and their review state remain visible for retry.
        setItems((prev) => prev.filter((i) => i.hash !== item.hash));
      } catch (e) {
        setItems((prev) =>
          prev.map((i) =>
            i.hash === item.hash
              ? {
                  ...i,
                  error: e instanceof Error ? e.message : "Falha ao importar.",
                }
              : i,
          ),
        );
      }
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["bank-accounts", companyId] }),
      qc.invalidateQueries({ queryKey: ["bank-statement-imports", companyId] }),
      qc.invalidateQueries({ queryKey: ["acquirer-reports", companyId] }),
      qc.invalidateQueries({ queryKey: ["acquirer-report-detail", companyId] }),
      qc.invalidateQueries({ queryKey: ["acquirer-bank-evidence", companyId] }),
    ]);
    setBusy(false);
    if (imported || alreadyImported)
      toast.success(
        imported +
          " novo(s) importado(s) · " +
          alreadyImported +
          " já existente(s). Histórico disponível nas contas.",
      );
  }
  return (
    <Card className="border-primary/40 bg-primary/5">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-lg">
              <FileUp className="h-5 w-5 text-primary" /> Importar extratos e
              conciliar
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Envie os extratos. As contas bancárias serão identificadas e
              cadastradas automaticamente, com reaproveitamento das já
              existentes.
            </p>
          </div>
          <Button onClick={() => inputRef.current?.click()} disabled={busy}>
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <FileUp className="mr-2 h-4 w-4" />
            )}
            Selecionar extratos
          </Button>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".pdf,.ofx,.qfx,.csv,.txt,.xls,.xlsx"
            className="hidden"
            onChange={(e) => void readFiles(e.target.files)}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">
          PDF, OFX, QFX, CSV e Excel • Até 20 arquivos por seleção. Relatórios
          de adquirentes e Vloz são separados dos extratos bancários.
        </p>
        {errors.map((e, i) => (
          <p key={i} className="text-sm text-destructive">
            {e}
          </p>
        ))}
        {waiting.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">
              {waiting.length} arquivo(s) aguardando importação{busy ? "…" : ""}
            </p>
            <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {waiting.map((item) => {
                const resolved = item.kind === "bank" ? identityOf(item) : null;
                const normalized = resolved
                  ? normalizeStatementIdentity(resolved)
                  : null;
                return (
                  <div
                    key={item.hash}
                    className="space-y-3 rounded-lg border bg-background p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="break-all text-sm font-medium">
                          {item.name}
                        </p>
                        {item.kind === "bank" ? (
                          <p className="text-xs text-muted-foreground">
                            {item.statement.rows.length} movimentos ·{" "}
                            {item.statement.periodStart ?? "?"} até{" "}
                            {item.statement.periodEnd ?? "?"}
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {reportNames[item.report.kind] ?? item.report.kind}{" "}
                            · {item.report.period}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant="outline">
                          {item.kind === "acquirer"
                            ? "Adquirente / Vloz"
                            : normalized
                              ? "Conta identificada"
                              : "Conferir identificação"}
                        </Badge>
                        {!busy && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                              setItems((old) =>
                                old.filter((i) => i.hash !== item.hash),
                              );
                              setConfirmed(false);
                            }}
                            aria-label="Remover arquivo"
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {item.kind === "bank" ? (
                      <>
                        {normalized && (
                          <div className="text-sm">
                            <strong>
                              {institutionName(normalized.institution)}
                            </strong>{" "}
                            · Agência {normalized.branch} · Conta …
                            {normalized.account.slice(-4)}
                            {normalized.holder && (
                              <p className="text-xs text-muted-foreground">
                                Titular: {normalized.holder}
                              </p>
                            )}
                          </div>
                        )}
                        {item.statement.accountIdentity &&
                          accounts.some(
                            (a) => eligible(a) && !a.statement_bank,
                          ) && (
                            <label className="block text-xs text-muted-foreground">
                              Vincular a uma conta manual já existente
                              (opcional)
                              <select
                                className="mt-1 block w-full rounded border bg-background p-2 text-sm"
                                value={item.selectedAccountId}
                                disabled={busy}
                                onChange={(e) =>
                                  patch(item.hash, {
                                    selectedAccountId: e.target.value,
                                  })
                                }
                              >
                                <option value="">
                                  Identificar ou cadastrar automaticamente
                                </option>
                                {accounts
                                  .filter(
                                    (a) => eligible(a) && !a.statement_bank,
                                  )
                                  .map((a) => (
                                    <option key={a.id} value={a.id}>
                                      {a.name}
                                    </option>
                                  ))}
                              </select>
                            </label>
                          )}
                        {!item.statement.accountIdentity && (
                          <div className="space-y-2 rounded-md bg-muted/30 p-3">
                            <p className="text-xs text-amber-500">
                              <AlertTriangle className="mr-1 inline h-3 w-3" />{" "}
                              O arquivo não fornece a identificação completa.
                              Escolha uma conta existente ou informe os dados
                              faltantes para criar uma conta.
                            </p>
                            <label className="text-xs">
                              Conta existente
                              <select
                                className="mt-1 block w-full rounded border bg-background p-2 text-sm"
                                value={item.selectedAccountId}
                                disabled={busy}
                                onChange={(e) =>
                                  patch(item.hash, {
                                    selectedAccountId: e.target.value,
                                    manual: { ...emptyIdentity },
                                  })
                                }
                              >
                                <option value="">
                                  Cadastrar pela identificação abaixo
                                </option>
                                {accounts.filter(eligible).map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.name}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {!item.selectedAccountId && (
                              <div className="grid gap-2 sm:grid-cols-3">
                                <Input
                                  aria-label="Banco ou código COMPE"
                                  placeholder="Banco ou código (756)"
                                  value={item.manual.institution}
                                  disabled={busy}
                                  onChange={(e) =>
                                    patch(item.hash, {
                                      manual: {
                                        ...item.manual,
                                        institution: e.target.value,
                                      },
                                    })
                                  }
                                />
                                <Input
                                  aria-label="Agência"
                                  placeholder="Agência"
                                  value={item.manual.branch}
                                  disabled={busy}
                                  onChange={(e) =>
                                    patch(item.hash, {
                                      manual: {
                                        ...item.manual,
                                        branch: e.target.value,
                                      },
                                    })
                                  }
                                />
                                <Input
                                  aria-label="Conta com dígito"
                                  placeholder="Conta com dígito"
                                  value={item.manual.account}
                                  disabled={busy}
                                  onChange={(e) =>
                                    patch(item.hash, {
                                      manual: {
                                        ...item.manual,
                                        account: e.target.value,
                                      },
                                    })
                                  }
                                />
                              </div>
                            )}
                          </div>
                        )}
                        <div className="grid gap-2 sm:grid-cols-2 text-sm">
                          <p>
                            Saldo de abertura:{" "}
                            <strong>
                              {item.statement.openingBalanceCents === null
                                ? "Não informado"
                                : formatBRL(item.statement.openingBalanceCents)}
                            </strong>
                          </p>
                          <p>
                            Saldo final:{" "}
                            <strong>
                              {item.statement.closingBalanceCents === null
                                ? "Não informado"
                                : formatBRL(item.statement.closingBalanceCents)}
                            </strong>
                          </p>
                        </div>
                        {item.statement.warnings
                          .filter((w) => !w.includes("layout específico"))
                          .map((w, i) => (
                            <p className="text-xs text-amber-500" key={i}>
                              {w}
                            </p>
                          ))}
                      </>
                    ) : (
                      <>
                        <p className="text-xs text-muted-foreground">
                          Relatório de adquirente/fornecedor: não será criado
                          saldo bancário livre.
                        </p>
                        {item.report.warnings.map((w, i) => (
                          <p key={i} className="text-xs text-amber-500">
                            {w}
                          </p>
                        ))}
                      </>
                    )}
                    {item.error && (
                      <p className="text-sm text-destructive">{item.error}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {waiting.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{" "}
              Confirmei que os arquivos e os titulares identificados pertencem à
              empresa selecionada.
            </label>
            <Button
              disabled={!confirmed || !canImport || busy}
              onClick={() => void persist()}
            >
              {busy ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle2 className="mr-2 h-4 w-4" />
              )}
              Importar e cadastrar contas ({waiting.length})
            </Button>
          </div>
        )}
        {completed.length > 0 && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-semibold text-emerald-500">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  {busy
                    ? "Progresso do lote"
                    : waiting.length || errors.length
                      ? "Lote concluído com pendências"
                      : "Lote concluído"}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {completed.length - duplicates} novo(s) · {duplicates} já
                  importado(s) · {newAccounts} nova(s) conta(s) ·{" "}
                  {movementCount.toLocaleString("pt-BR")} movimentos novos
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={showCompleted}
                  onClick={() => setShowCompleted((v) => !v)}
                >
                  {showCompleted ? "Ocultar detalhes" : "Ver detalhes do lote"}
                  {showCompleted ? (
                    <ChevronUp className="ml-1 h-4 w-4" />
                  ) : (
                    <ChevronDown className="ml-1 h-4 w-4" />
                  )}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Dispensar resumo local"
                  disabled={busy}
                  onClick={() => {
                    setCompleted([]);
                    setShowCompleted(false);
                  }}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>
            {showCompleted && (
              <div className="mt-3 max-h-64 space-y-1 overflow-y-auto border-t pt-2">
                {completed.map((i) => (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-muted/30"
                    key={i.hash}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm">{i.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {i.period} ·{" "}
                        {i.duplicate
                          ? "Já importado"
                          : i.kind === "bank"
                            ? "Importado para a conta"
                            : i.provider}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        i.kind === "bank"
                          ? onOpenBank(
                              i.result.bankAccountId,
                              i.result.importId,
                            )
                          : onOpenAcquirers(i.period)
                      }
                    >
                      Abrir conciliação{" "}
                      <ArrowRight className="ml-1 h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Os arquivos importados ficam no histórico de cada conta ou da área
              de adquirentes. Fechar este resumo não exclui dados.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
