import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { fetchAllRows } from "@/lib/supabase-paginate";

function normalizeText(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const KINDS = ["revenue", "expense"] as const;

const RowSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().min(1).max(280),
  amountCents: z.number().int().min(0),
  kind: z.enum(KINDS),
  categoryName: z.string().nullable().optional(),
  partyName: z.string().nullable().optional(),
  erpCode: z.string().max(60).nullable().optional(),
  docNumber: z.string().max(60).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const EnqueueSchema = z.object({
  companyId: z.string().uuid(),
  source: z.string().min(1).max(40).default("erp_pdf"),
  rows: z.array(RowSchema).min(1).max(20000),
});

export const enqueueImportJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => EnqueueSchema.parse(input))
  .handler(async ({ context, data }) => {
    const { data: row, error } = await context.supabase
      .from("import_jobs")
      .insert({
        company_id: data.companyId,
        created_by: context.userId,
        source: data.source,
        total: data.rows.length,
        payload: { rows: data.rows },
        status: "pending",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    // O processamento será executado pelo cliente autenticado em lotes,
    // sem dependência do antigo domínio Lovable ou da chave service_role.
    return { jobId: row.id as string };
  });

export const getImportJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ jobId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { data: row, error } = await context.supabase
      .from("import_jobs")
      .select(
        "id, status, total, processed, inserted, duplicates, attempts, max_attempts, error, created_at, updated_at",
      )
      .eq("id", data.jobId)
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const listRecentImportJobs = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ companyId: z.string().uuid(), limit: z.number().int().min(1).max(20).default(5) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { data: rows, error } = await context.supabase
      .from("import_jobs")
      .select("id, status, total, processed, inserted, duplicates, error, created_at")
      .eq("company_id", data.companyId)
      .order("created_at", { ascending: false })
      .limit(data.limit);
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

interface PayloadRow {
  date: string;
  description: string;
  amountCents: number;
  kind: "revenue" | "expense";
  categoryName?: string | null;
  erpCode?: string | null;
  docNumber?: string | null;
}

interface ExistingTx {
  id: string;
  date: string;
  amount_cents: number;
  fingerprint: string | null;
  category_id: string | null;
  category: { id: string; name: string } | null;
}

interface DuplicateImportGroup {
  date: string;
  description: string;
  amountCents: number;
  erpCode: string | null;
  docNumber: string | null;
  occurrences: number;
  duplicateRows: number;
  duplicateAmountCents: number;
}

export const diagnoseImportJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ jobId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { data: job, error } = await context.supabase
      .from("import_jobs")
      .select("id, company_id, payload")
      .eq("id", data.jobId)
      .single();
    if (error) throw new Error(error.message);

    const payload = (job.payload ?? {}) as { rows?: PayloadRow[] };
    const rows = payload.rows ?? [];
    if (!rows.length) {
      return {
        byCategory: [],
        divergent: [],
        totalImportCents: 0,
        netImportCents: 0,
        duplicateImportRows: 0,
        duplicateImportCents: 0,
        duplicateImportGroups: [],
        matchedCount: 0,
      };
    }

    // Consultar tanto fingerprints legados quanto as ocorrências distintas
    // gravadas pela importação ERP atual. Evita diagnóstico "0 encontrados"
    // após a importação ter concluído corretamente.
    const { fingerprintImportRows } = await import("./import-job-worker.domain");
    const fps = fingerprintImportRows(job.company_id, rows).map((item) => ({
      r: item.row,
      fp: item.fingerprint,
      legacyFp: item.legacyFingerprint,
      occurrence: item.occurrence,
    }));
    const fpToIntended = new Map<string, PayloadRow>();
    fps.forEach(({ r, fp, legacyFp, occurrence }) => {
      fpToIntended.set(fp, r);
      if (occurrence === 1) fpToIntended.set(legacyFp, r);
    });

    const duplicateMap = new Map<string, DuplicateImportGroup>();
    for (const { r, legacyFp } of fps) {
      const duplicate = duplicateMap.get(legacyFp);
      if (!duplicate) {
        duplicateMap.set(legacyFp, {
          date: r.date,
          description: r.description,
          amountCents: r.amountCents,
          erpCode: r.erpCode ?? null,
          docNumber: r.docNumber ?? null,
          occurrences: 1,
          duplicateRows: 0,
          duplicateAmountCents: 0,
        });
        continue;
      }
      duplicate.occurrences += 1;
      duplicate.duplicateRows += 1;
      duplicate.duplicateAmountCents += r.amountCents;
    }

    const duplicateImportGroups = [...duplicateMap.values()]
      .filter((g) => g.duplicateRows > 0)
      .sort((a, b) => b.duplicateAmountCents - a.duplicateAmountCents);
    const duplicateImportRows = duplicateImportGroups.reduce((acc, g) => acc + g.duplicateRows, 0);
    const duplicateImportCents = duplicateImportGroups.reduce(
      (acc, g) => acc + g.duplicateAmountCents,
      0,
    );

    const allFps = [...new Set(fps.flatMap((x) => x.occurrence === 1
      ? [x.fp, x.legacyFp] : [x.fp]))];

    // Pagination with IN() — chunk fingerprints to avoid URL limits
    const CHUNK = 200;
    const existing: ExistingTx[] = [];
    for (let i = 0; i < allFps.length; i += CHUNK) {
      const slice = allFps.slice(i, i + CHUNK);
      const rows = await fetchAllRows<ExistingTx>((from, to) =>
        context.supabase
          .from("transactions")
          .select(
            "id, date, amount_cents, fingerprint, category_id, category:categories(id, name)",
          )
          .eq("company_id", job.company_id)
          .is("deleted_at", null)
          .in("fingerprint", slice)
          .range(from, to) as unknown as PromiseLike<{
            data: ExistingTx[] | null;
            error: { message: string } | null;
          }>,
      );
      existing.push(...rows);
    }

    const byCategoryMap = new Map<
      string,
      { categoryId: string | null; categoryName: string; count: number; totalCents: number }
    >();
    const divergent: {
      transactionId: string;
      date: string;
      amountCents: number;
      currentCategoryId: string | null;
      currentCategoryName: string;
      intendedCategoryName: string | null;
    }[] = [];

    for (const tx of existing) {
      const intended = fpToIntended.get(tx.fingerprint ?? "");
      const curName = tx.category?.name ?? "— Sem categoria —";
      const curKey = tx.category_id ?? "__none";
      const bucket = byCategoryMap.get(curKey) ?? {
        categoryId: tx.category_id,
        categoryName: curName,
        count: 0,
        totalCents: 0,
      };
      bucket.count += 1;
      bucket.totalCents += tx.amount_cents;
      byCategoryMap.set(curKey, bucket);

      if (intended?.categoryName && normalizeText(intended.categoryName) !== normalizeText(curName)) {
        divergent.push({
          transactionId: tx.id,
          date: tx.date,
          amountCents: tx.amount_cents,
          currentCategoryId: tx.category_id,
          currentCategoryName: curName,
          intendedCategoryName: intended.categoryName,
        });
      }
    }

    const totalImportCents = rows.reduce((a, r) => a + r.amountCents, 0);
    const netImportCents = totalImportCents - duplicateImportCents;

    return {
      byCategory: [...byCategoryMap.values()].sort((a, b) => b.totalCents - a.totalCents),
      divergent,
      totalImportCents,
      netImportCents,
      duplicateImportRows,
      duplicateImportCents,
      duplicateImportGroups: duplicateImportGroups.slice(0, 20),
      matchedCount: existing.length,
      importedCount: rows.length,
    };
  });

