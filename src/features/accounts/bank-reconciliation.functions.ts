import { STATEMENT_MONTH_PATTERN, statementMonthBounds } from "./statement-history";
import { createServerFn } from "@tanstack/react-start";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";
import { findStatementMatchSuggestions } from "@/features/accounts/bank-reconciliation.domain";
import { normalizeStatementIdentity } from "./statement-account-identity";
import { nonOperatingMovement } from "./statement-pdf-layouts";
import { ownRemittanceEvidence, ownRemittanceMatcher, type Report } from "./acquirer-reconciliation.domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";

const ImportRowSchema = z.object({
  postedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().min(1).max(500),
  amountCents: z.number().int().refine((value) => value !== 0),
  externalId: z.string().max(160).nullable().optional(),
  reference: z.string().max(160).nullable().optional(),
  balanceCents: z.number().int().nullable().optional(),
  feeType: z.enum([
    "bank_tariff", "pix_fee", "transfer_fee", "card_mdr",
    "anticipation", "iof", "interest", "other_fee",
  ]).nullable().optional(),
  feeProvider: z.string().max(80).nullable().optional(),
  rawData: z.record(z.string(), z.unknown()).optional(),
});

const CreateImportSchema = z.object({
  companyId: z.string().uuid(),
  bankAccountId: z.string().uuid().optional(),
  accountIdentity: z.object({
    institution: z.string().min(1).max(100),
    branch: z.string().min(1).max(30),
    account: z.string().min(1).max(30),
    holder: z.string().max(120).optional(),
  }).optional(),
  fileName: z.string().min(1).max(250),
  fileHash: z.string().regex(/^[a-f0-9]{64}$/i),
  fileFormat: z.enum(["ofx", "csv", "xlsx", "pdf"]),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  openingBalanceCents: z.number().int().nullable().optional(),
  closingBalanceCents: z.number().int().nullable().optional(),
  rows: z.array(ImportRowSchema).min(1).max(10000),
}).refine(x=>!!x.bankAccountId||!!x.accountIdentity,"Identifique a conta do extrato antes de importar.");

