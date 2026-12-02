// Cubic free-form deformation in the source footprint's bounding box.
const division = 4;
const steps = 4;
const epsilon = 1e-7;
const unit = u => Math.max(0,Math.min(1,u));
const mix = (a,b,t) => a.map((x,i)=>x+(b[i]-x)*t);
const index = (x,y,z) => x+division*(y+division*z);

export function sourceFootprint(space) {
  if (space.geometry?.kind === 'polygon') return space.geometry.vertices;
  const {x,y,width,depth}=space;
  return [[x,y],[x+width,y],[x+width,y+depth],[x,y+depth]];
}

export function footprintBounds(points) {
  const xs=points.map(point=>point[0]), ys=points.map(point=>point[1]);
  const x=Math.min(...xs), y=Math.min(...ys);
  return {x,y,width:Math.max(...xs)-x,depth:Math.max(...ys)-y};
}

function frame(space) {
  const {x,y,width,depth}=footprintBounds(sourceFootprint(space));
  return {origin:[x,y,0], size:[width,depth,space.height]};
}

const basis = u => [(1-u)**3,3*u*(1-u)**2,3*u*u*(1-u),u**3];
const coordinates = i => [i%4,Math.floor(i/4)%4,Math.floor(i/16)];
const offsetKey = Object.freeze([0,0,0]);
const normalize = (point,{origin,size}) => point.map((value,i)=>unit((value-origin[i])/size[i]));
const empty = () => Array.from({length:64},()=>[0,0,0]);

function deformation(space) {
  const bounds=frame(space), controls=space.mass?.controls;
  const active=controls?.flatMap((offset,i)=>offset.some(Boolean)?[{offset,axis:coordinates(i)}]:[])||[];
  return point=>{
    if (!active.length) return point;
    const weights=normalize(point,bounds).map(basis), result=[...point];
    for (const {offset,axis} of active) {
      const weight=weights[0][axis[0]]*weights[1][axis[1]]*weights[2][axis[2]];
      for (let a=0;a<3;a++) result[a]+=weight*offset[a]*bounds.size[a];
    }
    return result;
  };
}

function subdivideEdge(deform,a,b,z) {
  const points=[];
  for(let i=0;i<steps;i++) points.push(deform([...mix(a,b,i/steps),z]));
  return points;
}

export function massRing(space,z=0) {
  const ring=sourceFootprint(space), deform=deformation(space);
  return ring.flatMap((point,i)=>subdivideEdge(deform,point,ring[(i+1)%ring.length],z));
}

export function validateMass(value,space) {
  if (value?.version!==1||!Array.isArray(value.controls)||value.controls.length!==64)
    throw Error('体块控制点格式无效。');
  const controls=Array.from(value.controls,(row,i)=>{
    if (!Array.isArray(row)||row.length!==3||![...row].every(n=>Number.isFinite(n)&&Math.abs(n)<=1)||i<16&&row[2]!==0)
      throw Error('体块位移无效，底层控制点保持在地面。');
    return row.map(n=>Math.round(n*100000)/100000);
  });
  // Bound each row of the displacement gradient over the entire cage.
  // A norm strictly below one makes the map injective and prevents inverted surfaces.
  for(let component=0;component<3;component++){
    const bound=[0,0,0];
    for(let i=0;i<controls.length;i++){
      const point=coordinates(i);
      for(let a=0;a<3;a++){
        if(point[a]===3)continue;
        const next=[...point];next[a]++;
        const delta=Math.abs(controls[index(...next)][component]-controls[i][component]);
        bound[a]=Math.max(bound[a],3*delta);
      }
    }
    if(bound.reduce((a,b)=>a+b,0)>=.97)throw Error('形变幅度过大，请缩短位移或扩大影响范围。');
  }
  if(!controls.some(row=>row.some(Boolean))) return undefined;
  const candidate={...space,mass:{version:1,controls}};
  if (massRing(candidate).some(point=>point[0]<-epsilon||point[1]<-epsilon))throw Error('底边超出画布，请向内调整。');
  return candidate.mass;
}

