import {esc} from './materials.js';
import {reviewEndpoint} from './classroom-links.js';
import {extractChosenReviewPages} from './studio-pdf.js';

export function aiSelectionFields(room,views){
 const pdfs=room.version.snapshot.files.filter(file=>file.type==='pdf');
 return `<form id="room-ai-selection-form" class="submission-fields">
   <p>不填写页码时使用提交件已提取的文字。可选最多 10 页。扫描页只在有可读文字或已支持图像的首页时提供内容。</p>
   ${pdfs.map(file=>`<label>${esc(file.name)}<input data-ai-pages="${esc(file.id)}" placeholder="例如 1, 12, 15-17" maxlength="70"></label>`).join('')}
   ${views.map(view=>`<label><span><input type="checkbox" name="view" value="${esc(view.fileId)}" checked> ${esc(view.label)}</span></label>`).join('')}
   <p>当前服务只支持文字时，模型视角会保留在版本中供教师查看。每次点评使用一次现有生成额度。</p>
   <button type="submit" class="btn primary">按所选材料生成</button><output aria-live="polite"></output></form>`;
}

export function parseReviewPages(input){
 const tokens=input.trim().split(/[，,\s]+/).filter(Boolean),pages=new Set();
 for(const token of tokens){
   const range=token.match(/^(\d{1,4})(?:[-–](\d{1,4}))?$/);
   if(!range)throw Error('页码请用逗号分开，也可输入范围。');
   const start=Number(range[1]),end=Number(range[2]||range[1]);
   if(start<1||end<start||end>2000||end-start>=10)throw Error('请选择 1 至 2000 页范围内的最多 10 页。');
   for(let page=start;page<=end;page++)pages.add(page);
   if(pages.size>10)throw Error('最多选择 10 页。');
 }
 return [...pages].sort((a,b)=>a-b);
}

export async function chosenReviewSources(form,room){
 const selection=[...form.querySelectorAll('[data-ai-pages]')].map(input=>({fileId:input.dataset.aiPages,numbers:parseReviewPages(input.value)}))
   .filter(row=>row.numbers.length);
 if(selection.reduce((total,row)=>total+row.numbers.length,0)>10)throw Error('所有 PDF 合计最多选择 10 页。');
 let remaining=12000;
 const output=[];
 for(const {fileId,numbers} of selection){
   const base=reviewEndpoint(room.id)+'/versions/'+room.version.id+'/files/';
   const pages=await extractChosenReviewPages(base+fileId,numbers,remaining);
   remaining-=pages.reduce((total,row)=>total+row.text.length,0);
   output.push({fileId,pages});
 }
 return output;
}
