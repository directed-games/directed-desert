// Compact WGSL compute shaders (no block comments inside template strings).
const P = `(@builtin(global_invocation_id) g:vec3u){let n=u.n;if(g.x>=n||g.y>=n){return;}let m=n-1u;let i=g.y*n+g.x;let x=i32(g.x);let y=i32(g.y);let xm=u32(x-1)&m;let xp=u32(x+1)&m;let ym=u32(y-1)&m;let yp=u32(y+1)&m;`;
const BL = `let ix=i32(floor(px));let iz=i32(floor(pz));let fx=px-f32(ix);let fz=pz-f32(iz);let x0=u32(ix)&m;let x1=(x0+1u)&m;let z0=u32(iz)&m;let z1=(z0+1u)&m;`;
const GR = `let gx=(h[g.y*n+xp]-h[g.y*n+xm])/(2.0*u.c);let gz=(h[yp*n+g.x]-h[ym*n+g.x])/(2.0*u.c);`;
const FL = `let f=select(0.0,flt[select(0u,i,(u.fl&2u)!=0u)],(u.fl&2u)!=0u);`;

export const FFT_WGSL = `struct U{n:u32,lg:u32,ax:u32,dir:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read_write> d:array<vec2f>;
var<workgroup> sm:array<vec2f,2048>;
@compute @workgroup_size(256) fn main(@builtin(local_invocation_id) l:vec3u,@builtin(workgroup_id) w:vec3u){
let t=l.x;let n=u.n;let h=n>>1u;let ln=w.x;let ax=u.ax;
for(var i=t;i<n;i+=256u){sm[i]=d[select(ln*n+i,i*n+ln,ax!=0u)];}workgroupBarrier();
var so=0u;var to=n;var m=1u;
for(var s=0u;s<u.lg;s++){
for(var j=t;j<h;j+=256u){let k=j&(m-1u);let o=((j-k)<<1u)+k;let a=sm[so+j];let b=sm[so+j+h];let q=u.dir*3.1415927*f32(k)/f32(m);let c=cos(q);let si=sin(q);let v=vec2f(b.x*c-b.y*si,b.x*si+b.y*c);sm[to+o]=a+v;sm[to+o+m]=a-v;}
workgroupBarrier();let tmp=so;so=to;to=tmp;m<<=1u;}
let inv=select(1.0,1.0/f32(n),u.dir>0.0);
for(var i=t;i<n;i+=256u){d[select(ln*n+i,i*n+ln,ax!=0u)]=sm[so+i]*inv;}}`;

export const FIELD_WGSL = `struct U{n:u32,fl:u32,c:f32,d:f32,e:f32,f:f32,g:f32,h:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> s0:array<vec2f>;
@group(0) @binding(2) var<storage,read_write> h:array<f32>;
@group(0) @binding(3) var<storage,read_write> b:array<f32>;
@group(0) @binding(4) var<storage,read> sup:array<f32>;
@group(0) @binding(5) var<storage,read> flt:array<f32>;
@group(0) @binding(6) var<storage,read_write> rd:array<vec2f>;
var<workgroup> sr:array<vec2f,256>;
fn cb(a:vec2f,bb:vec2f,md:u32)->vec2f{return select(vec2f(min(a.x,bb.x),max(a.y,bb.y)),a+bb,md==0u);}
@compute @workgroup_size(256) fn red(@builtin(local_invocation_id) l:vec3u,@builtin(workgroup_id) w:vec3u){
let t=l.x;let n=u.n;let m=n-1u;let y=w.x;let md=(u.fl>>6u)&3u;let fn0=(u.fl&256u)!=0u;
var v=select(vec2f(1e30,select(0.0,-1e30,md==2u)),vec2f(0.0),md==0u);
let y0=(y-1u)&m;let y1=(y+1u)&m;let iv=0.5/u.c;
for(var x=t;x<n;x+=256u){
if(fn0){v=cb(v,rd[x],md);}else if(md==0u){let q=s0[y*n+x].x;v.x+=q*q;}
else{let q=h[y*n+x];v.x=min(v.x,q);v.y=max(v.y,select(abs((h[y*n+((x+1u)&m)]-h[y*n+((x-1u)&m)])*iv*u.d+(h[y1*n+x]-h[y0*n+x])*iv*u.e),q,md==2u));}}
sr[t]=v;workgroupBarrier();
for(var k=128u;k>0u;k>>=1u){if(t<k){sr[t]=cb(sr[t],sr[t+k],md);}workgroupBarrier();}
if(t==0u){rd[select(y,0u,fn0)]=select(sr[0],vec2f(select(0.0,u.c/sqrt(sr[0].x/f32(n*n)),sr[0].x>0.0),0.0),fn0&&md==0u);}}
@compute @workgroup_size(16,16) fn seedInit${P}let s=s0[i].x*rd[0].x;${FL}let bd=mix(b[i],u.e,f);b[i]=bd;var e=s;
if((u.fl&4u)!=0u){e=max(0.0,u.d*select(1.0,sup[select(0u,i,(u.fl&1u)!=0u)],(u.fl&1u)!=0u)+s);}h[i]=bd+e*(1.0-f);}`;

