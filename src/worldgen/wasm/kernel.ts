/**
 * What `fastNoise`, the helpers in `compileDensity` and the search in `SurfaceFinder` do, once more for WebAssembly.
 * Every result has to be the same to the last bit, so operations keep the order they have there.
 *
 * It is a small part of JavaScript, see `translate`: names ending in `$i` are integers or addresses, those ending in
 * `$v` hold two floats, all others are floats. Names in capitals are filled in by `WasmScanner`, which also lays out
 * the memory. Names beginning with `G_` are the methods of the generated code, which shares X, Z, C and BL.
 */

const gradient = (target: string, octave: string, hash: string) =>
  `${target}=GRADIENTS$i+((load8$i(${octave}+((${hash})&255))&15)<<5);`;

/** One corner of the cube around a point: the gradient there times the distance to it. */
const corner = (name: string, hash: string, dx: string, dy: string, dz: string) => `
  ${gradient('q$i', 'o$i', hash)}
  const ${name}=loadF(q$i)*${dx}+loadF(q$i+8)*${dy}+loadF(q$i+16)*${dz};`;

/** The same for two octaves at once, with hashes in variables ending in A and B. */
const corners2 = (name: string, hash: string, offset: string, dx: string, dy: string, dz: string) => `
  ${gradient('q$i', 'o$i', `${hash}A$i${offset}`)}
  ${gradient('r$i', 's$i', `${hash}B$i${offset}`)}
  const ${name}$v=vadd(vadd(vmul(vload2(q$i,r$i),${dx}$v),vmul(vload2(q$i+8,r$i+8),${dy}$v)),vmul(vload2(q$i+16,r$i+16),${dz}$v));`;

const hashes2 = (octave: string, end: string) => `
  const h${end}$i=load8$i(${octave}+(x${end}$i&255)),i${end}$i=load8$i(${octave}+((x${end}$i+1)&255));
  const j${end}$i=load8$i(${octave}+((h${end}$i+y${end}$i)&255))+z${end}$i,k${end}$i=load8$i(${octave}+((h${end}$i+y${end}$i+1)&255))+z${end}$i;
  const l${end}$i=load8$i(${octave}+((i${end}$i+y${end}$i)&255))+z${end}$i,m${end}$i=load8$i(${octave}+((i${end}$i+y${end}$i+1)&255))+z${end}$i;`;

const fade = (name: string, d: string) => `const ${name}=${d}*${d}*${d}*(${d}*(${d}*6-15)+10);`;
const fade2 = (name: string, d: string) =>
  `const ${name}$v=vmul(vmul(vmul(${d}$v,${d}$v),${d}$v),vadd(vmul(${d}$v,vsub(vmul(${d}$v,vsplat(6)),vsplat(15))),vsplat(10)));`;
const lerp2 = (name: string, t: string, a: string, b: string) => `const ${name}$v=vadd(${a}$v,vmul(${t}$v,vsub(${b}$v,${a}$v)));`;

/** One corner of the square around a point at Y = 0. */
const flatCorner = (name: string, low: string, high: string, dx: string, dz: string) => `
  q$i=o$i+((load8$i(o$i+((${low})&255))&15)<<9)+((load8$i(o$i+((${high})&255))&15)<<5);
  const ${name}=loadF(q$i+784)*${dx}+loadF(q$i+792)+loadF(q$i+800)*${dz};`;

