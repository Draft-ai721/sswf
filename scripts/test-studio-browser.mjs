import {createStudioServer} from '../server/index.mjs';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,writeFile,mkdir,readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const qaOut=resolve(process.env.STUDIO_QA_OUT||'artifacts/studio-qa');await mkdir(qaOut,{recursive:true});
const realFetch=globalThis.fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),origin='http://localhost:3187',dir=await mkdtemp(join(tmpdir(),'studio-browser-')),token='browser-bootstrap-'.repeat(4);let lastContext;let app,chrome,ws,cookie='',counter=0,mode='ok',pending,release,modelCalls=0,errors=[];const outcomes=[];
const api=async(path,method='GET',body)=>{const r=await realFetch(origin+path,{method,headers:{Origin:origin,cookie,...(body?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();assert.ok(r.ok,JSON.stringify(d));return d};
let releaseFinalReview,deepseekHouseImage,pipelineReads=0,pipelineBuilds=0;
const housePilotKey='test-house-openai-key';
const mockHouse=()=>{
  const walls=[[[0,0],[6000,0]],[[6000,0],[6000,4000]],[[6000,4000],[0,4000]],[[0,4000],[0,0]],[[3000,0],[3000,4000]]]
    .map(([a,b],i)=>({a,b,t:i===4?120:200,openings:i===4?[{type:'door',from:850,to:1650,hinge:'from',into:[3600,1300],unsure:false}]:[]}));
  return {name:'测试两室户型',height:2800,heightEstimated:true,scaleEstimated:false,notes:['核对图中的隔墙厚度。'],
    walls,rooms:[{name:'起居室',at:[1400,2000],area:null},{name:'书房',at:[4300,2000],area:null}],
    furniture:[{key:'desk',at:[4350,900],rot:90}]};
};
globalThis.fetch=async(url,options)=>{
 if(String(url)==='https://api.openai.com/v1/responses'){
  modelCalls++;
  const payload=JSON.parse(options.body);
  assert.equal(options.headers.Authorization,'Bearer '+housePilotKey);
  assert.equal(payload.model,'gpt-6.1-terra');
  assert.equal(payload.store,false);
  assert.equal(payload.reasoning.effort,'low');
  assert.equal(payload.text.format.type,'json_schema');
  assert.equal(payload.text.format.strict,true);
  const content=payload.input[0].content;
  lastContext=JSON.parse(content[0].text);
  assert.equal(lastContext.houseSourceId,'house-drawing');
  if(lastContext.furnitureDrawingSize){
    assert.equal(payload.text.format.name,'design_workshop_house-furniture');
    assert.equal(lastContext.sources[0].page,3);
    assert.ok(lastContext.drawingCrop);
    assert.equal(lastContext.reviewedWalls,undefined);
    const {width,height}=lastContext.furnitureDrawingSize;
    const images=content.filter(part=>part.type==='input_image');
    assert.equal(images.length,1);
    assert.equal(images[0].detail,'high');
    assert.match(images[0].image_url,/^data:image\/png;base64,/);
    const png=Buffer.from(images[0].image_url.split(',')[1],'base64');
    assert.equal(png.readUInt32BE(16),width);
    assert.equal(png.readUInt32BE(20),height);
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({
      furniture:[{key:'bed18',at:[300,490],size:[120,175],rot:0},{key:'sofa',at:[670,580],size:[145,65],rot:90}],
      notes:['核对床头朝向。']
    })}]}]});
  }
  assert.equal(lastContext.sources[0].page,2);
  assert.deepEqual(content.filter(part=>part.type==='input_image'),[
    {type:'input_image',image_url:deepseekHouseImage,detail:'high'}
  ]);
  return Response.json({status:'completed',output:[{type:'message',content:[
    {type:'output_text',text:JSON.stringify(mockHouse())}
  ]}]});
 }
 if(String(url).startsWith('https://api.deepseek.com/')){if(String(url).endsWith('/models'))return Response.json({data:[{id:'deepseek-chat'},{id:'deepseek-test-vision',input_modalities:['image']}]});modelCalls++;const content=JSON.parse(options.body).messages[1].content;lastContext=JSON.parse(typeof content==='string'?content:content[0].text);
 if(lastContext.drawingSize){
  pipelineReads++;
  assert.equal(JSON.parse(options.body).model,'deepseek-flash');
  assert.equal(lastContext.sources[0].page,2);
  assert.equal(content.filter(part=>part.type==='image_url').length,1);
  const image=content.find(part=>part.type==='image_url').image_url;
  assert.equal(image.detail,'high');
  if(!lastContext.drawingCrop){
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
      walls:[],notes:['同页有北楼和南楼两套标准层平面。']
    })}}]});
  }
  const crop=lastContext.drawingCrop;
  assert.ok(crop.x<160&&crop.x+crop.width<810&&crop.width>500);
  assert.ok(lastContext.drawingSize.height<1900);
  assert.match(image.url,/^data:image\/png;base64,/);
  const png=Buffer.from(image.url.split(',')[1],'base64');
  assert.equal(png.readUInt32BE(16),lastContext.drawingSize.width);
  assert.equal(png.readUInt32BE(20),lastContext.drawingSize.height);
  const walls=[[[150,250],[450,250]],[[450,250],[735,250]],[[735,250],[735,550]],
    [[150,550],[735,550]],[[150,250],[150,550]],[[445,250],[445,550]]]
    .map(([a,b],index)=>({a,b,t:12,openings:index===5?[{type:'door',start:.38,end:.62}]:[]}));
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    walls,labels:[{kind:'room',text:'Living',at:[260,420]},{kind:'dimension',text:'6000',at:[455,214]}],
    notes:['检查图中内墙的门洞位置。']
  })}}]});
 }
 if(lastContext.drawingEvidence){
  pipelineBuilds++;
  assert.equal(JSON.parse(options.body).model,'deepseek-v4-pro');
  assert.equal(typeof content,'string');
  assert.equal(lastContext.sources[0].page,2);
  assert.equal(lastContext.drawingEvidence.walls.length,6);
  if(pipelineBuilds===1)return Response.json({error:{message:'Temporary mock error'}},{status:503});
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    wallGroups:[[0,1],[2],[3],[4],[5]],roomLabelIndexes:[0],notes:['核对开间尺寸。']
  })}}]});
 }
 if(lastContext.reviewedWalls){
  const model=JSON.parse(options.body).model;
  assert.equal(model,'deepseek-v4-pro');
  assert.equal(typeof content,'string');
  assert.ok(lastContext.reviewedWalls.length>=3);
  const roomLabel=lastContext.labels.findIndex(row=>row.name==='Living');
  assert.ok(roomLabel>=0);
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    labelIndexes:[roomLabel],notes:['对照原图核对房间名称。']
  })}}]});
}
 if(lastContext.houseSourceId==='house-drawing'){
  const image=content.find(part=>part.type==='image_url').image_url;
  assert.equal(image.detail,'high');
  assert.equal(lastContext.sources[0].page,2);
  deepseekHouseImage=image.url;
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(mockHouse())}}]});
 }