function normalize(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function fingerprintFor(
  companyId: string,
  bankAccountId: string,
  row: z.infer<typeof ImportRowSchema>,
  occurrence: number,
): string {
  const base = [
    companyId,
    bankAccountId,
    row.postedAt,
    row.amountCents,
    normalize(row.description),
    row.externalId ?? "",
    row.reference ?? "",
  ].join("|");
  return createHash("sha256").update(base + "|occurrence:" + occurrence).digest("hex");
}

async function ownRemittanceReports(client:SupabaseClient<Database>,companyId:string,from:string,to:string) {
  const rows=await fetchAllRows<{report:Json}>((start,end)=>client.from("acquirer_reconciliation_reports")
    .select("report").eq("company_id",companyId).eq("kind","pagbank")
    .gte("period",shiftDate(from,-370)).lte("period",to+"~").order("id",{ascending:true}).range(start,end));
  return rows.map(r=>r.report as unknown as Report);
}
async function isOwnRepasse(client:SupabaseClient<Database>,companyId:string,entry:{posted_at:string;amount_cents:number;description:string}){
  if(entry.amount_cents<=0||entry.description.replace(/\D/g,"").length<14)return false;
  return ownRemittanceEvidence(await ownRemittanceReports(client,companyId,entry.posted_at,entry.posted_at),entry);
}

async function assertNoAcquirerLink(client:SupabaseClient<Database>,companyId:string,entryId:string){
  const {data,error}=await client.from("acquirer_bank_links").select("id").eq("company_id",companyId).eq("bank_entry_id",entryId).is("revoked_at",null).maybeSingle();
  if(error)throw new Error(error.message);
  if(data)throw new Error("Crédito confirmado em adquirentes. Revogue o vínculo de evidência antes de alterar.");
}

// Resolve account on the server within the authenticated company. The unique
// identity index handles simultaneous uploads without overwriting initial balance.
async function resolveStatementAccount(client: SupabaseClient<Database>, data:z.infer<typeof CreateImportSchema>){
  const identity=data.accountIdentity?normalizeStatementIdentity(data.accountIdentity):null;
  if(data.accountIdentity&&!identity)throw new Error("Identificação bancária inválida. Confira agência e conta.");
  const key=identity?createHash("sha256").update(data.companyId+"|"+identity.key).digest("hex"):null;
  const metadata=identity&&key?{
    statement_identity_key:key,statement_bank:identity.bank,statement_branch:identity.branch,
    statement_last4:identity.account.slice(-4),statement_holder:identity.holder||null,
  }:null;
  // An identical file may not be imported into another account, even if a
  // manual account was used before the automatic identification feature.
  const {data:prior,error:priorError}=await client.from("bank_statement_imports").select("bank_account_id")
    .eq("company_id",data.companyId).eq("file_sha256",data.fileHash.toLowerCase()).limit(3);
  if(priorError)throw new Error(priorError.message);
  const priorIds=[...new Set((prior??[]).map(x=>x.bank_account_id))];
  if(priorIds.length>1)throw new Error("Arquivo encontrado em mais de uma conta; confira as importações anteriores.");
  if(data.bankAccountId&&priorIds[0]&&data.bankAccountId!==priorIds[0])throw new Error("Este arquivo já pertence a outra conta bancária.");
  const selectedId=data.bankAccountId??priorIds[0];
  if(selectedId){
    const {data:selected,error}=await client.from("bank_accounts").select("id,name,type,statement_identity_key")
      .eq("id",selectedId).eq("company_id",data.companyId).single();
    if(error||!selected||selected.type==="cash"||selected.type==="supplier_credit"||/\bvloz\b/i.test(selected.name))throw new Error("Conta bancária não encontrada ou incompatível com extrato bancário.");
    if(key&&selected.statement_identity_key&&selected.statement_identity_key!==key)throw new Error("O banco, a agência ou a conta do arquivo não corresponde à conta selecionada.");
    if(metadata&&!selected.statement_identity_key){
      const {data:bound,error:bindError}=await client.from("bank_accounts").update(metadata)
        .eq("company_id",data.companyId).eq("id",selected.id).is("statement_identity_key",null).select("id").maybeSingle();
      if(bindError?.code==="23505")throw new Error("Esta conta já está cadastrada. Use a importação automática.");
      if(bindError||!bound)throw new Error(bindError?.message??"Identificação alterada durante a importação; tente novamente.");
    }
    return {id:selected.id,created:false};
  }
  if(!metadata||!identity||!key)throw new Error("O extrato não informa banco, agência e conta. Selecione uma conta existente ou complete a identificação.");
  const find=()=>client.from("bank_accounts").select("id").eq("company_id",data.companyId).eq("statement_identity_key",key).maybeSingle();
  const {data:existing,error:lookupError}=await find();
  if(lookupError)throw new Error(lookupError.message);
  if(existing)return {id:existing.id,created:false};
  const name=(identity.bank+" • Ag "+identity.branch+" • Cc …"+identity.account.slice(-4)).slice(0,120);
  const {data:created,error}=await client.from("bank_accounts").insert({
    company_id:data.companyId,type:"bank",name,initial_balance_cents:data.openingBalanceCents??0,
    statement_opening_known:data.openingBalanceCents!=null,...metadata,
  }).select("id").single();
  if(error?.code==="23505"){
    const {data:raced,error:raceError}=await find();
    if(raced&&!raceError)return {id:raced.id,created:false};
  }
  if(error||!created)throw new Error(error?.message??"Não foi possível cadastrar a conta.");
  return {id:created.id,created:true};
}

export const createBankStatementImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => CreateImportSchema.parse(input))
  .handler(async ({ context, data }) => {
    const client = context.supabase;
    const account = await resolveStatementAccount(client,data);
    const bankAccountId=account.id;

    let importId: string;
    const { data: existing, error: existingError } = await client
      .from("bank_statement_imports")
      .select("id,status,entries_count")
      .eq("bank_account_id", bankAccountId)
      .eq("file_sha256", data.fileHash.toLowerCase())
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);
    if (existing?.status === "imported") {
      return {
        bankAccountId, accountCreated: account.created,
        importId: existing.id,
        duplicateFile: true,
        entriesCount: existing.entries_count,
      };
    }

    if (existing) {
      importId = existing.id;
      const { error } = await client.from("bank_statement_imports").update({
        status: "processing",
        error: null,
        updated_at: new Date().toISOString(),
      }).eq("id", importId).eq("company_id", data.companyId);
      if (error) throw new Error(error.message);
    } else {
      const { data: created, error } = await client
        .from("bank_statement_imports")
        .insert({
          company_id: data.companyId,
          bank_account_id: bankAccountId,
          file_name: data.fileName,
          file_sha256: data.fileHash.toLowerCase(),
          file_format: data.fileFormat,
          period_start: data.periodStart ?? null,
          period_end: data.periodEnd ?? null,
          opening_balance_cents: data.openingBalanceCents ?? null,
          closing_balance_cents: data.closingBalanceCents ?? null,
          created_by: context.userId,
          status: "processing",
        })
        .select("id")
        .single();
      if (error?.code === "23505") {
        const { data: raced, error: raceError } = await client
          .from("bank_statement_imports")
          .select("id,status,entries_count")
          .eq("bank_account_id", bankAccountId)
          .eq("file_sha256", data.fileHash.toLowerCase())
          .single();
        if (raceError || !raced) throw new Error(raceError?.message ?? error.message);
        if (raced.status === "imported") {
          return { bankAccountId, accountCreated: account.created, importId: raced.id, duplicateFile: true, entriesCount: raced.entries_count };
        }
        importId = raced.id;
      } else if (error || !created) {
        throw new Error(error?.message ?? "Não foi possível criar a importação do extrato.");
      } else {
        importId = created.id;
      }
    }

    try {
      const occurrences = new Map<string, number>();
      const entries = data.rows.map((item) => {
        const base = [
          data.companyId,
          bankAccountId,
          item.postedAt,
          item.amountCents,
          normalize(item.description),
          item.externalId ?? "",
          item.reference ?? "",
        ].join("|");
        const occurrence = (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, occurrence);
        return {
          import_id: importId,
          company_id: data.companyId,
          bank_account_id: bankAccountId,
          posted_at: item.postedAt,
          description: item.description.trim(),
          amount_cents: item.amountCents,
          external_id: item.externalId ?? null,
          reference: item.reference ?? null,
          balance_cents: item.balanceCents ?? null,
          fingerprint: fingerprintFor(data.companyId, bankAccountId, item, occurrence),
          raw_data: (item.rawData ?? {}) as Json,
          fee_type: item.feeType ?? null,
          fee_provider: item.feeProvider ?? null,
        };
      });

      for (let offset = 0; offset < entries.length; offset += 250) {
        const { error } = await client.from("bank_statement_entries").upsert(
          entries.slice(offset, offset + 250),
          { onConflict: "bank_account_id,fingerprint", ignoreDuplicates: true },
        );
        if (error) throw new Error(error.message);
      }

      const creditTotal = data.rows.reduce((sum, item) => sum + Math.max(0, item.amountCents), 0);
      const debitTotal = data.rows.reduce((sum, item) => sum + Math.max(0, -item.amountCents), 0);
      const { count, error: countError } = await client
        .from("bank_statement_entries")
        .select("id", { count: "exact", head: true })
        .eq("import_id", importId);
      if (countError) throw new Error(countError.message);

      const { error: finishError } = await client.from("bank_statement_imports").update({
        status: "imported",
        error: null,
        entries_count: count ?? data.rows.length,
        duplicate_count: Math.max(0, data.rows.length - (count ?? data.rows.length)),
        credit_total_cents: creditTotal,
        debit_total_cents: debitTotal,
        updated_at: new Date().toISOString(),
      }).eq("id", importId).eq("company_id", data.companyId);
      if (finishError) throw new Error(finishError.message);

      return {
        bankAccountId, accountCreated: account.created,
        importId,
        duplicateFile: false,
        entriesCount: count ?? data.rows.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao gravar as movimentações.";
      await client.from("bank_statement_imports").update({
        status: "failed",
        error: message.slice(0, 2000),
        updated_at: new Date().toISOString(),
      }).eq("id", importId).eq("company_id", data.companyId);
      throw new Error(message);
    }
  });

