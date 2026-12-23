import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  parseAcquirerReport,
  buildVlozUsageUnits,
  remainingVlozEvidence,
  reconcileBankDeposits,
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
      .order("id", { ascending: true })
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
  bank_account_id: string;
  import_id:string;
  reconciliation_status:string;
};
function shiftDate(date:string, days:number){
  return new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
}
async function queryBankEvidence(client:SupabaseClient<Database>, companyId:string,start:string,periodEnd:string){
  // Payouts credited after non-business days may appear in the following month.
  const end=shiftDate(periodEnd,3);
    // Only completed bank statement imports belonging to the active company.
    const { data: imports, error } = await client
      .from("bank_statement_imports")
      .select("id")
      .eq("company_id", companyId)
      .eq("status", "imported")
      .lte("period_start", end)
      .gte("period_end", start);
    if (error) throw new Error(error.message);
    if (!imports?.length) return [] as BankLayout[];
    const rows = await fetchAllRows<BankRow>(
      (from, to) =>
        client
          .from("bank_statement_entries")
          .select(
            "id,posted_at,description,amount_cents,balance_cents,reference,bank_account_id,import_id,reconciliation_status,bank_accounts(name)",
          )
          .eq("company_id", companyId)
          .in(
            "import_id",
            imports.map((i) => i.id),
          )
          .gte("posted_at", start)
          .lte("posted_at", end)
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
      const item = banks.get(r.bank_account_id) ?? {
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
        reconciliationStatus:r.reconciliation_status,
        accountId:r.bank_account_id, importId:r.import_id,
      });
      banks.set(r.bank_account_id, item);
    }
    return [...banks.values()];
}
export const loadBankEvidence = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => Period.parse(value))
  .handler(async ({context,data})=>queryBankEvidence(context.supabase,data.companyId,data.start,data.end));

const LinkScope=Company.extend({
  period:z.string().regex(/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/),
  scope:z.string().regex(/^\d{11}(?:\d{3})?$/),
});
function parsePeriod(period:string){
  const [start,end]=period.split("/");
  if(!Number.isFinite(Date.parse(start))||!Number.isFinite(Date.parse(end))||start>end||(Date.parse(end)-Date.parse(start))/86400000>370)throw new Error("Período inválido.");
  return {start,end};
}
export const listAcquirerBankLinks=createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>LinkScope.parse(value))
  .handler(async({context,data})=>{
    const {start,end}=parsePeriod(data.period);
    return fetchAllRows<{id:string;bank_entry_id:string;source_key:string;scope:string;period:string;provider:string;source_date:string;expected_cents:number}>((from,to)=>context.supabase.from("acquirer_bank_links")
      .select("id,bank_entry_id,source_key,scope,period,provider,source_date,expected_cents")
      .eq("company_id",data.companyId).is("revoked_at",null).gte("source_date",shiftDate(start,-3)).lte("source_date",shiftDate(end,3)).order("id",{ascending:true}).range(from,to));
  });
export const confirmAcquirerBankLinks=createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>LinkScope.extend({confirmed:z.literal(true),pairs:z.array(z.object({key:z.string().min(1).max(250),bankEntryId:z.string().uuid()})).min(1).max(100)}).parse(value))
  .handler(async({context,data})=>{
    const {start,end}=parsePeriod(data.period);
    if(new Set(data.pairs.map(p=>p.key)).size!==data.pairs.length||new Set(data.pairs.map(p=>p.bankEntryId)).size!==data.pairs.length)throw new Error("Seleção duplicada.");
    const [r,banks]=await Promise.all([
      context.supabase.from("acquirer_reconciliation_reports").select("id,report").eq("company_id",data.companyId).eq("period",data.period).or("scope.eq."+data.scope+",scope.like."+data.scope+":%").order("created_at",{ascending:true}).order("id",{ascending:true}).limit(25),
      queryBankEvidence(context.supabase,data.companyId,start,end),
    ]);
    if(r.error)throw new Error(r.error.message);
    const reports=(r.data??[]).map(row=>row.report as unknown as Report);
    const fresh=reconcileBankDeposits(reports,banks);
    const rows=data.pairs.map(pair=>{
      const m=fresh.find(x=>x.key===pair.key&&x.bankEntryId===pair.bankEntryId&&x.status==="sugestão exata"&&x.channel!=="pix"&&x.channel!=="wallet-release");
      if(!m)throw new Error("Evidência alterada ou insuficiente. Atualize a análise; nenhum vínculo foi gravado.");
      return {company_id:data.companyId,bank_entry_id:pair.bankEntryId,period:data.period,scope:data.scope,source_key:pair.key,provider:m.provider,source_date:m.date,expected_cents:m.expected,created_by:context.userId};
    }).sort((a,b)=>a.bank_entry_id.localeCompare(b.bank_entry_id));
    const {error}=await context.supabase.from("acquirer_bank_links").insert(rows);
    if(error)throw new Error(error.code==="23505"?"Crédito já confirmado ou utilizado. Atualize a análise.":error.message);
    return {confirmed:rows.length};
  });