if(lastContext.assistantSkill==='floorplan-to-3d'){
  const source=lastContext.sources.find(row=>row.id===lastContext.traceSourceId);
  assert.ok(source);
  const image=lastContext.traceMode==='image';
  assert.equal(Array.isArray(content)&&content.some(part=>part.type==='image_url'),image);
  assert.equal(source.readStatus==='content',image);
  const spaces=image?[
    {name:'阅览室',vertices:[[.1,.1],[.3,.1],[.3,.2],[.1,.2]]},
    {name:'交流室',vertices:[[.3,.1],[.5,.1],[.5,.2],[.3,.2]]}
  ]:[];
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    message:'请复核底图轮廓。',title:image?'图纸识别体块':'描图体块预览',sourceIds:[source.id],
    spaces,checks:['请确认入口和墙厚。'],questions:[]
  })}}]});
}
if(['accurate-floorplan-3d','concept-design'].includes(lastContext.assistantSkill)){
  const groups=lastContext.skillEvidence;
  const compare=lastContext.assistantSkill==='concept-design';
  assert.equal(groups.length,compare?2:1);
  const used=compare?groups.map(group=>group.evidence[0].id):[groups[0].evidence.find(row=>row.kind==='boundary').id];
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    message:compare?'可以按布置面积和入口条件比较两案。':'找到了相接的空间轮廓。',
    observations:[{title:'核对入口条件',comment:'结合实际图纸说明主要空间如何到达。',evidenceIds:used,sourceIds:['student-request']}],
    questions:['入口和实际门洞在哪？']
  })}}]});
}
if(lastContext.assistantSkill==='architectural-concept-design'){
  const task=lastContext.sources.find(source=>source.readStatus==='text-extraction');
  assert.ok(task?.text.includes('Community reading pavilion'));
  const proposals=[{title:'庭院式草稿',x:3,y:4,exchangeX:5,exchangeY:10,idea:'将阅览区和交流区错开，留出向东打开的小庭院。'},{title:'步道式草稿',x:9,y:5,exchangeX:15,exchangeY:5,idea:'沿场地步道依次布置阅览区和交流区。'}];
  const alternatives=proposals.map(({title,x,y,exchangeX,exchangeY,idea})=>({
    title,strategy:idea,circulation:'入口经过开放交流区到达安静阅览区。',
    sourceIds:[task.id,'student-request'],assumptions:['场地朝向待核对。'],checks:['核对入口与场地步道。'],
    spaces:[{programId:'',name:'安静阅览',x,y,width:5,depth:4,height:3},
      {programId:'',name:'交流区',x:exchangeX,y:exchangeY,width:4,depth:3,height:3}]
  }));
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    message:'可以比较庭院式和步道式空间组织。',alternatives,questions:['入口从哪个方向到达？']
  })}}],usage:{prompt_tokens:40,completion_tokens:70}});
}if(lastContext.projectId?.startsWith('final-')){const source=lastContext.sources.find(s=>s.page===2)||lastContext.sources.find(s=>s.readStatus==='text-extraction');assert.ok(source);if(mode==='final-pending')await new Promise(resolve=>{releaseFinalReview=resolve});return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({summary:'建议补充入口图。',comments:[{title:'核对入口动线',dimension:'论据支撑',priority:0,sourceId:source.id,quote:'Community reading pavilion',kind:'依据不足',evidence:'提交材料中有阅览亭说明。',need:'请补动线图。',suggestion:'标出访客入口。',question:'从哪里到达？'}]})}}],usage:{prompt_tokens:20,completion_tokens:20}})}if(mode==='pending')await new Promise(r=>release=r);if(mode==='failure')return Response.json({error:{message:'mock unavailable'}},{status:429});return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({message:'建议增加共享阅读与交流空间，请结合任务书判断。',actions:[{type:'add_space',name:'AI阅读区',area:15},{type:'add_space',name:'AI交流区',area:10}],questions:[]})}}],usage:{prompt_tokens:50,completion_tokens:80}})}return realFetch(url,options)};
const inflight=new Map();function cdp(method,params={},sessionId){return new Promise((resolve,reject)=>{const id=++counter;inflight.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))})}async function js(expression){const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text+': '+r.exceptionDetails.exception?.description);return r.result.value}async function until(fn,label){for(let i=0;i<600;i++){if(await fn())return;await wait(75)}throw Error('Timeout: '+label)}const click=selector=>js(`document.querySelector(${JSON.stringify(selector)}).click()`),state=()=>api('/api/state');let pid;async function p(){return (await state()).state.projects.find(p=>p.id===pid)}const count=async()=> (await p()).workflow.options.flatMap(o=>o.plan.spaces).length;const space=async()=> (await p()).workflow.options[0].plan.spaces[0];const chat=async text=>{await js(`(()=>{const el=document.querySelector('#studio-chat-input');el.value=${JSON.stringify(text)};el.dispatchEvent(new Event('input',{bubbles:true}));el.form.requestSubmit()})()`)};async function screenshot(name){const r=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(qaOut+'/'+name+'.png',Buffer.from(r.data,'base64'))}async function settled(){await until(()=>js(`document.querySelector('.save-status')?.textContent.includes('已保存')`),'cloud save')}
try{app=await createStudioServer({dataDir:dir,origin,bootstrapToken:token,publicDir:resolve('dist/public')});await new Promise(r=>app.server.listen(3187,r));const setup=await realFetch(origin+'/api/auth/setup',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token,email:'qa@example.test',name:'测试学生',password:'browser-password-123'})});cookie=setup.headers.get('set-cookie').split(';')[0];await api('/api/admin/ai','POST',{apiKey:'test-browser-key-1234567890',enabled:true,userDailyLimit:20,siteDailyLimit:30});
chrome=spawn(process.env.CHROME_BIN||'/usr/bin/chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run','--disable-popup-blocking','--remote-debugging-port=0','--user-data-dir='+dir+'/chrome','--window-size=1440,1000','about:blank'],{stdio:'ignore'});let target;await until(async()=>{try{const port=(await readFile(join(dir,'chrome','DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];target=(await (await realFetch('http://127.0.0.1:'+port+'/json')).json()).find(t=>t.type==='page');return !!target}catch{return false}},'browser start');ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&inflight.has(m.id)){const q=inflight.get(m.id);inflight.delete(m.id);m.error?q.reject(Error(JSON.stringify(m.error))):q.resolve(m.result)}else if(m.method==='Page.javascriptDialogOpening'&&m.params.type==='beforeunload'){void cdp('Page.handleJavaScriptDialog',{accept:true})}else if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text)});await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Network.enable');await cdp('Network.setCookie',{name:cookie.split('=')[0],value:cookie.split('=').slice(1).join('='),url:origin,secure:false,httpOnly:true});await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await cdp('Page.navigate',{url:origin+'/#/projects'});await until(()=>js(`!!document.querySelector('[data-action="new-project"]')`),'projects');await click('[data-action="new-project"]');await until(()=>js(`!!document.querySelector('.studio')`),'new canvas');pid=await js(`location.hash.split('/')[2]`);await settled();assert.equal(await count(),0);assert.equal(await js(`document.querySelectorAll('.studio [required]').length`),0);outcomes.push('One click creates blank canvas with zero required fields');await screenshot('studio-empty-desktop');
await click('[data-action="studio-add"]');await until(async()=>await count()===1,'manual add');await settled();assert.equal(modelCalls,0);const initial=await space();await screenshot('studio-selected-desktop');
await js(`(()=>{const el=document.querySelector('#studio-space-name');el.value='安静阅读';el.dispatchEvent(new Event('change',{bubbles:true}))})()`);await until(async()=> (await space()).label==='安静阅读','inline name');await js(`(()=>{const el=document.querySelector('#studio-space-area');el.value='25';el.dispatchEvent(new Event('change',{bubbles:true}))})()`);await until(async()=> (await space()).depth===5,'inline area');outcomes.push('Inline name and area update geometry');
// Real mouse drag using the rendered SVG transform.
async function point(x,y){return js(`(()=>{const svg=document.querySelector('[data-plan-canvas]');const p=new DOMPoint(${x},${y}).matrixTransform(svg.getScreenCTM());return {x:p.x,y:p.y}})()`)}async function drag(a,b){await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...a});await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...a,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...b,button:'left',buttons:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...b,button:'left',clickCount:1})}
await drag(await point(2,2),await point(5,4));await until(async()=> (await space()).x===3&&(await space()).y===2,'pointer move');await settled();await drag(await point(8,7),await point(9,8));await until(async()=> (await space()).width===6&&(await space()).depth===6,'corner resize');await click('[data-action="studio-undo"]');await until(async()=> (await space()).width===5,'undo resize');await until(()=>js("document.querySelector('[data-action=studio-redo]')?.disabled===false"),'redo control ready');await click('[data-action="studio-redo"]');await until(async()=> (await space()).width===6,'redo resize');outcomes.push('Actual pointer move, corner resize, undo and redo persist');

const doc=await cdp('DOM.getDocument');const fileInput=await cdp('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'#studio-file-input'});
function pdfFixture(pageStreams){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
  for(const stream of pageStreams){
    const id=objects.length+1;kids.push(id+' 0 R');
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(id+1)+' 0 R >>');
    objects.push('<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream');
  }
  objects[1]='<< /Type /Pages /Kids ['+kids.join(' ')+'] /Count '+kids.length+' >>';
  let pdf='%PDF-1.4\n',offsets=[];
  for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+objects[i]+'\nendobj\n'}
  const xref=Buffer.byteLength(pdf),size=objects.length+1;
  return pdf+'xref\n0 '+size+'\n0000000000 65535 f \n'+offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+size+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
}
const taskPage='BT /F1 12 Tf 40 700 Td (Community reading pavilion: students and neighbors, 200 square meters.) Tj 0 -22 Td (Reading room 2 rooms, total 120 m2) Tj ET';
await writeFile(dir+'/task.pdf',pdfFixture([taskPage]));
await writeFile(dir+'/final-review.pdf',pdfFixture([taskPage,'BT /F1 12 Tf 40 700 Td (Community reading pavilion: original circulation drawing.) Tj ET']));
await mkdir(dir+'/revision');
await writeFile(dir+'/revision/final-review.pdf',pdfFixture([taskPage,'BT /F1 12 Tf 40 700 Td (Community reading pavilion: revised circulation drawing.) Tj ET']));
await cdp('DOM.setFileInputFiles',{nodeId:fileInput.nodeId,files:[dir+'/task.pdf']});await until(async()=> (await p()).files.some(f=>f.extractedText?.includes('Community reading pavilion')),'PDF upload and local extraction');await until(()=>js(`!document.querySelector('#studio-chat-form [type=submit]').disabled`),'file import ends');assert.equal(modelCalls,0);await until(()=>js(`!!document.querySelector('[data-action="studio-close-drawer"]')`),'materials drawer ready');await click('[data-action="studio-close-drawer"]');outcomes.push('Task PDF uploads without a form; local PDF.js extracts original text without a model call');

// Calibrate an actual PDF page, save, undo and reload through the normal UI.
await click('[data-action="studio-drawer"][data-panel="underlay"]');
await js(`document.querySelector('#studio-underlay-import').requestSubmit()`);
await until(async()=>!!(await p()).workflow.options[0].plan.underlay,'PDF underlay import');await settled();
assert.equal((await p()).workflow.options[0].plan.underlay.page,1);
assert.notEqual((await p()).workflow.options[0].plan.underlay.fileId,(await p()).workflow.options[0].plan.underlay.sourceFileId);
const underlayBefore=structuredClone((await p()).workflow.options[0].plan.underlay);
await click('[data-action="studio-underlay-calibrate"]');
await drag(await point(3,3),await point(3,3));
await drag(await point(13,3),await point(13,3));
await until(()=>js(`!!document.querySelector('#studio-underlay-scale')`),'two calibration points');
await js(`(()=>{const form=document.querySelector('#studio-underlay-scale');form.elements.meters.value='20';form.requestSubmit()})()`);
await until(async()=>Math.abs((await p()).workflow.options[0].plan.underlay.scale/underlayBefore.scale-2)<.01,'underlay calibration');await settled();
assert.equal((await space()).width,6);
await click('[data-action="studio-undo"]');
await until(async()=> (await p()).workflow.options[0].plan.underlay.scale===underlayBefore.scale,'undo calibration');await settled();
await click('[data-action="studio-redo"]');await settled();
await cdp('Page.reload');await until(()=>js(`!!document.querySelector('.plan-underlay image')`),'underlay reload');await settled();
await click('[data-action="studio-drawer"][data-panel="underlay"]');
await until(()=>js(`!!document.querySelector('#studio-underlay-properties')`),'underlay controls');
await js(`(()=>{const form=document.querySelector('#studio-underlay-properties');form.elements.locked.checked=false;form.requestSubmit()})()`);await settled();
await click('[data-action="studio-underlay-move"]');
const originalX=(await p()).workflow.options[0].plan.underlay.x;
await drag(await point(4,4),await point(6,5));
await until(async()=>Math.abs((await p()).workflow.options[0].plan.underlay.x-originalX-2)<.05,'underlay move');await settled();
await screenshot('studio-calibrated-underlay');
const protectedState=await state(),outdated=structuredClone(protectedState.state);
delete outdated.projects.find(row=>row.id===pid).workflow.options[0].plan.underlay;
const outdatedResponse=await realFetch(origin+'/api/state',{method:'PUT',headers:{Origin:origin,cookie,'Content-Type':'application/json','X-Plan-Geometry':'3','If-Match':protectedState.etag},body:JSON.stringify(outdated)});
assert.equal(outdatedResponse.status,409);
assert.equal((await outdatedResponse.json()).code,'geometry_version');
assert.ok((await p()).workflow.options[0].plan.underlay);

await click('[data-action="studio-close-drawer"]');
await click('[data-action="studio-drawer"][data-panel="materials"]');
await js(`document.querySelector('[data-studio-file]').click()`);
await click('[data-action="studio-close-drawer"]');
outcomes.push('PDF selected page becomes an authorized underlay; two-point calibration, undo/redo, reload and pointer move preserve space geometry');
await chat('加一个20㎡交流区');
await until(()=>js(`!!document.querySelector('[data-studio-preview]')`),'local chat preview');
assert.equal(await count(),1);
await click('[data-action="studio-accept-preview"]');
await until(async()=>await count()===2,'local chat adopted');await until(()=>js(`document.querySelector('#studio-chat-input')?.value===''&&document.querySelector('#studio-chat-form [type=submit]')?.disabled===false`),'chat ready');assert.equal(modelCalls,0);await chat('检查面积');await until(async()=> (await p()).workflow.assistantLog.some(m=>m.text.includes('当前已布置')),'local check');assert.equal(modelCalls,0);await click('[data-action="studio-clone"]');await until(async()=> (await p()).workflow.options.length===2,'clone');await until(()=>js(`document.querySelector('.studio-option-tabs a.active')?.textContent.includes('副本')`),'clone selected');outcomes.push('Local chat and geometry checks consume no model call; copied option is selected');
const beforeAI=await count();
await chat('根据校园共享的需要，帮我探索两个不同活动空间');
await until(()=>js(`document.querySelector('[data-action="studio-accept-preview"]')?.disabled===false`),'AI preview ready');
assert.equal(await count(),beforeAI);
assert.equal(await js(`document.querySelectorAll('.plan-preview polygon').length`),2);
await click('[data-action="studio-discard-preview"]');
assert.equal(await count(),beforeAI);
await click('.studio-message.assistant [data-action="studio-run"]');
await until(()=>js(`!!document.querySelector('[data-action="ai-preview-canvas"]')`),'record preview action');
await click('[data-action="ai-preview-canvas"]');
await until(()=>js(`document.querySelector('[data-action="studio-accept-preview"]')?.disabled===false`),'reopen preview without model');
await click('[data-action="studio-accept-preview"]');
await until(async()=>await count()===beforeAI+2,'model operation apply');await until(()=>js(`!document.querySelector('#studio-chat-form [type=submit]').disabled`),'model ends');assert.equal(modelCalls,1);assert.ok(lastContext.sources.some(s=>s.readStatus==='text-extraction'&&s.text.includes('Community reading pavilion')));assert.ok((await p()).aiRunIds.length===1);await click('[data-action="studio-undo"]');await until(async()=>await count()===beforeAI,'undo model');assert.equal((await p()).aiRunIds.length,1);await until(()=>js("document.querySelector('[data-action=studio-redo]')?.disabled===false"),'redo control ready');await click('[data-action="studio-redo"]');await until(async()=>await count()===beforeAI+2,'redo model');outcomes.push('Mocked AI response uses real backend validation/apply; one undo reverses batch and preserves model record');
mode='pending';await chat('帮我再探索一个适合社区活动的空间');await until(async()=>!!release,'provider pending');const beforePending=await count();await click('[data-action="studio-add"]');await until(async()=>await count()===beforePending+1,'manual while pending');release();await until(()=>js(`!document.querySelector('#studio-chat-form [type=submit]').disabled`),'stale request ends');await settled();assert.equal(await count(),beforePending+1);assert.ok((await p()).workflow.assistantLog.some(m=>m.text.includes('本次建议没有应用')));outcomes.push('Concurrent manual change survives a stale AI response');
mode='failure';await chat('请为当前方案提供一个新的空间策略');await until(()=>js(`!document.querySelector('#studio-chat-form [type=submit]').disabled`),'provider failure');await settled();assert.equal(modelCalls,3);assert.ok((await p()).workflow.assistantLog.some(m=>m.text.includes('未自动重试')));outcomes.push('Provider failure preserves canvas and does not retry');
await click('[data-action="studio-drawer"][data-panel="process"]');assert.equal(await js(`document.querySelectorAll('.studio-process-link').length`),6);outcomes.push('All six stages available in optional drawer');await screenshot('studio-process-desktop');await click('[data-action="studio-close-drawer"]');await js(`location.hash='#/process/'+${JSON.stringify(pid)}+'/1'`);await until(()=>js(`!!document.querySelector('.dw-stage-nav')||!!document.querySelector('[data-action="dw-save"]')||document.body.innerText.includes('任务与目标')`),'advanced process route');await js(`location.hash='#/studio/'+${JSON.stringify(pid)}`);await until(()=>js(`!!document.querySelector('.studio')`),'return to canvas');outcomes.push('Optional six-stage editor and return to canvas route work');
await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await wait(200);assert.ok(await js(`document.documentElement.scrollWidth<=innerWidth`));await screenshot('studio-mobile-canvas');const vb=await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`);await click('[data-action="studio-zoom-in"]');assert.notEqual(await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`),vb);await screenshot('studio-mobile-zoom');const blankPoint=await point(15,15);await drag(blankPoint,{x:blankPoint.x+30,y:blankPoint.y+20});await click('[data-action="studio-fit"]');assert.equal(await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`),vb);await click('[data-action="studio-mobile"][data-value="chat"]');assert.ok(await js(`getComputedStyle(document.querySelector('.studio-assistant')).display!=='none'`));assert.ok(await js(`document.documentElement.scrollWidth<=innerWidth`));await screenshot('studio-mobile-chat');outcomes.push('390px mobile canvas/chat have no document overflow');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
await click('[data-action="studio-drawer"][data-panel="share"]');await js(`document.querySelector('#studio-share-form').requestSubmit()`);await until(()=>js(`location.hash.startsWith('#/room/')`),'real review room');const latest=await p();assert.equal(latest.versions.length,1);assert.ok(latest.versions[0].snapshot.workflow.options.length===2);outcomes.push('Optional note creates immutable version and actual private review room');
await until(()=>js(`!!document.querySelector('.plan-underlay image')`),'snapshot underlay image');
await mkdir(dir+'/exports',{recursive:true});
const downloadEvents=[];ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.method?.includes('download'))downloadEvents.push(msg)});
await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:join(dir,'exports'),eventsEnabled:true});
const exportPoint=await js(`(()=>{const b=document.querySelector('[data-action="room-export"]').getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...exportPoint,button:'left',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...exportPoint,button:'left',clickCount:1});
let exportedName;
for(let attempt=0;attempt<100;attempt++){exportedName=(await readdir(dir+'/exports')).find(name=>name.endsWith('.html'));if(exportedName)break;await wait(100)}
assert.ok(exportedName,JSON.stringify({files:await readdir(dir+'/exports'),downloadEvents}));
const exportedHtml=await readFile(dir+'/exports/'+exportedName,'utf8');
assert.match(exportedHtml,/<image href="data:image\/jpeg;base64,/);
assert.ok(exportedHtml.includes('plan-underlay'));
outcomes.push('Downloaded review HTML embeds the fixed underlay image for offline reading');

assert.ok(await js(`(async()=>{const url=document.querySelector('.plan-underlay image').getAttribute('href');return url.startsWith('/api/review-rooms/')&&(await fetch(url)).ok})()`));

// Polygon editor and persistence regression.
await cdp('Page.navigate',{url:origin+'/#/projects'});
await until(()=>js(`!!document.querySelector('[data-action="new-project"]')`),'new geometry project');
await click('[data-action="new-project"]');
await until(()=>js(`!!document.querySelector('.studio')`),'geometry studio');
pid=await js(`location.hash.split('/')[2]`);
await settled();
const vertices=[[2,3],[10,3],[10,6],[6,6],[6,9],[2,9]];
async function mark(x,y){
  const screen=await point(x,y);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...screen,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...screen,button:'left',clickCount:1});
}
await click('[data-action="studio-draw-polygon"]');
await mark(2,3);
await js(`(()=>{const form=document.querySelector('#studio-next-edge');form.elements.angle.value=0;form.elements.meters.value=3.75;form.requestSubmit()})()`);
await until(()=>js(`document.querySelector('.studio-draw-tools').textContent.includes('2 个顶点')`),'numeric edge adds vertex');
assert.ok(await js(`[...document.querySelectorAll('[data-plan-canvas] polyline')].some(line=>line.getAttribute('points')==='2,3 5.75,3')`));
await click('[data-action="studio-cancel-polygon"]');
assert.equal(await count(),0);
await click('[data-action="studio-draw-polygon"]');
for (const [x,y] of vertices) await mark(x,y);
assert.ok(await js(`document.querySelector('.studio-draw-tools').textContent.includes('6 个顶点')`));
await mark(...vertices[0]);
const outline=async(index=0)=>(await p()).workflow.options[index]?.plan.spaces.find(s=>s.geometry?.kind==='polygon');
await until(async()=>!!(await outline()),'save six-click L shape');
await settled();
assert.deepEqual((await outline()).geometry.vertices,vertices);
assert.ok(await js(`document.querySelector('.studio-metric-bar').textContent.includes('36㎡')`));
const optionId=(await p()).workflow.options[0].id;
await click('[data-action="studio-drawer"][data-panel="properties"]');
await js(`(()=>{const form=document.querySelector('#studio-edit-edge');form.elements.edgeIndex.value='2';form.elements.edgeIndex.dispatchEvent(new Event('change'));form.elements.meters.value='3.75';form.elements.meters.dispatchEvent(new Event('input'));})()`);
assert.ok(await js(`document.querySelector('[data-edge-result]').textContent.includes('3.75 m') && !!document.querySelector('.studio-edge-preview')`));
assert.deepEqual((await outline()).geometry.vertices,vertices);
await js(`document.querySelector('#studio-edit-edge').requestSubmit()`);
await until(async()=> (await outline()).geometry.vertices[3][0]===6.25,'precise edge applied');
await settled();
await click('[data-action="studio-undo"]');
await until(async()=> (await outline()).geometry.vertices[3][0]===6,'undo precise edge');
await settled();
await click('[data-action="studio-close-drawer"]');
const touchBefore=await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`);
const fingerA=await point(13,9),fingerB=await point(16,10);
await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...fingerA,id:1}]});
await cdp('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...fingerA,id:1},{...fingerB,id:2}]});
await cdp('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...fingerA,id:1},{x:fingerB.x+35,y:fingerB.y+25,id:2}]});
await cdp('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
assert.notEqual(await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`),touchBefore);
assert.deepEqual((await outline()).geometry.vertices,vertices);
await click('[data-action="studio-fit"]');
outcomes.push('Precise polygon edge preview commits and undoes once; two-finger navigation leaves geometry unchanged');
await click('[data-action="studio-zoom-in"]');
const savedViewBox=await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`);
await click('[data-action="studio-drawer"][data-panel="viewpoints"]');
await js(`(()=>{const form=document.querySelector('#studio-save-viewpoint');form.elements.name.value='入口平面';form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.options[0].viewpoints?.[0]?.name==='入口平面','save named view');
await settled();
const viewBeforeLegacy=await state(),legacyViewDraft=structuredClone(viewBeforeLegacy.state);
delete legacyViewDraft.projects.find(row=>row.id===pid).workflow.options[0].viewpoints;
const legacyViewResponse=await realFetch(origin+'/api/state',{method:'PUT',headers:{Origin:origin,cookie,'Content-Type':'application/json','X-Plan-Geometry':'3','X-Plan-Underlay':'1','If-Match':viewBeforeLegacy.etag},body:JSON.stringify(legacyViewDraft)});
assert.equal(legacyViewResponse.status,409);
const namedViewDocument=await js('performance.timeOrigin');
await cdp('Page.reload');
await until(()=>js(`performance.timeOrigin!==${namedViewDocument}&&!!document.querySelector('[data-plan-canvas]')`),'reopen named view project');
await click('[data-action="studio-drawer"][data-panel="viewpoints"]');
await click('[data-action="studio-open-viewpoint"]');
assert.equal(await js(`document.querySelector('[data-plan-canvas]').getAttribute('viewBox')`),savedViewBox);
await click('[data-action="studio-close-drawer"]');
await click('[data-action="studio-fit"]');
await mark(4,4);
outcomes.push('A named plan view persists through reload and is protected from old page writes');
await js(`(()=>{const original=window.fetch;window.fetch=(url,options)=>url==='/api/state'&&options?.method==='PUT'?Promise.reject(new TypeError('连接中断')):original(url,options)})()`);
const storedName=(await p()).name;
await js(`(()=>{const field=document.querySelector('#studio-project-name');field.value='离线草稿恢复验证';field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await until(()=>js(`document.querySelector('.save-status')?.textContent.includes('保存失败')`),'offline save fails');
assert.equal((await p()).name,storedName);
await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('[data-recover]')`),'local draft recovery banner');
assert.equal(await js(`document.querySelector('#studio-project-name').value`),storedName);
await click('[data-recover]');
await until(async()=> (await p()).name==='离线草稿恢复验证','restored local draft to matching base');
await until(()=>js(`!document.querySelector('[data-recover]')`),'local draft cleared');
await settled();
await mark(4,4);
outcomes.push('A failed save survives reload and can be explicitly restored against the same cloud version');
await js(`(()=>{const original=window.fetch;window.fetch=(url,options)=>url==='/api/state'&&options?.method==='PUT'?Promise.reject(new TypeError('连接中断')):original(url,options);const field=document.querySelector('#studio-project-name');field.value='存在冲突的本机草稿';field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await until(()=>js(`document.querySelector('.save-status')?.textContent.includes('保存失败')`),'second offline save fails');
const cloudBefore=await state();
cloudBefore.state.projects.find(row=>row.id===pid).name='其他页面已更新';
const remoteSave=await realFetch(origin+'/api/state',{method:'PUT',headers:{Origin:origin,cookie,'Content-Type':'application/json','X-Plan-Geometry':'3','X-Plan-Underlay':'1','X-Plan-Views':'1','X-Plan-Lineage':'1','If-Match':cloudBefore.etag},body:JSON.stringify(cloudBefore.state)});
assert.equal(remoteSave.status,200);
await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('[data-export-recovery]')`),'conflicting local draft is offered for download');
assert.ok(await js(`!document.querySelector('[data-recover]')&&document.querySelector('#studio-project-name').value==='其他页面已更新'`));
await mark(4,4);
outcomes.push('A recovered draft with a stale base can be downloaded without overwriting the newer cloud draft');
await screenshot('polygon-drawn');
await drag(await point(10,6),await point(10,7));
await until(async()=> (await outline()).geometry.vertices[2][1]===7,'drag a vertex');
await click('[data-action="studio-undo"]');
await until(async()=> (await outline()).geometry.vertices[2][1]===6,'undo vertex edit');
await settled();
await click('[data-action="studio-drawer"][data-panel="more"]');
await click('.studio-more-links a[href^="#/layout/"]');
await until(()=>js(`!!document.querySelector('.sp-page')`),'detailed layout');
await click('[data-action="sp-place"]');
await until(async()=>await count()===2,'add legacy rectangle in details');
await settled();
await js(`(()=>{const form=document.querySelector('#sp-space-form');for(const [k,v] of Object.entries({x:7,y:7,width:2,depth:1}))form.elements[k].value=v;form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.options[0].plan.spaces[1].width===2,'save detailed rectangle dimensions');
await settled();
await click('[data-action="sp-edge"]');
await js(`(()=>{const form=document.querySelector('#sp-edge-form');form.elements.meters.value='2.25';form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.options[0].plan.spaces[1].width===2.25,'detailed precise edge');
await settled();
await js(`(()=>{const form=document.querySelector('#sp-space-form');form.elements.width.value=2;form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.options[0].plan.spaces[1].width===2,'restore detailed rectangle');
await settled();
assert.ok(await js(`document.querySelector('.sp-metric-strip').textContent.includes('38 m²')`));
assert.ok(await js(`document.querySelector('.sp-checks').textContent.includes('没有空间重叠')`));
await click('[data-action="sp-view"][data-value="axon"]');
assert.ok(await js(`[...document.querySelectorAll('.sp-canvas polygon')].some(p=>p.getAttribute('points').split(' ').length===6)`));
await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('.sp-page .sp-space polygon')`),'reopen polygon after reload');
await settled();
assert.deepEqual((await outline()).geometry.vertices,vertices);
const studioHash='#/studio/'+pid+'/'+optionId;
await js(`location.hash=${JSON.stringify(studioHash)}`);
await until(()=>js(`!!document.querySelector('.studio')`),'return to polygon studio');
await click('[data-action="studio-drawer"][data-panel="share"]');
await js(`document.querySelector('#studio-share-form').requestSubmit()`);
await until(()=>js(`document.body.innerText.includes('推演面积 38 m²')`),'fixed polygon review report');
assert.ok(await js(`!!document.querySelector('.dw-report .sp-space polygon')`));
const fixed=(await p()).versions[0];
assert.deepEqual(fixed.snapshot.workflow.options[0].plan.spaces[0].geometry.vertices,vertices);
outcomes.push('Six actual points close an L shape; cancel, vertex drag, undo, detailed save, SVG axon, reload and fixed report work');

await js(`location.hash=${JSON.stringify(studioHash)}`);
await until(()=>js(`!!document.querySelector('.studio')`),'studio with pinned outline');
await click('[data-action="studio-clone"]');
await until(async()=>!!(await outline(1)),'copy polygon option');
await settled();
assert.notEqual((await outline(1)).id,(await outline()).id);
await mark(4,4);
await drag(await point(10,6),await point(10,7));
await until(async()=> (await outline(1)).geometry.vertices[2][1]===7,'edit copied outline');
await settled();
assert.deepEqual((await outline()).geometry.vertices,vertices);
assert.deepEqual((await p()).versions[0],fixed);
outcomes.push('An edited option copy leaves the original outline and fixed review snapshot intact');

await js(`window.qaSecond=window.open(location.href,'geometry-review-draft');true`);
await until(()=>js(`window.qaSecond?.document.querySelector('.save-status')?.textContent.includes('已保存')`),'second tab loaded');
const rename=`(target,name)=>{const el=target.document.querySelector('#studio-project-name');el.value=name;el.dispatchEvent(new target.Event('change',{bubbles:true}))}`;
await js(`(${rename})(window,'先保存的工作稿')`);
await until(async()=> (await p()).name==='先保存的工作稿','first tab saves');
await js(`(${rename})(window.qaSecond,'待恢复的工作稿')`);
await until(()=>js(`window.qaSecond.document.querySelector('.studio-conflict')?.hidden===false`),'second tab sees conflict');
const recovered=await js(`(async()=>{
  const tab=window.qaSecond;
  let draft;
  tab.URL.createObjectURL=blob=>{draft=blob;return 'blob:'+tab.location.origin+'/qa-draft'};
  tab.HTMLAnchorElement.prototype.click=()=>{};
  tab.document.querySelector('.studio-conflict button').click();
  const downloaded=JSON.parse(await draft.text());
  tab.close();
  return downloaded.projects.find(p=>p.id===${JSON.stringify(pid)}).name;
})()`);
assert.equal(recovered,'待恢复的工作稿');
assert.equal((await p()).name,'先保存的工作稿');
outcomes.push('Two live tabs raise a save conflict and the losing tab can download its draft');

await cdp('Page.navigate',{url:origin+'/#/projects'});
await until(()=>js(`!!document.querySelector('[data-action="new-project"]')`),'sketch project list');
await click('[data-action="new-project"]');
await until(()=>js(`!!document.querySelector('.studio')`),'sketch project');
pid=await js(`location.hash.split('/')[2]`);
const sketchPlan=async()=>(await p()).workflow.options[0]?.plan;
await settled();
await click('[data-action="studio-pen"]');
const mouse=async(type,at)=>cdp('Input.dispatchMouseEvent',{type,...at,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
async function drawPath(points){
  await mouse('mousePressed',await point(...points[0]));
  for(const vertex of points.slice(1))await mouse('mouseMoved',await point(...vertex));
  await mouse('mouseReleased',await point(...points.at(-1)));
}
await drawPath([[1,12],[2,13],[3,12],[4,13]]);
await until(async()=>(await sketchPlan())?.strokes?.length===1,'save open sketch');
await settled();
assert.equal((await sketchPlan()).spaces.length,0);
await drawPath([...vertices,vertices[0]]);
await until(async()=>(await sketchPlan()).strokes.length===2,'save freely drawn L');
await settled();
await click('[data-action="studio-stroke-space"]');
await until(async()=>(await sketchPlan()).spaces.length===1,'make mass footprint from last stroke');
await settled();
assert.equal((await sketchPlan()).strokes.length,1);
const sketchSpace=(await sketchPlan()).spaces[0];
assert.equal(sketchSpace.geometry.vertices.length,6);
await click('[data-action="studio-view"][data-view="axon"]');
async function roofPoint(){
  return js(`(()=>{const roof=document.querySelector('[data-roof]'),points=roof.points,m=roof.getScreenCTM();
    const x=(points[0].x+points[1].x+points[2].x)/3,y=(points[0].y+points[1].y+points[2].y)/3;
    const pos=new DOMPoint(x,y).matrixTransform(m);return {x:pos.x,y:pos.y,scale:m.d}})()`);
}
async function pullRoof(delta){
  const {x,y,scale}=await roofPoint();
  await mouse('mousePressed',{x,y});
  await mouse('mouseMoved',{x,y:y-delta*12*scale});
  assert.ok(await js(`document.querySelector('[data-solid] text')?.textContent.endsWith(' m')`));
  await mouse('mouseReleased',{x,y:y-delta*12*scale});
}
await pullRoof(2.4);
await until(async()=>(await sketchPlan()).spaces[0].height===5.4,'drag real top face upwards');
await settled();
assert.equal(await js(`document.querySelector('#studio-space-height').value`),'5.4');
await screenshot('freehand-extrusion');
await pullRoof(-1.2);
await until(async()=>(await sketchPlan()).spaces[0].height===4.2,'drag real top face downwards');
await settled();
await click('[data-action="studio-undo"]');
await until(async()=>(await sketchPlan()).spaces[0].height===5.4,'one undo per extrusion');
await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('.plan-ink polyline')`),'read sketch after reopening');
assert.deepEqual((await sketchPlan()).spaces[0].geometry,sketchSpace.geometry);
await click('[data-action="studio-drawer"][data-panel="more"]');
await click('.studio-more-links a[href^="#/layout/"]');
await until(()=>js(`!!document.querySelector('.sp-page')`),'detail editor for sketch mass');
await click('[data-action="sp-view"][data-value="axon"]');
await pullRoof(.6);
await until(async()=>(await sketchPlan()).spaces[0].height===6,'extrude in the detailed layout');
await settled();
await js(`document.querySelector('[data-roof]').focus()`);
await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowDown',code:'ArrowDown',windowsVirtualKeyCode:40});
await until(async()=>(await sketchPlan()).spaces[0].height===5.9,'fine keyboard height adjustment');
outcomes.push('Freehand open lines and concave outlines persist; convert the last stroke, drag its roof up and down, undo one pull and reload');

await cdp('Page.navigate',{url:origin+'/#/projects'});
await until(()=>js(`!!document.querySelector('[data-action="new-project"]')`),'multiple strokes project');
await click('[data-action="new-project"]');
await until(()=>js(`!!document.querySelector('.studio')`),'multiple strokes canvas');
pid=await js(`location.hash.split('/')[2]`);
await settled();
await click('[data-action="studio-pen"]');
await drawPath([...vertices,vertices[0]]);
await until(async()=>(await sketchPlan())?.strokes?.length===1,'first outline stroke');
await settled();
await drawPath([[1,12],[4,12],[3,11],[4,12],[3,13]]);
await until(async()=>(await sketchPlan()).strokes.length===2,'subsequent entry arrow');
await settled();
const [originalBoundary,originalArrow]=(await sketchPlan()).strokes;
await click('[data-action="studio-select"]');
await drag(await point(2,12),await point(3,13));
await until(async()=>(await sketchPlan()).strokes[1].points[0][0]===2,'move selected ink');
await settled();
assert.deepEqual((await sketchPlan()).strokes[0],originalBoundary);
await click('[data-action="studio-undo"]');
await until(async()=>(await sketchPlan()).strokes[1].points[0][0]===1,'undo ink move');
await settled();
await mark(4,3);
assert.equal(await js(`document.querySelector('.plan-stroke.selected')?.dataset.strokeId`),originalBoundary.id);
await screenshot('selected-handwritten-outline');
await click('[data-action="studio-selected-stroke-space"]');
await until(async()=>(await sketchPlan()).spaces.length===1,'build first stroke after drawing arrow');
await settled();
assert.deepEqual((await sketchPlan()).strokes,[originalArrow]);
assert.deepEqual((await sketchPlan()).spaces[0].geometry.vertices,vertices);
await click('[data-action="studio-view"][data-view="axon"]');
await pullRoof(.6);
await until(async()=>(await sketchPlan()).spaces[0].height===3.6,'extrude selected outline');
await settled();
await click('[data-action="studio-view"][data-view="plan"]');
await mark(2,12);
await click('[data-action="studio-stroke-delete"]');
await until(async()=>!(await sketchPlan()).strokes?.length,'delete chosen arrow');
await settled();
await click('[data-action="studio-undo"]');
await until(async()=>(await sketchPlan()).strokes?.length===1,'recover deleted arrow');
await settled();
await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('.plan-stroke .stroke-hit')`),'reopen selectable strokes');
assert.deepEqual((await sketchPlan()).strokes,[originalArrow]);
assert.equal((await sketchPlan()).spaces[0].height,3.6);
outcomes.push('Select, move and delete individual strokes; build the earlier L outline while retaining its later arrow, pull to 3.6 m, undo and reopen');


await click('[data-action="studio-view"][data-view="axon"]');
const beforeOrbit=JSON.stringify(await sketchPlan());
const orbitAt=await js("(()=>{const r=document.querySelector('#studio-canvas svg').getBoundingClientRect();return {x:r.x+r.width*.5,y:r.y+r.height*.5}})()");
const yaw=await js("document.querySelector('#studio-canvas svg').dataset.yaw");
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...orbitAt,button:'left',clickCount:1,modifiers:8});
await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:orbitAt.x+70,y:orbitAt.y+25,button:'left',buttons:1,modifiers:8});
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:orbitAt.x+70,y:orbitAt.y+25,button:'left',clickCount:1});
assert.notEqual(await js("document.querySelector('#studio-canvas svg').dataset.yaw"),yaw);
await cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...orbitAt,deltaX:0,deltaY:-120});
assert.ok(await js("Number(document.querySelector('#studio-canvas svg').dataset.zoom)>1"));
const rotatedYaw=await js("document.querySelector('#studio-canvas svg').dataset.yaw");
await click('[data-action="studio-view"][data-view="plan"]');await click('[data-action="studio-view"][data-view="axon"]');
assert.equal(await js("document.querySelector('#studio-canvas svg').dataset.yaw"),rotatedYaw);
assert.equal(JSON.stringify(await sketchPlan()),beforeOrbit);