export const SKEW_WGSL = `struct U{n:u32,fl:u32,c:f32,d:f32,e:f32,f:f32,g:f32,h:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> h0:array<f32>;
@group(0) @binding(2) var<storage,read> hi:array<f32>;
@group(0) @binding(3) var<storage,read_write> ho:array<f32>;
@group(0) @binding(4) var<storage,read> b:array<f32>;
@group(0) @binding(5) var<storage,read> flt:array<f32>;
@group(0) @binding(6) var<storage,read> rd:array<vec2f>;
@compute @workgroup_size(16,16) fn main${P}let mg=rd[0].y;let d=select(0.0,u.d/mg,mg>1e-6)*(hi[i]-rd[0].x)/u.c;
let px=f32(g.x)-d*u.e;let pz=f32(g.y)-d*u.f;${BL}
var v=mix(mix(h0[z0*n+x0],h0[z0*n+x1],fx),mix(h0[z1*n+x0],h0[z1*n+x1],fx),fz);
let bd=b[i];${FL}if((u.fl&4u)!=0u){v=max(v,bd);}ho[i]=bd+(v-bd)*(1.0-f);}`;

export const AVAL_WGSL = `struct U{n:u32,fl:u32,c:f32,d:f32,e:f32,f:f32,g:f32,h:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read_write> h:array<f32>;
@group(0) @binding(2) var<storage,read> b:array<f32>;
@group(0) @binding(3) var<storage,read_write> o0:array<vec4f>;
@group(0) @binding(4) var<storage,read_write> o1:array<vec4f>;
@group(0) @binding(5) var<storage,read_write> st:array<atomic<u32>>;
@group(0) @binding(6) var<storage,read> flt:array<f32>;
@group(0) @binding(7) var<storage,read_write> msk:array<u32>;
const DX=array<i32,8>(-1,0,1,-1,1,-1,0,1);const DZ=array<i32,8>(-1,-1,-1,0,0,1,1,1);
@compute @workgroup_size(16,16) fn passA${P}${GR}let hi=h[i];let gm=length(vec2f(gx,gz));var ex:array<f32,8>;var se=0.0;var me=0.0;var ms=gm;
for(var k=0;k<8;k++){let dr=hi-h[(u32(y+DZ[k])&m)*n+(u32(x+DX[k])&m)];let dk=select(1.0,1.4142136,DX[k]!=0&&DZ[k]!=0)*u.c;ms=max(ms,dr/dk);var e=0.0;if(dr>u.d*dk){e=dr-u.e*dk;}if(gm>u.d&&dr>0.0){e=max(e,dr*(1.0-u.e/gm));}ex[k]=e;se+=e;me=max(me,e);}
if((u.fl&8u)!=0u&&ms>u.d){atomicMax(&st[0],bitcast<u32>(ms));}${FL}
let cap=select(1e9,max(0.0,hi-b[i]),(u.fl&4u)!=0u)*(1.0-f);let sc=select(0.0,min(0.5*me,cap)/se,se>0.0&&cap>0.0);
o0[i]=vec4f(ex[0],ex[1],ex[2],ex[3])*sc;o1[i]=vec4f(ex[4],ex[5],ex[6],ex[7])*sc;}
@compute @workgroup_size(16,16) fn passB${P}let a=o0[i];let bb=o1[i];var dl=-(a.x+a.y+a.z+a.w+bb.x+bb.y+bb.z+bb.w);
dl+=o1[ym*n+xm].w+o1[ym*n+g.x].z+o1[ym*n+xp].y+o1[g.y*n+xm].x+o0[g.y*n+xp].w+o0[yp*n+xm].z+o0[yp*n+g.x].y+o0[yp*n+xp].x;
var nh=h[i]+dl;if((u.fl&4u)!=0u){nh=max(nh,b[i]);}${FL}h[i]=b[i]+(nh-b[i])*(1.0-f);}
@compute @workgroup_size(16,16) fn masks${P}${GR}let hi=h[i];let gm=length(vec2f(gx,gz));let nrm=normalize(vec3f(-gx,1.0,-gz));
let dw=select(0.0,-(gx*u.f+gz*u.g)/gm,gm>1e-6);let sl=select(0.0,1.0,gm>u.h&&dw>0.0);${FL}
let rip=select((1.0-sl)*(1.0-f)*select(1.0,clamp((hi-b[i])/0.6,0.0,1.0),(u.fl&4u)!=0u),0.0,((u.fl&4u)!=0u&&hi-b[i]<=1e-3)||f>=0.5);
msk[i]=pack4x8unorm(vec4f(nrm.x*0.5+0.5,nrm.z*0.5+0.5,sl,rip));}
fn sw(j:u32)->f32{let f=select(0.0,flt[select(0u,j,(u.fl&2u)!=0u)],(u.fl&2u)!=0u);return select(1.0,step(0.5,h[j]-b[j]),(u.fl&4u)!=0u)*(1.0-f);}
@compute @workgroup_size(16,16) fn smA${P}let a=array<u32,4>(g.y*n+xm,g.y*n+xp,ym*n+g.x,yp*n+g.x);var d=0.0;
for(var k=0;k<4;k++){let j=a[k];d+=sw(j)*(h[j]-h[i]);}o0[i]=vec4f(h[i]+0.2*sw(i)*d,0.0,0.0,0.0);}
@compute @workgroup_size(16,16) fn smB${P}h[i]=max(o0[i].x,select(-1e30,b[i],(u.fl&4u)!=0u));}`;

