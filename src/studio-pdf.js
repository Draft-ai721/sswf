import {drawingPdfLines} from './house-drawing-pdf.js';

async function extractPdfPages(file){
  const lib=await import('./vendor/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const task=lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),cMapUrl:'/pdf-cmaps/',cMapPacked:true,
    standardFontDataUrl:'/pdf-fonts/',isEvalSupported:false,useSystemFonts:true});
  try{
    const pdf=await task.promise,pdfPages=[];
    let length=0,pdfTruncated=pdf.numPages>10;
    for(let page=1;page<=Math.min(10,pdf.numPages);page++){
      if(length===12000){pdfTruncated=true;break}
      const sheet=await pdf.getPage(page),content=await sheet.getTextContent();
      const full=content.items.filter(item=>typeof item.str==='string').map(item=>item.str).join(' ');
      const text=full.slice(0,12000-length);
      pdfPages.push({page,text});
      pdfTruncated||=text.length<full.length;
      length+=text.length;
      sheet.cleanup();
    }
    return {pdfPages,pdfPageCount:pdf.numPages,pdfTruncated};
  }finally{await task.destroy()}
}

export const extractReviewPdf=extractPdfPages;

export async function extractTaskText(file){
  if(!/\.pdf$/i.test(file.name))return '';
  const {pdfPages}=await extractPdfPages(file);
  if(pdfPages.map(row=>row.text).join('').trim().length<=10)return '';
  return pdfPages.map(row=>'第 '+row.page+' 页\n'+row.text).join('\n\n').slice(0,12000);
}

export async function readRequirementPage(url,number,{maxEdge=1300,maxScale=2,drawingVectors=false}={}) {
  const lib=await import('./vendor/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const task=lib.getDocument({url,isEvalSupported:false,cMapUrl:'/pdf-cmaps/',
    cMapPacked:true,standardFontDataUrl:'/pdf-fonts/',useSystemFonts:true});
  try{
    const pdf=await task.promise;
    if(number<1||number>pdf.numPages)throw Error('这份 PDF 有 '+pdf.numPages+' 页。');
    const page=await pdf.getPage(number), base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:Math.min(maxScale,maxEdge/Math.max(base.width,base.height))});
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    const [content,,operators]=await Promise.all([page.getTextContent(),
      page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'}).promise,
      drawingVectors?page.getOperatorList().catch(()=>null):null]);
    const text=content.items.filter(item=>typeof item.str==='string')
      .map(item=>item.str+(item.hasEOL?'\n':' ')).join('').slice(0,24000);
    if(!drawingVectors)return {canvas,text};
    let lines=[];
    if(operators){try{lines=drawingPdfLines(operators,viewport,lib.OPS);}catch{/* The rendered page can still be read as an image. */}}
    const labels=content.items.filter(item=>typeof item.str==='string'&&item.str.trim()&&item.transform)
      .map(item=>({text:item.str.trim().slice(0,70),at:viewport.convertToViewportPoint(item.transform[4],item.transform[5])}));
    return {canvas,text,lines,labels};
  }finally{await task.destroy()}
}

// A final review can send the cover to an image-capable model alongside extracted PDF text.
export async function reviewCover(file) {
  const lib=await import('./vendor/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const task=lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,cMapUrl:'/pdf-cmaps/',cMapPacked:true,standardFontDataUrl:'/pdf-fonts/'});
  try{
    const pdf=await task.promise,page=await pdf.getPage(1),base=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:Math.min(2,1500/Math.max(base.width,base.height))});
    const canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'}).promise;
    return await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',0.8));
  }finally{await task.destroy()}
}

export async function extractChosenReviewPages(url,pages,limit){
  const lib=await import('./vendor/pdf.mjs');
  lib.GlobalWorkerOptions.workerSrc='/vendor/pdf.worker.mjs';
  const task=lib.getDocument({url,cMapUrl:'/pdf-cmaps/',cMapPacked:true,standardFontDataUrl:'/pdf-fonts/',isEvalSupported:false});
  try{
    const pdf=await task.promise,result=[];
    for(const page of pages){
      if(page>pdf.numPages)throw Error('这份 PDF 有 '+pdf.numPages+' 页。');
      const sheet=await pdf.getPage(page);
      const content=await sheet.getTextContent();
      const text=content.items.filter(row=>typeof row.str==='string').map(row=>row.str).join(' ').slice(0,limit);
      result.push({page,text});limit-=text.length;sheet.cleanup();
    }
    return result;
  }finally{await task.destroy()}
}
