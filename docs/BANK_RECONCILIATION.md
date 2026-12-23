# Conciliação bancária

## Fluxo

1. Em **Contas Bancárias**, selecione uma conta do tipo banco e clique em **Conciliar extrato**.
2. Envie OFX/QFX, CSV/TXT, XLS/XLSX ou PDF (até 15 MB).
3. Confira a prévia. O parser mantém créditos positivos e débitos negativos e mostra avisos para PDFs.
4. Importe. O SHA-256 do arquivo evita reimportação idêntica na mesma conta.
5. Selecione o extrato importado e revise as movimentações.
6. Para conciliar, escolha uma sugestão de lançamento. O vínculo valida empresa, conta, valor e natureza.
7. Se não houver lançamento, escolha uma categoria e crie o lançamento explicitamente a partir da movimentação.
8. Use a aba **Apuração de taxas** para revisar tarifas reconhecidas e informar a base bruta e a taxa contratada quando quiser comparar o percentual efetivo.

## Formatos

- **OFX/QFX:** lê FITID, data, valor, nome e memo.
- **CSV/TXT:** detecta delimitador e procura colunas de data, histórico/descrição e valor ou débito/crédito.
- **XLS/XLSX:** lê a primeira aba com cabeçalho reconhecível.
- **PDF:** extração heurística de texto. O usuário deve conferir as linhas; PDFs digitalizados como imagem não são interpretados.

## Integridade

- Valores monetários são persistidos em centavos.
- Cada arquivo é identificado por SHA-256 por conta.
- Cada linha recebe fingerprint por conta bancária, impedindo duplicidade em extratos sobrepostos.
- Campos originais do extrato (data, descrição, valor, saldo, identificador e payload bruto) não podem ser alterados pelo usuário; apenas campos de conciliação e apuração de taxas são editáveis.
- Um lançamento financeiro não pode ser vinculado a mais de uma linha de extrato.
- A conciliação não cria nem altera lançamentos automaticamente.
- Em recebimentos líquidos identificados como liquidação de adquirente, o usuário pode confirmar a vinculação à receita bruta; o sistema registra a diferença como despesa de MDR, preservando a reconciliação líquida. Ao desfazer o vínculo, essa despesa gerada é estornada logicamente.
- A criação de um lançamento a partir do extrato exige clique explícito e usa identificador determinístico para evitar duplicidade.
- As tabelas novas usam RLS por empresa; não há acesso anônimo.

## Taxas

A classificação inicial procura descrições de tarifas bancárias, PIX, TED/transferências, MDR/adquirentes, antecipação, IOF e juros. Em créditos líquidos identificados com adquirentes, o sistema também sugere conciliar a receita bruta com a diferença retida, registrando a diferença como despesa de MDR após confirmação. O relatório soma o que aparece no extrato. A taxa efetiva e a diferença contra a taxa esperada só são calculadas quando o usuário informa a base bruta e o percentual contratado; não são presumidos valores de contrato.

## Adquirentes e saldo de fornecedor

Em **Contas Bancárias → Adquirentes e Vloz**, envie os relatórios PDF em lote, confira o CNPJ/período e autorize o armazenamento privado. O sistema reconhece PagBank, PagBank Votoran, Cielo, Vero, Banricompras e os relatórios de vendas e saldo Vloz. Arquivos e linhas-fonte não são dados públicos; os relatórios normalizados ficam isolados por empresa. Extratos de banco em PDF têm adaptadores específicos de Banrisul, BB, Bradesco, Sicoob e Sicredi, com conferência de saldo inicial/final e avisos. PDFs digitalizados ou layouts desconhecidos precisam de conferência manual.

- PagBank: separa bruto, taxas, liberação, split e repasse. O split Vloz é 40% do líquido liberado, não do valor bruto; não é taxa, despesa nem crédito livre de banco.
- Cielo: evita dupla soma do consolidado e de estabelecimentos individuais sobrepostos. As taxas efetivas são estimativas ponderadas; o contrato deve ser informado para comparação, e ajustes/gravames não representam vendas.
- Vloz: crédito restrito para abater compras do fornecedor. Confronta código de venda, taxa, líquido, split e repasse; saldo inicial + plano + cashback − abatimentos únicos = saldo calculado. Mantém NF/pedido, complemento e transições repetidas como evidências.
- Créditos bancários: sugere correspondências exatas por data, valor e identificador do adquirente/CNPJ, sem reutilizar movimentos; coincidência de valores nunca confirma automaticamente a liquidação.
- Fornecedores: sugere título por referência explícita de NF/pedido e nome do fornecedor. Abatimentos parciais e múltiplas NFs exigem confirmação separada no ERP. Não altera títulos, DRE, CMV nem cria receita/despesa por conta do split.
- A aprovação de vínculos de transações bancárias permanece no conciliador bancário. As sugestões de adquirentes são analíticas; não gravam aprovação de liquidação nem contabilizam abatimentos.
- Tarifas de PagBank/Votoran não podem ser inferidas pelo simples diferencial bruto-líquido no módulo bancário.

Para adaptar a um novo layout, adicionar uma amostra sintética de teste e confirmar a soma contra o demonstrativo de origem antes de habilitar importação.

## Importação inteligente de contas bancárias

**Contas Bancárias → Importar extratos e conciliar** aceita arquivos em lote. O PDF reconhecido informa instituição, agência e número de conta no cabeçalho; OFX/QFX usa BANKACCTFROM. CSV/XLSX sem metadados de conta precisam de seleção explícita de uma conta existente ou da identificação completa. O sistema nunca infere a identidade só pelo nome do arquivo, banco ou descrição de um PIX.

Após revisar titulares e confirmar a empresa ativa, o servidor localiza ou cadastra automaticamente a conta por uma identidade normalizada e um hash isolado por empresa, com índice único para uploads simultâneos. O saldo inicial informado no primeiro extrato é preservado; extratos adicionais não o sobrescrevem. Um saldo ausente é sinalizado, não apresentado como saldo conhecido. Arquivos idênticos são únicos por empresa. Importações anteriores continuam disponíveis. A conta de Saldo Vloz é apresentada como crédito de fornecedor; os PDFs de adquirentes são encaminhados ao módulo correspondente, sem criar contas-correntes ou lançar receitas/despesas.

## Diagnóstico da continuidade de saldo Vloz

O relatório de saldo cruza cada saldo final com o saldo inicial da movimentação seguinte, mantendo a sequência do demonstrativo e desconsiderando transições já marcadas como repetidas. A aba de split discrimina quebras entre movimentos, diferenças aritméticas internas de linhas e diferença não localizada, com exportação de evidências em CSV. Divergências são sinalizadas para conferência com o fornecedor; jamais são compensadas por lançamentos automáticos. A aba de liquidações lista as contas e movimentações efetivamente carregadas para o período, e distingue falha de consulta de ausência de correspondência.

## Organização mensal e tela principal

O cartão de importação exibe somente arquivos pendentes em uma área de rolagem interna. Após o sucesso, libera as linhas e o conteúdo do PDF do estado da prévia, mantendo apenas um resumo leve do lote atual, fechado por padrão. O resumo pode ser expandido ou dispensado sem excluir evidências salvas; erros permanecem disponíveis para nova tentativa. Uma nova seleção sem pendências inicia outro lote. O histórico de cada conta permite consultar o mês/ano no servidor (extratos que abrangem o mês); a área de adquirentes e Vloz permite buscar pelo mês inicial do relatório. A abertura pelo recibo seleciona a importação ou o período correspondente, inclusive para duplicatas antigas.