/** An octave is 256 hashes followed by the offsets of x, y and z: 280 bytes. */
const NOISE = `
function smear(g,yScale,yLimit){
  const t=yLimit>=0&&yLimit<g?yLimit:g;
  return g-Math.floor(t/yScale+1e-7)*yScale;
}
function octave(o$i,px,py,pz){
  const x=px+loadF(o$i+256),y=py+loadF(o$i+264),z=pz+loadF(o$i+272);
  const xf=Math.floor(x),yf=Math.floor(y),zf=Math.floor(z);
  const x0$i=xf,y0$i=yf,z0$i=zf;
  const d=x-xf,g=y-yf,f=z-zf;
  const h$i=load8$i(o$i+(x0$i&255)),i$i=load8$i(o$i+((x0$i+1)&255));
  const j$i=load8$i(o$i+((h$i+y0$i)&255))+z0$i,k$i=load8$i(o$i+((h$i+y0$i+1)&255))+z0$i;
  const l$i=load8$i(o$i+((i$i+y0$i)&255))+z0$i,m$i=load8$i(o$i+((i$i+y0$i+1)&255))+z0$i;
  const d1=d-1,g1=g-1,f1=f-1;
  let q$i=0;
  ${corner('n000', 'j$i', 'd', 'g', 'f')}
  ${corner('n100', 'l$i', 'd1', 'g', 'f')}
  ${corner('n010', 'k$i', 'd', 'g1', 'f')}
  ${corner('n110', 'm$i', 'd1', 'g1', 'f')}
  ${corner('n001', 'j$i+1', 'd', 'g', 'f1')}
  ${corner('n101', 'l$i+1', 'd1', 'g', 'f1')}
  ${corner('n011', 'k$i+1', 'd', 'g1', 'f1')}
  ${corner('n111', 'm$i+1', 'd1', 'g1', 'f1')}
  ${fade('u', 'd')}
  ${fade('v', 'g')}
  ${fade('w', 'f')}
  const a0=n000+u*(n100-n000),a1=n010+u*(n110-n010),b0=n001+u*(n101-n001),b1=n011+u*(n111-n011);
  const a=a0+v*(a1-a0),b=b0+v*(b1-b0);
  return a+w*(b-a);
}
function octaves2$v(o$i,s$i,px$v,py$v,pz$v,scaleA,limitA,scaleB,limitB){
  const x$v=vadd(px$v,vload2(o$i+256,s$i+256)),y$v=vadd(py$v,vload2(o$i+264,s$i+264)),z$v=vadd(pz$v,vload2(o$i+272,s$i+272));
  const xf$v=vfloor(x$v),yf$v=vfloor(y$v),zf$v=vfloor(z$v);
  const d$v=vsub(x$v,xf$v),g$v=vsub(y$v,yf$v),f$v=vsub(z$v,zf$v);
  const xA$i=vlane0(xf$v),xB$i=vlane1(xf$v),yA$i=vlane0(yf$v),yB$i=vlane1(yf$v),zA$i=vlane0(zf$v),zB$i=vlane1(zf$v);
  let e$v=g$v;
  if(scaleA!==0)e$v=vpair(smear(vlane0(g$v),scaleA,limitA),smear(vlane1(g$v),scaleB,limitB));
  ${hashes2('o$i', 'A')}
  ${hashes2('s$i', 'B')}
  const one$v=vsplat(1);
  const d1$v=vsub(d$v,one$v),e1$v=vsub(e$v,one$v),f1$v=vsub(f$v,one$v);
  let q$i=0,r$i=0;
  ${corners2('n000', 'j', '', 'd', 'e', 'f')}
  ${corners2('n100', 'l', '', 'd1', 'e', 'f')}
  ${corners2('n010', 'k', '', 'd', 'e1', 'f')}
  ${corners2('n110', 'm', '', 'd1', 'e1', 'f')}
  ${corners2('n001', 'j', '+1', 'd', 'e', 'f1')}
  ${corners2('n101', 'l', '+1', 'd1', 'e', 'f1')}
  ${corners2('n011', 'k', '+1', 'd', 'e1', 'f1')}
  ${corners2('n111', 'm', '+1', 'd1', 'e1', 'f1')}
  ${fade2('u', 'd')}
  ${fade2('v', 'g')}
  ${fade2('w', 'f')}
  ${lerp2('a0', 'u', 'n000', 'n100')}
  ${lerp2('a1', 'u', 'n010', 'n110')}
  ${lerp2('b0', 'u', 'n001', 'n101')}
  ${lerp2('b1', 'u', 'n011', 'n111')}
  ${lerp2('a', 'v', 'a0', 'a1')}
  ${lerp2('b', 'v', 'b0', 'b1')}
  ${lerp2('all', 'w', 'a', 'b')}
  return all$v;
}
function wrap(v){return v<16777216&&v>=-16777216?v:v-Math.floor(v/33554432+0.5)*33554432;}

/* Hashes, those below and above per X, offsets of x and z, and from 784 on blended gradients of 32 bytes each. */
function flatOctave(o$i,px,pz){
  const x=px+loadF(o$i+768),z=pz+loadF(o$i+776);
  const xf=Math.floor(x),zf=Math.floor(z);
  const d=x-xf,f=z-zf;
  const x0$i=xf,z0$i=zf;
  const i$i=o$i+(x0$i&255),j$i=o$i+((x0$i+1)&255);
  const lowA$i=load8$i(i$i+256)+z0$i,highA$i=load8$i(i$i+512)+z0$i,lowB$i=load8$i(j$i+256)+z0$i,highB$i=load8$i(j$i+512)+z0$i;
  let q$i=0;
  ${flatCorner('n00', 'lowA$i', 'highA$i', 'd', 'f')}
  ${flatCorner('n10', 'lowB$i', 'highB$i', '(d-1)', 'f')}
  ${flatCorner('n01', 'lowA$i+1', 'highA$i+1', 'd', '(f-1)')}
  ${flatCorner('n11', 'lowB$i+1', 'highB$i+1', '(d-1)', '(f-1)')}
  ${fade('u', 'd')}
  ${fade('w', 'f')}
  const a=n00+u*(n10-n00),b=n01+u*(n11-n01);
  return a+w*(b-a);
}

/* The number of octaves, then 24 bytes for each: addresses of the octave and the flat one, frequency and amplitude. */
function normal_sample(n$i,x,y,z){
  let v=0;
  const end$i=n$i+load32$i(n$i)*24;
  let a$i=n$i;
  for(;a$i+24<end$i;a$i+=48){
    const f=loadF(a$i+16),g=loadF(a$i+40);
    const o$v=octaves2$v(load32$i(a$i+8),load32$i(a$i+32),vpair(wrap(x*f),wrap(x*g)),vpair(wrap(y*f),wrap(y*g)),vpair(wrap(z*f),wrap(z*g)),0,0,0,0);
    v+=loadF(a$i+24)*vlane0(o$v);
    v+=loadF(a$i+48)*vlane1(o$v);
  }
  if(a$i<end$i){
    const f=loadF(a$i+16);
    v+=loadF(a$i+24)*octave(load32$i(a$i+8),wrap(x*f),wrap(y*f),wrap(z*f));
  }
  return v;
}
function normal_flat(n$i,x,z){
  let v=0;
  const end$i=n$i+load32$i(n$i)*24;
  for(let a$i=n$i;a$i<end$i;a$i+=24){
    const f=loadF(a$i+16);
    v+=loadF(a$i+24)*flatOctave(load32$i(a$i+12),wrap(x*f),wrap(z*f));
  }
  return v;
}

/* Five factors, then the octaves: 8 of the main noise, 16 for the lower limit and 16 for the upper one. */
function blended_sample(n$i,x,y,z){
  const xz=loadF(n$i),sx=x*xz,sy=y*loadF(n$i+8),sz=z*xz;
  const xzFactor=loadF(n$i+16),yFactor=loadF(n$i+24),reach=loadF(n$i+32);
  const fx=sx/xzFactor,fy=sy/yFactor,fz=sz/xzFactor,fs=reach/yFactor;
  let blend=0,factor=1;
  let o$i=n$i+40;
  for(let i$i=0;i$i<8;i$i+=2){
    const half=factor/2;
    const n$v=octaves2$v(o$i,o$i+280,vpair(wrap(fx*factor),wrap(fx*half)),vpair(wrap(fy*factor),wrap(fy*half)),vpair(wrap(fz*factor),wrap(fz*half)),fs*factor,fy*factor,fs*half,fy*half);
    blend+=vlane0(n$v)/factor;
    blend+=vlane1(n$v)/half;
    factor=half/2;
    o$i+=560;
  }
  blend=(blend/10+1)/2;
  let low=0,high=0;
  factor=1;
  for(let i$i=0;i$i<16;i$i+=2){
    const half=factor/2;
    const xx$v=vpair(wrap(sx*factor),wrap(sx*half)),yy$v=vpair(wrap(sy*factor),wrap(sy*half)),zz$v=vpair(wrap(sz*factor),wrap(sz*half));
    if(blend<1){
      const n$v=octaves2$v(o$i,o$i+280,xx$v,yy$v,zz$v,reach*factor,sy*factor,reach*half,sy*half);
      low+=vlane0(n$v)/factor;
      low+=vlane1(n$v)/half;
    }
    if(blend>0){
      const n$v=octaves2$v(o$i+4480,o$i+4760,xx$v,yy$v,zz$v,reach*factor,sy*factor,reach*half,sy*half);
      high+=vlane0(n$v)/factor;
      high+=vlane1(n$v)/half;
    }
    factor=half/2;
    o$i+=560;
  }
  const t=Math.min(1,Math.max(0,blend));
  return (low/512+t*(high/512-low/512))/128;
}
`;

