const round=n=>Math.round(n*10)/10;
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
export const drawingRoomLabel=text=>/客厅|起居|餐厅|卧室|主卧|次卧|厨房|卫生间|书房|阳台|储藏|bath(?:room)?|living|kitchen|bedroom|study|balcony/i.test(text);
export const drawingDimension=text=>/^\d{3,6}(?:\.\d+)?\s*(?:mm|毫米)?$|^\d{1,3}(?:\.\d+)?\s*(?:m|米)$/i.test(text);

function unpairedSpans(from,to,occupied){
  let spans=[[from,to]];
  for(const [a,b] of occupied){
    spans=spans.flatMap(([start,end])=>{
      if(a>=end||b<=start)return [[start,end]];
      const remaining=[];
      if(start<a)remaining.push([start,a]);
      if(b<end)remaining.push([b,end]);
      return remaining;
    });
  }
  return spans;
}

function vectorEdgePairs(rows,axis,extent,minLength,maxThickness){
  const pairs=[],walls=[];
  const occupied=rows.map(()=>[]);
  const minThickness=Math.max(2.5,extent*.0025);
  for(const [i,edge] of rows.entries()){
    for(let j=i+1;j<rows.length;j++){
      const other=rows[j],t=Math.abs(edge.at-other.at);
      if(t<minThickness||t>maxThickness)continue;
      const from=Math.max(edge.from,other.from),to=Math.min(edge.to,other.to);
      const outline=edge.path!==undefined&&edge.path===other.path;
      if(outline&&edge.direction===other.direction)continue;
      const minSpan=Math.max(minLength,t*1.7);
      if(to-from<minSpan||(!outline&&to-from<Math.min(edge.to-edge.from,other.to-other.from)*.65))continue;
      pairs.push({i,j,t,from,to,at:(edge.at+other.at)/2,outline,minSpan});
    }
  }
  pairs.sort((a,b)=>Number(b.outline)-Number(a.outline)||a.t-b.t||(b.to-b.from)-(a.to-a.from));
  for(const {i,j,t,from,to,at,minSpan} of pairs){
    for(const [start,end] of unpairedSpans(from,to,[...occupied[i],...occupied[j]])){
      if(end-start<minSpan)continue;
      occupied[i].push([start,end]);occupied[j].push([start,end]);
      walls.push({a:axis?[at,start]:[start,at],b:axis?[at,end]:[end,at],t,openings:[]});
    }
  }
  return walls;
}

export function wallsFromLines(lines,width,height,{vector=false}={}){
  const extent=Math.max(width,height);
  const minLength=vector?Math.max(7,extent*.012):Math.max(16,extent*.035);
  const maxThickness=Math.max(6,extent*(vector ? .025 : .042));
  const wide=[];
  const axes=[[],[]];
  for(const {a,b,stroke=0,path} of lines){
    const length=distance(a,b);
    if(!Number.isFinite(length)||length<minLength)continue;
    if(stroke>=Math.max(3,extent*.002)&&stroke<=maxThickness&&length>=stroke*3){
      wide.push({a,b,t:stroke,openings:[]});
      continue;
    }
    for(let axis=0;axis<2;axis++){
      const other=1-axis;
      if(Math.abs(a[other]-b[other])>Math.max(2,length*.02))continue;
      const from=Math.min(a[axis],b[axis]),to=Math.max(a[axis],b[axis]),at=(a[other]+b[other])/2;
      axes[axis].push({from,to,at,path,direction:Math.sign(b[axis]-a[axis])});
    }
  }
  for(let axis=0;axis<2;axis++){
    const rows=axes[axis].sort((a,b)=>(b.to-b.from)-(a.to-a.from)).slice(0,360);
    if(vector){
      wide.push(...vectorEdgePairs(rows,axis,extent,minLength,maxThickness));
      continue;
    }
    const used=new Set();
    for(const [i,line] of rows.entries()){
      if(used.has(i))continue;
      let choice=null;
      for(const [j,other] of rows.entries()){
        if(j===i||used.has(j))continue;
        const t=Math.abs(line.at-other.at),from=Math.max(line.from,other.from),to=Math.min(line.to,other.to);
        if(t<Math.max(3.5,extent*.0025)||t>maxThickness||to-from<Math.max(minLength,t*3,(line.to-line.from)*.55))continue;
        if(!choice||t<choice.t)choice={j,t,from,to,at:(other.at+line.at)/2};
      }
      if(!choice)continue;
      used.add(i);used.add(choice.j);
      const {from,to,at,t}=choice;
      wide.push({a:axis?[at,from]:[from,at],b:axis?[at,to]:[to,at],t,openings:[]});
    }
  }
  const result=[];
  for(const wall of wide.sort((a,b)=>distance(b.a,b.b)-distance(a.a,a.b))){
    const duplicate=result.some(other=>{
      const tolerance=Math.max(2,Math.min(wall.t,other.t)*.55);
      return distance(wall.a,other.a)+distance(wall.b,other.b)<tolerance*2||
        distance(wall.a,other.b)+distance(wall.b,other.a)<tolerance*2;
    });
    if(!duplicate)result.push(wall);
    if(result.length===180)break;
  }
  return result;
}

export function snapToWall(point,walls,exclude,tolerance){
  let near=point,min=tolerance;
  for(const [index,wall] of walls.entries()){
    if(index===exclude)continue;
    const [dx,dy]=[wall.b[0]-wall.a[0],wall.b[1]-wall.a[1]];
    const ratio=((point[0]-wall.a[0])*dx+(point[1]-wall.a[1])*dy)/(dx*dx+dy*dy);
    const t=Math.max(0,Math.min(1,ratio));
    const target=[wall.a[0]+t*dx,wall.a[1]+t*dy];
    const gap=distance(point,target);
    if(gap<min){min=gap;near=target;}
  }
  return near.map(round);
}

export function drawingToHouseSpec({name,walls,scale,height=2800,heightEstimated=true,labels=[],furniture=[]}){
  if(!Number.isFinite(scale)||scale<=0||scale>10000)throw Error('请输入有效的定标长度。');
  if(walls.length<3)throw Error('请至少保留或描出三段墙体。');
  const toWorld=p=>p.map(v=>round(v*scale));
  const result=walls.map(wall=>{
    const a=toWorld(wall.a),b=toWorld(wall.b);
    const len=distance(a,b);
    if(len<40)throw Error('有墙段短于 40 毫米，请调整端点或核对比例。');
    const axis=a[1]===b[1]?0:a[0]===b[0]?1:null;
    const base=axis===null?0:Math.min(a[axis],b[axis]);
    const openings=(wall.openings||[]).flatMap(({type,start,end})=>{
      const from=round(base+len*start),to=round(base+len*end);
      return to-from>=15?[{type,from,to,unsure:true}]:[];
    });
    return {a,b,t:round(Math.max(20,Math.min(1500,wall.t*scale))),openings};
  });
  const rooms=labels.filter(label=>label.kind?label.kind==='room':drawingRoomLabel(label.text)).slice(0,40).map(label=>({name:label.text,at:toWorld(label.at)}));
  const placements=furniture.map(({key,at,size,rot})=>{
    const [w,d]=size.map(n=>round(Math.max(50,Math.min(15000,n*scale))));
    return {key,at:toWorld(at),w,d,rot};
  });
  return {name:String(name||'户型草稿').slice(0,120),height,phase:'renovate',autoElec:false,
    ...(heightEstimated?{heightFrom:'estimated'}:{}),walls:result,rooms,...(placements.length?{furniture:placements}:{})};
}
