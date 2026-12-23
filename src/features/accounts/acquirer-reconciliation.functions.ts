import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";
import type { Json } from "@/integrations/supabase/types";
import {
  parseAcquirerReport,
  type Report,
  type SupplierTitle,
} from "./acquirer-reconciliation.domain";
import type { BankLayout } from "./statement-pdf-layouts";
import { STATEMENT_MONTH_PATTERN } from "./statement-history";

const Company = z.object({ companyId: z.string().uuid() });
const Source = Company.extend({
  fileName: z.string().min(1).max(250),
  fileHash: z.string().regex(/^[a-f0-9]{64}$/),
  lines: z
    .array(z.string().max(4000))
    .min(1)
    .max(30000)
    .refine(
      (lines) => lines.reduce((n, l) => n + l.length, 0) <= 1600000,
      "Relatório muito grande; divida o período.",
    ),
});
const Period = Company.extend({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).refine(
  (x) =>
    x.start <= x.end &&
    (Date.parse(x.end) - Date.parse(x.start)) / 86400000 <= 370,
  "Período inválido.",
);

export const saveAcquirerReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => Source.parse(value))
  .handler(async ({ context, data }) => {
    const report = parseAcquirerReport(data.lines);
    const { error } = await context.supabase
      .from("acquirer_reconciliation_reports")
      .insert({
        company_id: data.companyId,
        created_by: context.userId,
        file_name: data.fileName,
        file_sha256: data.fileHash,
        kind: report.kind,
        scope: report.scope,
        period: report.period,
        report: report as unknown as Json,
      });
    if (error && error.code !== "23505") throw new Error(error.message);
    return { duplicate: !!error, kind: report.kind, period: report.period };
  });

export const listAcquirerReports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) =>
    Company.extend({
      month: z.string().regex(STATEMENT_MONTH_PATTERN).optional(),
    }).parse(value),
  )
  .handler(async ({ context, data }) => {
    let query = context.supabase
      .from("acquirer_reconciliation_reports")
      .select("id,file_name,kind,scope,period,created_at")
      .eq("company_id", data.companyId);
    // Canonical report periods start with YYYY-MM-DD; the filter is explicitly
    // the starting month, not the date the report was uploaded.
    if (data.month) query = query.like("period", data.month + "-%");
    const { data: rows, error } = await query
      .order("period", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

export const loadAcquirerReports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) =>
    Company.extend({ period: z.string().max(100) }).parse(value),
  )
  .handler(async ({ context, data }) => {
    const { data: rows, error } = await context.supabase
      .from("acquirer_reconciliation_reports")
      .select("id,file_name,report")
      .eq("company_id", data.companyId)
      .eq("period", data.period)
      .order("created_at", { ascending: true })
      .limit(25);
    if (error) throw new Error(error.message);
    return (rows ?? []).map((r) => ({
      id: r.id,
      name: r.file_name,
      report: r.report as unknown as Report,
    }));
  });

type BankRow = {
  id: string;
  posted_at: string;
  description: string;
  amount_cents: number;
  balance_cents: number | null;
  reference: string | null;
  bank_accounts: { name: string } | null;
};
export const loadBankEvidence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => Period.parse(value))
  .handler(async ({ context, data }) => {
    // Only completed bank statement imports belonging to the active company.
    const { data: imports, error } = await context.supabase
      .from("bank_statement_imports")
      .select("id")
      .eq("company_id", data.companyId)
      .eq("status", "imported")
      .lte("period_start", data.end)
      .gte("period_end", data.start);
    if (error) throw new Error(error.message);
    if (!imports?.length) return [] as BankLayout[];
    const rows = await fetchAllRows<BankRow>(
      (from, to) =>
        context.supabase
          .from("bank_statement_entries")
          .select(
            "id,posted_at,description,amount_cents,balance_cents,reference,bank_accounts(name)",
          )
          .eq("company_id", data.companyId)
          .in(
            "import_id",
            imports.map((i) => i.id),
          )
          .gte("posted_at", data.start)
          .lte("posted_at", data.end)
          .order("posted_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: BankRow[] | null;
          error: { message: string } | null;
        }>,
    );
    const banks = new Map<string, BankLayout>();
    for (const r of rows) {
      const bank = r.bank_accounts?.name ?? "Conta";
      const item = banks.get(bank) ?? {
        bank,
        rows: [],
        opening: null,
        closing: null,
        warnings: [],
      };
      item.rows.push({
        date: r.posted_at,
        description: r.description,
        amount: r.amount_cents,
        balance: r.balance_cents,
        reference: r.reference,
        source: r.id,
      });
      banks.set(bank, item);
    }
    return [...banks.values()];
  });

export const loadSupplierTitles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => Period.parse(value))
  .handler(async ({ context, data }) => {
    // Titles can precede settlement; review a bounded window and match document references only.
    const cutoff = new Date(Date.parse(data.start) - 180 * 86400000)
      .toISOString()
      .slice(0, 10);
    type Row = {
      id: string;
      date: string;
      description: string;
      notes: string | null;
      amount_cents: number;
      status: string;
      parties: { name: string } | null;
    };
    const rows = await fetchAllRows<Row>(
      (from, to) =>
        context.supabase
          .from("transactions")
          .select("id,date,description,notes,amount_cents,status,parties(name)")
          .eq("company_id", data.companyId)
          .eq("kind", "expense")
          .is("deleted_at", null)
          .gte("date", cutoff)
          .lte("date", data.end)
          .order("date", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: Row[] | null;
          error: { message: string } | null;
        }>,
    );
    return rows
      .filter((r) =>
        /votoran/i.test(r.description + " " + (r.parties?.name ?? "")),
      )
      .map((r) => ({
        id: r.id,
        date: r.date,
        description: r.description,
        notes: r.notes,
        supplier: r.parties?.name ?? null,
        amount: r.amount_cents,
        status: r.status,
      })) satisfies SupplierTitle[];
  });
