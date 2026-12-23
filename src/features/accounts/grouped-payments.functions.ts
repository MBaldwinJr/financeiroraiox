import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const Scope=z.object({companyId:z.string().uuid(),entryId:z.string().uuid()});
const Positive=z.number().int().positive().safe();
const Preview=z.object({state:z.enum(["pending","matched","ineligible"]),amount:Positive,titles:z.array(z.object({
  id:z.string().uuid(),description:z.string(),amount:Positive,party:z.string().nullable(),paidDate:z.string(),note:z.string().nullable()
}))});
export const previewGroupedPayment=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>Scope.parse(input))
  .handler(async({context,data})=>{
    const {data:result,error}=await context.supabase.rpc("preview_grouped_bank_payment",{p_company_id:data.companyId,p_entry_id:data.entryId});
    if(error)throw new Error(error.message);
    return Preview.parse(result);
  });
export const confirmGroupedPayment=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>Scope.extend({transactionIds:z.array(z.string().uuid()).min(2).max(100).refine(ids=>new Set(ids).size===ids.length),
    reviewNote:z.string().trim().min(3).max(280),confirmed:z.literal(true)}).parse(input))
  .handler(async({context,data})=>{
    const {data:result,error}=await context.supabase.rpc("confirm_grouped_bank_payment",{
      p_company_id:data.companyId,p_entry_id:data.entryId,p_transaction_ids:data.transactionIds,p_review_note:data.reviewNote});
    if(error)throw new Error(error.message);
    return {count:Positive.parse(result)};
  });
export const revokeGroupedPayment=createServerFn({method:"POST"}).middleware([requireSupabaseAuth])
  .inputValidator((input:unknown)=>Scope.extend({confirmed:z.literal(true)}).parse(input))
  .handler(async({context,data})=>{
    const {data:result,error}=await context.supabase.rpc("revoke_grouped_bank_payment",{p_company_id:data.companyId,p_entry_id:data.entryId});
    if(error)throw new Error(error.message);
    return {count:Positive.parse(result)};
  });
