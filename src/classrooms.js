import {esc} from './materials.js';
import {classroomReview} from './classroom-links.js';

const path = '/api/classrooms';
const roomPath = room => '/api/review-rooms/'+encodeURIComponent(room);
const classLink = (id,task) => '#/classroom/'+esc(id)+(task?'/'+esc(task):'');
const deadlineText = deadline => deadline ? '截止 '+esc(deadline)+' 23:59（北京时间）' : '可随时提交';
const versionText = version => 'V'+version.number+(version.late?' · 逾期':'');
const request = (api,url,data) => api(url,{method:'POST',body:JSON.stringify(data)});
const memberOptions = members => members.map(member => '<option value="'+esc(member.id)+'">'+esc(member.name)+'</option>').join('');

function linkToWork(submission,course,task) {
  if (!submission) return '未交';
  const v = submission.versions.at(-1);
  const url = course ? classroomReview(submission.room,v.id,course.id,task.id) : '#/final/'+submission.room+'/'+v.id;
  return '<a href="'+esc(url)+'">'+esc(submission.title)+' · '+versionText(v)+'</a>';
}

function progressRow(row, course, task) {
  const submitted=row.submission, peer=row.peer;
  const target=peer && course.members.find(member=>member.id===peer.student);
  return `<article class="classroom-row" data-class-status="${esc(submitted?.status||'未交')}">
    <div><h3>${esc(row.name)}</h3><span>${esc(row.group||'未分组')}</span></div>
    <div>${linkToWork(submitted,course,task)}
      ${submitted?`<p>${esc(submitted.status)}${submitted.pending?' · '+submitted.pending+' 条待回应':''}${submitted.recheck?' · '+submitted.recheck+' 条待复核':''}</p>
      ${submitted.issues.slice(0,4).map(row=>'<a class="classroom-issue" href="'+esc(classroomReview(submitted.room,row.version,course.id,task.id)+'/'+row.id)+'">'+esc(row.status)+'的意见</a>').join('')}`:''}
    </div>
    <div>${peer?`<p>评阅 ${esc(target?.name||'组员')} · ${peer.complete?'已点评':peer.available?'待点评':'作品不可用'}</p>
    <form data-class-action="revoke"><input type="hidden" name="reviewer" value="${esc(row.id)}"><button class="btn text" type="submit">撤销分配</button></form>`:'<p>未分配互评</p>'}</div>
  </article>`;
}

