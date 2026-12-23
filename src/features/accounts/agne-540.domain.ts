import {normalizedName,parseSettlementDate,type SettlementRow,type SettlementComparison,type CandidateForEvidence,compareSettlementEvidence} from "./erp-settlement-evidence.domain.ts";

export type PdfCell={x:number;text:string};
export type PdfPage=readonly (readonly PdfCell[])[];
export type AgneTitle=SettlementRow&{sequence:string;supplierCode:string;installment:string;issuedAt:string;dueAt:string;gross:number;paymentType:string;page:number};
export type AgneCheque={line:number;page:number;number:string;supplier:string;bankCode:string;issuedAt:string;dueAt:string;nominal:number;net:number};
export type AgneReport={start:string;end:string;companyScope:string;titles:AgneTitle[];cheques:AgneCheque[];gross:number;net:number;reductions:number;additions:number;adjusted:number};
const money=(s:string):number|null=>{
  if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/.test(s))return null;
  const n=Number(s.replace(/\D/g,""));return Number.isSafeInteger(n)?n:null;
};
const text=(r:readonly PdfCell[],a:number,b:number)=>r.filter(c=>c.x>=a&&c.x<b).map(c=>c.text.trim()).filter(Boolean).join(" ").trim();
const full=(r:readonly PdfCell[])=>r.map(c=>c.text.trim()).filter(Boolean).join(" ");
const fail=(reason:string):never=>{throw new Error("Relatório AGNE 540: "+reason);};
const header=["Doc","Sequência","Fornecedor/Banco","Número","D","Emissão","Dt.Vencto","Dt.Pagto","Valor Bruto","Valor Líquido","Tp","TpPg"];
const anchors=[19.9,34,79.4,232.5,275,292,340.2,396.9,441.7,497.1,547.1,561.3];
const headerNames=header.map(normalizedName).join("|");
function dateAt(r:readonly PdfCell[],a:number,b:number){return parseSettlementDate(text(r,a,b));}
function safeSum(v:readonly number[]){const x=v.reduce((a,b)=>a+b,0);if(!Number.isSafeInteger(x))return fail("valor total acima do limite.");return x;}

/** Exact report 540 layout. Use the actual column coordinates, not the order of
 * free text tokens: cheques and merged supplier/document text differ from DPL.
 * Totals and the full selected-month period must agree before any review. */
export function parseAgne540(pages:readonly PdfPage[],month:string):AgneReport{
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||!pages.length||pages.length>200)fail("mês ou quantidade de páginas inválida.");
  const [year,mon]=month.split("-").map(Number);
  const start=month+"-01",end=month+"-"+String(new Date(Date.UTC(year,mon,0)).getUTCDate()).padStart(2,"0");
  const titles:AgneTitle[]=[],cheques:AgneCheque[]=[],seq=new Set<string>();
  let companyScope="",declaredGross:number|null=null,declaredNet:number|null=null,line=0,hasTotal=false;
  for(const [pi,page] of pages.entries()){
    let pageHeader=false,pagePeriod=false,pageTitle=false,pageFooter=false;
    for(const raw of page){
      const r=[...raw].filter(c=>c.text.trim()).sort((a,b)=>a.x-b.x);
      if(!r.length)continue;
      const label=full(r);
      if(/Relatório de Duplicatas Pagas/i.test(label))pageTitle=true;
      const period=label.match(/Período:\s*(\d{2}\/\d{2}\/\d{4})\s*(?:à|a)\s*(\d{2}\/\d{2}\/\d{4})/i);
      if(period){if(parseSettlementDate(period[1])!==start||parseSettlementDate(period[2])!==end)fail("período do PDF diferente do mês completo selecionado.");pagePeriod=true;}
      if(r.map(c=>normalizedName(c.text)).join("|")===headerNames){
        if(r.some((c,i)=>Math.abs(c.x-anchors[i])>3))fail("posição das colunas mudou. Não foi possível validar este layout.");
        pageHeader=true;continue;
      }
      const scope=label.match(/^Empresa:\s*(.+)$/i);
      if(scope){if(companyScope&&companyScope!==scope[1].trim())fail("mais de um escopo de empresa no PDF.");companyScope=scope[1].trim();}
      if(/Relatório:\s*\[540\]/i.test(label))pageFooter=true;
      if(/^Total Geral\b/i.test(label)){
        if(hasTotal)fail("há mais de um total geral.");
        declaredGross=money(text(r,438,496));declaredNet=money(text(r,496,547));
        if(declaredGross===null||declaredNet===null)fail("total geral ilegível.");
        hasTotal=true;continue;
      }
      const kind=text(r,14,30);
      if(kind!=="DPL"&&kind!=="CHQ")continue;
      if(!pageHeader||!pageTitle||!pagePeriod||hasTotal)fail("movimento fora da estrutura do relatório.");
      if(++line>10000)fail("limite de 10.000 movimentos.");
      const issuedAt=dateAt(r,289,337),dueAt=dateAt(r,337,392);
      if(!issuedAt||!dueAt)fail("data de emissão/vencimento inválida na linha "+line+".");
      if(kind==="CHQ"){
        const who=text(r,75,200).match(/^\((\d+)\)\s*(\d+)\s*-\s*(.+)$/);
        const number=text(r,200,269);
        const nominal=money(text(r,392,438)),placeholder=money(text(r,465,496)),net=money(text(r,496,547));
        // In 540 cheques have no real payment date. The nominal value occupies
        // the payment-date area. Keep them outside automated debit suggestions.
        if(!who||!number||nominal===null||nominal<=0||placeholder!==0||net===null||net!==nominal)fail("cheque com estrutura ou valor inesperado na linha "+line+".");
        cheques.push({line,page:pi+1,number,supplier:who![2]+" - "+who![3],bankCode:who![1],issuedAt:issuedAt!,dueAt:dueAt!,nominal:nominal!,net:net!});
        continue;
      }
      const sequence=text(r,30,75),date=dateAt(r,392,438);
      if(!/^\d+$/.test(sequence)||seq.has(sequence))fail("sequência ausente ou repetida na linha "+line+".");
      if(!date||date<start||date>end)fail("data da baixa inválida ou fora do período na linha "+line+".");
      const gross=money(text(r,438,496)),net=money(text(r,496,547));
      if(gross===null||net===null||gross<=0)fail("valor bruto/líquido inválido na linha "+line+".");
      let partyText=text(r,75,200),document=text(r,200,269);
      const installment=text(r,269,289),paymentType=text(r,547,580);
      // PDF.js may merge a lengthy document with the truncated supplier cell.
      // Recover only the distinctive numeric reference + (parcel/total) suffix.
      if(!document){
        const merged=partyText.match(/^(.*?)(\d[\d./-]*\s+\(\d+\/\d+\)?)$/);
        if(!merged)fail("número de título não separável na linha "+line+".");
        partyText=merged![1].trim();document=merged![2];
      }
      const party=partyText.match(/^(\d+)\s*-\s*(.+)$/);
      if(!party||!document||document.length>160||party[2].length>280||installment.length>20||paymentType.length>20)fail("identificação inválida na linha "+line+".");
      seq.add(sequence);
      titles.push({line,page:pi+1,sequence,supplierCode:party![1],party:party![2],document,installment,issuedAt:issuedAt!,dueAt:dueAt!,date:date!,gross:gross!,amount:net!,paymentType,taxId:"",bankReference:""});
    }
    if(!pageHeader||!pagePeriod||!pageTitle||!pageFooter)fail("página "+(pi+1)+" não reconhecida como relatório 540.");
  }
  if(!companyScope||!hasTotal||!line)fail("empresa, movimentos ou total geral ausentes.");
  const gross=safeSum([...titles.map(t=>t.gross),...cheques.map(c=>c.nominal)]);
  const net=safeSum([...titles.map(t=>t.amount),...cheques.map(c=>c.net)]);
  if(gross!==declaredGross||net!==declaredNet)fail("soma das linhas não confere com o total geral. Nenhuma análise foi liberada.");
  const reductions=safeSum(titles.map(t=>Math.max(0,t.gross-t.amount)));
  const additions=safeSum(titles.map(t=>Math.max(0,t.amount-t.gross)));
  return {start,end,companyScope,titles,cheques,gross,net,reductions,additions,adjusted:titles.filter(t=>t.gross!==t.amount).length};
}

