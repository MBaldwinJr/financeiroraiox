"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { createHash } = require("node:crypto");
const dir = path.join(__dirname, "..", "src", "features", "import");
const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
const js = ts.transpileModule(read("import-job-worker.domain.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleShim = { exports: {} };
new Function("require", "module", "exports", js)(require, moduleShim, moduleShim.exports);
const { fingerprintImportRows } = moduleShim.exports;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const row = {date:"2026-11-30",description:"  DEVOLUÇÃO    FÁBRICA ",
 amountCents:1000000,kind:"revenue",erpCode:"01.003",docNumber:null};

test("ocorrências repetidas têm hashes distintos e versão legada reconhecível", () => {
  const out = fingerprintImportRows("empresa-1", [row,row]);
  const legacy = ["empresa-1","2026-11-30","revenue",1000000,"devolucao fabrica","","01.003"].join("|");
  assert.equal(out[0].legacyFingerprint,sha(legacy));
  assert.equal(out[0].fingerprint,sha(legacy+"|occurrence:1"));
  assert.equal(out[1].fingerprint,sha(legacy+"|occurrence:2"));
  assert.notEqual(out[0].fingerprint,out[1].fingerprint);
  assert.equal(out[1].occurrence,2);
});

test("hashes não dependem da posição de páginas e diferenciam documentos", () => {
  const diff = {...row,docNumber:"A-17"};
  const out = fingerprintImportRows("empresa-1",[row,diff,row]);
  assert.equal(out[0].occurrence,1);
  assert.equal(out[1].occurrence,1);
  assert.equal(out[2].occurrence,2);
  assert.notEqual(out[0].fingerprint,out[1].fingerprint);
});

test("novo worker depende de autenticação, empresa, autoria e limites", () => {
  const worker = read("import-jobs.functions.ts");
  assert.match(worker,/export const processImportJobChunk/);
  assert.match(worker,/middleware\(\[requireSupabaseAuth\]\)/);
  assert.match(worker,/\.eq\("created_by", context\.userId\)/);
  assert.match(worker,/\.eq\("company_id", data\.companyId\)/);
  assert.match(worker,/\.is\("deleted_at", null\)/);
  assert.match(worker,/IMPORT_BATCH_SIZE = 100/);
  assert.doesNotMatch(worker,/process\.env\.PUBLIC_APP_URL/);
  assert.doesNotMatch(worker,/process\.env\.SUPABASE_SERVICE_ROLE_KEY/);
});

test("endpoint legado não executa importação sem sessão", () => {
  const hook = fs.readFileSync(path.join(dir,"..","..","routes","api","public","hooks","process-import-jobs.ts"),"utf8");
  assert.match(hook,/status: 410/);
  assert.doesNotMatch(hook,/runOnce\(|getAdmin\(|service_role|supabaseAdmin/);
});

test("tela oferece retomar o job existente sem duplicar a fila", () => {
  const page = read("erp-pdf-import-page.tsx");
  assert.match(page,/Retomar importação/);
  assert.match(page,/pendingJobs\.length > 0/);
  assert.match(page,/processImportJobChunk/);
  assert.match(page,/chunkInFlight/);
});
