import {RoomError, valid, versionSummaries} from './concept-revisions.js';
import {courseTemplate} from './course-templates.js';
import {finalEntryVersion, finalVerdictHistory} from './final-submissions.js';

const base = '/api/classrooms';
const recordKey = id => 'classrooms/' + id + '.json';
const response = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const fail = (message, status = 400) => { throw new RoomError(message, status); };
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0,max) : '';
const now = () => new Date().toISOString();
const userIndex = user => 'users/' + encodeURIComponent(user) + '/classrooms.json';
const roomKey = id => 'review-rooms/' + id + '.json';
const roomLink = (room, version) => '#/final/' + room + '/' + version;
const taskLink = (course, task) => '#/classroom/' + course + '/' + task;

async function read(bucket, key) {
  const entry = await bucket.get(key);
  return entry && {value:await entry.json(), etag:entry.etag};
}

async function change(bucket, key, transform) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const old = await read(bucket, key);
    const value = transform(old?.value);
    if (value === old?.value) return value;
    const updated = await bucket.put(key, JSON.stringify(value), {
      onlyIf:old ? {etagMatches:old.etag} : {etagDoesNotMatch:'*'},
      httpMetadata:{contentType:'application/json'}
    });
    if (updated) return value;
  }
  fail('课程刚有其他更新，请刷新后重试。',409);
}

const member = (course,user) => course.members.find(row => row.id === user);
const access = (course,user) => course.owner === user ? 'teacher' : member(course,user) ? 'student' : 'guest';
const publicTask = ({submissions, assignments, ...task}) => task;
const summary = course => ({id:course.id,name:course.name,teacher:course.teacher,createdAt:course.createdAt});
const actor = request => decodeURIComponent(request.headers.get('oai-authenticated-user-name') || '').slice(0,80);

function taskFrom(data, template) {
  const {requestId:id} = data;
  const name = clean(template?.name ?? data.name,100);
  const brief = clean(template?.brief ?? data.brief,3000);
  const materials = clean(template?.materials ?? data.materials,1200);
  const deadline = clean(data.deadline ?? template?.deadline,10);
  const date = deadline && new Date(deadline+'T00:00:00Z');
  if (!valid(id) || !name || !brief ||
      deadline && (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !Number.isFinite(+date) || date.toISOString().slice(0,10) !== deadline)) {
    fail('请填写任务名称、说明，并检查截止日期。');
  }
  return {id,name,brief,materials,deadline,rubric:template?.rubric ?? (data.rubric === true),submissions:{},assignments:{}};
}

async function courseView(bucket, course, user) {
  const role = access(course,user);
  const result = {...summary(course),role,tasks:course.tasks.map(publicTask)};
  if (role === 'guest') return {...summary(course),role,tasks:[]};
  if (role === 'teacher') result.members = course.members;
  result.tasks = await Promise.all(course.tasks.map(async task => {
    const view = publicTask(task);
    const needed = role === 'teacher' ? Object.keys(task.submissions) : [user, task.assignments[user]?.student].filter(Boolean);
    const roomByStudent = new Map(await Promise.all(needed.map(async id => {
      const submission = Object.hasOwn(task.submissions,id) ? task.submissions[id] : null;
      return [id,submission && (await read(bucket,roomKey(submission.room)))?.value];
    })));
    const review = (id, assignment) => {
      const room = roomByStudent.get(assignment.student);
      return {
        ...assignment,
        available:Boolean(room && !room.trashedAt),
        complete:Boolean(room?.comments.some(c => c.authorId === id && finalEntryVersion(room,c) === assignment.version))
      };
    };
    const submissionFor = id => {
      const value = Object.hasOwn(task.submissions,id) && task.submissions[id];
      if (!value) return null;
      const room = roomByStudent.get(id);
      const current = value.versions.at(-1);
      const verdict = room && finalVerdictHistory(room,current.id).filter(row => row.authorId === course.owner).at(-1);
      const submittedIds = new Set(value.versions.map(row => row.id));
      const notes = room?.comments.filter(row =>
        submittedIds.has(finalEntryVersion(room,row)) && row.requiresReply !== false) || [];
      const pending = notes.filter(row => row.status === '待回应' || row.status === '继续修改').length;
      const recheck = notes.filter(row => row.status === '待复核').length;
      const status = !room || room.trashedAt ? '已移到回收站' : verdict?.decision === '已评阅' && !pending && !recheck ? '已复核' :
        recheck ? '待复核' : verdict && verdict.decision !== '已评阅' || pending ? '待改稿' : value.versions.length > 1 ? '待复核' : '待评阅';
      const issueLinks=notes.filter(row=>row.status!=='已完成').map(row=>({id:row.id,version:finalEntryVersion(room,row),status:row.status}));
      return {...value,title:room?.title||'作品',status,pending,recheck,issues:issueLinks,verdict:verdict?.decision||''};
    };
    if (role === 'teacher') {
      view.rows = course.members.map(row => ({
        ...row,submission:submissionFor(row.id),
        peer:Object.hasOwn(task.assignments,row.id) ? review(row.id,task.assignments[row.id]) : null
      }));
    } else {
      view.submission = submissionFor(user);
      view.peer = Object.hasOwn(task.assignments,user) ? review(user,task.assignments[user]) : null;
    }
    return view;
  }));
  return result;
}

