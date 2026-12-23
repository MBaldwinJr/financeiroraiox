/** Compare an explicitly mapped report of supplier settlements with the current
 * authorized bank-batch candidates. This module is deliberately read-only:
 * no imported report, name or reference becomes proof or an accounting entry. */
/** AGNE exports can use UTF-8 or Windows-1252. Decode before spreadsheet parsing. */
export function decodeSettlementCsv(bytes:ArrayBuffer):string{
  let text:string;
  try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{text=new TextDecoder("windows-1252").decode(bytes);}
  return text.replace(/^\uFEFF/,"");
}
export type SettlementField="date"|"amount"|"party"|"document"|"taxId"|"bankReference";
export type FieldMap=Record<SettlementField,number|null>;
export const FIELD_LABELS:Record<SettlementField,string>={date:"Data da baixa",amount:"Valor pago",party:"Fornecedor",document:"Documento ERP / NF",taxId:"CPF/CNPJ",bankReference:"Referência bancária"};
const aliases:Record<SettlementField,string[]>={
  date:["DATA BAIXA","DATA DA BAIXA","DATA PAGAMENTO","DATA DO PAGAMENTO","DATA LIQUIDACAO","DT BAIXA","DT PAGTO"],
  amount:["VALOR PAGO","VALOR BAIXA","VALOR DA BAIXA","VALOR LIQUIDADO","VALOR PAGAMENTO","VALOR DO PAGAMENTO","VALOR BAIXADO"],
  party:["FORNECEDOR","NOME FORNECEDOR","NOME DO FORNECEDOR","RAZAO SOCIAL","FAVORECIDO"],
  document:["DOCUMENTO ERP","NUMERO DOCUMENTO","NUMERO DO DOCUMENTO","DOCUMENTO","NUMERO NF","NOTA FISCAL","NF","TITULO"],
  taxId:["CNPJ","CPF","CPF CNPJ","CNPJ CPF","DOCUMENTO FISCAL"],
  bankReference:["REFERENCIA BANCARIA","DOCUMENTO BANCARIO","NUMERO DOCUMENTO BANCARIO","IDENTIFICADOR BANCARIO","REFERENCIA BANCO"]
};
export const normalizedName=(v:unknown)=>String(v??"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[^A-Z0-9]+/g," ").trim();
const reference=(v:unknown)=>String(v??"").trim().toUpperCase().replace(/\s+/g," ");
const usefulReference=(v:unknown)=>{const s=reference(v);return /[A-Z0-9]/.test(s)&&s.replace(/[^A-Z0-9]/g,"").length>=4&&!/^0+$/.test(s);};
const digits=(v:unknown)=>String(v??"").replace(/\D/g,"");
export function suggestFieldMap(headers:readonly unknown[]):FieldMap{
  const result:FieldMap={date:null,amount:null,party:null,document:null,taxId:null,bankReference:null};
  for(const k of Object.keys(result) as SettlementField[]){
    const matches=headers.flatMap((h,i)=>aliases[k].includes(normalizedName(h))?[i]:[]);
    if(matches.length===1)result[k]=matches[0];
  }
  return result;
}
export function validFieldMap(map:FieldMap,columns:number){
  const selected=Object.values(map).filter((x):x is number=>x!==null);
  return map.date!==null&&map.amount!==null&&(map.party!==null||map.document!==null||map.taxId!==null||map.bankReference!==null)
    && selected.every(i=>Number.isInteger(i)&&i>=0&&i<columns)&&new Set(selected).size===selected.length;
}
export function parseSettlementDate(v:unknown):string|null{
  const raw=String(v??"").trim();
  let y:number,m:number,d:number;
  const iso=raw.match(/^(\d{4})-(\d{2})-(\d{2})$/),br=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(iso){y=Number(iso[1]);m=Number(iso[2]);d=Number(iso[3]);}
  else if(br){d=Number(br[1]);m=Number(br[2]);y=Number(br[3]);}
  else if(typeof v==="number"&&Number.isInteger(v)&&v>=36526&&v<=73415){
    return new Date(Date.UTC(1899,11,30)+v*86400000).toISOString().slice(0,10);
  }
  else return null;
  if(y<1900||y>2199||m<1||m>12||d<1||d>31)return null;
  const x=new Date(Date.UTC(y,m-1,d));
  return x.getUTCFullYear()===y&&x.getUTCMonth()===m-1&&x.getUTCDate()===d?x.toISOString().slice(0,10):null;
}
export function parseSettlementAmount(v:unknown):number|null{
  if(typeof v==="number"){
    const x=Math.abs(v)*100,cents=Math.round(x);
    return Number.isSafeInteger(cents)&&cents>0&&Math.abs(x-cents)<1e-6?cents:null;
  }
  const s=String(v??"").replace(/^\s*R\$\s*/i,"").trim().replace(/^-/,"");
  // Ambiguous thousands-only values and fractions of a cent are rejected.
  const br=/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{2}$/;
  const decimal=/^\d+(?:\.\d{1,2})?$/;
  const raw=br.test(s)?s.replace(/\./g,"").replace(",","."):decimal.test(s)?s:null;
  if(raw===null)return null;
  const cents=Math.round(Number(raw)*100);
  return Number.isSafeInteger(cents)&&cents>0?cents:null;
}
export type SettlementRow={line:number;date:string;amount:number;party:string;document:string;taxId:string;bankReference:string};
export type InvalidSettlementRow={line:number;reason:string};
export function parseSettlementGrid(rows:readonly (readonly unknown[])[],map:FieldMap,month:string,firstLine=2){
  const valid:SettlementRow[]=[],invalid:InvalidSettlementRow[]=[];
  rows.forEach((r,i)=>{
    if(r.every(v=>String(v??"").trim()===""))return;
    const line=i+firstLine;
    const cell=(k:SettlementField)=>map[k]===null?null:r[map[k]!];
    const date=parseSettlementDate(cell("date")),amount=parseSettlementAmount(cell("amount"));
    if(!date||!date.startsWith(month+"-")||amount===null){invalid.push({line,reason:!date?"Data inválida":!date.startsWith(month+"-")?"Fora do mês selecionado":"Valor inválido"});return;}
    // Preserve document identifiers and leading zeroes as shown in the file.
    const text=(k:SettlementField)=>String(cell(k)??"").trim();
    const party=text("party"),document=text("document"),rawTax=text("taxId"),taxId=digits(rawTax),bankReference=text("bankReference");
    if([party,document,rawTax,bankReference].some(v=>v.length>280)){invalid.push({line,reason:"Identificação excede 280 caracteres"});return;}
    if(rawTax&&(![11,14].includes(taxId.length)||!/^[\d./\-\s]+$/.test(rawTax))){invalid.push({line,reason:"CPF/CNPJ inválido ou incompleto"});return;}
    if(!party&&!document&&!taxId&&!bankReference){invalid.push({line,reason:"Sem identificação de fornecedor ou referência"});return;}
    valid.push({line,date,amount,party,document,taxId,bankReference});
  });
  return {valid,invalid};
}

export type CandidateForEvidence={
  entryId:string;accountId:string;accountName:string;date:string;amountCents:number;transactionId:string;
  partyName:string|null;partyDocument:string|null;erpParty:string|null;erpDocument:string|null;erpConflict:boolean;bankReference:string|null;
};
export type EvidenceState="coincidencias"|"parcial"|"data-valor"|"divergencia"|"ambiguo"|"sem-candidato";
export type SettlementComparison={source:SettlementRow;entryId:string|null;status:EvidenceState;matches:string[];conflicts:string[]};

/** One candidate and one reported row only. Contradictions are never treated
 * as corroborated; tax ID isn't a title ID; bank reference isn't an ERP doc. */
export function compareSettlementEvidence(sources:readonly SettlementRow[],candidates:readonly CandidateForEvidence[],accountId:string|null){
  const byKey=new Map<string,CandidateForEvidence[]>();
  const active=candidates.filter(c=>c.amountCents<0&&(!accountId||c.accountId===accountId));
  for(const c of active){const key=c.date+"|"+(-c.amountCents);const old=byKey.get(key)??[];old.push(c);byKey.set(key,old);}
  const rows: SettlementComparison[]=sources.map(source=>{
    const hits=byKey.get(source.date+"|"+source.amount)??[];
    if(!hits.length)return {source,entryId:null,status:"sem-candidato",matches:[],conflicts:[]};
    if(hits.length!==1)return {source,entryId:null,status:"ambiguo",matches:[],conflicts:[]};
    const c=hits[0],matches:string[]=[],conflicts:string[]=[];
    if(c.erpConflict)conflicts.push("Histórico ERP conflitante");
    if(source.party){
      const names=[c.partyName,c.erpParty].filter((x):x is string=>!!x).map(normalizedName).filter(Boolean);
      if(names.length){if(names.every(n=>n===normalizedName(source.party)))matches.push("Fornecedor");else conflicts.push("Fornecedor");}
    }
    if(source.document&&c.erpDocument){if(reference(source.document)!==reference(c.erpDocument))conflicts.push("Documento ERP");else if(usefulReference(source.document))matches.push("Documento ERP");}
    if(source.taxId&&c.partyDocument){
      const d=digits(c.partyDocument);if([11,14].includes(d.length)){if(d===source.taxId)matches.push("CPF/CNPJ");else conflicts.push("CPF/CNPJ");}
    }
    if(source.bankReference&&c.bankReference){
      if(reference(source.bankReference)!==reference(c.bankReference))conflicts.push("Referência bancária");else if(usefulReference(source.bankReference))matches.push("Referência bancária");
    }
    const title=matches.some(m=>m!=="Referência bancária");
    const bank=matches.includes("Referência bancária");
    const status:EvidenceState=conflicts.length?"divergencia":title&&bank&&!!accountId?"coincidencias":matches.length?"parcial":"data-valor";
    return {source,entryId:c.entryId,status,matches,conflicts};
  });
  // Duplicated or competing report rows cannot supply independent evidence.
  const claims=new Map<string,number>();
  for(const r of rows)if(r.entryId)claims.set(r.entryId,(claims.get(r.entryId)??0)+1);
  return rows.map(r=>r.entryId&&claims.get(r.entryId)!>1?{...r,entryId:null,status:"ambiguo" as const,matches:[],conflicts:["Mais de uma baixa disputa a mesma movimentação"]}:r);
}