export const listBankStatementImports = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      companyId: z.string().uuid(),
      bankAccountId: z.string().uuid(),
      limit: z.number().int().min(1).max(50).default(20),
      month: z.string().regex(STATEMENT_MONTH_PATTERN).optional(),
      includeImportId: z.string().uuid().optional(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    // Filter in the database so old months are not limited by the recent list.
    const base = () => context.supabase
      .from("bank_statement_imports")
      .select("id,file_name,file_format,period_start,period_end,entries_count,duplicate_count,credit_total_cents,debit_total_cents,closing_balance_cents,status,error,created_at")
      .eq("company_id", data.companyId)
      .eq("bank_account_id", data.bankAccountId);
    let query = base();
    if (data.month) {
      const { start, end } = statementMonthBounds(data.month);
      query = query.lte("period_start", end).gte("period_end", start);
    }
    const { data: rows, error } = await query
      .order("period_end", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(data.limit);
    if (error) throw new Error(error.message);
    const result = rows ?? [];
    // Opening a receipt for an old duplicate must still expose the exact saved
    // file, even if it is outside the newest 30. Scope by company AND account.
    if (!data.month && data.includeImportId && !result.some(r => r.id === data.includeImportId)) {
      const { data: included, error: includedError } = await base().eq("id", data.includeImportId).maybeSingle();
      if (includedError) throw new Error(includedError.message);
      if (included) result.unshift(included);
    }
    return result;
  });