const oldBox=await js("document.querySelector('#studio-canvas svg').getAttribute('viewBox')");
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...orbitAt,button:'right',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:orbitAt.x+30,y:orbitAt.y+10,button:'right',buttons:2});
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:orbitAt.x+30,y:orbitAt.y+10,button:'right',clickCount:1});
assert.notEqual(await js("document.querySelector('#studio-canvas svg').getAttribute('viewBox')"),oldBox);
const pullAt=await js("(()=>{const svg=document.querySelector('#studio-canvas svg'),roof=svg.querySelector('[data-roof]'),p=roof.points;const a=p.getItem(0),b=p.getItem(1),c=p.getItem(p.numberOfItems-1);const q=new DOMPoint(a.x*.8+b.x*.1+c.x*.1,a.y*.8+b.y*.1+c.y*.1).matrixTransform(svg.getScreenCTM());return {x:q.x,y:q.y,dy:12*Math.cos(Number(svg.dataset.pitch))/Math.cos(Math.PI/6)*svg.getScreenCTM().d}})()");
await drag({x:pullAt.x,y:pullAt.y},{x:pullAt.x,y:pullAt.y-pullAt.dy});
await until(async()=> (await sketchPlan()).spaces[0].height===4.6,'extrusion after orbit');
await until(()=>js("document.querySelector('[data-action=studio-undo]')?.disabled===false"),'rotated undo ready');
await click('[data-action=studio-undo]');
await until(async()=> (await sketchPlan()).spaces[0].height===3.6,'undo rotated extrusion');

await screenshot('mass-orbit');
await click('[data-action="studio-mass-reset"]');
outcomes.push('Mass view rotates with Shift drag, zooms, retains its camera across views and preserves geometry');

