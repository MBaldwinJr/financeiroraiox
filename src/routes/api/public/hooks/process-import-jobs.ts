import { createFileRoute } from "@tanstack/react-router";

/**
 * Endpoint público legado DESATIVADO.
 *
 * Antes, qualquer pessoa conseguia acionar o processador administrativo
 * usando um jobId, sem autenticação. No Supabase externo a chave service_role
 * nem está configurada. Os jobs ERP agora são processados em lotes pela
 * função processImportJobChunk, com sessão autenticada e RLS da empresa.
 */
function retiredEndpoint() {
  return new Response(
    JSON.stringify({
      ok: false,
      error: "legacy_import_worker_disabled",
      message: "Use a tela autenticada Importar PDF do ERP para retomar a importação.",
    }),
    { status: 410, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
  );
}

export const Route = createFileRoute("/api/public/hooks/process-import-jobs")({
  server: {
    handlers: {
      POST: async () => retiredEndpoint(),
      GET: async () => retiredEndpoint(),
    },
  },
});