export const PHYS1_WGSL = `struct U{n:u32,fl:u32,c:f32,dk:f32,A:f32,B:f32,kc:f32,wx:f32,wz:f32,ts:f32,th:f32,lt:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read> h:array<f32>;
@group(0) @binding(2) var<storage,read_write> cpx:array<vec2f>;
@group(0) @binding(3) var<storage,read_write> qs:array<vec4f>;
@group(0) @binding(4) var<storage,read> sb:array<f32>;
@group(0) @binding(5) var<storage,read> flt:array<f32>;
@group(0) @binding(6) var<storage,read_write> rd:array<vec2f>;
@compute @workgroup_size(16,16) fn packH${P}cpx[i]=vec2f(h[i]+qs[i].w,0.0);}
@compute @workgroup_size(16,16) fn shear${P}if(g.x==0u&&g.y==0u){cpx[0]=vec2f(0.0);return;}
let hf=i32(n>>1u);let kx=f32(select(x-i32(n),x,x<=hf))*u.dk;let kz=f32(select(y-i32(n),y,y<=hf))*u.dk;
let km=length(vec2f(kx,kz));let kr0=km/u.kc;let iv=exp(-kr0*kr0)/km;
let kp=kx*u.wx+kz*u.wz;let kq=-kx*u.wz+kz*u.wx;let kr=u.A*kp*kp*iv;let ki=(u.B*kp*abs(kp)+u.lt*u.A*kp*kq)*iv;
let H=cpx[i];cpx[i]=vec2f(kr*H.x-ki*H.y,kr*H.y+ki*H.x);}
@compute @workgroup_size(16,16) fn shadow${P}if((u.fl&32u)!=0u){qs[i].w=0.0;return;}
let hi=h[i];let ms=min(128u,max(4u,u32(ceil(6.0*(rd[0].y-rd[0].x)/u.c))));let shS=u.c*u.ts;var sh=0.0;
for(var s=1u;s<=ms;s++){let px=f32(g.x)-f32(s)*u.wx;let pz=f32(g.y)-f32(s)*u.wz;${BL}
sh=max(sh,mix(mix(h[z0*n+x0],h[z0*n+x1],fx),mix(h[z1*n+x0],h[z1*n+x1],fx),fz)-f32(s)*shS-hi);}qs[i].w=sh;}
@compute @workgroup_size(16,16) fn qsatPass${P}let tp=cpx[i];let sh=select(qs[i].w,0.0,(u.fl&32u)!=0u);let tau=select(max(0.0,1.0+tp.x),0.0,sh>1e-4);
let vx=(1.0+tp.x)*u.wx-tp.y*u.wz;let vz=(1.0+tp.x)*u.wz+tp.y*u.wx;let dl=length(vec2f(vx,vz));
let d=select(vec2f(u.wx,u.wz),vec2f(vx,vz)/dl,dl>1e-4);
let s=select(0.0,sb[select(0u,i,(u.fl&16u)!=0u)],(u.fl&16u)!=0u);${FL}
qs[i]=vec4f(max(0.0,tau-u.th)/(1.0-u.th)*(1.0-s)*(1.0-f),d.x,d.y,sh);}`;