interface StatementEntryRow {
  id: string;
  import_id: string;
  bank_account_id: string;
  posted_at: string;
  description: string;
  amount_cents: number;
  external_id: string | null;
  reference: string | null;
  balance_cents: number | null;
  fee_type: string | null;
  fee_provider: string | null;
  fee_amount_cents: number;
  fee_transaction_id: string | null;
  fee_base_amount_cents: number | null;
  expected_rate_bps: number | null;
  reconciliation_status: string;
  grouped_transaction_count: number;
  matched_transaction_id: string | null;
  match_confidence: number | null;
  match_method: string | null;
  matched_at: string | null;
}

interface MatchTransactionRow {
  id: string;
  date: string;
  description: string;
  amount_cents: number;
  kind: "revenue" | "expense";
  bank_account_id: string | null;
}

function shiftDate(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export const listBankStatementEntries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      companyId: z.string().uuid(),
      bankAccountId: z.string().uuid(),
      importId: z.string().uuid(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const client = context.supabase;
    const { data: importRow, error: importError } = await client
      .from("bank_statement_imports")
      .select("id,period_start,period_end")
      .eq("id", data.importId)
      .eq("company_id", data.companyId)
      .eq("bank_account_id", data.bankAccountId)
      .single();
    if (importError || !importRow) throw new Error("Extrato não encontrado ou sem permissão.");

    const entries = await fetchAllRows<StatementEntryRow>((from, to) =>
      client.from("bank_statement_entries")
        .select("id,import_id,bank_account_id,posted_at,description,amount_cents,external_id,reference,balance_cents,fee_type,fee_provider,fee_amount_cents,fee_transaction_id,fee_base_amount_cents,expected_rate_bps,reconciliation_status,grouped_transaction_count,matched_transaction_id,match_confidence,match_method,matched_at")
        .eq("company_id", data.companyId)
        .eq("bank_account_id", data.bankAccountId)
        .eq("import_id", data.importId)
        .order("posted_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to) as unknown as PromiseLike<{
          data: StatementEntryRow[] | null;
          error: { message: string } | null;
        }>,
    );

    if (!entries.length) return [];
    const firstDate = importRow.period_start ?? entries[0].posted_at;
    const lastDate = importRow.period_end ?? entries[entries.length - 1].posted_at;
    const transactions = await fetchAllRows<MatchTransactionRow>((from, to) =>
      client.from("transactions")
        .select("id,date,description,amount_cents,kind,bank_account_id")
        .eq("company_id", data.companyId)
        .eq("status", "paid")
        .is("deleted_at", null)
        .gte("date", shiftDate(firstDate, -3))
        .lte("date", shiftDate(lastDate, 3))
        .order("date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to) as unknown as PromiseLike<{
          data: MatchTransactionRow[] | null;
          error: { message: string } | null;
        }>,
    );

    const reservedRows = await fetchAllRows<{ matched_transaction_id: string | null }>((from, to) =>
      client.from("bank_statement_entries")
        .select("matched_transaction_id")
        .eq("company_id", data.companyId)
        .not("matched_transaction_id", "is", null)
        .range(from, to) as unknown as PromiseLike<{
          data: { matched_transaction_id: string | null }[] | null;
          error: { message: string } | null;
        }>,
    );
    const reserved = new Set(reservedRows.map((item) => item.matched_transaction_id).filter(Boolean) as string[]);
    const groupReservations = await fetchAllRows<{transaction_id:string}>((from,to)=>client.from("bank_statement_group_links")
      .select("transaction_id").eq("company_id",data.companyId).is("revoked_at",null).order("id",{ascending:true}).range(from,to));
    for(const link of groupReservations) reserved.add(link.transaction_id);

    const isOwnRemittance=ownRemittanceMatcher(await ownRemittanceReports(client,data.companyId,firstDate,lastDate));
    const acquirerLinks=await fetchAllRows<{bank_entry_id:string;provider:string}>((from,to)=>client.from("acquirer_bank_links")
      .select("bank_entry_id,provider").eq("company_id",data.companyId).is("revoked_at",null).gte("source_date",shiftDate(firstDate,-3)).lte("source_date",lastDate).order("id",{ascending:true}).range(from,to));
    const confirmedAcquirers=new Map(acquirerLinks.map(l=>[l.bank_entry_id,l.provider]));
    return entries.map((entry) => ({
      ...entry,
      acquirerConfirmed:confirmedAcquirers.get(entry.id)??null,
      assetTransfer:nonOperatingMovement(entry.description)||isOwnRemittance(entry),
      suggestions: entry.reconciliation_status === "unmatched" && !confirmedAcquirers.has(entry.id) && !entry.fee_type && !nonOperatingMovement(entry.description) && !isOwnRemittance(entry)
        ? findStatementMatchSuggestions(entry, transactions, reserved, 3)
        : [],
    }));
  });