export type ReportDebit={entryId:string;accountId:string;accountName:string;importId:string;date:string;description:string;amountCents:number;bankReference:string|null;state:"ready"|"review"|"ambiguous"|"unmatched"|"matched"|"ignored"|"special"};
export type AgneBankStatus="revisar"|"sem-vinculo-erp"|"ambiguo"|"ja-conciliado"|"especial"|"sem-debito"|"sem-desembolso";
export const agneBankLabels:Record<AgneBankStatus,string>={revisar:"Candidato para revisão","sem-vinculo-erp":"Coincidência bancária sem vínculo ERP",ambiguo:"Ambíguo","ja-conciliado":"Movimento já conciliado (verificar título)",especial:"Movimento especial/ignorado","sem-debito":"Sem débito exato","sem-desembolso":"Líquido zero (sem débito esperado)"};
export type AgneBankReview={title:AgneTitle;bank:ReportDebit|null;status:AgneBankStatus;possibleDebits:number;possibleTitles:number;evidence:SettlementComparison|null};

/** Search all authorized imported debits, not just existing title candidates.
 * Never promote a bank coincidence to a confirmed match, and never allow a
 * single debit to be reused by several titles. A gross difference is displayed,
 * not posted to accounting. */
export function compareAgne540(report:AgneReport,debits:readonly ReportDebit[],candidates:readonly CandidateForEvidence[],accountId:string|null):AgneBankReview[]{
  const debitsByKey=new Map<string,ReportDebit[]>(),countTitles=new Map<string,number>();
  const key=(date:string,cents:number)=>date+"|"+cents;
  for(const d of debits)if(d.amountCents<0&&(!accountId||d.accountId===accountId)){const k=key(d.date,-d.amountCents);const old=debitsByKey.get(k)??[];old.push(d);debitsByKey.set(k,old);}
  for(const t of report.titles){const k=key(t.date,t.amount);countTitles.set(k,(countTitles.get(k)??0)+1);}
  const byEntry=new Map(candidates.map(c=>[c.entryId,c]));
  return report.titles.map(title=>{
    const k=key(title.date,title.amount),hits=debitsByKey.get(k)??[],possibleTitles=countTitles.get(k)??0;
    const base={title,bank:null,status:"sem-debito" as AgneBankStatus,possibleDebits:hits.length,possibleTitles,evidence:null};
    if(title.amount===0)return {...base,status:"sem-desembolso"};
    if(!hits.length)return base;
    if(hits.length!==1||possibleTitles!==1)return {...base,status:"ambiguo"};
    const bank=hits[0];
    if(bank.state==="matched")return {...base,bank,status:"ja-conciliado"};
    if(bank.state==="ignored"||bank.state==="special")return {...base,bank,status:"especial"};
    const c=byEntry.get(bank.entryId);
    if(!c)return {...base,bank,status:"sem-vinculo-erp"};
    const evidence=compareSettlementEvidence([title],[c],accountId)[0];
    return {...base,bank,status:"revisar",evidence};
  });
}