await cdp('Page.navigate',{url:origin+'/#/home'});
await until(()=>js("!!document.querySelector('.work-portals')"),'two workspaces');
await screenshot('work-home');
const originalCount=(await state()).state.projects.length;
await click('.work-portals [href="#/final-new"]');
await until(()=>js("!!document.querySelector('#final-submit-form')"),'independent submission');
const uploadDoc=await cdp('DOM.getDocument');
const finalInput=await cdp('DOM.querySelector',{nodeId:uploadDoc.root.nodeId,selector:'#final-submit-form [type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:finalInput.nodeId,files:[dir+'/task.pdf']});
await js(`(()=>{const f=document.querySelector('#final-submit-form');f.elements.title.value='校园阅览亭 · 最终展板';f.elements.focus.value='请重点看入口与阅读区的关系。';f.requestSubmit()})()`);
await until(()=>js("document.querySelector('.pdf-tools output')?.textContent.includes('1 / 1')"),'submitted PDF rendered');
assert.equal((await state()).state.projects.length,originalCount);
const finalUrl=await js('location.href'),finalId=finalUrl.split('/').at(-1);
await click('[data-action="room-final-tab"][data-id="ai"]');
await click('[data-action="room-final-ai"]');
await until(()=>js("!!document.querySelector('.evaluation h3')"),'persisted AI result');
await click('[data-action="room-final-tab"][data-id="teacher"]');
assert.equal(await js("!!document.querySelector('[data-action=room-final-verdict]')"),false);
await screenshot('final-review-desktop');
await click('[data-action="room-final-invite"]');
await js(`(()=>{const f=document.querySelector('#room-invite-form');f.elements.email.value='faculty@example.test';f.requestSubmit()})()`);
await until(()=>js("!!document.querySelector('#room-invite-url')"),'teacher invitation');
const invitation=await js("document.querySelector('#room-invite-url').value");
const reg=await realFetch(origin+'/api/auth/register',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({email:'faculty@example.test',name:'测试教师',password:'faculty-password-123',confirmPassword:'faculty-password-123'})});
assert.equal(reg.status,201);const faculty=await reg.json();
await api('/api/auth/confirm-member','POST',{userId:faculty.user.id,confirmed:true});
async function switchCookie(value){await cdp('Network.setCookie',{name:value.split('=')[0],value:value.split('=').slice(1).join('='),url:origin,secure:false,httpOnly:true})}
await switchCookie(reg.headers.get('set-cookie').split(';')[0]);
await cdp('Page.navigate',{url:invitation});
await until(()=>js("!!document.querySelector('[data-action=room-final-verdict]')"),'teacher desk');
await until(()=>js("document.querySelector('.pdf-tools output')?.textContent.includes('1 / 1')"),'teacher PDF');
await js("document.querySelector('.pdf-sheet canvas').dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:document.querySelector('.pdf-sheet canvas').getBoundingClientRect().left+30,clientY:document.querySelector('.pdf-sheet canvas').getBoundingClientRect().top+40}))");
await js("document.querySelector('#room-comment-form textarea').value='请标明入口。';document.querySelector('#room-comment-form').requestSubmit()");
await until(()=>js("!!document.querySelector('.pdf-pins button')"),'PDF page pin saved');
await click('[data-action=room-final-verdict]');
await js("document.querySelector('#room-verdict-form textarea').value='体块清楚，请补入口详图。';document.querySelector('#room-verdict-form select').value='需补充';document.querySelector('#room-verdict-form').requestSubmit()");
await until(()=>js("document.querySelector('.desk-feedback')?.textContent.includes('需补充')"),'publish verdict');
await switchCookie(cookie);await cdp('Page.reload');
await until(()=>js("!!document.querySelector('[data-action=room-reply]')"),'student response');
await click('[data-action=room-reply]');
const replyDoc=await cdp('DOM.getDocument');
const replyFile=await cdp('DOM.querySelector',{nodeId:replyDoc.root.nodeId,selector:'[name=supplement]'});
await cdp('DOM.setFileInputFiles',{nodeId:replyFile.nodeId,files:[dir+'/task.pdf']});
await js("document.querySelector('#room-reply-form textarea').value='已补充入口说明。';document.querySelector('#room-reply-form').requestSubmit()");
await until(()=>js("!!document.querySelector('.evaluation blockquote a')"),'supplement visible');
const reviewed=(await api('/api/review-rooms/'+finalId)).room;
assert.equal(reviewed.verdict.decision,'需补充');assert.ok(reviewed.aiReview.comments.length);assert.equal(reviewed.comments[0].imagePoint.page,1);assert.equal(reviewed.comments[0].replies[0].files.length,1);
await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
assert.ok(await js('document.documentElement.scrollWidth<=innerWidth+1'));
await screenshot('final-review-mobile');
outcomes.push('Independent PDF submission, separate AI review, invited teacher page pin and verdict, student supplement, and mobile desk');


if(process.env.STUDIO_SKP_FIXTURE){
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:origin+'/#/final-new'});
  await until(()=>js("!!document.querySelector('#final-submit-form')"),'SKP submit form');
  const skpDoc=await cdp('DOM.getDocument'),skpInput=await cdp('DOM.querySelector',{nodeId:skpDoc.root.nodeId,selector:'#final-submit-form [type=file]'});
  await cdp('DOM.setFileInputFiles',{nodeId:skpInput.nodeId,files:[resolve(process.env.STUDIO_SKP_FIXTURE),dir+'/final-review.pdf']});
  await js("document.querySelector('#final-submit-form [name=title]').value='SketchUp 模型终评';document.querySelector('#final-submit-form').requestSubmit()");
  await until(()=>js("!!document.querySelector('#room-model canvas')"),'real SKP conversion and WebGL');
  const modelRoomId=await js("location.hash.split('/').at(-1)");
  const modelRoom=(await api('/api/review-rooms/'+modelRoomId)).room;
  const mf=modelRoom.version.snapshot.files[0];
  const oldSheet=modelRoom.version.snapshot.files[1];
  assert.equal(mf.type,'skp');assert.equal(mf.conversion.status,'ready');assert.ok(mf.conversion.resultId);
  assert.deepEqual(oldSheet.pdfPages.map(page=>page.page),[1,2]);
  await screenshot('final-skp');
  const original=(await realFetch(origin+'/api/review-rooms/'+modelRoomId+'/files/'+mf.id,{headers:{cookie}}));
  assert.equal(original.status,200);assert.equal((await original.arrayBuffer()).byteLength,(await readFile(process.env.STUDIO_SKP_FIXTURE)).length);
  await click('[data-action=room-final-invite]');
  await js("document.querySelector('#room-invite-form [name=email]').value='faculty@example.test';document.querySelector('#room-invite-form').requestSubmit()");
  await until(()=>js("!!document.querySelector('#room-invite-url')"),'SKP teacher invite');
  const modelInvite=await js("document.querySelector('#room-invite-url').value");
  await switchCookie(reg.headers.get('set-cookie').split(';')[0]);await cdp('Page.navigate',{url:modelInvite});
  await until(()=>js("!!document.querySelector('#room-model canvas')&&!!document.querySelector('[data-action=room-pin]')"),'teacher shared SKP');
  await click('[data-action=room-pin]');
  const spot=await js("(()=>{const r=document.querySelector('#room-model canvas').getBoundingClientRect();return {x:r.x+r.width*.5,y:r.y+r.height*.5}})()");
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...spot,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...spot,button:'left',clickCount:1});
  await until(()=>js("!!document.querySelector('#room-comment-form')"),'model surface pin');
  await js("document.querySelector('#room-comment-form textarea').value='模型空间请补充说明';document.querySelector('#room-comment-form').requestSubmit()");
  await until(()=>js("document.querySelector('.desk-feedback').textContent.includes('模型空间请补充说明')"),'saved model comment');
  await click('[data-action=room-final-verdict]');
  await js(`(()=>{const form=document.querySelector('#room-verdict-form');form.elements.decision.value='需修改';form.elements.text.value='V1 老师要求补充入口剖面';form.requestSubmit()})()`);
  await until(()=>js("document.querySelector('.desk-feedback').textContent.includes('V1 老师要求补充入口剖面')"),'V1 teacher verdict');
  await switchCookie(cookie);await cdp('Page.reload');
  await until(()=>js("!!document.querySelector('#room-model canvas')&&!!document.querySelector('[data-action=room-final-revise]')"),'owner model pin reload');
  const modelRoomPath='/api/review-rooms/'+modelRoomId,firstFinalVersion=modelRoom.version.id;
  const modelNote=(await api(modelRoomPath)).room.comments[0].point;
  assert.ok(modelNote.camera.position.length===3);assert.equal(modelNote.resultId,mf.conversion.resultId);assert.ok(modelNote.imageId);
  outcomes.push('Real SKP uploads without concept project, converts in browser, restores shared model and supports teacher surface annotations');

  releaseFinalReview=null;mode='final-pending';
  await click('[data-action="room-final-tab"][data-id="ai"]');
  await until(()=>js("!!document.querySelector('#room-model canvas')"),'model ready before first AI generation');
  await click('[data-action=room-final-ai]');
  await until(()=>!!releaseFinalReview,'V1 final AI has reached provider');
  await click('[data-action=room-final-revise]');
  await js(`(()=>{const form=document.querySelector('#room-final-revision-form');[...form.querySelectorAll('[name=keepFile]')].find(input=>input.value===${JSON.stringify(oldSheet.id)}).checked=false;form.elements.note.value='替换为包含修改平面的同名图纸，沿用旧模型供对照。'})()`);
  const reviseDom=await cdp('DOM.getDocument'),reviseInput=await cdp('DOM.querySelector',{nodeId:reviseDom.root.nodeId,selector:'#room-final-revision-form [name=files]'});
  await cdp('DOM.setFileInputFiles',{nodeId:reviseInput.nodeId,files:[dir+'/revision/final-review.pdf']});
  await js("document.querySelector('#room-final-revision-form').requestSubmit()");
  await until(()=>js("document.querySelector('#room-final-version')?.selectedOptions[0].textContent.startsWith('V2')"),'independent revised final submission');
  const v2Room=(await api(modelRoomPath+'?version=latest')).room;
  const revisedSheet=v2Room.version.snapshot.files.find(f=>f.type==='pdf');
  assert.equal(revisedSheet.name,oldSheet.name);assert.notEqual(revisedSheet.id,oldSheet.id);
  assert.equal(v2Room.version.snapshot.files[0].conversion.resultId,mf.conversion.resultId);
  releaseFinalReview();mode='ok';
  await until(async()=> (await api(modelRoomPath)).room.aiReview?.comments[0].page===2,'V1 AI response stays with original evidence page');
  await click('[data-action="room-final-tab"][data-id="ai"]');
  assert.ok(await js("document.querySelector('.desk-feedback').textContent.includes('此版暂无 AI 点评')"));
  assert.equal((await api(modelRoomPath+'?version=latest')).room.verdict,undefined);
  await click('[data-action=room-final-compare]');
  await until(()=>js("!!document.querySelector('#room-model canvas')&&!!document.querySelector('#final-reference-model canvas')"),'current and earlier model render side by side');
  await screenshot('final-version-comparison');
  await click('[data-action=room-final-compare]');

  await switchCookie(reg.headers.get('set-cookie').split(';')[0]);await cdp('Page.reload');
  await until(()=>js("document.querySelector('#room-final-version')?.selectedOptions[0].textContent.startsWith('V2')&&!!document.querySelector('[data-action=room-final-verdict]')"),'teacher defaults to newest submission');
  assert.ok(await js("document.querySelector('.desk-feedback').textContent.includes('待复核')"));
  await click('[data-action=room-final-verdict]');
  await js(`(()=>{const form=document.querySelector('#room-verdict-form');form.elements.text.value='V2 老师已确认修改';form.requestSubmit()})()`);
  await until(()=>js("document.querySelector('.desk-feedback').textContent.includes('V2 老师已确认修改')"),'V2 teacher verdict');
  const pickFinalVersion=async id=>{
    await js(`(()=>{const el=document.querySelector('#room-final-version');el.value=${JSON.stringify(id)};el.dispatchEvent(new Event('change'))})()`);
    await until(()=>js(`document.querySelector('#room-final-version')?.value===${JSON.stringify(id)}&&!document.querySelector('#room-final-version')?.disabled`),'select recorded final version');
  };
  await pickFinalVersion(firstFinalVersion);
  await click('[data-action="room-final-tab"][data-id="ai"]');
  await click('[data-action=room-final-ai-source]');
  await until(()=>js("document.querySelector('.pdf-tools output')?.textContent.includes('2 / 2')"),'AI evidence opens the exact original PDF page');
  const downloadFinal=async number=>{
    const name='SketchUp 模型终评-V'+number+'-评阅档案.html';
    await click('[data-action=room-export]');
    await until(async()=> (await readdir(dir+'/exports')).includes(name),'download final archive V'+number);
    return readFile(dir+'/exports/'+name,'utf8');
  };
  const firstArchive=await downloadFinal(1);
  assert.match(firstArchive,/V1 老师要求补充入口剖面/);assert.match(firstArchive,/教师意见 1 的视角/);
  assert.match(firstArchive,/第 2 页提取文字/);assert.match(firstArchive,/data:image\/jpeg;base64,/);
  assert.doesNotMatch(firstArchive,/V2 老师已确认修改/);
  await pickFinalVersion(v2Room.version.id);
  const secondArchive=await downloadFinal(2);
  await click('[data-action=room-compare-drawings]');
  await until(()=>js("document.querySelectorAll('[data-compare-picture] img').length===2"),'both PDF revisions display');
  await js("(()=>{const e=document.querySelector('[data-compare-side=other] [data-compare-page]');e.value='2';e.dispatchEvent(new Event('change'));})()");
  await until(()=>js("document.querySelector('[data-compare-overlay]')?.disabled===false"),'paired pages can overlay');
  await click('[data-compare-overlay]');
  assert.equal(await js("document.querySelector('[data-overlay-scroll]').hidden"),false);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape'});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape'});
  await until(()=>js("!document.querySelector('#review-drawing-compare')"),'drawing comparison modal closes');
  outcomes.push('Two submitted PDF versions render side by side, pair pages, and switch to an overlay');
  assert.match(secondArchive,/V2 老师已确认修改/);assert.match(secondArchive,/此版暂无 AI 点评/);
  assert.doesNotMatch(secondArchive,/V1 老师要求补充入口剖面|第 2 页提取文字/);
  await switchCookie(cookie);await cdp('Page.reload');
  await until(()=>js("!!document.querySelector('[data-action=room-final-revise]')"),'student restored before returning to concept work');
  outcomes.push('Versioned final review keeps delayed V1 AI, page-two evidence and teacher notes with V1, shows V2 separately, compares SKP and downloads both offline archives');
}