export const revokeAcquirerBankLink=createServerFn({method:"POST"})
  .middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>Company.extend({linkId:z.string().uuid(),confirmed:z.literal(true)}).parse(value))
  .handler(async({context,data})=>{
    const {data:row,error}=await context.supabase.from("acquirer_bank_links")
      .update({revoked_at:new Date().toISOString(),revoked_by:context.userId}).eq("company_id",data.companyId).eq("id",data.linkId).is("revoked_at",null).select("id").maybeSingle();
    if(error||!row)throw new Error(error?.message??"Vínculo não encontrado ou já revogado.");
    return {revoked:true};
  });

export const loadSupplierTitles = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value: unknown) => Period.parse(value))
  .handler(async ({ context, data }) => querySupplierTitles(context.supabase,data.companyId,data.start,data.end));

async function querySupplierTitles(client:SupabaseClient<Database>,companyId:string,start:string,end:string) {
    // Titles can precede settlement; review a bounded window and match document references only.
    const cutoff = new Date(Date.parse(start) - 180 * 86400000)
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
        client
          .from("transactions")
          .select("id,date,description,notes,amount_cents,status,parties(name)")
          .eq("company_id", companyId)
          .eq("kind", "expense")
          .is("deleted_at", null)
          .gte("date", cutoff)
          .lte("date", shiftDate(end,90))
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
}

async function queryVlozAudit(client:SupabaseClient<Database>,data:z.infer<typeof LinkScope>){
  const {start,end}=parsePeriod(data.period);
  const [records,titles,allocations]=await Promise.all([
    client.from("acquirer_reconciliation_reports").select("id,report").eq("company_id",data.companyId).eq("period",data.period).eq("kind","vloz-balance").or("scope.eq."+data.scope+",scope.like."+data.scope+":%").order("created_at",{ascending:true}).order("id",{ascending:true}).limit(100),
    querySupplierTitles(client,data.companyId,start,end),
    fetchAllRows<Database["public"]["Tables"]["vloz_supplier_evidence"]["Row"]>((from,to)=>client.from("vloz_supplier_evidence").select("*").eq("company_id",data.companyId).is("revoked_at",null).order("id",{ascending:true}).range(from,to)),
  ]);
  if(records.error)throw new Error(records.error.message);
  if(records.data?.length===100)throw new Error("Muitos relatórios no período; revise a importação.");
  const usage=buildVlozUsageUnits((records.data??[]).map(r=>({id:r.id,report:r.report as unknown as Report})));
  return {usage,titles,allocations};
}
export const loadVlozSupplierAudit=createServerFn({method:"POST"})
 .middleware([requireSupabaseAuth])
 .inputValidator((value:unknown)=>LinkScope.parse(value))
 .handler(async({context,data})=>queryVlozAudit(context.supabase,data));

export const confirmVlozSupplierEvidence=createServerFn({method:"POST"})
 .middleware([requireSupabaseAuth])
 .inputValidator((value:unknown)=>LinkScope.extend({sourceKey:z.string().min(1).max(250),titleId:z.string().uuid(),appliedCents:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),reference:z.string().trim().min(5).max(250),confirmed:z.literal(true)}).parse(value))
 .handler(async({context,data})=>{
   const a=await queryVlozAudit(context.supabase,data);
   const u=a.usage.find(x=>x.key===data.sourceKey), t=a.titles.find(x=>x.id===data.titleId);
   if(!u||!t)throw new Error("Abatimento ou título indisponível. Atualize a análise.");
   const remaining=remainingVlozEvidence(u.key,t.id,u.credit.amount,t.amount,a.allocations);
   if(data.appliedCents>remaining.maximum)throw new Error("Valor superior ao saldo disponível.");
   const {error}=await context.supabase.from("vloz_supplier_evidence").insert({company_id:data.companyId,report_id:u.reportId,credit_index:u.creditIndex,source_key:u.key,title_id:t.id,applied_cents:data.appliedCents,source_cents:u.credit.amount,source_date:u.credit.date,reference:data.reference,created_by:context.userId});
   if(error)throw new Error(error.code==="23505"?"Título já vinculado a esse abatimento. Revogue e refaça se necessário.":error.message);
   return {confirmed:true};
 });
export const revokeVlozSupplierEvidence=createServerFn({method:"POST"})
 .middleware([requireSupabaseAuth])
 .inputValidator((value:unknown)=>Company.extend({linkId:z.string().uuid(),confirmed:z.literal(true)}).parse(value))
 .handler(async({context,data})=>{
   const {data:row,error}=await context.supabase.from("vloz_supplier_evidence").update({revoked_at:new Date().toISOString(),revoked_by:context.userId}).eq("company_id",data.companyId).eq("id",data.linkId).is("revoked_at",null).select("id").maybeSingle();
   if(error||!row)throw new Error(error?.message??"Vínculo indisponível.");
   return {revoked:true};
 });
