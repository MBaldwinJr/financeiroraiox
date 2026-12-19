# Atualização de segurança do TanStack Start — 19/12/2026

A publicação foi bloqueada pela Vercel porque a versão anterior de `@tanstack/react-start` estava afetada pela CVE-2026-102989.

O projeto foi fixado em `@tanstack/react-start@1.168.60`, primeira versão corretiva indicada pelo bloqueio da Vercel. Essa versão declara compatibilidade com Vite >= 7, mantendo o Vite 7 utilizado pelo projeto.

Os lockfiles Bun e npm devem ser regenerados a partir do manifesto atualizado. O deploy só deve ser liberado após a instalação congelada, os testes financeiros, o TypeScript e o build passarem.


## Compatibilidade de versões

O Router foi alinhado ao conjunto de dependências exigido pelo Start 1.168.60: `@tanstack/react-router@1.170.41` e `@tanstack/router-plugin@1.168.42`, com `router-core@1.171.34`. Isso evita misturar o core antigo com os módulos SSR do Start corrigido.