export const recategorizeTransactions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        companyId: z.string().uuid(),
        transactionIds: z.array(z.string().uuid()).min(1).max(2000),
        categoryId: z.string().uuid(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { data: updated, error } = await context.supabase
      .from("transactions")
      .update({ category_id: data.categoryId })
      .eq("company_id", data.companyId)
      .in("id", data.transactionIds)
      .select("id");
    if (error) throw new Error(error.message);
    return { updated: updated?.length ?? 0 };
  });

/**
 * Processa um lote do job com o JWT da sessão atual (RLS), sem service_role.
 * O navegador solicita o próximo lote até a conclusão. Os fingerprints
 * tornam a retomada idempotente mesmo após falha entre INSERT e progresso.
 */
const ProcessChunkInput = z.object({
  companyId: z.string().uuid(),
  jobId: z.string().uuid(),
});
const IMPORT_BATCH_SIZE = 100;
const STALE_LOCK_MS = 90_000;

export const processImportJobChunk = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => ProcessChunkInput.parse(input))
  .handler(async ({ context, data }) => {
    const client = context.supabase;
    const { fingerprintImportRows } = await import("./import-job-worker.domain");

    const { data: current, error: readError } = await client
      .from("import_jobs")
      .select("id,company_id,created_by,status,total,processed,inserted,duplicates,attempts,max_attempts,locked_at,payload")
      .eq("id", data.jobId)
      .eq("company_id", data.companyId)
      .eq("created_by", context.userId)
      .single();
    if (readError || !current) {
      throw new Error("Importação não encontrada ou sem permissão do responsável.");
    }
    if (current.status === "completed" || current.status === "failed") {
      return { status: current.status, processed: current.processed, total: current.total };
    }
    if (current.attempts >= current.max_attempts) {
      throw new Error("O limite de tentativas foi atingido. Verifique o erro do job.");
    }

    const lockTime = new Date().toISOString();
    let claim = client.from("import_jobs")
      .update({ status: "processing", locked_at: lockTime })
      .eq("id", data.jobId)
      .eq("company_id", data.companyId)
      .eq("created_by", context.userId);
    if (current.status === "pending") {
      claim = claim.eq("status", "pending");
    } else if (current.status === "processing") {
      const stale = new Date(Date.now() - STALE_LOCK_MS).toISOString();
      if (current.locked_at && new Date(current.locked_at).getTime() > Date.now() - STALE_LOCK_MS) {
        return { status: "processing", processed: current.processed, total: current.total };
      }
      claim = claim.eq("status", "processing")
        .lt("locked_at", stale);
    } else {
      throw new Error("Estado inválido do processamento.");
    }

    const { data: locked, error: claimError } = await claim.select("id").maybeSingle();
    if (claimError) throw new Error(claimError.message);
    if (!locked) {
      return { status: "processing", processed: current.processed, total: current.total };
    }

    let processed = current.processed;
    let inserted = current.inserted;
    let duplicates = current.duplicates;
    try {
      const payload = z.object({ rows: z.array(RowSchema).min(1).max(20000) })
        .parse(current.payload);
      if (payload.rows.length !== current.total || processed < 0 || processed > payload.rows.length) {
        throw new Error("O conteúdo da fila não corresponde à contagem registrada.");
      }
      const all = fingerprintImportRows(data.companyId, payload.rows);
      const batch = all.slice(processed, processed + IMPORT_BATCH_SIZE);

      const [{ data: categories, error: catError }, { data: parties, error: partyError }] =
        await Promise.all([
          client.from("categories").select("id,name,kind").eq("company_id", data.companyId),
          client.from("parties").select("id,name").eq("company_id", data.companyId),
        ]);
      if (catError || partyError) {
        throw new Error(catError?.message ?? partyError?.message ?? "Erro ao buscar cadastros.");
      }
      const catMap = new Map((categories ?? []).map((r) => [normalizeText(r.name), r]));
      const partyMap = new Map((parties ?? []).map((r) => [normalizeText(r.name), r.id]));

      const fps = [...new Set(batch.flatMap((item) =>
        item.occurrence === 1
          ? [item.fingerprint, item.legacyFingerprint]
          : [item.fingerprint]))];
      const existingSet = new Set<string>();
      for (let i = 0; i < fps.length; i += 80) {
        const { data: matches, error } = await client.from("transactions")
          .select("fingerprint")
          .eq("company_id", data.companyId)
          .is("deleted_at", null)
          .in("fingerprint", fps.slice(i, i + 80));
        if (error) throw new Error(error.message);
        for (const tx of matches ?? []) {
          if (tx.fingerprint) existingSet.add(tx.fingerprint);
        }
      }

      const toInsert = batch.filter((item) => {
        if (existingSet.has(item.fingerprint) ||
          (item.occurrence === 1 && existingSet.has(item.legacyFingerprint))) {
          duplicates += 1;
          return false;
        }
        return true;
      });
      const newRows = toInsert.map(({ row, fingerprint }) => {
        const cat = row.categoryName ? catMap.get(normalizeText(row.categoryName)) : undefined;
        // Não atribuir categoria do tipo contrário, mesmo com nome coincidente.
        const categoryId = cat && cat.kind === row.kind ? cat.id : null;
        return {
          company_id: data.companyId,
          date: row.date,
          competencia: row.date,
          description: row.description,
          amount_cents: row.amountCents,
          kind: row.kind,
          category_id: categoryId,
          party_id: row.partyName ? partyMap.get(normalizeText(row.partyName)) ?? null : null,
          status: "paid" as const,
          paid_at: row.date,
          notes: row.notes ?? null,
          fingerprint,
          created_by: context.userId,
        };
      });
      if (newRows.length) {
        const { error } = await client.from("transactions").insert(newRows);
        if (!error) {
          inserted += newRows.length;
        } else if (error.code === "23505") {
          // Em uma corrida, a constraint parcial pode rejeitar o lote inteiro.
          // Repetir um registro por vez para contar inseridos e duplicados
          // corretamente, preservando idempotência.
          for (const row of newRows) {
            const { error: singleError } = await client.from("transactions").insert(row);
            if (!singleError) inserted += 1;
            else if (singleError.code === "23505") duplicates += 1;
            else throw new Error(singleError.message);
          }
        } else {
          throw new Error(error.message);
        }
      }

      processed += batch.length;
      const finished = processed === payload.rows.length;
      const status = finished ? "completed" : "pending";
      const { error: progressError } = await client.from("import_jobs")
        .update({
          status, processed, inserted, duplicates,
          error: null, locked_at: null,
        })
        .eq("id", data.jobId)
        .eq("company_id", data.companyId)
        .eq("created_by", context.userId)
        .eq("status", "processing");
      if (progressError) throw new Error(progressError.message);
      return { status, processed, total: payload.rows.length, inserted, duplicates };
    } catch (error) {
      const attempts = current.attempts + 1;
      const status = attempts >= current.max_attempts ? "failed" : "pending";
      const message = error instanceof Error ? error.message : "Erro ao processar lote.";
      const { error: saveError } = await client.from("import_jobs").update({
        status, attempts, error: message,
        processed, inserted, duplicates, locked_at: null,
      }).eq("id", data.jobId)
        .eq("company_id", data.companyId)
        .eq("created_by", context.userId)
        .eq("status", "processing");
      if (saveError) throw new Error(saveError.message);
      return { status, processed, total: current.total, error: message };
    }
  });