const MatchInput = z.object({
  companyId: z.string().uuid(),
  entryId: z.string().uuid(),
  transactionId: z.string().uuid(),
});

export const matchBankStatementEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => MatchInput.parse(input))
  .handler(async ({ context, data }) => {
    await assertNoAcquirerLink(context.supabase,data.companyId,data.entryId);
    const client = context.supabase;
    const { data: entry, error: entryError } = await client
      .from("bank_statement_entries")
      .select("id,company_id,bank_account_id,posted_at,amount_cents,description,reconciliation_status")
      .eq("id", data.entryId)
      .eq("company_id", data.companyId)
      .single();
    if (entryError || !entry) throw new Error("Movimentação do extrato não encontrada.");
    if (entry.reconciliation_status === "matched") throw new Error("Esta movimentação já está conciliada.");
    if (nonOperatingMovement(entry.description) || await isOwnRepasse(client,data.companyId,entry)) throw new Error("Movimentação patrimonial: não vincule como receita/despesa.");

    const { data: transaction, error: txError } = await client
      .from("transactions")
      .select("id,company_id,bank_account_id,amount_cents,kind,date")
      .eq("id", data.transactionId)
      .eq("company_id", data.companyId)
      .eq("status", "paid")
      .is("deleted_at", null)
      .single();
    if (txError || !transaction) throw new Error("Lançamento financeiro não encontrado.");
    const expectedKind = entry.amount_cents > 0 ? "revenue" : "expense";
    if (transaction.kind !== expectedKind || transaction.amount_cents !== Math.abs(entry.amount_cents)) {
      throw new Error("O valor ou o tipo do lançamento não corresponde ao movimento bancário.");
    }
    if (transaction.bank_account_id && transaction.bank_account_id !== entry.bank_account_id) {
      throw new Error("Este lançamento já está vinculado a outra conta bancária.");
    }

    const { data: alreadyLinked, error: linkedError } = await client
      .from("bank_statement_entries")
      .select("id")
      .eq("company_id", data.companyId)
      .eq("matched_transaction_id", data.transactionId)
      .neq("id", data.entryId)
      .maybeSingle();
    if (linkedError) throw new Error(linkedError.message);
    if (alreadyLinked) throw new Error("Este lançamento já foi conciliado com outra movimentação.");

    const { error: updateEntryError } = await client.from("bank_statement_entries").update({
      reconciliation_status: "matched",
      matched_transaction_id: data.transactionId,
      match_confidence: 100,
      match_method: "manual",
      fee_transaction_id: null,
      fee_amount_cents: 0,
      matched_at: new Date().toISOString(),
      matched_by: context.userId,
    }).eq("id", data.entryId).eq("company_id", data.companyId);
    if (updateEntryError) throw new Error(updateEntryError.message);

    if (!transaction.bank_account_id) {
      const { error: updateTxError } = await client.from("transactions").update({
        bank_account_id: entry.bank_account_id,
      }).eq("id", data.transactionId).eq("company_id", data.companyId).is("bank_account_id", null);
      if (updateTxError) throw new Error(updateTxError.message);
    }
    return { matched: true };
  });

