import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";
import {
  summarizeUncategorizedDre,
  type UncategorizedTransaction,
} from "./uncategorized-summary.domain";

const Input = z.object({
  companyId: z.string().uuid(),
  year: z.number().int().min(2000).max(2100),
});

/**
 * Consulta leve, apenas dos lançamentos sem categoria, sem baixar todos os
 * lançamentos da empresa. Usa o JWT do usuário e a RLS da empresa.
 * Espelha o período da Auditoria DRE: competência ou, quando ausente, data.
 * Jamais grava categorias automaticamente.
 */
export const getDreUncategorizedSummary = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ context, data }) => {
    const start = `${data.year}-01-01`;
    const end = `${data.year + 1}-01-01`;
    const [byCompetence, missingCompetence] = await Promise.all([
      fetchAllRows<UncategorizedTransaction>((from, to) =>
        context.supabase
          .from("transactions")
          .select("amount_cents, kind")
          .eq("company_id", data.companyId)
          .is("deleted_at", null)
          .is("category_id", null)
          .gte("competencia", start)
          .lt("competencia", end)
          .order("id", { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<UncategorizedTransaction>((from, to) =>
        context.supabase
          .from("transactions")
          .select("amount_cents, kind")
          .eq("company_id", data.companyId)
          .is("deleted_at", null)
          .is("category_id", null)
          .is("competencia", null)
          .gte("date", start)
          .lt("date", end)
          .order("id", { ascending: true })
          .range(from, to),
      ),
    ]);

    return summarizeUncategorizedDre([...byCompetence, ...missingCompetence]);
  });
