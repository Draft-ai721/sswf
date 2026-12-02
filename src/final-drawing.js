import {esc} from './materials.js';
import {planSvg,axonSvg,axonViewBox} from '../shared/space-planning.js';

export function finalDrawing(drawing,view,comments=[],viewBox) {
  const render=view==='axon'?axonSvg:planSvg;
  const source=render(drawing.plan,drawing.program,{viewBox});
  const box=source.match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  const pins=comments.filter(comment=>comment.drawingPoint?.view===view).map(({id,text,drawingPoint},i)=>{
    const x=box[0]+drawingPoint.x*box[2],y=box[1]+drawingPoint.y*box[3],radius=Math.min(box[2],box[3])*.024;
    return `<g class="drawing-version-pin" data-action="room-locate" data-id="${esc(id)}">
      <title>${esc(text)}</title><circle cx="${x}" cy="${y}" r="${radius}" fill="#315d82" stroke="white" stroke-width="${radius*.15}"/>
      <text x="${x}" y="${y+radius*.32}" fill="white" font-size="${radius}" text-anchor="middle" pointer-events="none">${i+1}</text>
    </g>`;
  }).join('');
  return source.replace('</svg>',pins+'</svg>');
}

export function finalDrawingComparisonFields(versions,selected) {
  return `<div data-course-shape-comparison>
    <div class="drawing-compare-controls"><label>参照版本<select data-compare-shape-version>${versions.filter(row=>row.id!==selected).map(row=>
      `<option value="${esc(row.id)}">V${row.number} · ${esc(row.label)}</option>`).reverse().join('')}</select></label>
    <label>视图<select data-compare-shape-view><option value="plan">平面</option><option value="axon">体块</option></select></label></div>
    <div class="drawing-compare-grid" data-compare-shape-content></div>
    <p data-compare-shape-status role="status"></p></div>`;
}

export function mountFinalDrawingComparison(root,room,readVersion) {
  const reference=root.querySelector('[data-compare-shape-version]'),view=root.querySelector('[data-compare-shape-view]');
  const status=root.querySelector('[data-compare-shape-status]'),content=root.querySelector('[data-compare-shape-content]');
  let key=0;
  async function draw(){
    const stamp=++key;
    try {
      status.textContent='正在读取参照版本…';
      const other=await readVersion(reference.value),current=room.version;
      if(!root.isConnected||stamp!==key)return;
      const from=other.snapshot.drawing,to=current.snapshot.drawing;
      if(!from||!to){content.replaceChildren();throw Error('此版使用上传原件，请打开该版本查看。');}
      const viewBox=view.value==='axon'?axonViewBox([from.plan,to.plan]):[-1.8,-1.8,Math.max(from.plan.width,to.plan.width)+3.6,Math.max(from.plan.depth,to.plan.depth)+3.6].join(' ');
      content.innerHTML=[other,current].map(version=>
        `<section><h3>V${version.number} · ${esc(version.label)}</h3>${finalDrawing(version.snapshot.drawing,view.value,[],viewBox)}</section>`).join('');
      status.textContent='同视角、同尺度';
    } catch(error) {if(root.isConnected&&stamp===key)status.textContent=error.message;}
  }
  reference.onchange=draw;view.onchange=draw;
  return draw();
}