export const unmatchBankStatementEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ companyId: z.string().uuid(), entryId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const client = context.supabase;
    const { data: entry, error: readError } = await client
      .from("bank_statement_entries")
      .select("id,amount_cents,fee_transaction_id,grouped_transaction_count")
      .eq("id", data.entryId)
      .eq("company_id", data.companyId)
      .single();
    if (readError || !entry) throw new Error("Movimentação do extrato não encontrada.");

    if(entry.grouped_transaction_count>0){
      const {error}=await client.rpc("revoke_grouped_bank_payment",{p_company_id:data.companyId,p_entry_id:data.entryId});
      if(error)throw new Error(error.message);
      return {unmatched:true};
    }

    if (entry.fee_transaction_id) {
      const { error: feeDeleteError } = await client.from("transactions").update({
        deleted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", entry.fee_transaction_id).eq("company_id", data.companyId).is("deleted_at", null);
      if (feeDeleteError) throw new Error("Não foi possível estornar a taxa gerada: " + feeDeleteError.message);
    }

    const update: Database["public"]["Tables"]["bank_statement_entries"]["Update"] = {
      reconciliation_status: "unmatched",
      matched_transaction_id: null,
      fee_transaction_id: null,
      fee_amount_cents: 0,
      match_confidence: null,
      match_method: null,
      matched_at: null,
      matched_by: null,
    };
    if (entry.fee_transaction_id && entry.amount_cents > 0) {
      update.fee_type = null;
      update.fee_base_amount_cents = null;
      update.expected_rate_bps = null;
    }
    const { error } = await client.from("bank_statement_entries").update(update)
      .eq("id", data.entryId).eq("company_id", data.companyId);
    if (error) throw new Error(error.message);
    return { unmatched: true };
  });