export const PHYS2_WGSL = `struct U{n:u32,fl:u32,c:f32,d:f32,e:f32,f:f32,g:f32,h:f32}
@group(0) @binding(0) var<uniform> u:U;
@group(0) @binding(1) var<storage,read_write> h:array<f32>;
@group(0) @binding(2) var<storage,read> b:array<f32>;
@group(0) @binding(3) var<storage,read> qs:array<vec4f>;
@group(0) @binding(4) var<storage,read> qi:array<f32>;
@group(0) @binding(5) var<storage,read_write> qo:array<f32>;
@group(0) @binding(6) var<storage,read_write> fc:array<vec2f>;
@group(0) @binding(7) var<storage,read_write> fp:array<vec2f>;
@compute @workgroup_size(16,16) fn relax${P}let qv=qs[i];let px=f32(g.x)-qv.y;let pz=f32(g.y)-qv.z;${BL}
let a=z0*n+x0;let bb=z0*n+x1;let cc=z1*n+x0;let dd=z1*n+x1;
let qu=mix(mix(qi[a],qi[bb],fx),mix(qi[cc],qi[dd],fx),fz);
var qn=u.d*qu+u.e*(qv.x+mix(mix(qs[a].x,qs[bb].x,fx),mix(qs[cc].x,qs[dd].x,fx),fz));
if((u.fl&4u)!=0u&&h[i]-b[i]<=1e-3){qn=min(qn,qu);}qo[i]=max(0.0,qn);}
@compute @workgroup_size(16,16) fn mkFlux${P}${GR}let qv=qs[i];let d=vec2f(qv.y,qv.z);let gr=vec2f(gx,gz);let gp=dot(gr,d)*d;
let F=qi[i]*(d-u.f*(0.4*gp+1.6*(gr-gp)));fc[i]=mix(F,1.5*F-0.5*fp[i],u.h);fp[i]=F;}
fn f4(g:vec3u,n:u32,xm:u32,xp:u32,ym:u32,yp:u32)->vec4f{let v=fc[g.y*n+g.x];
return 0.5*vec4f(v.x+fc[g.y*n+xp].x,fc[g.y*n+xm].x+v.x,v.y+fc[yp*n+g.x].y,fc[ym*n+g.x].y+v.y);}
@compute @workgroup_size(16,16) fn mkLim${P}if((u.fl&4u)==0u){qo[i]=1.0;return;}let f=f4(g,n,xm,xp,ym,yp);
let out=max(0.0,f.x)+max(0.0,-f.y)+max(0.0,f.z)+max(0.0,-f.w);
qo[i]=select(1.0,min(1.0,max(0.0,h[i]-b[i])/(out*u.g)),out*u.g>1e-12);}
@compute @workgroup_size(16,16) fn applyDiv${P}var f=f4(g,n,xm,xp,ym,yp);
if((u.fl&4u)!=0u){let li=qo[i];
f.x*=select(qo[g.y*n+xp],li,f.x>=0.0);f.y*=select(li,qo[g.y*n+xm],f.y>=0.0);
f.z*=select(qo[yp*n+g.x],li,f.z>=0.0);f.w*=select(li,qo[ym*n+g.x],f.w>=0.0);}
var nh=h[i]-u.g*((f.x-f.y)+(f.z-f.w));if((u.fl&4u)!=0u){nh=max(nh,b[i]);}h[i]=nh;}`;