function courseDetail(course, taskId) {
  const base = classLink(course.id), teacher = course.role === 'teacher';
  if (course.role === 'guest') return `<h2>${esc(course.name)}</h2><p>课程教师 · ${esc(course.teacher)}</p>
    <form data-class-action="join"><button class="btn primary" type="submit">加入课程</button></form>`;
  const task = course.tasks.find(row=>row.id===taskId);
  const tabs = course.tasks.map(row=>`<a href="${classLink(course.id,row.id)}" ${row.id===taskId?'aria-current="page"':''}>${esc(row.name)}</a>`).join('');
  if (!task) return `<h2>${esc(course.name)}</h2>
    <p>课程教师 · ${esc(course.teacher)}</p><nav class="work-tabs" aria-label="任务列表">${tabs||'暂无已发布的任务'}</nav>
    ${teacher?`<section class="classroom-panel"><h3>邀请学生</h3><label>课程加入链接
      <input type="url" readonly value="${esc(location.origin+'/'+base)}"></label>
      <h3>课程成员</h3>${course.members.map(row=>`<form data-class-action="group" class="classroom-inline">
        <input type="hidden" name="student" value="${esc(row.id)}"><label>${esc(row.name)}<input name="group" maxlength="30" value="${esc(row.group)}" placeholder="小组名称"></label>
        <button class="btn secondary" type="submit">保存分组</button></form>`).join('')||'<p>等待学生加入。</p>'}</section>
      <section class="classroom-panel"><h3>发布任务</h3><form class="submission-fields" data-class-action="tasks">
      <label>任务名称<input name="name" required maxlength="100"></label><label>任务说明<textarea name="brief" required maxlength="3000"></textarea></label>
      <label>材料要求<input name="materials" maxlength="1200"></label><label>截止日期<input name="deadline" type="date"></label>
      <label><span><input name="rubric" type="checkbox" checked> 使用建筑设计三项量规</span></label><button class="btn primary" type="submit">发布任务</button></form></section>`:''}`;
  const peer = task.peer;
  return `<a class="back-link" href="${base}">← ${esc(course.name)}</a>
    <h2>${esc(task.name)}</h2><p class="classroom-brief">${esc(task.brief)}</p>
    <p>${task.materials?'材料要求 · '+esc(task.materials)+' · ':''}${deadlineText(task.deadline)}</p>
    ${teacher?`<section class="classroom-panel"><div class="classroom-actions">
      <form data-class-action="allocate"><button class="btn primary" type="submit">按组分配互评</button></form>
      <button type="button" class="btn secondary" data-class-export>导出进度 CSV</button>
      <label>筛选<select data-class-filter>${['全部','未交','待评阅','待改稿','待复核','已复核','已移到回收站'].map(s=>'<option>'+s+'</option>').join('')}</select></label></div>
      <p>组员按顺序评阅下一位已交作业的同学。单人组可手动分配。</p>
      <details><summary>手动分配或更换</summary><form class="classroom-inline" data-class-action="assign">
      <label>评阅人<select name="reviewer" required>${memberOptions(course.members)}</select></label>
      <label>作品作者<select name="student" required>${memberOptions(task.rows.filter(row=>row.submission))}</select></label>
      <button type="submit" class="btn secondary">保存分配</button></form></details>
      <div class="classroom-roster">${task.rows.map(row=>progressRow(row,course,task)).join('')||'<p>尚无课程成员。</p>'}</div></section>`:
    `<section class="classroom-panel"><h3>我的提交</h3>
      ${task.submission?`<p>${linkToWork(task.submission)} · ${esc(task.submission.status)}</p><p>在原作品创建改稿版，再回到这里提交新版本。</p>${task.submission.issues.slice(0,4).map(row=>'<a class="classroom-issue" href="#/final/'+esc(task.submission.room)+'/'+esc(row.version)+'/'+esc(row.id)+'">查看'+esc(row.status)+'的意见</a>').join('')}`:
        `<div class="classroom-actions"><a class="btn primary" href="#/final-new/classroom/${esc(course.id)}/${esc(task.id)}">上传材料或导入草稿</a><a class="btn secondary" href="#/projects">从草稿开始</a></div>`}
      <form data-class-action="submit" class="classroom-inline"><label>已有作品<select data-class-work name="room" required><option value="">正在读取作品…</option></select></label>
      <label>固定版本<select data-class-version name="version" required><option value="">请先选作品</option></select></label>
      <button class="btn secondary" type="submit">确认提交此版</button></form>
      ${task.submission?.versions.length>1?`<p>提交历史 ${task.submission.versions.map(v=>`<a href="#/final/${esc(task.submission.room)}/${esc(v.id)}">${versionText(v)}</a>`).join(' · ')}</p>`:''}
    </section><section class="classroom-panel"><h3>我的互评</h3>
      ${peer?.available?`<a class="btn secondary" href="${esc(classroomReview(peer.room,peer.version,course.id,task.id))}">${peer.complete?'查看已完成互评':'打开指定版本并点评'}</a>`:`<p>${peer?'作品暂不可用。':'等待教师分配互评。'}</p>`}</section>`}`;
}

