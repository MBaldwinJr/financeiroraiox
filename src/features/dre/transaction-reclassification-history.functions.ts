import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const Input = z.object({
  companyId: z.string().uuid(),
  limit: z.number().int().min(1).max(100).default(50),
});

/**
 * Histórico somente de leitura. A política RLS do banco restringe cada linha
 * aos membros da empresa; a função nunca usa service_role.
 */
export const getTransactionReclassificationHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Input.parse(input))
  .handler(async ({ context, data }) => {
    const { data: membership, error: membershipError } = await context.supabase
      .from("company_members")
      .select("id")
      .eq("company_id", data.companyId)
      .eq("user_id", context.userId)
      .maybeSingle();

    if (membershipError) {
      throw new Error("Não foi possível validar o acesso ao histórico.");
    }
    if (!membership) {
      throw new Error("Você não tem acesso ao histórico desta empresa.");
    }

    const { data: rows, error } = await context.supabase
      .from("transaction_reclassification_history")
      .select(
        "id, transaction_id, changed_at, changed_by, changed_by_name, changed_by_email, transaction_description, kind, amount_cents, transaction_date, competencia, previous_category_name, previous_dre_line, previous_is_balance_sheet, new_category_name, new_dre_line, new_is_balance_sheet",
      )
      .eq("company_id", data.companyId)
      .order("changed_at", { ascending: false })
      .limit(data.limit);

    if (error) {
      throw new Error("Não foi possível carregar o histórico de reclassificações.");
    }

    return { rows: rows ?? [] };
  });
