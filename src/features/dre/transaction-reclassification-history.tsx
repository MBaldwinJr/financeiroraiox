import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, History } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBRL } from "@/lib/money";
import { getTransactionReclassificationHistory } from "./transaction-reclassification-history.functions";

interface Props {
  companyId: string | null;
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function categoryLabel(name: string | null, line: string | null, balanceSheet: boolean | null) {
  const details = balanceSheet ? "Patrimonial" : line || "Sem linha DRE";
  return { name: name || "Sem categoria", details };
}

export function TransactionReclassificationHistory({ companyId }: Props) {
  const fetchHistory = useServerFn(getTransactionReclassificationHistory);
  const query = useQuery({
    queryKey: ["transaction-reclassification-history", companyId],
    enabled: Boolean(companyId),
    queryFn: () => fetchHistory({ data: { companyId: companyId!, limit: 50 } }),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const rows = query.data?.rows ?? [];

  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4" aria-hidden="true" />
            Histórico de reclassificações
          </CardTitle>
          <Badge variant="outline">Imutável</Badge>
          <Badge variant="secondary">{rows.length} de até 50</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          Registra automaticamente quem alterou a categoria, quando ocorreu e o enquadramento anterior e novo.
          Os registros não podem ser editados nem apagados pela aplicação.
        </p>
      </CardHeader>
      <CardContent>
        {query.isLoading && (
          <p role="status" className="text-sm text-muted-foreground">Carregando histórico…</p>
        )}
        {query.isError && (
          <p role="alert" className="text-sm text-destructive">{query.error.message}</p>
        )}
        {!query.isLoading && !query.isError && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Nenhuma reclassificação registrada. As próximas alterações de categoria serão gravadas automaticamente.
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Data / usuário</TableHead>
                  <TableHead>Lançamento</TableHead>
                  <TableHead>Categoria anterior</TableHead>
                  <TableHead aria-label="Alteração"><ArrowRightLeft className="h-4 w-4" /></TableHead>
                  <TableHead>Nova categoria</TableHead>
                  <TableHead className="text-right">Valor</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const previous = categoryLabel(
                    row.previous_category_name,
                    row.previous_dre_line,
                    row.previous_is_balance_sheet,
                  );
                  const next = categoryLabel(
                    row.new_category_name,
                    row.new_dre_line,
                    row.new_is_balance_sheet,
                  );
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="min-w-[170px] text-xs">
                        <div className="font-medium">{formatTimestamp(row.changed_at)}</div>
                        <div className="text-muted-foreground">
                          {row.changed_by_name || row.changed_by_email || "Usuário/sistema"}
                        </div>
                      </TableCell>
                      <TableCell className="min-w-[220px]">
                        <div className="max-w-[280px] truncate text-xs font-medium" title={row.transaction_description}>
                          {row.transaction_description}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {row.kind === "revenue" ? "Receita" : "Despesa"} · {row.transaction_date}
                          {row.competencia ? ` · Comp. ${row.competencia.slice(0, 7)}` : ""}
                        </div>
                      </TableCell>
                      <TableCell className="min-w-[170px]">
                        <div className="text-xs font-medium">{previous.name}</div>
                        <div className="text-xs text-muted-foreground">{previous.details}</div>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
                      </TableCell>
                      <TableCell className="min-w-[170px]">
                        <div className="text-xs font-medium">{next.name}</div>
                        <div className="text-xs text-muted-foreground">{next.details}</div>
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {formatBRL(row.amount_cents)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
