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
