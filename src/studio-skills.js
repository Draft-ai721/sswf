import {esc} from './materials.js';
import {planSvg} from '../shared/space-planning.js';
import {AUDIT_SKILL,COMPARE_SKILL,STUDIO_SKILL_LABELS,TRACE_SKILL} from '../shared/studio-skills.js';
import {optionComparison} from './studio-comparison.js';

const questions=items=>items?.length?`<h3>待核对</h3><ul>${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'';
function materialLabels(run,ids){
  return ids.map(id=>run.sources.find(source=>source.id===id)?.label).filter(Boolean).join('、');
}

function reportText(run){
  const evidence=new Map((run.skillEvidence||[]).flatMap(group=>group.evidence.map(row=>[row.id,{...row,label:group.label}])));
  const observations=run.output.observations||[];
  return `<p>${esc(run.output.message)}</p>${observations.map(observation=>{
    const inputs=observation.evidenceIds.map(id=>evidence.get(id)).filter(Boolean);
    const materials=materialLabels(run,observation.sourceIds);
    return `<article class="studio-skill-note"><h3>${esc(observation.title)}</h3><p>${esc(observation.comment)}</p>
      ${inputs.length?`<ul>${inputs.map(row=>`<li>${esc(row.label+' · '+row.caption+' · '+row.detail)}</li>`).join('')}</ul>`:''}
      ${materials?`<p><b>材料依据</b> ${esc(materials)}</p>`:''}</article>`;
  }).join('')}${questions(run.output.questions)}`;
}

export function skillHistoryMarkup(run){
  if(run.assistantSkill===TRACE_SKILL){
    const trace=run.output.trace;
    return `<p>${esc(run.output.message)}</p>${trace?`<h3>${esc(trace.title)}</h3><p><b>依据</b> ${esc(materialLabels(run,trace.sourceIds))}</p>`:''}
      ${questions([...(trace?.checks||run.output.checks||[]),...(run.output.questions||[])])}`;
  }
  return reportText(run);
}

function evidenceMarkup(group,stale){
  return `<details class="studio-skill-evidence" open><summary>${esc(group.label+' · '+group.title)} 的画布证据</summary>
    <ul>${group.evidence.map(row=>`<li><div><b>${esc(row.caption)}</b> <span>${esc(row.detail)}</span></div>
      ${row.spaceIds.length&&!stale?`<button type="button" data-action="studio-skill-locate" data-id="${esc(row.id)}">在平面定位</button>`:''}</li>`).join('')}</ul>
  </details>`;
}

export function studioSkillMarkup({run,choices,mode,stale,busy},workflow){
  const skill=run.assistantSkill;
  if(skill===TRACE_SKILL&&choices){
    const {option,program,metrics}=choices[0].preview;
    const u=option.plan.underlay;
    const trace=run.output.trace;
    const hint=trace.mode==='image'?'轮廓为 AI 从图上估读，体块初始高度为 3 m。':'轮廓来自当前方案中学生描出的空间。';
    return `<section class="studio-comparison studio-trace-preview" data-studio-skill-result="${skill}" aria-label="底图体块预览">
      <div class="studio-compare-controls"><h2>核对底图轮廓</h2>
        <button type="button" data-action="studio-discard-preview" ${busy?'disabled':''}>返回画布</button></div>
      <p>底图第 ${u.page} 页 · <a href="/api/files/${esc(u.sourceFileId)}?preview=1" target="_blank" rel="noopener">查看原件</a></p>
      <p>${u.calibrationMeters?`定标线段为 ${u.calibrationMeters} m（学生输入）。`:'底图尚未用已知距离定标，以下面积为估算。'} ${hint}</p>
      <div class="studio-trace-overlay">${planSvg({...option.plan,underlay:{...u,opacity:.85}},program,{scope:'trace-overlay'})}</div>
      <p>${metrics.placed} 个闭合空间 · ${metrics.area} ㎡</p>${skillHistoryMarkup(run)}
      ${stale?'<p role="status">工作稿已变化，请重新识别。</p>':''}
      <div class="studio-preview-actions"><button type="button" data-action="studio-accept-concept" data-value="0" ${busy||stale?'disabled':''}>确认并生成体块</button></div>
    </section>`;
  }
  const compare=skill===COMPARE_SKILL;
  const groups=run.skillEvidence||[];
  const options=groups.map(group=>workflow.options.find(option=>option.id===group.optionId));
  const compareViews=compare&&options.length===2&&options.every(Boolean)&&!stale;
  return `<section class="studio-comparison studio-skill-report" data-studio-skill-result="${esc(skill)}" aria-label="${STUDIO_SKILL_LABELS[skill]}">
    <div class="studio-compare-controls"><h2>${STUDIO_SKILL_LABELS[skill]}</h2>
      ${compareViews?`<button type="button" data-action="studio-concept-view" data-value="plan" aria-pressed="${mode==='plan'}">平面</button>
        <button type="button" data-action="studio-concept-view" data-value="axon" aria-pressed="${mode==='axon'}">体块</button>`:''}
      <button type="button" data-action="studio-discard-preview">返回画布</button>
    </div>
    ${stale?'<p role="status">以下结果对应检查时的草稿。需要定位时，请重新检查。</p>':''}
    ${compareViews?optionComparison(...options,workflow.program,workflow.relationships,{mode,scope:'skill-options'}):''}
    ${compare?'':'<p>共边由平面轮廓计算。墙厚、门窗和通行需要结合图纸核对。</p>'}
    <div class="studio-skill-evidence-list">${groups.map(group=>evidenceMarkup(group,stale)).join('')}</div>
    ${reportText(run)}
  </section>`;
}

export const isAnalysisSkill=skill=>[AUDIT_SKILL,COMPARE_SKILL].includes(skill);