const RUNTIME = `
function R_gradient(y,fromY,toY,a,b){
  const t=(y-fromY)/(toY-fromY);
  return t<0?a:t>1?b:a+t*(b-a);
}
function R_squeeze(v){
  const c=Math.min(1,Math.max(-1,v));
  return c/2-(c*c*c)/24;
}
function R_weird1(n$i,v,x,y,z){
  const r=v<-0.5?0.75:v<0?1:v<0.5?1.5:2;
  return r*Math.abs(normal_sample(n$i,x/r,y/r,z/r));
}
function R_weird2(n$i,v,x,y,z){
  const r=v<-0.75?0.5:v<-0.5?0.75:v<0.5?1:v<0.75?2:3;
  return r*Math.abs(normal_sample(n$i,x/r,y/r,z/r));
}
function R_extend(c,at,v,d){return Math.fround(v+Math.fround(d*Math.fround(c-at)));}
function R_segment(c,at0,at1,d0,d1,v0,v1){
  const t=Math.fround(Math.fround(c-at0)/Math.fround(at1-at0));
  const a=Math.fround(Math.fround(d0*Math.fround(at1-at0))-Math.fround(v1-v0));
  const b=Math.fround(Math.fround(-d1*Math.fround(at1-at0))+Math.fround(v1-v0));
  const base=Math.fround(v0+Math.fround(t*Math.fround(v1-v0)));
  const curve=Math.fround(a+Math.fround(t*Math.fround(b-a)));
  return Math.fround(base+Math.fround(Math.fround(t*Math.fround(1-t))*curve));
}
function R_segmentBound(c0,c1,at0,at1,d0,d1,v0,v1,isHigh$i){
  const width=at1-at0;
  const t0=Math.max(0,(c0-at0)/width),t1=Math.min(1,(c1-at0)/width);
  const w0=t0*t0*(3-2*t0),w1=t1*t1*(3-2*t1);
  const a=v0+(v1-v0)*w0,b=v0+(v1-v0)*w1;
  let bulge=0;
  if(t1-t0<1e-9)bulge=width*t0*(1-t0)*(d0*(1-t0)-d1*t0);
  else if(isHigh$i)bulge=(Math.max(0,d0*width)+Math.max(0,-d1*width))*(4/27);
  else bulge=(Math.min(0,d0*width)+Math.min(0,-d1*width))*(4/27);
  return isHigh$i?Math.max(a,b)+bulge+1e-5:Math.min(a,b)+bulge+-1e-5;
}
function R_extendBound(c0,c1,at,v,d,isHigh$i){
  const a=v+d*(c0-at),b=v+d*(c1-at);
  return isHigh$i?Math.max(a,b)+1e-5:Math.min(a,b)+-1e-5;
}
`;