// The source is a real uploaded PDF and the same confirmed quantity is read by each workspace.
await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
await cdp('Page.navigate',{url:origin+'/#/projects'});
await until(()=>js(`!!document.querySelector('[data-action="new-project"]')`),'requirements project list');
await click('[data-action="new-project"]');
await until(()=>js(`!!document.querySelector('.studio')`),'new requirements studio');
pid=await js(`location.hash.split('/')[2]`);
await settled();
const requirementDoc=await cdp('DOM.getDocument');
const requirementPdf=await cdp('DOM.querySelector',{nodeId:requirementDoc.root.nodeId,selector:'#studio-file-input'});
await cdp('DOM.setFileInputFiles',{nodeId:requirementPdf.nodeId,files:[dir+'/task.pdf']});
await until(()=>js(`!!document.querySelector('.studio-file-list [data-action="studio-edit-requirement"]')`),'material source shortcut');
await click('.studio-file-list [data-action="studio-edit-requirement"]');
await click('[data-read-source]');
await until(()=>js(`[...document.querySelectorAll('[data-requirement-candidates] button')].some(b=>b.textContent.includes('Reading room 2 rooms'))`),'explicit PDF requirement candidate');
await js(`[...document.querySelectorAll('[data-requirement-candidates] button')].find(b=>b.textContent.includes('Reading room 2 rooms')).click()`);
assert.equal(await js(`document.querySelector('#studio-requirement-form').elements.confirmed.checked`),false);
assert.equal(await js(`document.querySelector('[data-requirement-total]').textContent`),'需求合计 120 ㎡');
const previewBounds=await js(`(()=>{const node=document.querySelector('.requirement-preview');node.scrollIntoView({block:'center'});const {x,y,width,height}=node.getBoundingClientRect();return {x,y,width,height}})()`);
await drag({x:previewBounds.x+previewBounds.width*.2,y:previewBounds.y+previewBounds.height*.16},{x:previewBounds.x+previewBounds.width*.65,y:previewBounds.y+previewBounds.height*.32});
await js(`(()=>{const form=document.querySelector('#studio-requirement-form');form.elements.confirmed.checked=true;form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.program[0]?.area===60,'confirmed requirement writes reference area');
await settled();
const reading=(await p()).workflow.program[0];
assert.equal(reading.spec.source.page,1);
assert.ok(reading.spec.source.region?.width>0);
assert.equal(reading.spec.confirmation,'confirmed');
await click('[data-action="studio-place-requirement"]');
await until(async()=>await count()===1,'place room by requirement ID');await settled();
await click('[data-action="studio-locate-issue"]');
assert.equal(await js(`document.querySelectorAll('[data-located-space]').length`),1);
await click('[data-action="studio-place-requirement"]');
await until(async()=>await count()===2,'place second room');await settled();
assert.equal(await js(`document.querySelectorAll('[data-action="studio-locate-issue"]').length`),0);
const requirementsProject=await p(), requirementsOption=requirementsProject.workflow.options[0].id;
const studioRequirementsHash='#/studio/'+pid+'/'+requirementsOption;
await js(`location.hash='#/layout/'+${JSON.stringify(pid)}+'/'+${JSON.stringify(requirementsOption)}`);
await until(()=>js(`document.querySelector('.sp-program')?.textContent.includes('合计 120 ㎡')`),'shared requirement total in detailed layout');
await js(`location.hash=${JSON.stringify(studioRequirementsHash)}`);
await until(()=>js(`!!document.querySelector('.studio')`),'return to requirement canvas');
await click('[data-action="studio-drawer"][data-panel="share"]');
await js(`document.querySelector('#studio-share-form').requestSubmit()`);
await until(()=>js(`document.querySelector('.dw-report')?.textContent.includes('功能面积合计 120 m²')`),'fixed report total');
assert.ok(await js(`document.querySelector('.dw-report').textContent.includes('Reading room 2 rooms, total 120 m2')`));
const fixedRequirement=(await p()).versions[0];
assert.equal(fixedRequirement.snapshot.workflow.program[0].spec.source.quote,'Reading room 2 rooms, total 120 m2');
const currentRequirements=await state(),oldRequirements=structuredClone(currentRequirements.state);
delete oldRequirements.projects.find(row=>row.id===pid).workflow.program[0].spec;
const oldRequirementsWrite=await realFetch(origin+'/api/state',{method:'PUT',headers:{Origin:origin,cookie,'Content-Type':'application/json','X-Plan-Geometry':'3','X-Plan-Underlay':'1','X-Plan-Views':'1','X-Plan-Lineage':'1','If-Match':currentRequirements.etag},body:JSON.stringify(oldRequirements)});
assert.equal(oldRequirementsWrite.status,409);
const frozenRequirementRoom=await js(`location.hash`);
await js(`location.hash=${JSON.stringify(studioRequirementsHash)}`);
await until(()=>js(`!!document.querySelector('.studio')`),'reimport source on the same project');
if(!await js(`!!document.querySelector('.studio-drawer [data-action="studio-edit-requirement"]')`)){
  await click('[data-action="studio-drawer"][data-panel="requirements"]');
}
await click('.studio-drawer [data-action="studio-edit-requirement"]:not([data-id])');
await js(`(()=>{const select=document.querySelector('#studio-requirement-form').elements.sourceFileId;select.selectedIndex=1;select.dispatchEvent(new Event('change'))})()`);
await click('[data-read-source]');
await until(()=>js(`[...document.querySelectorAll('[data-requirement-candidates] button')].some(b=>b.textContent.startsWith('更新已有条目'))`),'existing requirement diff');
await js(`[...document.querySelectorAll('[data-requirement-candidates] button')].find(b=>b.textContent.startsWith('更新已有条目')).click()`);
assert.equal(await js(`document.querySelector('#studio-requirement-form').dataset.id`),reading.id);
await js(`(()=>{const form=document.querySelector('#studio-requirement-form');form.elements.areaBasis.value='each';form.elements.confirmed.checked=true;form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.program[0].area===120,'edit source to per-room basis');
await settled();
assert.equal((await p()).workflow.program.length,1);
assert.ok((await p()).workflow.options[0].plan.spaces.every(s=>s.programId===reading.id));
await js(`location.hash=${JSON.stringify(frozenRequirementRoom)}`);
await until(()=>js(`document.querySelector('.dw-report')?.textContent.includes('功能面积合计 120 m²')`),'old requirement report remains fixed');
outcomes.push('Upload task PDF, select and confirm a sourced requirement, place and locate rooms, verify 120 m² across layout and fixed review, block stale writes');
await js(`location.hash=${JSON.stringify(studioRequirementsHash)}`);
await until(()=>js(`!!document.querySelector('#studio-chat-form')`),'compare studio');
await settled();
mode='ok';
const callsBeforeCompare=modelCalls;
const originalPlan=structuredClone((await p()).workflow.options[0].plan);
await chat('按这个任务书增加两个适合交流和学习的空间');
await until(()=>js(`document.querySelector('[data-action="studio-preview-mode"]')?.disabled===false`),'AI preview for copy');
await click('[data-action="studio-preview-mode"]');
await until(()=>js(`document.querySelector('[data-action="studio-accept-preview"]')?.textContent==='采用到副本'&&!document.querySelector('[data-action="studio-accept-preview"]').disabled`),'copy preview ready');
assert.equal((await p()).workflow.options.length,1);
await click('[data-action="studio-accept-preview"]');
await until(async()=> (await p()).workflow.options.length===2,'adopt AI actions into a copy');await settled();
const comparedOptions=(await p()).workflow.options, copyId=comparedOptions[1].id;
assert.deepEqual(comparedOptions[0].plan,originalPlan);
assert.equal(comparedOptions[1].plan.spaces.length,originalPlan.spaces.length+2);
assert.equal(modelCalls,callsBeforeCompare+1);
await until(()=>js(`document.querySelector('[data-action="studio-undo"]')?.disabled===false`),'copy undo control ready');
await click('[data-action="studio-undo"]');
await until(async()=> (await p()).workflow.options.length===1,'undo AI copy in one step');await settled();
await click('[data-action="studio-redo"]');
await until(async()=> (await p()).workflow.options[1]?.id===copyId,'redo restores the same copy');await settled();
await click('[data-action="studio-compare"]');
await until(()=>js(`!!document.querySelector('.studio-comparison')`),'open comparison');
const compareBoxes=()=>js(`[...document.querySelectorAll('[data-compare-side] svg')].map(svg=>svg.getAttribute('viewBox'))`);
let boxes=await compareBoxes();assert.equal(boxes.length,2);assert.equal(boxes[0],boxes[1]);
await click('[data-action="studio-compare-space"]');
assert.equal(await js(`document.querySelectorAll('.studio-comparison-panes .sp-space.selected').length`),2);
await click('[data-action="studio-compare-view"][data-value="axon"]');
boxes=await compareBoxes();assert.equal(boxes[0],boxes[1]);
await screenshot('studio-option-comparison');
await js(`(()=>{const form=document.querySelector('#studio-compare-choice');form.elements.optionId.value=${JSON.stringify(copyId)};form.elements.reason.value='副本保留原阅览区，新增可共享空间。';form.requestSubmit()})()`);
await until(async()=> (await p()).workflow.compareWithId===comparedOptions[0].id,'persist comparison and reasoning');
await click('[data-action="studio-close-compare"]');
await click('[data-action="studio-drawer"][data-panel="share"]');
await js(`document.querySelector('#studio-share-form').requestSubmit()`);
await until(()=>js(`document.querySelector('.dw-report')?.textContent.includes('同尺度方案对照')`),'fixed report includes comparison');
assert.ok(await js(`document.querySelector('.dw-report').textContent.includes('副本保留原阅览区')`));
outcomes.push('Try AI changes in an independent copy, undo/redo once, compare synced plan/mass and save reasoning to a fixed report');
const conceptRoomHash=await js('location.hash'),conceptRoomPath='/api/review-rooms/'+conceptRoomHash.split('/')[2];
const originalReview=(await api(conceptRoomPath)).room.version;
await js(`(()=>{const form=document.querySelector('#room-invite-form');form.elements.email.value='faculty@example.test';form.requestSubmit()})()`);
await until(()=>js(`!!document.querySelector('#room-invite-url')`),'concept teacher invitation');
const conceptInvite=await js(`document.querySelector('#room-invite-url').value`);
const facultyCookie=reg.headers.get('set-cookie').split(';')[0];
await switchCookie(facultyCookie);await cdp('Page.navigate',{url:conceptInvite});
await until(()=>js(`!!document.querySelector('[data-action=room-comment]')`),'concept reviewer desk');
await click('[data-action="room-material"][data-id="concept-plan"]');
const roomPoint=await js(`(()=>{
  const el=document.querySelector('[data-room-concept-canvas] .sp-space rect');
  el.scrollIntoView({block:'center'});
  const bounds=el.getBoundingClientRect();
  return {x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2};
})()`);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...roomPoint,button:'left',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...roomPoint,button:'left',clickCount:1});
await until(()=>js(`!!document.querySelector('#room-comment-form')`),'located plan question');
await js(`(()=>{const form=document.querySelector('#room-comment-form');form.elements.text.value='请在阅览区旁补一处缓冲空间。';form.requestSubmit()})()`);
await until(()=>js(`!!document.querySelector('[data-action=room-locate]')`),'teacher posted original question');
const question=(await api(conceptRoomPath)).room.comments[0];
assert.equal(question.anchor.kind,'plan');assert.equal(question.versionId,originalReview.id);assert.ok(question.anchor.spaceId);

