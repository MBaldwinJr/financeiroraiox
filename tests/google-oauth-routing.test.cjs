"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const auth=readFileSync(join(__dirname,"../src/routes/auth.tsx"),"utf8");
test("Google inicia OAuth diretamente no Supabase da aplicação, não no proxy do Lovable",()=>{
  assert.match(auth,/supabase\.auth\.signInWithOAuth\(\{\s*provider:\s*"google"/);
  assert.match(auth,/redirectTo:\s*`\$\{window\.location\.origin\}\/auth`/);
  assert.doesNotMatch(auth,/import\s+\{\s*lovable\s*\}|lovable\.auth\.signInWithOAuth/);
  assert.match(auth,/if \(error \|\| !data\.url\)/);
});
test("retorno usa sessão validada e preserva convite pendente e login por senha",()=>{
  assert.match(auth,/supabase\.auth\.getUser\(\)/);
  assert.match(auth,/PENDING_INVITE_STORAGE_KEY/);
  assert.match(auth,/to: "\/convite\/\$token"/);
  assert.match(auth,/supabase\.auth\.signInWithPassword/);
  assert.match(auth,/query\.has\("error"\).*hash\.has\("error"\)/);
});