function stableUuid(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

export const matchBankStatementEntryWithFee = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      companyId: z.string().uuid(),
      entryId: z.string().uuid(),
      transactionId: z.string().uuid(),
      feeCategoryId: z.string().uuid(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertNoAcquirerLink(context.supabase,data.companyId,data.entryId);
    const client = context.supabase;
    const { data: entry, error: entryError } = await client
      .from("bank_statement_entries")
      .select("id,company_id,bank_account_id,posted_at,description,amount_cents,fee_provider,reconciliation_status,fee_transaction_id")
      .eq("id", data.entryId)
      .eq("company_id", data.companyId)
      .single();
    if (entryError || !entry) throw new Error("Movimentação do extrato não encontrada.");
    if (entry.reconciliation_status === "matched") throw new Error("Esta movimentação já está conciliada.");
    if (entry.amount_cents <= 0) throw new Error("Taxa retida só pode ser calculada sobre crédito líquido.");
    if (nonOperatingMovement(entry.description) || await isOwnRepasse(client,data.companyId,entry) || /votoran|vloz|pagbank|pag seguro|pagseguro/.test(normalize(entry.description+" "+(entry.fee_provider??"")))) throw new Error("Use a auditoria de adquirentes: a diferença pode conter split ou repasse e não apenas taxa.");
    if (!entry.fee_provider && !/(cielo|pagbank|pag seguro|vero|rede|stone|getnet|safrapay|votoran)/.test(normalize(entry.description))) {
      throw new Error("Não identifiquei uma adquirente nesta movimentação. Use a conciliação normal ou revise o extrato.");
    }

    const { data: grossTransaction, error: txError } = await client
      .from("transactions")
      .select("id,company_id,bank_account_id,amount_cents,kind,date")
      .eq("id", data.transactionId)
      .eq("company_id", data.companyId)
      .eq("status", "paid")
      .is("deleted_at", null)
      .single();
    if (txError || !grossTransaction) throw new Error("Lançamento de receita não encontrado.");
    if (grossTransaction.kind !== "revenue" || grossTransaction.amount_cents <= entry.amount_cents) {
      throw new Error("A receita bruta deve ser maior que o crédito líquido do extrato.");
    }
    if (grossTransaction.bank_account_id && grossTransaction.bank_account_id !== entry.bank_account_id) {
      throw new Error("A receita já está vinculada a outra conta bancária.");
    }

    const feeAmountCents = grossTransaction.amount_cents - entry.amount_cents;
    const feeRateBps = Math.round((feeAmountCents / grossTransaction.amount_cents) * 10000);
    if (feeRateBps > 3000) throw new Error("A diferença excede 30% da receita bruta. Confira o lançamento antes de registrar como taxa.");
    const { data: feeCategory, error: categoryError } = await client
      .from("categories")
      .select("id,kind")
      .eq("id", data.feeCategoryId)
      .eq("company_id", data.companyId)
      .single();
    if (categoryError || !feeCategory || feeCategory.kind !== "expense") {
      throw new Error("Selecione uma categoria de despesa para registrar a taxa retida.");
    }

    const { data: alreadyLinked, error: linkedError } = await client
      .from("bank_statement_entries")
      .select("id")
      .eq("company_id", data.companyId)
      .eq("matched_transaction_id", data.transactionId)
      .neq("id", data.entryId)
      .maybeSingle();
    if (linkedError) throw new Error(linkedError.message);
    if (alreadyLinked) throw new Error("Esta receita já foi conciliada com outra movimentação.");

    if (!grossTransaction.bank_account_id) {
      const { error: accountError } = await client.from("transactions").update({
        bank_account_id: entry.bank_account_id,
      }).eq("id", grossTransaction.id).eq("company_id", data.companyId).is("bank_account_id", null);
      if (accountError) throw new Error(accountError.message);
    }

    const feeSeed = "bank-statement-fee:" + entry.id + ":" + grossTransaction.id + ":" + feeAmountCents;
    const feeTransactionId = stableUuid(feeSeed);
    const feeDescription = "Taxa MDR retida — " + (entry.fee_provider ?? "adquirente") + " — " + entry.description;
    const { data: existingFee, error: existingFeeError } = await client
      .from("transactions")
      .select("id,amount_cents,deleted_at")
      .eq("id", feeTransactionId)
      .eq("company_id", data.companyId)
      .maybeSingle();
    if (existingFeeError) throw new Error(existingFeeError.message);
    if (existingFee && existingFee.amount_cents !== feeAmountCents) {
      throw new Error("Já existe uma taxa gerada para esta movimentação com valor diferente. Desfaça a conciliação antes de tentar novamente.");
    }

    if (existingFee) {
      if (existingFee.deleted_at) {
        const { error } = await client.from("transactions").update({
          deleted_at: null,
          updated_at: new Date().toISOString(),
          category_id: data.feeCategoryId,
          bank_account_id: entry.bank_account_id,
          description: feeDescription.slice(0, 280),
          notes: "Taxa retida na liquidação de adquirente. Extrato: " + entry.id + " | Receita bruta: " + grossTransaction.id,
        }).eq("id", feeTransactionId).eq("company_id", data.companyId);
        if (error) throw new Error(error.message);
      }
    } else {
      const { error } = await client.from("transactions").insert({
        id: feeTransactionId,
        company_id: data.companyId,
        date: entry.posted_at,
        competencia: entry.posted_at,
        description: feeDescription.slice(0, 280),
        amount_cents: feeAmountCents,
        kind: "expense",
        category_id: data.feeCategoryId,
        bank_account_id: entry.bank_account_id,
        status: "paid",
        paid_at: entry.posted_at,
        notes: "Taxa retida na liquidação de adquirente. Extrato: " + entry.id + " | Receita bruta: " + grossTransaction.id,
        created_by: context.userId,
        fingerprint: feeSeed,
      });
      if (error && error.code !== "23505") throw new Error(error.message);
      if (error?.code === "23505") {
        const { data: duplicate, error: duplicateError } = await client.from("transactions")
          .select("id,amount_cents")
          .eq("id", feeTransactionId)
          .eq("company_id", data.companyId)
          .single();
        if (duplicateError || !duplicate || duplicate.amount_cents !== feeAmountCents) {
          throw new Error(duplicateError?.message ?? "Não foi possível confirmar a taxa já criada.");
        }
      }
    }

    const { error: updateError } = await client.from("bank_statement_entries").update({
      reconciliation_status: "matched",
      matched_transaction_id: grossTransaction.id,
      fee_transaction_id: feeTransactionId,
      fee_amount_cents: feeAmountCents,
      fee_type: "card_mdr",
      fee_base_amount_cents: grossTransaction.amount_cents,
      match_confidence: 100,
      match_method: "manual",
      matched_at: new Date().toISOString(),
      matched_by: context.userId,
    }).eq("id", entry.id).eq("company_id", data.companyId);
    if (updateError) {
      await client.from("transactions").update({
        deleted_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("id", feeTransactionId).eq("company_id", data.companyId).is("deleted_at", null);
      throw new Error(updateError.message);
    }
    return { matched: true, feeAmountCents, feeRateBps };
  });

export const createTransactionFromBankEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      companyId: z.string().uuid(),
      entryId: z.string().uuid(),
      categoryId: z.string().uuid(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertNoAcquirerLink(context.supabase,data.companyId,data.entryId);
    const client = context.supabase;
    const { data: entry, error: entryError } = await client
      .from("bank_statement_entries")
      .select("id,company_id,bank_account_id,posted_at,description,amount_cents,fee_type,reconciliation_status,matched_transaction_id,grouped_transaction_count")
      .eq("id", data.entryId)
      .eq("company_id", data.companyId)
      .single();
    if (entryError || !entry) throw new Error("Movimentação do extrato não encontrada.");
    if (nonOperatingMovement(entry.description) || await isOwnRepasse(client,data.companyId,entry)) throw new Error("Movimentação patrimonial: não crie receita/despesa. Confira e trate como transferência/ativo.");
    if (entry.amount_cents>0 && /cielo|pagbank|pag seguro|pagseguro|vero|banricompras|banricard|votoran/.test(normalize(entry.description))) throw new Error("Liquidação de adquirente: vincule à receita existente para evitar duplicidade.");
    if(entry.grouped_transaction_count>0)throw new Error("Movimentação já conciliada em grupo.");
    if (entry.matched_transaction_id) return { transactionId: entry.matched_transaction_id, alreadyCreated: true };

    const kind = entry.amount_cents > 0 ? "revenue" : "expense";
    if (data.categoryId) {
      const { data: category, error } = await client.from("categories")
        .select("id,kind")
        .eq("id", data.categoryId)
        .eq("company_id", data.companyId)
        .single();
      if (error || !category || category.kind !== kind) {
        throw new Error("A categoria selecionada não pertence à empresa ou é de outro tipo.");
      }
    }

    const transactionId = stableUuid("bank-statement-entry:" + entry.id);
    const { data: inserted, error: insertError } = await client.from("transactions").insert({
      id: transactionId,
      company_id: data.companyId,
      date: entry.posted_at,
      competencia: entry.posted_at,
      description: entry.description.slice(0, 280),
      amount_cents: Math.abs(entry.amount_cents),
      kind,
      category_id: data.categoryId ?? null,
      bank_account_id: entry.bank_account_id,
      status: "paid",
      paid_at: entry.posted_at,
      notes: "Criado a partir da conciliação bancária. Extrato: " + entry.id,
      created_by: context.userId,
      fingerprint: "bank-statement:" + entry.id,
    }).select("id").single();

    let savedTransactionId = inserted?.id ?? transactionId;
    if (insertError && insertError.code !== "23505") throw new Error(insertError.message);
    if (insertError?.code === "23505") {
      const { data: existing, error } = await client.from("transactions")
        .select("id,company_id")
        .eq("id", transactionId)
        .eq("company_id", data.companyId)
        .single();
      if (error || !existing) throw new Error("Não foi possível confirmar o lançamento já criado.");
      savedTransactionId = existing.id;
    }

    const { error: matchError } = await client.from("bank_statement_entries").update({
      reconciliation_status: "matched",
      matched_transaction_id: savedTransactionId,
      match_confidence: 100,
      match_method: "created",
      matched_at: new Date().toISOString(),
      matched_by: context.userId,
    }).eq("id", entry.id).eq("company_id", data.companyId);
    if (matchError) throw new Error(matchError.message);
    return { transactionId: savedTransactionId, alreadyCreated: false };
  });

export const updateBankStatementFeeBase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({
      companyId: z.string().uuid(),
      entryId: z.string().uuid(),
      baseAmountCents: z.number().int().positive().nullable(),
      expectedRateBps: z.number().int().min(0).max(10000).nullable(),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertNoAcquirerLink(context.supabase,data.companyId,data.entryId);
    const { data: entry, error: readError } = await context.supabase
      .from("bank_statement_entries")
      .select("id,fee_type")
      .eq("id", data.entryId)
      .eq("company_id", data.companyId)
      .single();
    if (readError || !entry || !entry.fee_type) throw new Error("Lançamento de taxa não encontrado.");
    const { error } = await context.supabase.from("bank_statement_entries").update({
      fee_base_amount_cents: data.baseAmountCents,
      expected_rate_bps: data.expectedRateBps,
    }).eq("id", data.entryId).eq("company_id", data.companyId);
    if (error) throw new Error(error.message);
    return { saved: true };
  });

export const ignoreBankStatementEntry = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ companyId: z.string().uuid(), entryId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    await assertNoAcquirerLink(context.supabase,data.companyId,data.entryId);
    const { error } = await context.supabase.from("bank_statement_entries").update({
      reconciliation_status: "ignored",
      matched_transaction_id: null,
      match_confidence: null,
      match_method: null,
      matched_at: null,
      matched_by: null,
    }).eq("id", data.entryId).eq("company_id", data.companyId)
      .neq("reconciliation_status", "matched");
    if (error) throw new Error(error.message);
    return { ignored: true };
  });