await switchCookie(cookie);await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('[data-action=room-read-tasks]')`),'student has an unread task');
await click('[data-action=room-read-tasks]');
await until(()=>js(`!document.querySelector('[data-action=room-read-tasks]')`),'student read state saved');
await js(`location.hash=${JSON.stringify(studioRequirementsHash)}`);
await until(()=>js(`!!document.querySelector('[data-action=studio-add]')`),'open private draft');
await settled();
const beforeRevision=await count();
await click('[data-action=studio-add]');await until(async()=>await count()===beforeRevision+1,'student edits private draft');await settled();
assert.equal((await api(conceptRoomPath)).room.versions.length,1);
await js(`location.hash=${JSON.stringify(conceptRoomHash)}`);
await until(()=>js(`!!document.querySelector('[data-action=room-share-revision]')`),'return to discussion');
await click('[data-action=room-share-revision]');
await js(`(()=>{const form=document.querySelector('#room-capture-revision-form');form.elements.label.value='入口缓冲改稿';form.elements.note.value='增加缓冲空间，保留阅览区位置。';form.requestSubmit()})()`);
await until(()=>js(`document.querySelector('#room-concept-version')?.selectedOptions[0]?.textContent.includes('入口缓冲改稿')`),'shared fixed revised draft');
const revisionId=await js(`document.querySelector('#room-concept-version').value`);
assert.notEqual(revisionId,originalReview.id);
await click('[data-action=room-reply]');
await js(`(()=>{const form=document.querySelector('#room-reply-form');form.elements.responseVersionId.value=${JSON.stringify(revisionId)};form.elements.responseVersionId.dispatchEvent(new Event('change'))})()`);
await until(()=>js(`!document.querySelector('[data-response-option]')?.hidden`),'revised drawing alignment');
await js(`(()=>{const form=document.querySelector('#room-reply-form');form.elements.text.value='已新增一个缓冲空间，下一轮细化围合。';form.elements.decision.value='partial';form.requestSubmit()})()`);
await until(()=>js(`!!document.querySelector('[data-action=room-locate-reply]')`),'student posts evidence for verification');
const revisionReply=(await api(conceptRoomPath)).room.comments[0].replies[0];
assert.equal(revisionReply.responseVersionId,revisionId);
assert.deepEqual(revisionReply.responseAnchor.view,question.anchor.view);

await switchCookie(facultyCookie);await cdp('Page.reload');
await until(()=>js(`!!document.querySelector('[data-action=room-resolve][data-status="已完成"]')`),'only original reviewer can verify');
const checkLocation=async version=>{
  await until(()=>js(`!!document.querySelector('[data-room-anchor-pin]')&&document.querySelector('#room-concept-version').value===${JSON.stringify(version)}`),'fixed version with restored plan annotation');
  assert.equal(await js(`document.querySelector('[data-room-concept-canvas] svg').getAttribute('viewBox')`),question.anchor.view.viewBox.join(' '));
};
await click('[data-action=room-locate]');await checkLocation(originalReview.id);
await click('[data-action=room-locate-reply]');await checkLocation(revisionId);
await screenshot('concept-revision-review');
await click('[data-action=room-resolve][data-status="已完成"]');
await until(async()=> (await api(conceptRoomPath)).room.comments[0].status==='已完成','teacher closes the revision task');
await click('[data-action="room-concept-mode"][data-value="mass"]');
await click('[data-action="room-concept-turn"][data-value="1"]');
const reviewRoofPoint=await js(`(()=>{
  const roof=document.querySelector('[data-room-concept-canvas] [data-roof]');
  roof.scrollIntoView({block:'center'});
  const box=roof.getBBox(),point=new DOMPoint(box.x+box.width/2,box.y+box.height/2).matrixTransform(roof.getScreenCTM());
  return {x:point.x,y:point.y};
})()`);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...reviewRoofPoint,button:'left',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...reviewRoofPoint,button:'left',clickCount:1});
await until(()=>js(`!!document.querySelector('#room-comment-form')`),'pin a rotated roof');
await js(`(()=>{const form=document.querySelector('#room-comment-form');form.elements.text.value='请说明轴测图中新空间的高度。';form.requestSubmit()})()`);
await until(()=>js(`document.querySelectorAll('[data-action=room-locate]').length===2`),'rotated mass anchor published');
const roofQuestion=(await api(conceptRoomPath)).room.comments[1];
assert.equal(roofQuestion.anchor.kind,'mass');assert.equal(roofQuestion.versionId,revisionId);
assert.ok(roofQuestion.anchor.xyz[2]>0);
assert.ok(Math.abs(roofQuestion.anchor.view.camera.yaw-5*Math.PI/12)<1e-9);
await cdp('Page.reload');
const roofLink=`[data-action=room-locate][data-id="${roofQuestion.id}"]`;
await until(()=>js(`!!document.querySelector(${JSON.stringify(roofLink)})`),'mass question after reload');
await click(roofLink);
await until(()=>js(`!!document.querySelector('[data-room-anchor-pin]')&&document.querySelector('[data-action="room-concept-mode"][data-value="mass"]').getAttribute('aria-pressed')==='true'`),'original rotated mass view restored');
assert.equal(await js(`document.querySelector('[data-room-concept-canvas] svg').getAttribute('viewBox')`),roofQuestion.anchor.view.viewBox.join(' '));
outcomes.push('Teacher pins the plan, student shares and attaches a fixed revision, original teacher verifies both versions, and a rotated roof annotation reopens at its saved view');
await switchCookie(cookie);
await app.close();
app=await createStudioServer({dataDir:dir,origin,bootstrapToken:token,publicDir:resolve('dist/public'),env:{STUDIO_READ_ONLY:'1'}});
await new Promise(resolve=>app.server.listen(3187,resolve));
await cdp('Page.navigate',{url:origin+'/?qa=read-only'+studioRequirementsHash});
await until(()=>js(`document.querySelector('[data-save-conflict]:not([hidden])')?.textContent.includes('只读模式')&&!!document.querySelector('#studio-project-name')`),'existing studio opens in candidate read-only mode');
const beforePause=(await p()).name;
assert.equal(await js(`document.querySelector('#studio-project-name').value`),beforePause);
await js(`(()=>{const field=document.querySelector('#studio-project-name');field.value='开放写入后恢复的试点工作稿';field.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await until(()=>js(`document.querySelector('[data-save-conflict]:not([hidden])')?.textContent.includes('修改已保存在本机')&&!document.querySelector('[data-save-conflict] [data-action=download-draft]').hidden`),'paused work stays in browser and can be downloaded');
assert.equal((await p()).name,beforePause);
await app.close();
app=await createStudioServer({dataDir:dir,origin,bootstrapToken:token,publicDir:resolve('dist/public'),env:{STUDIO_READ_ONLY:'0',HOUSE_AI_OPENAI_API_KEY:housePilotKey,HOUSE_AI_OPENAI_MODEL:''}});
await new Promise(resolve=>app.server.listen(3187,resolve));
await click('[data-save-conflict] [data-action=retry-save]');
await until(async()=> (await p()).name==='开放写入后恢复的试点工作稿','same browser tab can retry the retained draft after writes reopen');
await settled();assert.ok(await js(`document.querySelector('[data-save-conflict]').hidden`));
outcomes.push('Upgrade in read-only mode keeps the old cloud draft readable and the pending browser draft survives reopening writes');
// Verify the new directory actions and the complete two-account mentor workflow.
await until(()=>js("!!document.querySelector('[data-canvas-history]')"),'canvas history group');
assert.equal(await js("document.querySelector('[data-canvas-history]').open"),false);
await click('[data-canvas-history] summary');
assert.equal(await js("document.querySelector('[data-canvas-history]').open"),true);
await click('[data-canvas-history] summary');
await until(()=>js("!!document.querySelector('[data-action=studio-first-requirement]')"),'first requirement shortcut');
await click('[data-action=studio-first-requirement]');
assert.equal(await js("document.activeElement.hasAttribute('data-first-requirement')"),true);
assert.ok(await js("document.activeElement.textContent.includes('按这个任务书增加两个适合交流和学习的空间')"));
outcomes.push('Canvas records open and close on demand and the first requirement has a direct shortcut');
await click('[data-first-requirement] [data-action=studio-favorite]');
await until(()=>js("document.querySelector('[data-first-requirement]').dataset.favorite==='true'"),'favorite retained design request');
await js("(()=>{const field=document.querySelector('#studio-history-query');field.value='系统不会命中这一串';field.dispatchEvent(new Event('input'));})()");
assert.ok(await js("!document.querySelector('[data-history-empty]').hidden"));
await click('[data-action=studio-first-requirement]');
assert.ok(await js("!document.querySelector('[data-first-requirement]').hidden"));
outcomes.push('Favorite and search preserve the original design request and its direct shortcut');

await js("location.hash='#/projects'");
const draftRow='a[href="#/studio/'+pid+'"]';
const draftActions='.work-list-item:has('+draftRow+') .work-actions';
await until(()=>js(`!!document.querySelector(${JSON.stringify(draftActions)})`),'draft quick menu');
const draftVersionCount=(await p()).versions.length;
await click(draftActions+' summary');
await screenshot('draft-quick-actions');
await click(draftActions+' [data-action=draft-snapshot]');
await js("document.querySelector('#draft-quick-form').requestSubmit()");
await until(async()=> (await p()).versions.length===draftVersionCount+1,'draft snapshot from directory');
await until(()=>js("!document.querySelector('#draft-quick-form')"),'draft version modal closes');
await click(draftActions+' summary');
await click(draftActions+' [data-action=draft-trash]');
await js("document.querySelector('#draft-quick-form').requestSubmit()");
await until(()=>js(`!document.querySelector(${JSON.stringify(draftRow)})`),'archived draft leaves current list');
await click('[href="#/projects/trash"]');
const restoreDraft='[data-action=draft-restore][data-id="'+pid+'"]';
await until(()=>js(`!!document.querySelector(${JSON.stringify(restoreDraft)})`),'draft restore menu');
await click('.work-list-item:has('+restoreDraft+') summary');
await click(restoreDraft);
await until(async()=>!(await p()).trashedAt,'restoring draft retains versions');
assert.equal((await p()).versions.length,draftVersionCount+1);
outcomes.push('Draft row saves a version, moves to trash and restores with its version intact');

await switchCookie(reg.headers.get('set-cookie').split(';')[0]);
await cdp('Page.navigate',{url:origin+'/account'});
await until(()=>js("document.querySelector('[data-make-mentor-code]')?.disabled===false&&document.querySelector('#identity-name')?.textContent==='测试教师'"),'confirmed teacher account');
await click('#mentor-settings summary');
await click('[data-make-mentor-code]');
await until(()=>js("document.querySelector('#own-mentor-code')?.value.length===40"),'teacher connection code');
const mentorCode=await js("document.querySelector('#own-mentor-code').value");
await switchCookie(cookie);
await cdp('Page.reload');
await until(()=>js("document.querySelector('#identity-name')?.textContent==='测试学生'"),'student account');
await js(`(()=>{const form=document.querySelector('#connect-mentor-form');form.elements.code.value=${JSON.stringify(mentorCode)};form.requestSubmit()})()`);
await until(()=>js("document.querySelector('[data-mentor-list]')?.textContent.includes('测试教师')"),'student mentor list');
await cdp('Page.navigate',{url:finalUrl});
await until(()=>js("!!document.querySelector('[data-action=room-final-invite]')"),'student review desk');
await click('[data-action=room-final-invite]');
await until(()=>js("document.querySelector('#invite-mentor')?.options.length===2"),'populated mentor picker');
assert.equal(await js("document.querySelector('#invite-mentor').options[1].text"),'测试教师');
await js("(()=>{const picker=document.querySelector('#invite-mentor');picker.selectedIndex=1;picker.dispatchEvent(new Event('change'));})()");
assert.equal(await js("document.querySelector('#room-invite-form').elements.email.disabled"),true);
await js("document.querySelector('#room-invite-form').requestSubmit()");
await until(()=>js("!!document.querySelector('#room-invite-url')"),'account-bound mentor invitation');
const mentorInvitation=await js("document.querySelector('#room-invite-url').value");
await switchCookie(reg.headers.get('set-cookie').split(';')[0]);
await cdp('Page.navigate',{url:mentorInvitation});
await until(()=>js("!!document.querySelector('[data-action=room-final-verdict]')"),'mentor joins as reviewer');
outcomes.push('Teacher shares a connection code, student selects the saved mentor without filling email, and the mentor joins via the bound invitation');

await switchCookie(cookie);
await cdp('Page.navigate',{url:origin+'/#/finals'});
const finalActions='.work-list-item:has(a[href="#/final/'+finalId+'"]) .work-actions';
await until(()=>js(`!!document.querySelector(${JSON.stringify(finalActions)})`),'final quick menu');
assert.equal(await js("document.querySelector('.work-heading h1').textContent"),'作品评阅');
await cdp('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dir});
await click(finalActions+' summary');
await click(finalActions+' [data-action=room-final-quick-export]');
await until(async()=> (await readdir(dir)).some(name=>name.endsWith('档案.html')),'quick export creates a downloaded archive');
await click(finalActions+' summary');
await click(finalActions+' [data-action=room-final-trash]');
await js("document.querySelector('#room-final-trash-form').requestSubmit()");
await until(async()=> (await api('/api/review-rooms')).rooms.find(r=>r.id===finalId)?.trashedAt,'archive submitted work');
await click('[href="#/finals/trash"]');
const restoreWork='[data-action=room-final-restore][data-id="'+finalId+'"]';
await until(()=>js(`!!document.querySelector(${JSON.stringify(restoreWork)})`),'final restore menu');
await click('.work-list-item:has('+restoreWork+') summary');
await click(restoreWork);
await until(async()=> !(await api('/api/review-rooms')).rooms.find(r=>r.id===finalId)?.trashedAt,'restore submitted work');
await switchCookie(reg.headers.get('set-cookie').split(';')[0]);
await cdp('Page.navigate',{url:finalUrl});
await until(()=>js("!!document.querySelector('[data-action=room-final-verdict]')"),'teacher regains access to restored work');
outcomes.push('Standalone work quick actions export, archive and restore the existing submission and teacher access');

// Exercise the production entry points that changed in the follow-up roadmap.
await switchCookie(cookie);
await cdp('Page.navigate',{url:origin+'/?qa=roadmap#/projects'});
await until(()=>js("!!document.querySelector('[data-action=new-project]')"),'roadmap draft list');
await click('[data-action=new-project]');
await until(()=>js("!!document.querySelector('.studio-canvas-welcome [data-action=studio-add]')"),'prominent blank-canvas action');
const roadmapDraftId=await js("location.hash.split('/')[2]");
await click('.studio-canvas-welcome [data-action=studio-add]');
await settled();
await until(()=>js("!!document.querySelector('#studio-space-width')"),'dimension in selected space tools');
await js("(()=>{const e=document.querySelector('#studio-space-width');e.value='6';e.dispatchEvent(new Event('change'));})()");
await until(()=>js("document.querySelector('.studio-space-target')?.textContent.includes('24 ㎡')"),'direct width recalculates area');
await click('[data-action=studio-drawer][data-panel=layers]');
await click('[data-studio-layer=spaces]');
assert.equal(await js("document.querySelectorAll('#studio-canvas .sp-space').length"),0);
assert.ok(await js("document.querySelector('.studio-metric-bar').textContent.includes('24')"));
await click('[data-studio-layer=spaces]');
outcomes.push('Selected-space dimensions recalculate floor area and hiding a layer leaves the measurement intact');
const freshDraft=()=>state().then(r=>r.state.projects.find(row=>row.id===roadmapDraftId));
assert.equal((await freshDraft()).versions.length,0);
await js("location.hash='#/final-new'");
await until(()=>js("!!document.querySelector('.final-import summary')"),'visible draft import');
await click('.final-import summary');
await js(`(()=>{const select=document.querySelector('[data-import-project]');select.value=${JSON.stringify(roadmapDraftId)};select.dispatchEvent(new Event('change'))})()`);
await until(()=>js("!document.querySelector('[data-import-capture]').hidden"),'capture an autosaved draft');
await click('[data-import-save]');
await until(()=>js("!!document.querySelector('#final-submit-form').elements.source.value"),'select newly saved snapshot');
assert.equal((await freshDraft()).versions.length,1);
assert.ok(await js("document.querySelector('#final-submit-form').elements.files.disabled"));
await screenshot('roadmap-draft-import-desktop');
await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
assert.ok(await js("document.documentElement.scrollWidth<=innerWidth"));
await screenshot('roadmap-draft-import-mobile');
await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
await js("(()=>{const form=document.querySelector('#final-submit-form');form.elements.title.value='从阶段草稿导入';form.requestSubmit()})()");
await until(()=>js("document.querySelector('.final-desk h1')?.textContent==='从阶段草稿导入'"),'independent final from imported plan');
const roadmapRoom=await js("location.hash.split('/')[2]");
assert.equal((await api('/api/review-rooms/'+roadmapRoom)).room.version.snapshot.drawing.plan.spaces.length,1);
outcomes.push('An autosaved concept draft becomes an explicit immutable snapshot and imports into a separate submission on desktop and mobile');

await click('[data-action=room-final-invite]');
await until(()=>js("document.querySelector('#invite-mentor')?.options.length===2"),'mentor selectable for inbox');
await js("(()=>{const form=document.querySelector('#room-invite-form');form.elements.mentorId.selectedIndex=1;form.elements.mentorId.dispatchEvent(new Event('change'));form.requestSubmit()})()");
await until(()=>js("!!document.querySelector('#room-invite-url')"),'bound invitation saved');
await switchCookie(reg.headers.get('set-cookie').split(';')[0]);
await cdp('Page.navigate',{url:origin+'/?qa=teacher-inbox#/finals/received'});
await until(()=>js("!!document.querySelector('[data-action=room-accept-invitation]')"),'teacher sees pending invitation before the work');
assert.equal(await js("document.querySelector('.work-page').textContent.includes('从阶段草稿导入')"),false);
await click('[data-action=room-accept-invitation]');
await until(()=>js("document.querySelector('.final-desk h1')?.textContent==='从阶段草稿导入'"),'teacher accepts from inbox');
outcomes.push('A verified mentor accepts a pending invite in their inbox and only then reads the work');

await js("location.hash='#/course'");
await until(()=>js("!!document.querySelector('#course-template-form')"),'teacher template editor');
await js("(()=>{const f=document.querySelector('#course-template-form');f.elements.name.value='阅览亭任务模板';f.elements.brief.value='提交设计展板并说明入口关系。';f.elements.materials.value='SKP 或 PDF';f.requestSubmit();})()");
await until(()=>js("!!document.querySelector('.course-template-row a')"),'teacher publishes template');
const templateLink=await js("document.querySelector('.course-template-row a').href");
await switchCookie(cookie);
await cdp('Page.navigate',{url:templateLink.replace('/#/','/?qa=resume#/')});
await until(()=>js("document.querySelector('#final-submit-form')?.elements.courseTemplateId.value"),'student opens task link');
await writeFile(dir+'/selected-pages.pdf',pdfFixture(Array.from({length:12},()=>taskPage)));
const resumeDoc=await cdp('DOM.getDocument');
const resumeInput=await cdp('DOM.querySelector',{nodeId:resumeDoc.root.nodeId,selector:'#final-submit-form [type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:resumeInput.nodeId,files:[dir+'/selected-pages.pdf']});
await js(`(()=>{const original=window.fetch;window.fetch=(path,options)=>String(path)==='/api/review-rooms'&&options?.method==='POST'
  ?Promise.resolve(new Response(JSON.stringify({error:'临时断网测试'}),{status:503,headers:{'Content-Type':'application/json'}})):original(path,options);
 const f=document.querySelector('#final-submit-form');f.elements.title.value='恢复上传后的课程作品';f.requestSubmit();})()`);
await until(()=>js("document.querySelector('#final-submit-form output')?.textContent.includes('临时断网测试')"),'only final confirmation interrupted');
const uploadedBeforeReload=await js("document.querySelector('#final-submit-form').resume.materials()[0].id");
const restoreTimeOrigin=await js('performance.timeOrigin');
await cdp('Page.reload');
await until(()=>js('performance.timeOrigin!=='+restoreTimeOrigin),'new document loaded');
await until(()=>js("document.querySelector('#final-submit-form')?.elements.courseTemplateId.value&&document.querySelector('[data-uploaded-materials]')?.textContent.includes('selected-pages.pdf')"),'reload retains already uploaded original');
assert.equal(await js("document.querySelector('#final-submit-form').elements.title.value"),'恢复上传后的课程作品');
await js("document.querySelector('#final-submit-form').requestSubmit()");
await until(()=>js("document.querySelector('.final-desk h1')?.textContent==='恢复上传后的课程作品'"),'submit recovered file');
const resumedRoomId=await js("location.hash.split('/')[2]");
const resumedRoom=await api('/api/review-rooms/'+resumedRoomId);
assert.equal(resumedRoom.room.version.snapshot.files[0].id,uploadedBeforeReload);
assert.equal(resumedRoom.room.course.name,'阅览亭任务模板');
outcomes.push('Course submission resumes after reload using the same original file and its immutable task template');
await click('[data-action=room-final-tab][data-id=ai]');
await click('[data-action=room-ai-select]');
await js("(()=>{const f=document.querySelector('#room-ai-selection-form');f.querySelector('[data-ai-pages]').value='12';f.requestSubmit();})()");
await until(()=>js("!!document.querySelector('[data-action=room-final-ai-source]')"),'selected page sent to simulated AI');
await click('[data-action=room-final-ai-source]');
await until(()=>js("document.querySelector('.pdf-tools output')?.textContent.includes('12 / 12')"),'AI citation reopens exact selected page');
outcomes.push('An explicitly selected PDF page after page ten appears in grounded review and opens at the exact page');

await cdp('Page.navigate',{url:origin+'/entrance/'});
await until(()=>js("document.querySelector('.hero-model')?.naturalWidth>0"),'public entrance serves JPEG');
assert.equal(await js("document.querySelectorAll('.sample .app-frame img').length"),2);
await screenshot('classroom-entrance-desktop');

await switchCookie(facultyCookie);
await cdp('Page.navigate',{url:origin+'/#/classrooms'});
await until(()=>js("!!document.querySelector('[data-class-action=create]')"),'teacher can open class area');
const submitClassForm=async(action,fields={})=>js(`(()=>{const f=document.querySelector('[data-class-action="${action}"]');for(const [key,value] of Object.entries(${JSON.stringify(fields)}))f.elements[key].value=value;f.requestSubmit();})()`);
await submitClassForm('create',{name:'建筑设计课验收'});
await until(()=>js("!!document.querySelector('[data-class-action=tasks]')"),'course created');
const classHash=await js('location.hash');
await submitClassForm('tasks',{name:'校园阅读亭',brief:'提交作品并回应同伴对入口的意见。'});
await until(()=>js("!!document.querySelector('.classroom .work-tabs a')"),'task published');
const taskHash=await js("document.querySelector('.classroom .work-tabs a').getAttribute('href')");
await switchCookie(cookie);
await cdp('Page.navigate',{url:origin+'/'+taskHash});
await until(()=>js("!!document.querySelector('[data-class-action=join]')"),'student opens classroom link');
await submitClassForm('join');
await until(()=>js("!!document.querySelector('[data-class-action=submit]')"),'student joined');
await click('.classroom a[href^="#/final-new/classroom/"]');
await until(()=>js("document.querySelector('#final-submit-form')?.classroom?.task"),'classroom task preserved through upload form');
const classDoc=await cdp('DOM.getDocument');
const classFile=await cdp('DOM.querySelector',{nodeId:classDoc.root.nodeId,selector:'#final-submit-form input[type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:classFile.nodeId,files:[dir+'/selected-pages.pdf']});
await js("(()=>{const f=document.querySelector('#final-submit-form');f.elements.title.value='课堂原创图纸';f.requestSubmit()})()");
await until(()=>js("document.querySelector('.classroom')?.innerText.includes('课堂原创图纸')"),'uploaded PDF becomes a course submission');

const peerLogin=await realFetch(origin+'/api/auth/register',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
  body:JSON.stringify({name:'课堂同伴',email:'class-peer@example.test',password:'browser-password-321',confirmPassword:'browser-password-321'})});
assert.ok(peerLogin.ok,await peerLogin.clone().text());
const peerCookie=peerLogin.headers.get('set-cookie').split(';')[0];
await switchCookie(peerCookie);
await cdp('Page.navigate',{url:origin+'/?roleqa=peer'+taskHash});
await until(()=>js("!!document.querySelector('[data-class-action=join]')"),'peer can join class');
await submitClassForm('join');
await until(()=>js("document.querySelector('.classroom')?.innerText.includes('等待教师分配互评')"),'peer enrolled');
await js("location.hash='#/projects'");
await until(()=>js("!!document.querySelector('[data-action=new-project]')"),'open drafts');
await click('[data-action=new-project]');
await until(()=>js("!!document.querySelector('#studio-canvas')"),'draft for footprint editing');
const footprintProject=await js("location.hash.split('/')[2]");
await click('[data-action=studio-add]');
const massState=()=>js(`fetch('/api/state').then(r=>r.json()).then(d=>d.state.projects.find(p=>p.id===${JSON.stringify(footprintProject)})?.workflow?.options[0]?.plan.spaces[0])`);
await until(async()=>Boolean((await massState())?.height),'source rectangle');
const rectangle=await massState();
await click('[data-action=studio-view][data-view=axon]');
const corner='[data-base-vertex="2"]';
await until(()=>js(`document.querySelectorAll('[data-base-vertex]').length===4`),'rectangle corners visible without mode switch');
assert.equal(await js(`!!document.querySelector('[data-action=studio-mass-sculpt]')`),false);
const sky=await js(`(()=>{const svg=document.querySelector('#studio-canvas svg');const b=svg.getBoundingClientRect();return {x:b.x+b.width*.85,y:b.y+b.height*.16}})()`);
await drag(sky,{x:sky.x+35,y:sky.y+18});
await until(()=>js(`Number(document.querySelector('#studio-canvas svg').dataset.yaw)>1`),'orbit before corner edit');
const axonPoint=(x,y)=>js(`import('/shared/space-planning.js').then(({axonProjection})=>{
  const svg=document.querySelector('#studio-canvas svg');
  const [u,v]=axonProjection({yaw:Number(svg.dataset.yaw),pitch:Number(svg.dataset.pitch)})(${x},${y});
  const point=new DOMPoint(u,v).matrixTransform(svg.getScreenCTM());
  return {x:point.x,y:point.y};
})`);
const [x,y]=[rectangle.x+rectangle.width,rectangle.y+rectangle.depth];
const from=await axonPoint(x,y);
const to=await axonPoint(x+2,y+1);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...to,button:'left',buttons:1});
const onScreen=await js(`(()=>{const circle=document.querySelector('${corner} .axon-base-dot');const {x,y,width,height}=circle.getBoundingClientRect();return {x:x+width/2,y:y+height/2}})()`);
assert.ok(Math.hypot(onScreen.x-to.x,onScreen.y-to.y)<1.5);
assert.deepEqual(await massState(),rectangle,'drag preview stays local until release');
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1});
await until(async()=>Boolean((await massState())?.geometry),'corner move saves a polygon');
await settled();
const edited=await massState(),editedVertices=edited.geometry.vertices;
assert.equal(edited.height,rectangle.height);
assert.equal(edited.mass,undefined);
assert.deepEqual(editedVertices.filter((_,i)=>i!==2),[[rectangle.x,rectangle.y],[x,rectangle.y],[rectangle.x,y]]);
assert.ok(Math.abs(editedVertices[2][0]-x-2)<.09&&Math.abs(editedVertices[2][1]-y-1)<.09);
await screenshot('studio-footprint-corner');
const current=await axonPoint(...editedVertices[2]),crossing=await axonPoint(rectangle.x+rectangle.width/2,rectangle.y-2);
await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...current,button:'left',clickCount:1});
await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...crossing,button:'left',buttons:1});
await until(()=>js(`document.querySelector('[data-mass-help]').textContent.includes('取消本次修改')`),'crossing footprint warns during drag');
await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...crossing,button:'left',clickCount:1});
assert.deepEqual(await massState(),edited);
await click('[data-action=studio-view][data-view=plan]');
await until(()=>js(`document.querySelectorAll('#studio-canvas [data-vertex-index]').length===4`),'same corners render in plan');
await click('[data-action=studio-undo]');
await until(async()=>!(await massState()).geometry,'footprint undo restores the rectangle');
await settled();
await click('[data-action=studio-redo]');
await until(async()=>Boolean((await massState()).geometry),'footprint redo restores the irregular polygon');
await settled();
await cdp('Page.reload');
await until(()=>js("!!document.querySelector('#studio-canvas')"),'edited footprint reopened');
assert.deepEqual(await massState(),edited);
outcomes.push('A real drag moves one rectangle corner in two axes after orbit; live preview, guard, height, plan, undo, redo and reload are verified');
await js(`location.hash=${JSON.stringify(taskHash)}`);
await until(()=>js("!!document.querySelector('.classroom a[href^=\\\"#/final-new/classroom/\\\"]')"),'return to course to submit edited footprint');
await click('.classroom a[href^="#/final-new/classroom/"]');
await until(()=>js("document.querySelector('[data-import-project]')?.options.length===1&&!!document.querySelector('#final-submit-form').classroom"),'edited footprint available for import');
await click('.final-import summary');
await click('[data-import-save]');
await until(()=>js("!!document.querySelector('#final-submit-form')?.elements.source.value"),'frozen stage shape selected');
await js("(()=>{const f=document.querySelector('#final-submit-form');f.elements.title.value='课堂体块草稿';f.requestSubmit()})()");
await until(()=>js("document.querySelector('.classroom')?.innerText.includes('课堂体块草稿')"),'edited footprint becomes a course submission');
await switchCookie(facultyCookie);
await cdp('Page.navigate',{url:origin+'/?roleqa=teacher'+classHash});
await until(()=>js("document.querySelectorAll('[data-class-action=group]').length===2"),'teacher sees roster');
await submitClassForm('group',{group:'一组'});
await until(()=>js("document.querySelector('[data-class-status-message]')?.textContent==='课程已更新。'"),'first group saved');
await js("(()=>{const f=[...document.querySelectorAll('[data-class-action=group]')].at(-1);f.elements.group.value='一组';f.requestSubmit()})()");
await until(()=>js("[...document.querySelectorAll('[data-class-action=group]')].every(f=>f.elements.group.value==='一组')&&document.querySelector('[data-class-status-message]')?.textContent==='课程已更新。'"),'second group saved');
await js(`location.hash=${JSON.stringify(taskHash)}`);
await until(()=>js("document.querySelectorAll('.classroom-row').length===2"),'teacher sees both paths of submission');
await submitClassForm('allocate');
await until(()=>js("!!document.querySelector('[data-class-action=revoke]')"),'allocation displayed');
await screenshot('classroom-teacher-roster');
await switchCookie(peerCookie);
await cdp('Page.navigate',{url:origin+'/?roleqa=peer-review'+taskHash});
await until(()=>js("document.querySelector('.classroom a.btn[href^=\"#/final/\"]')?.innerText.includes('指定版本')"),'peer sees assigned version');
await click('.classroom a.btn[href^="#/final/"]');
await until(()=>js("document.querySelector('.pdf-tools output')?.textContent.includes('1 / 12')"),'scoped PDF opens');
await click('[data-drawing-region]');
const box=await js("(()=>{const b=document.querySelector('[data-pdf-sheet] canvas').getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height}})()");
await drag({x:box.x+box.w*.17,y:box.y+box.h*.14},{x:box.x+box.w*.32,y:box.y+box.h*.26});
await until(()=>js("!!document.querySelector('#room-comment-form')"),'PDF region opens comment form');
await js("(()=>{const f=document.querySelector('#room-comment-form');f.elements.text.value='请说明入口区域。';f.requestSubmit()})()");
await until(()=>js("!!document.querySelector('.drawing-region')"),'saved PDF region drawn');
assert.equal(await js("!!document.querySelector('[data-action=room-final-verdict]')"),false);
await screenshot('classroom-peer-region');
outcomes.push('Real accounts open a classroom, submit a PDF, allocate peer review and save a region on the assigned page');


