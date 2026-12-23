import {createServerFn} from "@tanstack/react-start";
import {z} from "zod";
import {requireSupabaseAuth} from "@/integrations/supabase/auth-middleware";
import {fetchAllRowsConcurrent} from "@/lib/supabase-paginate";
import {STATEMENT_MONTH_PATTERN,statementMonthBounds} from "./statement-history";
import {buildMonthlyReconciliation,type CloseAccount,type CloseImport,type CloseEntry,type CloseBankLink,type CloseSupplierLink,type CloseReportMeta} from "./monthly-reconciliation.domain";
import type {Report} from "./acquirer-reconciliation.domain";
import type {Json} from "@/integrations/supabase/types";

const Scope=z.object({companyId:z.string().uuid(),month:z.string().regex(STATEMENT_MONTH_PATTERN).optional()});
const shift=(date:string,n:number)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);

/** Read-only, authenticated consolidation. No raw statement description or title
 * is returned to the browser; only aggregates and authorized account IDs. */
export const loadMonthlyReconciliation=createServerFn({method:"POST"})
 .middleware([requireSupabaseAuth])
 .inputValidator((value:unknown)=>Scope.parse(value))
 .handler(async({context,data})=>{
   const client=context.supabase,companyId=data.companyId;
   const company=await client.from("companies").select("id").eq("id",companyId).maybeSingle();
   if(company.error||!company.data)throw new Error("Empresa não disponível para esta sessão.");
   let month=data.month;
   if(!month){
     const [bank,acq]=await Promise.all([
       client.from("bank_statement_imports").select("period_end").eq("company_id",companyId).eq("status","imported").not("period_end","is",null).order("period_end",{ascending:false}).limit(1).maybeSingle(),
       client.from("acquirer_reconciliation_reports").select("period").eq("company_id",companyId).order("period",{ascending:false}).limit(1).maybeSingle()
     ]);
     if(bank.error||acq.error)throw new Error(bank.error?.message??acq.error?.message??"Não foi possível identificar o mês.");
     const candidates=[bank.data?.period_end?.slice(0,7),acq.data?.period?.slice(0,7)].filter((m):m is string=>!!m&&STATEMENT_MONTH_PATTERN.test(m)).sort();
     month=candidates.at(-1)??new Date().toISOString().slice(0,7);
   }
   const {start,end}=statementMonthBounds(month);
   const searchEnd=shift(end,3),searchStart=shift(start,-3);
   const [accounts,imports,entries,reports,reportMeta,bankLinks,supplierLinks]=await Promise.all([
     fetchAllRowsConcurrent<CloseAccount>((from,to,count)=>client.from("bank_accounts").select("id,name,type",count?{count:"exact"}:{}).eq("company_id",companyId).order("id",{ascending:true}).range(from,to)),
     // Stored first/last movement dates can be missing; include such files for
     // any matching entries, but never infer a monthly opening/closing from them.
     fetchAllRowsConcurrent<CloseImport>((from,to,count)=>client.from("bank_statement_imports").select("id,bank_account_id,period_start,period_end,opening_balance_cents,closing_balance_cents,entries_count,duplicate_count,credit_total_cents,debit_total_cents,status",count?{count:"exact"}:{}).eq("company_id",companyId).or("and(period_start.lte."+searchEnd+",period_end.gte."+start+"),period_start.is.null,period_end.is.null").order("id",{ascending:true}).range(from,to)),
     fetchAllRowsConcurrent<CloseEntry>((from,to,count)=>client.from("bank_statement_entries").select("id,import_id,bank_account_id,posted_at,description,amount_cents,balance_cents,reference,reconciliation_status,grouped_transaction_count,matched_transaction_id,fee_transaction_id,fee_type",count?{count:"exact"}:{}).eq("company_id",companyId).gte("posted_at",start).lte("posted_at",searchEnd).order("id",{ascending:true}).range(from,to)),
     // Only the chosen full-month JSON payloads are needed for calculations.
     // Historical/partial files are checked via lightweight metadata.
     fetchAllRowsConcurrent<{id:string;report:Json}>((from,to,count)=>client.from("acquirer_reconciliation_reports").select("id,report",count?{count:"exact"}:{}).eq("company_id",companyId).eq("period",start+"/"+end).order("created_at",{ascending:true}).order("id",{ascending:true}).range(from,to)),
     fetchAllRowsConcurrent<CloseReportMeta>((from,to,count)=>client.from("acquirer_reconciliation_reports").select("kind,period",count?{count:"exact"}:{}).eq("company_id",companyId).gte("period",shift(start,-370)).lte("period",end+"~").order("id",{ascending:true}).range(from,to) as unknown as PromiseLike<{data:CloseReportMeta[]|null;error:{message:string}|null;count?:number|null}>),
     fetchAllRowsConcurrent<CloseBankLink>((from,to,count)=>client.from("acquirer_bank_links").select("bank_entry_id,source_key,period,scope,provider,source_date,expected_cents",count?{count:"exact"}:{}).eq("company_id",companyId).is("revoked_at",null).gte("source_date",searchStart).lte("source_date",searchEnd).order("id",{ascending:true}).range(from,to)),
     fetchAllRowsConcurrent<CloseSupplierLink>((from,to,count)=>client.from("vloz_supplier_evidence").select("source_key,source_date,applied_cents",count?{count:"exact"}:{}).eq("company_id",companyId).is("revoked_at",null).gte("source_date",start).lte("source_date",end).order("id",{ascending:true}).range(from,to))
   ]);
   return buildMonthlyReconciliation({month,accounts,imports,entries,reports:reports.map(r=>({id:r.id,report:r.report as unknown as Report})),reportMeta,bankLinks,supplierLinks});
 });
