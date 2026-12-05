import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../vendor/house-plan-designer/reader/read_drawing.py',import.meta.url));
const limit=768*1024;

export function createDrawingReader(python){
  let active=0;
  return async function readDrawing(bytes,signal){
    if(active>=2)throw Object.assign(new Error('图纸读取任务正在运行，请稍后重试或直接描墙。'),{status:429});
    if(signal?.aborted)throw Object.assign(new Error('读图已取消。'),{status:400});
    active++;
    try{
      return await new Promise((resolve,reject)=>{
        const child=spawn(python,['-B',script],{windowsHide:true,stdio:['pipe','pipe','ignore']});
        const chunks=[];
        let length=0;
        let failure;
        const stop=error=>{failure??=error;child.kill();};
        const abort=()=>stop(Object.assign(new Error('读图已取消。'),{status:400}));
        const timer=setTimeout(()=>stop(Object.assign(new Error('图纸处理超时，可以直接在底图上描墙。'),{status:504})),20000);
        signal?.addEventListener('abort',abort,{once:true});
        child.stdout.on('data',chunk=>{
          length+=chunk.length;
          if(length>limit){stop(new Error('读图结果超过大小限制。'));return;}
          chunks.push(chunk);
        });
        child.stdin.on('error',()=>{});
        child.once('error',()=>{failure??=Object.assign(new Error('图纸读取器暂不可用，可以直接在底图上描墙。'),{status:503});});
        child.once('close',code=>{
          clearTimeout(timer);
          signal?.removeEventListener('abort',abort);
          if(failure){reject(failure);return;}
          if(code!==0){
            reject(Object.assign(new Error(code===2?'无法读取该图像，请核对原图或直接描墙。':'图纸读取器处理失败，可以直接在底图上描墙。'),{status:code===2?422:503}));
            return;
          }
          try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
          catch{reject(Object.assign(new Error('图纸读取器返回了异常结果。'),{status:503}));}
        });
        child.stdin.end(bytes);
      });
    }finally{active--;}
  };
}