function courseIndex(courses,todos,templates,canTeach) {
  return `<div class="classroom-todos">${todos.map(row=>`<a class="classroom-todo" href="${esc(row.url)}"><strong>${esc(row.label)}</strong><span>${esc(row.detail)}</span></a>`).join('')}</div>
    <div class="classroom-roster">${courses.map(row=>`<a class="classroom-todo" href="${classLink(row.id)}"><strong>${esc(row.name)}</strong><span>${row.role==='teacher'?'教师管理':'学生课程'}</span></a>`).join('')||'<p>从老师分享的链接加入课程。</p>'}</div>
    ${canTeach?`<section class="classroom-panel"><h2>开设课程</h2><form data-class-action="create" class="submission-fields">
    <label>课程名称<input name="name" required maxlength="100"></label>
    <label>使用已有任务模板<select name="templateId"><option value="">创建空白课程</option>${templates.map(row=>`<option value="${esc(row.id)}">${esc(row.name)}</option>`).join('')}</select></label>
    <label>复制上一班的任务与量规<select name="copyCourseId"><option value="">不复制课程</option>${courses.filter(row=>row.role==='teacher').map(row=>`<option value="${esc(row.id)}">${esc(row.name)}</option>`).join('')}</select></label>
    <button class="btn primary" type="submit">开设课程</button><a href="#/course">管理任务模板</a></form></section>`:''}`;
}

export function classroomPage(guest,route) {
  const address = '/'+route;
  return `<section class="work-page classroom"><div class="work-heading"><h1>课程工作台</h1>
    ${route==='#/classrooms'?'':'<a href="#/classrooms">全部课程</a>'}</div>
    ${guest ? `<p>登录后加入课程、提交作业或查看评阅进度。</p><a class="btn primary" href="/login?return_to=${encodeURIComponent(address)}">登录后继续</a>` :
      '<div data-class-body><p role="status">正在读取课程…</p></div><p data-class-status-message role="status"></p>'}</section>`;
}

