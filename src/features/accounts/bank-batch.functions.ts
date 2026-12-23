import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { STATEMENT_MONTH_PATTERN } from "./statement-history";

const Month = z.string().regex(STATEMENT_MONTH_PATTERN);
const Scope = z.object({ companyId: z.string().uuid(), month: Month.optional() });
const Count = z.number().int().nonnegative();
const Preview = z.object({
  counts: z.object({ total: Count, matched: Count, ignored: Count, special: Count,
    ready: Count, review: Count, ambiguous: Count, unmatched: Count }),
  rows: z.array(z.object({
    entryId: z.string().uuid(), importId: z.string().uuid(), accountId: z.string().uuid(),
    accountName: z.string(), date: z.string(), description: z.string(), amountCents: z.number().int(),
    transactionId: z.string().uuid(), transactionDescription: z.string(), partyName: z.string().nullable(),
    evidence: z.string().nullable(), state: z.enum(["ready","review"]),
  })),
});
const Pair = z.object({ entryId: z.string().uuid(), transactionId: z.string().uuid(), reviewed:z.boolean() });

export const previewBankBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Scope.parse(input))
  .handler(async ({ context, data }) => {
    let month = data.month;
    if (!month) {
      const { data: latest, error } = await context.supabase.from("bank_statement_imports")
        .select("period_end").eq("company_id",data.companyId).eq("status","imported")
        .not("period_end","is",null).order("period_end",{ascending:false}).limit(1).maybeSingle();
      if (error) throw new Error(error.message);
      month = latest?.period_end?.slice(0,7) ?? new Date().toISOString().slice(0,7);
    }
    const { data: result, error } = await context.supabase.rpc("preview_bank_statement_batch", {
      p_company_id: data.companyId, p_month: month+"-01",
    });
    if (error) throw new Error(error.message);
    return {month,...Preview.parse(result)};
  });

export const confirmBankBatch = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => Scope.extend({month:Month, pairs:z.array(Pair).min(1).max(100), confirmed:z.literal(true)}).parse(input))
  .handler(async ({context,data}) => {
    const { data: result, error } = await context.supabase.rpc("confirm_bank_statement_batch", {
      p_company_id: data.companyId, p_month: data.month+"-01",
      p_pairs: data.pairs.map(p=>({entry_id:p.entryId,transaction_id:p.transactionId,reviewed:p.reviewed})),
    });
    if (error) throw new Error(error.message);
    return {matched:Count.parse(result)};
  });
