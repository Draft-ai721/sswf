export const reviewRubricVersion='architecture-v1';
export const reviewCriteria=[
 ['site','场地与使用者'],
 ['circulation','功能与动线'],
 ['evidence','表达与证据']
];

export function makeReviewRubric(entries){
 if(entries===undefined)return null;
 if(!Array.isArray(entries)||entries.length!==reviewCriteria.length)throw Error('评阅量规项目不完整。');
 const criteria=reviewCriteria.map(([id,label],index)=>{
   const row=entries[index];
   if(row?.id!==id||typeof row.note!=='string'||row.note.length>1200||
      row.score!==null&&(!Number.isInteger(row.score)||row.score<0||row.score>5))throw Error('量规评分须为 0 至 5 的整数，或留空。');
   return {id,label,note:row.note.trim(),score:row.score};
 });
 return criteria.some(row=>row.note||row.score!==null)?{version:reviewRubricVersion,criteria}:null;
}