function downloadProgress(course,task) {
  const cell = input => {
    const value = String(input ?? '');
    return '"'+(/^[\s\uFEFF]*[=+@-]/.test(value)?"'"+value:value).replaceAll('"','""')+'"';
  };
  const rows = [['姓名','小组','作品','版本','逾期','状态','待回应','待复核','互评']];
  for (const row of task.rows) {
    const s = row.submission, v = s?.versions.at(-1);
    rows.push([row.name,row.group,s?.title,v?.number,v?.late?'是':'',s?.status||'未交',s?.pending,s?.recheck,row.peer?(row.peer.complete?'已完成':'待完成'):'未分配']);
  }
  const blob = new Blob(['\ufeff',rows.map(row=>row.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href=url;link.download=course.name+'-'+task.name+'-进度.csv';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

async function mountWorkPicker(body,api,submission) {
  const select = body.querySelector('[data-class-work]'), versions = body.querySelector('[data-class-version]');
  if (!select) return;
  if (submission) {
    select.innerHTML = '<option value="'+esc(submission.room)+'">'+esc(submission.title)+'</option>';
  } else {
    const works = [];
    let cursor;
    do {
      const result = await api('/api/review-rooms?kind=final&view=mine'+(cursor?'&cursor='+encodeURIComponent(cursor):''));
      works.push(...result.rooms);
      cursor=result.nextCursor;
    } while(cursor && body.isConnected);
    if (!body.isConnected) return;
    select.innerHTML = '<option value="">选择作品</option>'+works.map(work=>'<option value="'+esc(work.id)+'">'+esc(work.title)+'</option>').join('');
  }
  const load = async () => {
    const id = select.value;
    versions.innerHTML = '<option value="">请选择版本</option>';
    if (!id) return;
    const {room} = await api(roomPath(id));
    if (!select.isConnected || select.value !== id) return;
    const current = submission?.versions.at(-1).number||0;
    versions.innerHTML += room.versions.filter(v=>v.number>current).map(v=>'<option value="'+esc(v.id)+'">V'+v.number+' · '+esc(v.label)+'</option>').join('');
  };
  select.onchange = () => load().catch(error=>{if(select.isConnected)versions.innerHTML='<option value="">'+esc(error.message)+'</option>'});
  await load();
}

export async function mountClassroom(api,id,taskId) {
  const body=document.querySelector('[data-class-body]');
  if (!body) return;
  const status=body.parentNode.querySelector('[data-class-status-message]');
  const endpoint=path+(id?'/'+encodeURIComponent(id):'');
  async function refresh() {
    if (!id) {
      const [{courses,todos,canTeach},{templates}] = await Promise.all([api(path),api('/api/course-templates')]);
      if (body.isConnected) body.innerHTML=courseIndex(courses,todos,templates,canTeach);
      return;
    }
    const {course}=await api(endpoint);
    if (!body.isConnected) return;
    const task=course.tasks.find(row=>row.id===taskId);
    body.innerHTML=courseDetail(course,taskId);
    body.querySelector('[data-class-export]')?.addEventListener('click',()=>downloadProgress(course,task));
    body.querySelector('[data-class-filter]')?.addEventListener('change',event=>{
      for (const row of body.querySelectorAll('[data-class-status]')) row.hidden=event.target.value!=='全部' && row.dataset.classStatus!==event.target.value;
    });
    await mountWorkPicker(body,api,task?.submission);
  }
  body.addEventListener('submit', async event=>{
    const form=event.target, operation=form.dataset.classAction;
    if (!operation) return;
    event.preventDefault();
    const button=form.querySelector('button[type=submit]');
    button.disabled=true;status.textContent='';
    try {
      const values=Object.fromEntries(new FormData(form));
      values.rubric=form.elements.rubric?.checked===true;
      values.requestId=form.requestId ||= crypto.randomUUID();
      const sub=['allocate','assign','revoke','submit'].includes(operation)?'/'+encodeURIComponent(taskId):'';
      const result=await request(api,operation==='create'?path:endpoint+'/'+operation+sub,values);
      if (!body.isConnected) return;
      if (operation==='create') location.hash=classLink(result.course.id);
      else { await refresh();status.textContent=operation==='submit'?'已提交此版作业。':'课程已更新。'; }
    } catch(error) {if (body.isConnected) status.textContent=error.message;} finally {button.disabled=false;}
  });
  try {await refresh();} catch(error) {if (body.isConnected) body.textContent=error.message;}
}

export async function mountClassroomTodos(api) {
  const body=document.querySelector('[data-class-todos]');
  if (!body) return;
  try {
    const {todos}=await api(path);
    if (!body.isConnected) return;
    body.innerHTML=todos.slice(0,8).map(row=>`<a class="classroom-todo" href="${esc(row.url)}"><strong>${esc(row.label)}</strong><span>${esc(row.detail)}</span></a>`).join('');
    body.parentNode.hidden=!todos.length;
  } catch {}
}

export async function mountClassroomUpload(form,course,task,api) {
  if (!form) return;
  const status=form.querySelector('[data-course-template]'), submit=form.querySelector('[type=submit]');
  status.hidden=false;status.textContent='正在读取课程任务…';submit.disabled=true;
  try {
    const result=await api(path+'/'+encodeURIComponent(course));
    if (!form.isConnected) return;
    const selected=result.course.tasks.find(row=>row.id===task);
    if (result.course.role!=='student'||!selected) throw Error('请从课程任务加入后再提交。');
    if (selected.submission) throw Error('请在已提交的作品里创建改稿，再回课程确认新版本。');
    form.classroom={course,task};
    status.innerHTML=`<a href="${classLink(course,task)}">返回课程任务</a><h2>${esc(selected.name)}</h2>
      <p class="classroom-brief">${esc(selected.brief)}</p><p>${esc(selected.materials)} · ${deadlineText(selected.deadline)}</p>`;
    submit.textContent='确认提交到课程';submit.disabled=false;
  } catch(error) {if(form.isConnected)status.textContent=error.message;}
}

export async function submitClassroomUpload(course,task,room,api) {
  await request(api,path+'/'+encodeURIComponent(course)+'/submit/'+encodeURIComponent(task),{room:room.id,version:room.version.id});
}
