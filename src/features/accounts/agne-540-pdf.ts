import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {parseAgne540,type PdfCell,type PdfPage} from "./agne-540.domain";
pdfjs.GlobalWorkerOptions.workerSrc=workerUrl;

export async function readAgne540(file:File,month:string){
  const task=pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),stopAtErrors:true});
  try{
    const pdf=await task.promise;
    if(pdf.numPages>200)throw new Error("Relatório limitado a 200 páginas.");
    const pages:PdfPage[]=[];
    for(let n=1;n<=pdf.numPages;n++){
      const page=await pdf.getPage(n),content=await page.getTextContent();
      const byY=new Map<number,PdfCell[]>();
      for(const item of content.items){
        if(!("str" in item)||!item.str.trim())continue;
        const y=Math.round(item.transform[5]*2)/2,group=byY.get(y)??[];
        group.push({x:item.transform[4],text:item.str});byY.set(y,group);
      }
      pages.push([...byY.entries()].sort((a,b)=>b[0]-a[0]).map(([,r])=>r));
      page.cleanup();
    }
    return parseAgne540(pages,month);
  }finally{await task.destroy();}
}
