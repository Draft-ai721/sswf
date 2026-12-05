// Convert supported PDF.js vector painting operations into page-pixel candidates.
const identity=[1,0,0,1,0,0];
const multiply=([a,b,c,d,e,f],[g,h,i,j,k,l])=>[a*g+c*h,b*g+d*h,a*i+c*j,b*i+d*j,a*k+c*l+e,b*k+d*l+f];
const transform=([a,b,c,d,e,f],x,y)=>[a*x+c*y+e,b*x+d*y+f];
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);

export function drawingPdfLines({fnArray,argsArray},viewport,ops){
  const limit=18000;
  const dark=color=>color&&color.length===3&&Math.max(...color)<=110;
  const strokeOps=new Set([ops.stroke,ops.closeStroke,ops.fillStroke,ops.eoFillStroke,ops.closeFillStroke,ops.closeEOFillStroke]);
  const fillOps=new Set([ops.fill,ops.eoFill,...[...strokeOps].slice(2)]);
  const closeOps=new Set([ops.closeStroke,ops.closeFillStroke,ops.closeEOFillStroke]);
  const saved=[],out=[];
  let matrix=viewport.transform||identity,weight=1,dashed=false,strokeDark=true,fillDark=true,path=[],rects=[],last=null,start=null;
  const move=p=>{last=p;start=p;};
  const line=p=>{if(last)path.push([last,p]);last=p;};
  const reset=()=>{path=[];rects=[];last=null;start=null;};
  for(const [index,fn] of fnArray.entries()){
    const args=argsArray[index]||[];
    if(fn===ops.save||fn===ops.paintFormXObjectBegin){saved.push({matrix,weight,dashed,strokeDark,fillDark});if(fn===ops.paintFormXObjectBegin&&args[0])matrix=multiply(matrix,args[0]);}
    else if(fn===ops.restore||fn===ops.paintFormXObjectEnd){const state=saved.pop();if(state)({matrix,weight,dashed,strokeDark,fillDark}=state);}
    else if(fn===ops.transform)matrix=multiply(matrix,args);
    else if(fn===ops.setLineWidth)weight=args[0];
    else if(fn===ops.setDash)dashed=!!args[0]?.length;
    else if(fn===ops.setStrokeRGBColor)strokeDark=dark(args);
    else if(fn===ops.setFillRGBColor)fillDark=dark(args);
    else if(fn===ops.constructPath){
      const [commands,values]=args;
      if(!commands?.[Symbol.iterator]||!values)continue;
      let offset=0;
      for(const command of commands){
        const x=values[offset],y=values[offset+1];
        if(command===ops.moveTo){move(transform(matrix,x,y));offset+=2;}
        else if(command===ops.lineTo){line(transform(matrix,x,y));offset+=2;}
        else if(command===ops.rectangle){
          const w=values[offset+2],h=values[offset+3];
          const pts=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(([a,b])=>transform(matrix,a,b));
          move(pts[0]);for(const p of pts.slice(1))line(p);line(pts[0]);rects.push(pts);offset+=4;
        }else if(command===ops.closePath){if(start)line(start);}
        else if(command===ops.curveTo||command===ops.curveTo2||command===ops.curveTo3){
          const n=command===ops.curveTo?6:4;
          last=transform(matrix,values[offset+n-2],values[offset+n-1]);offset+=n;
        }
      }
    }else if(fn===ops.closePath){if(start)line(start);}
    else if(strokeOps.has(fn)||fillOps.has(fn)||fn===ops.endPath){
      if(closeOps.has(fn)&&start)line(start);
      const pixels=Math.sqrt(Math.abs(matrix[0]*matrix[3]-matrix[1]*matrix[2]));
      if(strokeOps.has(fn)&&strokeDark&&!dashed)for(const [a,b] of path){if(distance(a,b)>3)out.push({a,b,stroke:weight*pixels,path:index});if(out.length===limit)return out;}
      if(fillOps.has(fn)&&fillDark)for(const [p,q,r,s] of rects){
        const horizontal=distance(p,q),vertical=distance(q,r);
        const midpoint=(u,v)=>[(u[0]+v[0])/2,(u[1]+v[1])/2];
        if(horizontal>vertical*3)out.push({a:midpoint(p,s),b:midpoint(q,r),stroke:vertical});
        if(vertical>horizontal*3)out.push({a:midpoint(p,q),b:midpoint(r,s),stroke:horizontal});
        if(out.length===limit)return out;
      }
      reset();
    }
  }
  return out;
}