await switchCookie(cookie);
await cdp('Page.navigate',{url:origin+'/?roleqa=concept-skill#/projects'});
await until(()=>js(`!!document.querySelector('[data-action=new-project]')`),'concept-skill project page');
await click('[data-action=new-project]');
await until(()=>js(`!!document.querySelector('[data-action=studio-concept-prompt]')`),'concept skill prompt available');
const conceptProject=await js("location.hash.split('/')[2]");
const conceptDraft=async()=>(await state()).state.projects.find(p=>p.id===conceptProject);
await settled();
const originalOption=(await conceptDraft()).workflow.options[0];
const conceptDoc=await cdp('DOM.getDocument');
const conceptInput=await cdp('DOM.querySelector',{nodeId:conceptDoc.root.nodeId,selector:'#studio-file-input'});
await cdp('DOM.setFileInputFiles',{nodeId:conceptInput.nodeId,files:[dir+'/task.pdf']});
await until(async()=> (await conceptDraft()).files.some(f=>f.extractedText?.includes('Community reading pavilion')),'concept task book uploaded');
await until(()=>js(`!document.querySelector('#studio-chat-form [type=submit]').disabled`),'concept materials ready');
await click('[data-action=studio-concept-prompt]');
assert.match(await js(`document.querySelector('#studio-chat-input').value`),/两套可编辑/);
const requestsBefore=modelCalls;
await chat('根据任务书给我两个校园阅读亭方案，一个围绕庭院，一个沿步道展开。');
await until(()=>js(`document.querySelectorAll('[data-concept-preview] figure svg').length===2`),'two plans appear');
assert.equal(modelCalls,requestsBefore+1);
assert.equal((await conceptDraft()).workflow.options.length,1);
assert.match(await js(`document.querySelector('[data-concept-preview]').textContent`),/task\.pdf/);
assert.match(await js(`document.querySelector('[data-concept-preview]').textContent`),/32 ㎡/);
await screenshot('studio-concept-two-plans');
await click('[data-action=studio-concept-view][data-value=axon]');
assert.equal(await js(`document.querySelectorAll('[data-concept-preview] svg[aria-label="空间概念体块预览"]').length`),2);
await click('[data-action=studio-accept-concept][data-value="1"]');
await until(async()=> (await conceptDraft()).workflow.options.length===2,'only selected concept saved');
await settled();
const adopted=(await conceptDraft()).workflow.options[1];
assert.equal(adopted.title,'步道式草稿');
assert.deepEqual((await conceptDraft()).workflow.options[0],originalOption);
assert.ok((await conceptDraft()).workflow.program.every(row=>row.origin==='estimate'));
await click('[data-action=studio-view][data-view=axon]');
const cornerStart=await axonPoint(19,8),cornerEnd=await axonPoint(21,9);
await drag(cornerStart,cornerEnd);
await until(async()=> (await conceptDraft()).workflow.options[1].plan.spaces[1].geometry?.kind==='polygon','saved AI concept corner is editable');
await settled();
await click('[data-action=studio-undo]');
await until(async()=> !(await conceptDraft()).workflow.options[1].plan.spaces[1].geometry,'undo the AI concept corner edit');
await settled();
await click('[data-action=studio-undo]');
await until(async()=> (await conceptDraft()).workflow.options.length===1,'undo adoption atomically');
outcomes.push('Concept skill reads a task PDF, returns two previews in one call, and saves one editable option with undo');


await click('[data-action=studio-view][data-view=plan]');
await click('[data-action=studio-add]');
await until(async()=> (await conceptDraft()).workflow.options[0].plan.spaces.length===1,'manual sketch for the text-only fallback');
await settled();
await click('[data-action="studio-drawer"][data-panel="underlay"]');
await js(`document.querySelector('#studio-underlay-import').requestSubmit()`);
await until(async()=>Boolean((await conceptDraft()).workflow.options[0].plan.underlay),'use a PDF page as the trace source');
await settled();
await click('[data-action=studio-underlay-calibrate]');
await drag(await point(3,4),await point(3,4));
await drag(await point(13,4),await point(13,4));
await until(()=>js(`!!document.querySelector('#studio-underlay-scale')`),'two real scale points');
await js(`(()=>{const form=document.querySelector('#studio-underlay-scale');form.elements.meters.value='10';form.requestSubmit()})()`);
await until(async()=> (await conceptDraft()).workflow.options[0].plan.underlay?.calibrationMeters===10,'source scale persists');
await settled();
const baseBeforeTrace=(await conceptDraft()).workflow.options[0];
await click('.studio-underlay-panel [data-action=studio-trace-skill]');
await until(()=>js(`document.querySelector('[data-studio-skill-result="floorplan-to-3d"]')?.textContent.includes('学生描出的空间')`),'text-only service offers verified traced geometry');
await click('[data-action=studio-discard-preview]');
assert.equal((await conceptDraft()).workflow.options.length,1);
await api('/api/admin/ai','POST',{apiKey:'test-browser-key-1234567890',enabled:true,model:'deepseek-test-vision',userDailyLimit:20,siteDailyLimit:30});
await click('.studio-underlay-panel [data-action=studio-trace-skill]');
await until(()=>js(`document.querySelector('[data-studio-skill-result="floorplan-to-3d"]')?.textContent.includes('AI 从图上估读')`),'model recognizes the attached PDF image');
assert.equal((await conceptDraft()).workflow.options.length,1);
assert.match(await js(`document.querySelector('.studio-trace-preview').textContent`),/定标线段为 10 m/);
assert.equal(await js(`document.querySelectorAll('.studio-trace-overlay .sp-space').length`),2);
assert.ok(await js(`!!document.querySelector('.studio-trace-overlay .plan-underlay image')`));
await screenshot('studio-skill-trace');
await click('.studio-trace-preview [data-action=studio-accept-concept]');
await until(async()=> (await conceptDraft()).workflow.options.length===2,'accept the recognized outline as a new 3D draft');
await settled();
const traced=(await conceptDraft()).workflow.options[1];
assert.deepEqual((await conceptDraft()).workflow.options[0],baseBeforeTrace);
assert.equal(traced.plan.underlay.calibrationMeters,10);
assert.deepEqual(traced.plan.spaces[0].geometry.vertices,[[3,4],[9,4],[9,8],[3,8]]);
await until(()=>js(`document.querySelector('#studio-canvas svg')?.getAttribute('aria-label')==='空间概念体块预览'`),'saved outline opens in mass mode');
outcomes.push('A calibrated PDF page reaches the vision provider; original overlay and fallback can be reviewed before editable massing is saved');

await click('[data-action=studio-audit-skill]');
await until(()=>js(`document.querySelector('[data-studio-skill-result="accurate-floorplan-3d"]')?.textContent.includes('共边 4 m')`),'geometry audit reports the shared 4 m edge');
assert.match(await js(`document.querySelector('.studio-skill-report').textContent`),/48 ㎡/);
await screenshot('studio-skill-audit');
await js(`[...document.querySelectorAll('.studio-skill-evidence li')].find(row=>row.textContent.includes('共边 4 m')).querySelector('button').click()`);
await until(()=>js(`document.querySelectorAll('#studio-canvas [data-located-space]').length===2`),'audit locates both rooms on the plan');
assert.deepEqual((await conceptDraft()).workflow.options[1],traced);
outcomes.push('Draft audit derives areas and common edges from saved polygons and locates both rooms without changing the draft');

await click('[data-action=studio-compare]');
await until(()=>js(`!!document.querySelector('[data-action=studio-compare-skill]')`),'compare the original and recognized draft');
await click('[data-action=studio-compare-skill]');
await until(()=>js(`document.querySelectorAll('[data-studio-skill-result="concept-design"] .studio-comparison-panes figure').length===2`),'AI explains both selected options');
assert.deepEqual(lastContext.assistantCompareOptionIds,[traced.id,baseBeforeTrace.id]);
assert.match(await js(`document.querySelector('.studio-skill-report').textContent`),/核对入口条件/);
await click('[data-studio-skill-result="concept-design"] [data-action=studio-concept-view][data-value=axon]');
assert.equal(await js(`document.querySelectorAll('.studio-skill-report svg[aria-label="空间概念体块预览"]').length`),2);
assert.deepEqual((await conceptDraft()).workflow.options,[baseBeforeTrace,traced]);
await screenshot('studio-skill-compare');
outcomes.push('AI compares the chosen left and right options with canvas evidence and leaves both drafts unchanged');