export function sculptMass(space,point,delta,radius,{locked=[],mirror=false}={}) {
  const bounds=frame(space);
  const uvw=normalize(point,bounds);
  const original=space.mass?.controls||empty();
  const reach=Math.max(.25,Math.min(1.4,radius));
  const nearest=uvw.map(value=>Math.round(value*3)/3);
  const fixed=new Set(locked);
  const mirrored=[1-nearest[0],nearest[1],nearest[2]];
  const influence=(coord,center)=>{
    const distance=Math.hypot(...coord.map((value,a)=>value/3-center[a]));
    const t=Math.max(0,1-distance/reach);
    return t*t*(3-2*t);
  };
  const controls=original.map((offset,i)=>{
    if(fixed.has(i))return offset;
    const coord=coordinates(i), main=influence(coord,nearest), other=mirror?influence(coord,mirrored):0;
    return offset.map((value,a)=>{
      const weight=mirror&&a===0?main-other:Math.max(main,other);
      return value+(i<16&&a===2?0:delta[a]*weight/bounds.size[a]);
    });
  });
  return validateMass({version:1,controls},space);
}

export function massControlPoints(space) {
  const bounds=frame(space), controls=space.mass?.controls;
  return Array.from({length:64},(_,i)=>{
    const axes=coordinates(i), source=axes.map((v,a)=>bounds.origin[a]+bounds.size[a]*v/3);
    const offset=controls?.[i]||offsetKey;
    return {index:i,source,position:source.map((v,a)=>v+offset[a]*bounds.size[a])};
  });
}

const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
const area = ring => ring.reduce((sum,p,i)=>sum+cross([0,0],p,ring[(i+1)%ring.length]),0);
function capTriangles(ring) {
  const open=[...ring];
  const triangles=[];
  while(open.length>3){
    let possible=false;
    for(let i=0;i<open.length;i++){
      const a=open[(i+open.length-1)%open.length],b=open[i],c=open[(i+1)%open.length];
      const turn=cross(a,b,c);
      if(Math.abs(turn)<=epsilon){open.splice(i,1);possible=true;break}
      if(turn<0||open.some(p=>p!==a&&p!==b&&p!==c&&cross(a,b,p)>=-epsilon&&cross(b,c,p)>=-epsilon&&cross(c,a,p)>=-epsilon))continue;
      triangles.push([a,b,c]);open.splice(i,1);possible=true;break;
    }
    if(!possible)break;
  }
  if(open.length===3)triangles.push(open);
  return triangles;
}

// Keep the cap and walls on the same parameterized surface in every renderer.
export function massFaces(space) {
  let ring=sourceFootprint(space);
  if(area(ring)<0)ring=[...ring].reverse();
  const faces=[], deform=deformation(space), h=space.height;
  function add(points,axis,roof){
    faces.push({points:points.map(deform),point:points[0].map((_,a)=>points.reduce((sum,row)=>sum+row[a],0)/points.length),axis,roof});
  }
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];
    const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const normal=[(b[1]-a[1])/length,(a[0]-b[0])/length,0];
    for(let u=0;u<steps;u++) for(let v=0;v<steps;v++){
      const start=mix(a,b,u/steps),end=mix(a,b,(u+1)/steps);
      const z=v*h/steps,next=(v+1)*h/steps;
      add([[...start,z],[...end,z],[...end,next],[...start,next]],normal,false);
    }
  }
  for(const [a,b,c] of capTriangles(ring)){
    const point=(i,j)=>[a[0]+((b[0]-a[0])*i+(c[0]-a[0])*j)/steps,
      a[1]+((b[1]-a[1])*i+(c[1]-a[1])*j)/steps,h];
    for(let i=0;i<steps;i++) for(let j=0;j<steps-i;j++){
      add([point(i,j),point(i+1,j),point(i,j+1)],[0,0,1],true);
      if(i+j<steps-1)add([point(i+1,j),point(i+1,j+1),point(i,j+1)],[0,0,1],true);
    }
  }
  return faces;
}

export function massSection(space,axis='x',fraction=.5) {
  const useX=axis==='x', dimension=useX?0:1, across=useX?1:0;
  const {origin,size}=frame(space);
  const cut=origin[dimension]+size[dimension]*unit(fraction);
  const faces=[...massFaces(space).map(row=>row.points),massRing(space)];
  const segments=[];
  for(const points of faces){
    const hits=[];
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      // A half-open convention avoids counting shared vertices twice.
      if((a[dimension]>=cut)===(b[dimension]>=cut))continue;
      const at=mix(a,b,(cut-a[dimension])/(b[dimension]-a[dimension]));
      hits.push([at[across],at[2]]);
    }
    if(points===faces.at(-1))hits.sort((a,b)=>a[0]-b[0]);
    for(let i=0;i+1<hits.length;i+=2)segments.push([hits[i],hits[i+1]]);
  }
  return {segments,cut};
}