const SCAN = `
let row$i=0,tx=0,ty=0,tz=0,stamp$i=0,lastGround$i=0,cornerCount$i=0,logged$i=0;

/* A corner: x, z, then its flat, blended and inner values. */
function select(c$i){X=loadF(c$i);Z=loadF(c$i+8);C=c$i+16;BL=c$i+BLENDED$i;}
function reset(c$i,x,z){
  storeF(c$i,x);
  storeF(c$i+8,z);
  /* All bits set is NaN, which means "not computed". */
  fill(c$i+BLENDED$i,255,CORNER$i-BLENDED$i);
  select(c$i);
  G_setup();
}
function cornerAt$i(n$i){return load32$i(CORNERS$i+(n$i<<2));}
function value(c$i,k$i,r$i){
  const at$i=c$i+VALUES$i+((r$i*INNERS$i+k$i)<<3);
  let v=loadF(at$i);
  if(v!==v){
    select(c$i);
    v=G_inner(k$i,r$i);
    storeF(at$i,v);
  }
  return v;
}
function level(k$i,r$i){
  let north=value(cornerAt$i(0),k$i,r$i);
  if(tx!==0)north+=tx*(value(cornerAt$i(1),k$i,r$i)-north);
  if(tz===0)return north;
  let south=value(cornerAt$i(2),k$i,r$i);
  if(tx!==0)south+=tx*(value(cornerAt$i(3),k$i,r$i)-south);
  return north+tz*(south-north);
}
/* Per inner function its value below and above, and the column these belong to: 24 bytes. */
function interpolate(k$i){
  const at$i=INTERPOLATED$i+k$i*24;
  if(load32$i(at$i+16)!==stamp$i){
    store32(at$i+16,stamp$i);
    storeF(at$i,level(k$i,row$i));
    storeF(at$i+8,NaN);
  }
  const low=loadF(at$i);
  if(ty===0)return low;
  let high=loadF(at$i+8);
  if(high!==high){
    high=level(k$i,row$i+1);
    storeF(at$i+8,high);
  }
  return low+ty*(high-low);
}

function clearCell(){
  for(let k$i=0;k$i<INNERS$i;k$i++){
    storeF(CELL_LOW$i+(k$i<<3),Infinity);
    storeF(CELL_HIGH$i+(k$i<<3),-Infinity);
  }
}
function includeRow(){
  for(let k$i=0;k$i<INNERS$i;k$i++){
    const o$i=k$i<<3;
    storeF(CELL_LOW$i+o$i,Math.min(loadF(CELL_LOW$i+o$i),loadF(ROW_LOW$i+o$i)));
    storeF(CELL_HIGH$i+o$i,Math.max(loadF(CELL_HIGH$i+o$i),loadF(ROW_HIGH$i+o$i)));
  }
}
function signOf$i(low$i,high$i){
  clearCell();
  for(let c$i=0;c$i<cornerCount$i;c$i++){
    select(cornerAt$i(c$i));
    G_innerBounds(low$i,high$i+1,ROW_LOW$i,ROW_HIGH$i);
    includeRow();
  }
  return G_outerSign((low$i+FIRST_ROW$i)*CELL_HEIGHT$i,(high$i+1+FIRST_ROW$i)*CELL_HEIGHT$i-1,CELL_LOW$i,CELL_HIGH$i);
}
function signOfRow$i(r$i){
  const y0$i=(r$i+FIRST_ROW$i)*CELL_HEIGHT$i,y1$i=y0$i+CELL_HEIGHT$i-1;
  let sign$i=0;
  if(VALUES$i>BLENDED$i){
    sign$i=signOf$i(r$i,r$i);
    if(sign$i!==0)return sign$i;
    clearCell();
    for(let c$i=0;c$i<cornerCount$i;c$i++){
      select(cornerAt$i(c$i));
      for(let a$i=r$i;a$i<=r$i+1;a$i++){
        G_innerBoundsTight(a$i,ROW_LOW$i,ROW_HIGH$i);
        includeRow();
      }
    }
    sign$i=G_outerSign(y0$i,y1$i,CELL_LOW$i,CELL_HIGH$i);
    if(sign$i!==0)return sign$i;
  }
  if(INNERS$i===0)return 0;
  let low=Infinity,high=-Infinity;
  for(let c$i=0;c$i<cornerCount$i;c$i++){
    for(let a$i=r$i;a$i<=r$i+1;a$i++){
      const v=value(cornerAt$i(c$i),0,a$i);
      low=Math.min(low,v);
      high=Math.max(high,v);
    }
  }
  storeF(CELL_LOW$i,low);
  storeF(CELL_HIGH$i,high);
  return G_outerSign(y0$i,y1$i,CELL_LOW$i,CELL_HIGH$i);
}

/* Notes one end of a solid run of a column. */
function push(n$i,y$i){
  store32(LOG$i+(logged$i<<3),n$i);
  store32(LOG$i+(logged$i<<3)+4,y$i);
  logged$i++;
}
function isNoneInAir$i(count$i){
  for(let n$i=0;n$i<count$i;n$i++)if(load8$i(STATES$i+n$i)===1)return 0;
  return 1;
}
function isDug$i(bits$i,y$i){
  const k$i=y$i-MIN_Y$i;
  if(k$i<0||k$i>=HEIGHT$i)return 0;
  return (load32$i(bits$i+((k$i>>5)<<2))>>(k$i&31))&1;
}

/*
 * SurfaceFinder.scanCell. A column has 32 bytes: x, z, the limit below which all is solid, its top, and where the
 * bits of what was dug out of it are. Gives how many ends of runs were noted.
 */
function scanCell$i(count$i,corners$i,cellX,cellZ,hasRuns$i,stepY$i,maxDepth,topRow$i,layer$i,hasRoof$i,isCarved$i){
  cornerCount$i=corners$i;
  logged$i=0;
  let remaining$i=count$i;
  for(let n$i=0;n$i<count$i;n$i++){
    store8(STATES$i+n$i,hasRoof$i?0:1);
    storeF(COLUMNS$i+(n$i<<5)+16,-Infinity);
    store32(COLUMNS$i+(n$i<<5)+24,-32768);
  }
  const middle$i=(stepY$i-1)>>1;
  let span$i=64,isFirst$i=1,isSky$i=1;
  for(let r$i=topRow$i;r$i>=0&&remaining$i>0;r$i--){
    let sign$i=0,bottom$i=r$i;
    if(isFirst$i){
      isFirst$i=0;
      const guess$i=lastGround$i+2;
      if(guess$i<=r$i){
        sign$i=signOf$i(guess$i,r$i);
        if(sign$i!==0){
          bottom$i=guess$i;
          span$i=1;
        }
      }
    }
    while(span$i>1&&sign$i===0){
      bottom$i=r$i-span$i+1;
      if(bottom$i<0)bottom$i=0;
      sign$i=signOf$i(bottom$i,r$i);
      if(sign$i===0)span$i=span$i>>1;
    }
    if(sign$i===0){
      bottom$i=r$i;
      sign$i=signOfRow$i(r$i);
    }
    if(sign$i!==0&&span$i<64)span$i=span$i*2;
    if(sign$i>0&&!isCarved$i&&hasRuns$i&&isNoneInAir$i(count$i)){
      r$i=bottom$i;
      const y=(r$i+FIRST_ROW$i)*CELL_HEIGHT$i;
      for(let n$i=0;n$i<count$i;n$i++){
        if(load8$i(STATES$i+n$i)!==2||y>=loadF(COLUMNS$i+(n$i<<5)+16))continue;
        push(n$i,MIN_Y$i);
        store8(STATES$i+n$i,3);
        remaining$i--;
      }
      continue;
    }
    if(sign$i>0)bottom$i=r$i;
    if(sign$i>=0&&isSky$i){
      isSky$i=0;
      lastGround$i=r$i;
    }
    row$i=r$i;
    const y0$i=(r$i+FIRST_ROW$i)*CELL_HEIGHT$i;
    if(sign$i<0){
      r$i=bottom$i;
      for(let n$i=0;n$i<count$i;n$i++){
        const s$i=load8$i(STATES$i+n$i);
        if(s$i===0)store8(STATES$i+n$i,1);
        else if(s$i===2){
          push(n$i,y0$i+CELL_HEIGHT$i);
          store8(STATES$i+n$i,1);
        }
      }
      continue;
    }
    let topDy$i=CELL_HEIGHT$i-1;
    if(layer$i-y0$i<topDy$i)topDy$i=layer$i-y0$i;
    let start$i=0;
    while(start$i+stepY$i<=topDy$i)start$i+=stepY$i;
    for(let n$i=0;n$i<count$i;n$i++){
      let s$i=load8$i(STATES$i+n$i);
      if(s$i===3)continue;
      const column$i=COLUMNS$i+(n$i<<5);
      const x=loadF(column$i),z=loadF(column$i+8);
      let limit=loadF(column$i+16);
      tx=(x-cellX)/CELL_WIDTH$i;
      tz=(z-cellZ)/CELL_WIDTH$i;
      stamp$i++;
      for(let dy$i=start$i;dy$i>=0;dy$i-=stepY$i){
        if(y0$i+dy$i<limit){
          if(s$i===1)push(n$i,y0$i+dy$i+stepY$i);
          push(n$i,MIN_Y$i);
          s$i=3;
          remaining$i--;
          break;
        }
        ty=(dy$i+middle$i)/CELL_HEIGHT$i;
        const y$i=y0$i+dy$i+middle$i;
        if(!(isCarved$i&&isDug$i(load32$i(column$i+28),y$i))&&G_outer(x,y$i,z)>0){
          if(s$i!==1)continue;
          let top$i=y0$i+dy$i+stepY$i;
          if(top$i>layer$i+1)top$i=layer$i+1;
          const isTop$i=load32$i(column$i+24)===-32768;
          if(isTop$i)store32(column$i+24,top$i);
          if(!hasRuns$i){
            s$i=3;
            remaining$i--;
            break;
          }
          if(isTop$i){
            limit=top$i-maxDepth;
            storeF(column$i+16,limit);
          }
          push(n$i,top$i);
          s$i=2;
        }else if(s$i===0)s$i=1;
        else if(s$i===2){
          push(n$i,y0$i+dy$i+stepY$i);
          s$i=1;
        }
      }
      store8(STATES$i+n$i,s$i);
    }
  }
  for(let n$i=0;n$i<count$i;n$i++){
    const s$i=load8$i(STATES$i+n$i);
    if(s$i===0){
      store32(COLUMNS$i+(n$i<<5)+24,MIN_Y$i+HEIGHT$i);
      if(hasRuns$i){
        push(n$i,MIN_Y$i+HEIGHT$i);
        push(n$i,MIN_Y$i);
      }
    }else if(s$i===2)push(n$i,MIN_Y$i);
  }
  return logged$i;
}
`;

export const KERNEL = NOISE + RUNTIME + SCAN;