await writeFile(dir+'/house-review.pdf',pdfFixture([
  'BT /F1 16 Tf 40 700 Td (Project statement) Tj ET',
  '0.12 w 90 360 360 240 re S 270 360 m 270 512 l S 270 560 m 270 600 l S BT /F1 14 Tf 100 620 Td (6000) Tj ET BT /F1 12 Tf 126 425 Td (Living) Tj ET 490 365 95 225 re S BT /F1 12 Tf 492 610 Td (North tower) Tj ET',
  ['0.12 w 0.86 G',
    ...Array.from({length:660},(_,i)=>`${98+i%30*10} ${370+Math.floor(i/30)*10} 9 8 re S`),
    '0.5 G 96 636 320 8 re S 0.0 G 90 360 360 240 re S 94 364 352 232 re S',
    '268 364 4 232 re S 490 365 95 225 re S 494 369 87 217 re S',
    'BT /F1 14 Tf 100 620 Td (6000) Tj ET BT /F1 12 Tf 126 425 Td (Living) Tj ET',
    'BT /F1 12 Tf 492 580 Td (Kitchen) Tj ET'].join('\n')
]));
await js("location.hash='#/final-new'");
await until(()=>js("!!document.querySelector('#final-submit-form')"),'house-plan independent review form');
const houseFileDoc=await cdp('DOM.getDocument');
const houseFileField=await cdp('DOM.querySelector',{nodeId:houseFileDoc.root.nodeId,selector:'#final-submit-form [type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:houseFileField.nodeId,files:[dir+'/house-review.pdf']});
await js("(()=>{const f=document.querySelector('#final-submit-form');f.elements.title.value='户型设计器评阅';f.requestSubmit()})()");
await until(()=>js("!!document.querySelector('[data-action=room-house-setup]')"),'house skill visible on the review version');
const houseRoom=await js("location.hash.split('/')[2]");
const houseUrl='/api/review-rooms/'+houseRoom;
const {room:houseFirst}=await api(houseUrl);
const firstHouseBase=houseUrl+'/versions/'+houseFirst.version.id+'/house-plan';
await click('[data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-ai-form')"),'vision-capable house setup');
const chooseHousePage=()=>js("document.querySelector('#room-house-ai-form').elements.page.value='2'");
await chooseHousePage();
const pipelineUsage=(await api('/api/admin/ai')).usage.attempts;
await click('[data-action=room-house-pipeline]');
await until(()=>js("document.querySelector('#room-house-ai-form output')?.textContent.includes('框选一套平面')"),
  'a PDF with two buildings prompts the author to select one');
assert.equal(pipelineReads,1);
assert.equal(pipelineBuilds,0);
async function selectSingleFloor(){
  await click('[data-action=room-house-crop]');
  await until(()=>js("!!document.querySelector('[data-house-crop-svg]')"),'open page crop view');
  const bounds=await js(`(()=>{
    const svg=document.querySelector('[data-house-crop-svg]');
    svg.scrollIntoView({block:'center'});
    const {width,height}=svg.viewBox.baseVal,ctm=svg.getScreenCTM();
    return [[.11,.18],[.78,.60]].map(([x,y])=>{
      const p=new DOMPoint(width*x,height*y).matrixTransform(ctm);
      return {x:p.x,y:p.y};
    });
  })()`);
  await drag(...bounds);
  await until(()=>js("document.querySelector('[data-house-crop-apply]')?.disabled===false"),'rectangle is ready to apply');
  await click('[data-house-crop-apply]');
  assert.match(await js("document.querySelector('[data-house-crop-summary]').textContent"),/已选定识图范围/);
}
await selectSingleFloor();
await click('[data-action=room-house-pipeline]');
await until(()=>js("document.querySelector('#room-house-ai-form output')?.textContent.includes('Flash 读图结果已保存')"),
  'Pro failure keeps the successful Flash read');
assert.equal(pipelineReads,2);
assert.equal(pipelineBuilds,1);
await click('.modal-close');
await click('[data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-ai-form')"),'reopen drawing setup and resume AI');
await chooseHousePage();
await selectSingleFloor();
await click('[data-action=room-house-pipeline]');
await until(()=>js("document.querySelector('[data-trace-status]')?.textContent.includes('Flash 读图 / Pro 建模')"),
  'Pro reuses the same Flash evidence and overlays the modeled walls');
assert.equal(pipelineReads,2);
assert.equal(pipelineBuilds,2);
assert.equal((await api('/api/admin/ai')).usage.attempts,pipelineUsage+4);
assert.equal(await js("document.querySelectorAll('[data-trace-layer] .trace-wall').length"),5);
assert.equal(await js("document.querySelectorAll('[data-trace-layer] .trace-opening').length"),1);
assert.match(await js("document.querySelector('#room-house-trace-form').textContent"),/核对开间尺寸/);
await js("document.querySelector('#room-house-trace-form').requestSubmit()");
await until(()=>js("document.querySelector('[data-house-preview]')?.textContent.includes('DeepSeek Flash + V4 Pro')"),
  'verified AI lines open a source-bound 2D/3D draft');
assert.match(await js("document.querySelector('[data-house-preview]').textContent"),/已框选图纸区域/);
assert.equal((await api(houseUrl)).room.housePlan,null);
outcomes.push('A two-building PDF can be cropped to one floor plan; Flash receives that crop, Pro reuses its scoped evidence, and the draft records the crop');
await click('[data-house-preview] [data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-ai-form')"),'return to local drawing extraction');
await js("document.querySelector('#room-house-ai-form').elements.page.value='3'");
await selectSingleFloor();
const callsBeforeVectors=modelCalls;
await click('[data-action=room-house-pipeline]');
await until(()=>js("document.querySelector('[data-trace-status]')?.textContent.includes('PDF 矢量路径')"),
  'the cropped vector path is used before AI for a dense CAD drawing');
assert.equal(modelCalls,callsBeforeVectors);
const pdfWallCount=await js("document.querySelectorAll('[data-trace-layer] .trace-wall').length");
assert.equal(pdfWallCount,5);
const leftWall=await js(`(()=>{
  const svg=document.querySelector('[data-trace-svg]');
  const x=[...svg.querySelectorAll('.trace-wall')].filter(line=>line.x1.baseVal.value===line.x2.baseVal.value)
    .map(line=>line.x1.baseVal.value/svg.viewBox.baseVal.width);
  return Math.min(...x);
})()`);
assert.ok(Math.abs(leftWall-.065)<.01,'vector wall is aligned to the cropped image');
assert.match(await js("document.querySelector('#room-house-trace-form details').textContent"),/6000.*Living/);
assert.doesNotMatch(await js("document.querySelector('#room-house-trace-form details').textContent"),/Kitchen/);
async function pickTrace(x,y){
  const point=await js(`(()=>{const svg=document.querySelector('[data-trace-svg]');const box=svg.viewBox.baseVal;
    const p=new DOMPoint(box.width*${x},box.height*${y}).matrixTransform(svg.getScreenCTM());
    return {x:p.x,y:p.y}})()`);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
}
await click('[data-trace-tool=draw]');
await pickTrace(.46,.36);
await pickTrace(.46,.44);
assert.equal(await js("document.querySelectorAll('[data-trace-layer] .trace-wall').length"),pdfWallCount+1);
await click('[data-trace-remove]');
assert.equal(await js("document.querySelectorAll('[data-trace-layer] .trace-wall').length"),pdfWallCount);
await click('[data-trace-undo]');
assert.equal(await js("document.querySelectorAll('[data-trace-layer] .trace-wall').length"),pdfWallCount+1);
await click('[data-trace-tool=scale]');
await pickTrace(.2,.38);
await pickTrace(.7,.38);
await js("document.querySelector('#room-house-trace-form [name=calibrationLength]').value='6000'");
await click('[data-set-trace-scale]');
assert.match(await js("document.querySelector('[data-trace-status]').textContent"),/已定标/);
await screenshot('review-house-drawing-overlay');
const furnitureUsage=(await api('/api/admin/ai')).usage.attempts;
const userDrawingSpec=()=>js("document.querySelector('#room-house-trace-form').drawingResult().spec");
const beforeFurniture=await userDrawingSpec();
await click('[data-furniture-read]');
await until(()=>js("document.querySelectorAll('[data-furniture-candidate]').length===2"),'furniture candidates overlay the cropped CAD PDF');
assert.equal((await api('/api/admin/ai')).usage.attempts,furnitureUsage+1);
assert.equal((await userDrawingSpec()).furniture,undefined);
const furnitureDrag=await js(`(()=>{
  const svg=document.querySelector('[data-trace-svg]');
  svg.scrollIntoView({block:'center'});
  const {width,height}=svg.viewBox.baseVal,ctm=svg.getScreenCTM();
  return [[.30,.49],[.35,.54]].map(([x,y])=>{
    const p=new DOMPoint(width*x,height*y).matrixTransform(ctm);
    return {x:p.x,y:p.y};
  });
})()`);
await drag(...furnitureDrag);
await js(`(()=>{
  const angle=document.querySelector('[data-furniture-angle]');
  if(angle.disabled)throw Error('candidate drag did not select furniture');
  angle.value='90';angle.dispatchEvent(new Event('change',{bubbles:true}));
})()`);
await click('[data-furniture-include="0"]');
const withFurniture=await userDrawingSpec();
const [bed]=withFurniture.furniture;
assert.deepEqual(withFurniture.walls,beforeFurniture.walls);
assert.equal(withFurniture.furniture.length,1);
assert.equal(bed.key,'bed18');
assert.equal(bed.rot,90);
assert.ok(Math.abs(bed.at[0]-4200)<45,'dragged X matches the measured width');
assert.ok(Math.abs(bed.w-1440)<20,'furniture width uses the same calibration as the walls');
const {draft:reviewedFurniture}=await api(firstHouseBase+'/draft','POST',
  await js("document.querySelector('#room-house-trace-form').drawingResult()"));
assert.ok(reviewedFurniture.source.crop);
const reviewedFurnitureHtml=await (await realFetch(origin+firstHouseBase+'/view?draft='+reviewedFurniture.id,{headers:{cookie}})).text();
assert.deepEqual(JSON.parse(reviewedFurnitureHtml.match(/window\.__PRESET__=(.*?)<\/script>/)[1]).spec.furniture,[bed]);
await screenshot('review-house-furniture-overlay');
await click('[data-action=room-house-trace-assist]');
await until(()=>js("document.querySelector('[data-house-preview]')?.textContent.includes('deepseek-v4-pro')"),
  'the text-only model labels reviewed geometry and returns an independent preview');
const furniturePreview=await js("document.querySelector('[data-house-preview] iframe').src");
const furnitureHtml=await (await realFetch(furniturePreview,{headers:{cookie}})).text();
const furniturePreset=JSON.parse(furnitureHtml.match(/window\.__PRESET__=(.*?)<\/script>/)[1]);
assert.deepEqual(furniturePreset.spec.furniture,[bed]);
assert.equal((await api(houseUrl)).room.housePlan,null);
outcomes.push('Furniture candidates are scoped to the crop, corrected on the overlay, and only accepted furniture enters the calibrated designer');
outcomes.push('Vector PDF opens editable wall candidates and scale calibration; text-only DeepSeek Pro receives only approved geometry and text');
await click('[data-house-preview] [data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-ai-form')"),'return to model selection');
await js("(()=>{const f=document.querySelector('#room-house-ai-form');f.elements.page.value='2';f.elements.reference.value='总开间 6000 mm';f.requestSubmit()})()");
await until(()=>js("!!document.querySelector('[data-house-preview] iframe')"),'AI HouseSpec opens an isolated preview');
assert.equal((await api(houseUrl)).room.housePlan,null);
assert.match(await js("document.querySelector('[data-house-preview]').textContent"),/deepseek-test-vision/);
const baselineHouseId=await js("document.querySelector('#room-house-publish-form [name=draftId]').value");
const publicAi=await (await realFetch(origin+'/api/ai/status')).json();
assert.equal(publicAi.houseAiModel,null);
const memberAi=await api('/api/ai/status');
assert.equal(memberAi.houseAiModel,'gpt-6.1-terra');
assert.equal(memberAi.provider,'deepseek');
assert.ok(!JSON.stringify(memberAi).includes(housePilotKey));
await click('[data-house-preview] [data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-ai-form [name=provider]')"),'select dedicated vision model');
await js("(()=>{const f=document.querySelector('#room-house-ai-form');f.elements.page.value='2';f.elements.reference.value='总开间 6000 mm';f.elements.provider.value='openai';f.requestSubmit()})()");
await until(()=>js("document.querySelector('[data-house-preview]')?.textContent.includes('gpt-6.1-terra')"),
  'same drawing is previewed through the dedicated vision model');
assert.equal((await api(houseUrl)).room.housePlan,null);
const draftHouseId=await js("document.querySelector('#room-house-publish-form [name=draftId]').value");
assert.notEqual(draftHouseId,baselineHouseId);
outcomes.push('The same high-detail PDF page reaches DeepSeek and the dedicated OpenAI route, each with an independent, labeled draft');
const draftHousePage=await realFetch(origin+firstHouseBase+'/view?draft='+draftHouseId,{headers:{cookie}});
assert.equal(draftHousePage.status,200);
assert.match(draftHousePage.headers.get('content-security-policy'),/sandbox allow-scripts allow-downloads/);
assert.match(draftHousePage.headers.get('content-security-policy'),/script-src-attr 'none'/);
assert.equal((await realFetch(origin+firstHouseBase+'/view?draft='+draftHouseId)).status,401);
let houseTarget,houseSession;
async function inHouse(expression){
  // The sandboxed document runs as an out-of-process iframe in Chromium.
  const {targetInfos}=await cdp('Target.getTargets');
  const child=targetInfos.find(target=>target.type==='iframe'&&target.url.includes('/house-plan/view'));
  if(!child)return null;
  if(child.targetId!==houseTarget){
    const {sessionId}=await cdp('Target.attachToTarget',{targetId:child.targetId,flatten:true});
    houseTarget=child.targetId;
    houseSession=sessionId;
  }
  const value=await cdp('Runtime.evaluate',{expression,returnByValue:true},houseSession);
  if(value.exceptionDetails)throw Error(value.exceptionDetails.exception?.description||value.exceptionDetails.text);
  return value.result?.value;
}
await until(()=>inHouse("document.body?.textContent.includes('起居室')&&document.body.textContent.includes('书房')&&document.querySelector('#viewSeg .on')?.dataset.view==='2d'"),'upstream designer displays both rooms within the sandbox');
await inHouse("[...document.querySelectorAll('#viewSeg button')].find(button=>button.dataset.view==='3d').click()");
await until(()=>inHouse("document.querySelector('#viewSeg .on')?.dataset.view==='3d'&&[...document.querySelectorAll('canvas')].some(canvas=>canvas.width>50&&canvas.height>50)"),'upstream 3D view is interactive');
await screenshot('review-house-plan-3d');
await inHouse("[...document.querySelectorAll('#viewSeg button')].find(button=>button.dataset.view==='2d').click()");
await screenshot('review-house-plan-preview');
await js("document.querySelector('#room-house-publish-form').requestSubmit()");
await until(()=>js("!!document.querySelector('[data-review-house] iframe')"),'confirmed HouseSpec is visible on the submitted version');
const {room:housePublished}=await api(houseUrl);
assert.equal(housePublished.housePlan.source.page,2);
assert.equal(housePublished.housePlan.floors,1);
let offlineHouse=await realFetch(origin+firstHouseBase+'/download',{headers:{cookie}});
assert.match(offlineHouse.headers.get('content-disposition'),/attachment/);
assert.match(await offlineHouse.text(),/window\.__PRESET__=.*测试两室户型/);
assert.equal((await realFetch(origin+firstHouseBase+'/view')).status,401);
await screenshot('review-house-plan-published');

await click('[data-action=room-final-invite]');
await until(()=>js("!!document.querySelector('#room-invite-form')"),'invite reviewer to house-plan version');
await js("(()=>{const f=document.querySelector('#room-invite-form');f.elements.email.value='faculty@example.test';f.requestSubmit()})()");
await until(()=>js("!!document.querySelector('#room-invite-url')"),'house plan invitation');
const houseInvite=await js("document.querySelector('#room-invite-url').value");
assert.equal((await realFetch(origin+firstHouseBase+'/view',{headers:{cookie:facultyCookie}})).status,403);
await switchCookie(facultyCookie);
await cdp('Page.navigate',{url:houseInvite});
await until(()=>js("!!document.querySelector('[data-action=room-material][data-id=house-plan]')"),'teacher sees the published designer');
assert.equal((await realFetch(origin+firstHouseBase+'/view?draft='+draftHouseId,{headers:{cookie:facultyCookie}})).status,403);
await click('[data-action=room-material][data-id=house-plan]');
await click('[data-review-house] [data-action=room-comment]');
await until(()=>js("!!document.querySelector('#room-comment-form[data-source=house-plan]')"),'feedback is attached to the designer');
await js("(()=>{const f=document.querySelector('#room-comment-form');f.elements.text.value='请在修订中说明书房门向。';f.requestSubmit()})()");
await until(()=>js("document.querySelector('.desk-feedback')?.innerText.includes('请在修订中说明书房门向。')"),'teacher feedback saved on the fixed version');

await switchCookie(cookie);
await cdp('Page.navigate',{url:origin+'/?house=owner#/final/'+houseRoom});
await until(()=>js("!!document.querySelector('[data-action=room-final-revise]')"),'owner sees the first house version');
await click('[data-action=room-final-revise]');
await until(()=>js("!!document.querySelector('#room-final-revision-form')"),'house revision form');
await js("(()=>{const f=document.querySelector('#room-final-revision-form');f.elements.note.value='复核书房使用条件。';f.requestSubmit()})()");
await until(()=>js("document.querySelector('#room-final-version')?.selectedOptions[0]?.textContent.includes('V2')"),'new submission version');
assert.equal(await js("!!document.querySelector('[data-action=room-material][data-id=house-plan]')"),false);
const {room:houseSecond}=await api(houseUrl+'?version=latest');
const secondHouseBase=houseUrl+'/versions/'+houseSecond.version.id+'/house-plan';
assert.equal((await realFetch(origin+secondHouseBase+'/view?draft='+draftHouseId,{headers:{cookie}})).status,404);
const importedHouse={name:'补交图纸对应户型',height:2900,
  walls:[[[0,0],[7000,0]],[[7000,0],[7000,4500]],[[7000,4500],[0,4500]],[[0,4500],[0,0]]].map(([a,b])=>({a,b,t:180})),
  rooms:[{name:'阅览',at:[3000,1900]}]};
await writeFile(dir+'/house-spec.json',JSON.stringify(importedHouse));
await click('[data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('#room-house-import-form')"),'existing HouseSpec import');
const houseSpecDoc=await cdp('DOM.getDocument');
const houseSpecField=await cdp('DOM.querySelector',{nodeId:houseSpecDoc.root.nodeId,selector:'#room-house-import-form [type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:houseSpecField.nodeId,files:[dir+'/house-spec.json']});
await js("document.querySelector('#room-house-import-form').requestSubmit()");
await until(()=>js("!!document.querySelector('#room-house-publish-form')"),'import preview');
await js("document.querySelector('#room-house-publish-form').requestSubmit()");
await until(()=>js("document.querySelector('[data-review-house] h2')?.textContent==='补交图纸对应户型'"),'V2 designer attached');
assert.equal((await api(houseUrl+'?version='+houseFirst.version.id)).room.housePlan.name,'测试两室户型');
assert.equal((await api(houseUrl+'?version=latest')).room.housePlan.name,'补交图纸对应户型');
outcomes.push('Review attaches an isolated upstream HouseSpec viewer to a fixed PDF page or imported version; only authorized reviewers open it and leave notes');

const rasterData=await js(`(()=>{
  const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;
  const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,800,600);
  c.strokeStyle='black';c.lineWidth=14;c.strokeRect(170,130,460,320);
  c.beginPath();c.moveTo(400,130);c.lineTo(400,450);c.stroke();
  c.fillStyle='black';c.font='23px sans-serif';c.fillText('4600',361,98);
  return canvas.toDataURL('image/png').split(',')[1]
})()`);
await writeFile(dir+'/house-reader.png',Buffer.from(rasterData,'base64'));
await js("location.hash='#/final-new'");
await until(()=>js("!!document.querySelector('#final-submit-form')"),'new raster floor plan review');
const rasterDoc=await cdp('DOM.getDocument');
const rasterFile=await cdp('DOM.querySelector',{nodeId:rasterDoc.root.nodeId,selector:'#final-submit-form [type=file]'});
await cdp('DOM.setFileInputFiles',{nodeId:rasterFile.nodeId,files:[dir+'/house-reader.png']});
await js("(()=>{const f=document.querySelector('#final-submit-form');f.elements.title.value='位图墙线验证';f.requestSubmit()})()");
await until(()=>js("!!document.querySelector('[data-action=room-house-setup]')"),'raster review is submitted');
await click('[data-action=room-house-setup]');
await until(()=>js("!!document.querySelector('[data-action=room-house-trace]')"),'open raster drawing setup');
await click('[data-action=room-house-trace]');
await until(()=>js("document.querySelectorAll('[data-trace-layer] .trace-wall').length>=4"),
  'raster source reaches the Python/OpenCV reader and returns candidate walls');
assert.match(await js("document.querySelector('[data-trace-status]').textContent"),/图像读图/);
const callsBeforeRasterPreview=modelCalls;
await js("document.querySelector('#room-house-trace-form').requestSubmit()");
await until(()=>js("document.querySelector('[data-house-preview]')?.textContent.includes('作者核对图纸墙线后生成')"),
  'verified raster walls build the 2D/3D preview without an AI call');
assert.equal(modelCalls,callsBeforeRasterPreview);
outcomes.push('A PNG drawing uses the local OpenCV reader, supports edit review, and creates an unbilled HouseSpec preview');

assert.deepEqual(errors,[]);await writeFile(qaOut+'/studio-browser-results.json',JSON.stringify({passed:true,outcomes,modelCalls,errors},null,2));console.log(JSON.stringify({passed:true,outcomes,modelCalls,errors},null,2));
}catch(error){console.error(error.stack);if(ws?.readyState===1){console.error('UI',await js(`document.body.innerText.slice(-4000)`));await screenshot('studio-failure').catch(()=>{})}await writeFile(qaOut+'/studio-browser-results.json',JSON.stringify({passed:false,outcomes,modelCalls,errors,error:error.message},null,2));process.exitCode=1}finally{globalThis.fetch=realFetch;if(ws?.readyState===1)ws.send(JSON.stringify({id:++counter,method:'Browser.close'}));ws?.close();chrome?.kill('SIGTERM');if(app)await app.close();await wait(200);await rm(dir,{recursive:true,force:true}).catch(()=>{})}