// Course grants stay in the same record as the roster and assignment, so revocation applies to the next request.
export async function classroomGrant(bucket, url, user, room) {
  const courseId = url.searchParams.get('classroom');
  const taskId = url.searchParams.get('task');
  if (!valid(courseId) || !valid(taskId) || room.kind !== 'final' || room.trashedAt) return null;
  const course = (await read(bucket,recordKey(courseId)))?.value;
  const task = course?.tasks.find(row => row.id === taskId);
  if (!task) return null;
  if (!Object.hasOwn(task.submissions,room.owner)) return null;
  const submission = task.submissions[room.owner];
  if (submission.room !== room.id) return null;
  if (course.owner === user) {
    return {role:'reviewer',courseId,taskId, versions:submission.versions.map(row => row.id), latest:submission.versions.at(-1).id, course:publicTask(task)};
  }
  const assignment = Object.hasOwn(task.assignments,user) && task.assignments[user];
  if (!member(course,user) || !assignment || assignment.student !== room.owner || assignment.room !== room.id) return null;
  return {role:'peer',courseId,taskId,versions:[assignment.version],latest:assignment.version,course:publicTask(task)};
}

export async function classroomsApi(request,bucket,user,readJson) {
  const url = new URL(request.url);
  if (url.pathname !== base && !url.pathname.startsWith(base+'/')) return null;
  const [, , , id, operation, taskId, ...extra] = url.pathname.split('/');
  if (extra.length || id && !valid(id) || taskId && !valid(taskId)) return response({error:'找不到课程。'},404);
  try {
    if (request.method === 'GET' && !id) {
      const ids = (await read(bucket,userIndex(user)))?.value || [];
      const courses = (await Promise.all(ids.map(async key => (await read(bucket,recordKey(key)))?.value))).filter(Boolean);
      const views = await Promise.all(courses.filter(row => access(row,user) !== 'guest').map(row => courseView(bucket,row,user)));
      const todos = [];
      for (const course of views) for (const task of course.tasks) {
        if (course.role === 'teacher') {
          const count = task.rows.filter(row => row.submission && ['待评阅','待复核'].includes(row.submission.status)).length;
          const peers = task.rows.filter(row => row.peer && !row.peer.complete).length;
          if (count || peers) todos.push({url:taskLink(course.id,task.id),label:course.name+' · '+task.name,
            detail:[count && count+' 份待评或复核',peers && peers+' 项互评待完成'].filter(Boolean).join(' · ')});
        } else {
          if (!task.submission || task.submission.status === '待改稿') todos.push({
            url:taskLink(course.id,task.id),label:task.name,detail:task.submission ? '待改稿' : '待提交'});
          if (task.peer?.available && !task.peer.complete) todos.push({
            url:roomLink(task.peer.room,task.peer.version)+'/'+course.id+'/'+task.id,label:task.name,detail:'待互评'});
        }
      }
      return response({courses:views.map(({tasks,members,...row})=>row),todos,canTeach:Boolean(request.headers.get('oai-authenticated-user-email'))});
    }
    if (request.method === 'GET' && id && !operation) {
      const course = (await read(bucket,recordKey(id)))?.value;
      if (!course) fail('找不到课程。',404);
      return response({course:await courseView(bucket,course,user)});
    }
    if (request.method !== 'POST') fail('不支持此课程操作。',405);
    const data = await readJson(request,24000);
    if (!id) {
      if (!request.headers.get('oai-authenticated-user-email')) fail('确认账号身份后可以开课。',403);
      const name = clean(data.name,100);
      if (!valid(data.requestId) || !name) fail('请填写课程名称。');
      const source = data.templateId && await courseTemplate(bucket,data.templateId);
      if (data.templateId && source?.owner !== user) fail('请选择你自己的课程模板。',403);
      const first = source && taskFrom({...data, deadline:''},source);
      const original=data.copyCourseId&&(await read(bucket,recordKey(data.copyCourseId)))?.value;
      if(data.copyCourseId&&(!valid(data.copyCourseId)||original?.owner!==user||first))fail('请选择一个你开设的课程作为副本。',403);
      const tasks=original?original.tasks.map((task,i)=>({...publicTask(task),id:'task-'+(i+1),deadline:'',submissions:{},assignments:{}})):first?[first]:[];
      const key = recordKey(data.requestId);
      const make = {id:data.requestId,owner:user,name,teacher:actor(request)||'课程教师',createdAt:now(),members:[],tasks};
      await change(bucket,userIndex(user),rows => [...new Set([...(rows||[]),make.id])]);
      const course = await change(bucket,key,old => {
        if (old && (old.owner !== user || old.name !== name)) fail('课程编号已使用。',409);
        return old || make;
      });
      return response({course:await courseView(bucket,course,user)},201);
    }
    const existing = (await read(bucket,recordKey(id)))?.value;
    if (!existing) fail('找不到课程。',404);
    if (operation === 'join' && !taskId) await change(bucket,userIndex(user),rows => [...new Set([...(rows||[]),id])]);
    const template = operation === 'tasks' && data.templateId ? await courseTemplate(bucket,data.templateId) : null;
    if (operation === 'tasks' && data.templateId && template?.owner !== user) fail('请选择你自己的课程模板。',403);
    const candidate = operation === 'submit' && valid(data.room) ? (await read(bucket,roomKey(data.room)))?.value : null;
    const course = await change(bucket,recordKey(id),old => {
      const role = access(old,user);
      const task = old.tasks.find(row => row.id === taskId);
      if (operation === 'join' && !taskId) {
        if (role !== 'guest') return old;
        if (old.members.length >= 120) fail('课程已达到 120 人上限。',409);
        old.members.push({id:user,name:actor(request)||'学生',group:''});
      } else if (operation === 'group' && !taskId && role === 'teacher') {
        const student = member(old,data.student);
        if (!student) fail('未找到课程成员。',404);
        student.group = clean(data.group,30);
      } else if (operation === 'tasks' && !taskId && role === 'teacher') {
        const next = taskFrom(data,template);
        if (old.tasks.some(row => row.id === next.id)) return old;
        if (old.tasks.length >= 20) fail('课程已达到 20 项任务上限。',409);
        old.tasks.push(next);
      } else if (operation === 'submit' && task && role === 'student') {
        if (candidate?.owner !== user || candidate?.kind !== 'final' || candidate.trashedAt) fail('请选择你自己的有效作品。',403);
        const selected = versionSummaries(candidate).find(row => row.id === data.version);
        if (!selected) fail('请选择已保存的作品版本。',404);
        const previous = Object.hasOwn(task.submissions,user) ? task.submissions[user] : null;
        if (previous?.room && previous.room !== candidate.id) fail('请在已提交作品中创建改稿版本。',409);
        if (previous?.versions.some(row => row.id === selected.id)) return old;
        if (previous && previous.versions.at(-1).number >= selected.number) fail('请选择更新的版本。',409);
        const at = now(), late = Boolean(task.deadline && at > task.deadline+'T15:59:59.999Z');
        task.submissions[user] = {room:candidate.id,versions:[...(previous?.versions||[]),{id:selected.id,number:selected.number,at,late}]};
      } else if (['allocate','assign','revoke'].includes(operation) && role === 'teacher' && task) {
        if (operation === 'revoke') {
          if(!member(old,data.reviewer))fail('未找到课程成员。',404);
          delete task.assignments[data.reviewer];
        } else if (operation === 'assign') {
          if (!member(old,data.reviewer) || !member(old,data.student) || data.reviewer === data.student) fail('请选择两个不同的课程成员。');
          const submission = Object.hasOwn(task.submissions,data.student) && task.submissions[data.student];
          if (!submission) fail('所选同学还未提交作品。');
          task.assignments[data.reviewer] = {student:data.student,room:submission.room,version:submission.versions.at(-1).id};
        } else {
          const groups = new Map();
          for (const row of old.members) {
            if (!row.group) continue;
            if (!groups.has(row.group)) groups.set(row.group,[]);
            groups.get(row.group).push(row.id);
          }
          for (const ids of groups.values()) {
            ids.forEach((reviewer,i) => {
              const rotation=[...ids.slice(i+1),...ids.slice(0,i)];
              const student=rotation.find(id=>Object.hasOwn(task.submissions,id));
              if(!student||Object.hasOwn(task.assignments,reviewer))return;
              const submission=task.submissions[student];
              task.assignments[reviewer]={student,room:submission.room,version:submission.versions.at(-1).id};
            });
          }
        }
      } else fail('当前账号无法执行该课程操作。',403);
      return {...old};
    });
    return response({course:await courseView(bucket,course,user)});
  } catch (error) {
    if (error instanceof RoomError) return response({error:error.message},error.status);
    if (error instanceof SyntaxError) return response({error:'课程请求格式无效。'},400);
    throw error;
  }
}
