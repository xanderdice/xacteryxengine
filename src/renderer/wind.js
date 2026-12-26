import {INSTANCE} from './visibility-metrics.js';
import {number,vector,choice,freezeSchema} from '../core/settings-schema.js';
import {resolveQualityPreset} from '../gpu/resource-policy.js';
// Shared environmental wind in world axes (m/s). Sample once per consumer,
// not per particle. Local coordinates are rebased; spatial phases are global.
const TAU=2*Math.PI;
export const MAX_WIND_ZONES=64, WIND_WORDS=12+MAX_WIND_ZONES*8;
// Negative occluder flag encodes bounded world-space bend; no larger instance stride.
export function windStrength(c){
 const w=c.actant?.getComponent?.('wind');
 if(!w||w.enabled===false||c.mesh?.skinAsset||c.material?.customPipeline||c.material?.alphaMode==='blend')return 0;
 const v=w.maxDisplacement??.3;return Number.isFinite(v)?Math.min(4,Math.max(0,v)):0;
}
// Shared effect LOD: auto = projected size, false = never reduce, meters = fade over final 25%.
export function effectLOD(value='auto'){
 if(value==='auto'||value===false)return value;
 if(!Number.isFinite(value)||value<1||value>1e6)throw Error('Invalid effect LOD: auto, false or distance 1–1000000 m');
 return value;
}
export function effectLODFade(policy,distance,radius,projectionScale){
 if(policy===false)return 1;
 const t=policy==='auto'?(projectionScale>0?(radius*projectionScale/Math.max(distance-radius,.01)-2)/6:1):(policy-distance)/(policy*.25);
 const x=Math.max(0,Math.min(1,t));return x*x*(3-2*x);
}
// Existing flags.z: sign retains occlusion exemption, magnitude stores wind LOD.
export function windLODFlag(c,bend){
 const exempt=c.occlusionCull===false;
 if(!bend)return Number(exempt);
 const policy=effectLOD(c.actant.getComponent('wind').windLOD);
 const code=policy==='auto'?1:policy===false?2:policy+2;
 return exempt?code:-code;
}
// Aggregate only on instance writes; a per-batch conservative distance test can
// skip the entire wind vertex variant and stop needless shadow invalidation.
export function windBatchBounds(data,count,stride){
 const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];let radius=0,cutoff=0,maxRadius=0;
 for(let i=0;i<count;i++){
  const j=i*stride,policy=Math.abs(data[j+INSTANCE.windLOD]);
  if(data[j+INSTANCE.occluder]>=0)continue;
  maxRadius=Math.max(maxRadius,data[j+INSTANCE.radius]);
  for(let k=0;k<3;k++){lo[k]=Math.min(lo[k],data[j+INSTANCE.x+k]);hi[k]=Math.max(hi[k],data[j+INSTANCE.x+k]);}
  if(policy<=1)radius=Math.max(radius,data[j+INSTANCE.radius]);else cutoff=Math.max(cutoff,policy===2?Infinity:policy-2);
 }
 return {lo,hi,radius,cutoff,maxRadius};
}
export function windBatchMayDeform(bounds,eye,projectionScale){
 if(!bounds)return true;
 const {lo,hi,radius,cutoff}=bounds;
 const range=Math.max(cutoff,radius*(1+projectionScale*.5));
 if(!Number.isFinite(range))return true;
 const distance=Math.hypot(...lo.map((v,i)=>Math.max(0,v-eye[i],eye[i]-hi[i])));
 // Leave a floating point margin; the vertex shader is the final authority.
 return distance<=range+1e-4*(1+range);
}
const mod=(x,n)=>((x%n)+n)%n;
function scalar(v,min,max,name){if(!Number.isFinite(v)||v<min||v>max)throw Error('Invalid wind '+name);return v;}
function velocity(v){if(!v||v.length!==3||!Array.from(v).every(x=>Number.isFinite(x)&&Math.abs(x)<=100))throw Error('Invalid wind velocity');return Object.freeze(Array.from(v));}
function zoneSettings(o){return {velocity:velocity(o.velocity??[0,0,0]),radius:scalar(o.radius??10,.01,1e6,'radius')};}
export class WindField {
 constructor(world,policy=null){this.world=world;this.policy=policy;this.settings=Object.freeze(Object.fromEntries(Object.entries(windFields).map(([key,d])=>[key,d.value])));this.frameSettings={...this.settings,velocity:[0,0,0]};this.zones=[];this.zoneCount=0;this.quality='balanced';this.clipped=0;this.phase=0;this.gain=1;this.origin=world.origin;this.gpuData=new Float32Array(WIND_WORDS);this.gpuLength=12;this.gpuRevision=0;this.maxSpeed=0;}
 configure(options={}){
  const o={...this.settings,...options};
  if(!['global','performance','balanced','realistic'].includes(o.qualityPreset??'global'))throw Error('Invalid wind quality preset');
  this.settings=Object.freeze({enabled:!!o.enabled,velocity:velocity(o.velocity),gust:scalar(o.gust,0,1,'gust'),period:scalar(o.period,.1,3600,'period'),turbulence:scalar(o.turbulence,0,100,'turbulence'),wavelength:scalar(o.wavelength,.1,1e6,'wavelength'),qualityPreset:o.qualityPreset??'global',weatherInfluence:scalar(o.weatherInfluence??.5,0,1,'weatherInfluence')});
  this.quality=resolveQualityPreset(this.settings.qualityPreset,this.policy);
  return this.settings;
 }
 refreshQuality(policy=this.policy){this.policy=policy;this.quality=resolveQualityPreset(this.settings.qualityPreset,policy);}
 createZone(actant,options={}){
  if(actant.world!==this.world||actant===this.world.root||actant.destroyed||actant.getComponent('windZone'))throw Error('Invalid wind zone actant');
  if((this.world.components.get('windZone')?.size??0)>=MAX_WIND_ZONES)throw Error('Wind zone limit');
  return actant.addComponent('windZone',{...zoneSettings(options),enabled:options.enabled!==false});
 }
 createReceiver(actant,options={}){
  if(actant.world!==this.world||actant===this.world.root||actant.destroyed||actant.getComponent('wind'))throw Error('Invalid wind receiver actant');
  return actant.addComponent('wind',{maxDisplacement:scalar(options.maxDisplacement??.3,0,4,'displacement'),windLOD:effectLOD(options.windLOD),enabled:options.enabled!==false});
 }
 prepare(time,weatherScale=1){
  if(!Number.isFinite(weatherScale)||weatherScale<0||weatherScale>4)throw Error('Invalid weather wind scale');
  const base=this.settings,s=this.frameSettings;
  const scale=1+(weatherScale-1)*base.weatherInfluence;
  s.enabled=base.enabled&&scale>0;
  for(let i=0;i<3;i++)s.velocity[i]=base.velocity[i]*scale;
  s.gust=base.gust;s.period=base.period;s.turbulence=base.turbulence*scale;
  s.wavelength=base.wavelength;
  this.zoneCount=0;this.clipped=0;this.origin=this.world.origin;this.maxSpeed=0;
  if(!s.enabled){this.gain=1;this.phase=0;this.packGPU();return;}
  this.phase=mod(time,s.period)/s.period*TAU;this.gain=1+s.gust*Math.sin(this.phase);
  const components=this.world.components.get('windZone');
  if(components)for(const c of components){
   if(!c.enabled||!c.actant.active||c.actant===this.world.root)continue;
   if(this.zoneCount>=MAX_WIND_ZONES){this.clipped++;continue;}
   const v=c.velocity,m=c.actant.transform.update();
   let z=this.zones[this.zoneCount];
   if(!z){z={velocity:new Float32Array(3),position:new Float32Array(3),radius:0};this.zones[this.zoneCount]=z;}
   z.radius=c.radius??10;
   for(let i=0;i<3;i++){z.velocity[i]=v[i]*scale;z.position[i]=m[12+i];}
   this.zoneCount++;
  }
  this.maxSpeed=Math.hypot(s.velocity[0],s.velocity[1],s.velocity[2])*Math.abs(this.gain)+s.turbulence;
  for(let i=0;i<this.zoneCount;i++){const v=this.zones[i].velocity;this.maxSpeed+=Math.hypot(v[0],v[1],v[2]);}
  this.packGPU();
 }
 writeGPUValue(i,v){const value=Math.fround(v);if(this.gpuData[i]!==value){this.gpuData[i]=value;this.gpuChanged=true;}}
 packGPU(){
  const s=this.frameSettings,n=this.zoneCount;let changed=this.gpuLength!==12+n*8;
  const write=this.writeGPUValue;this.gpuChanged=false;
  for(let i=0;i<3;i++)write.call(this,i,s.enabled?s.velocity[i]*this.gain:0);
  write.call(this,3,s.enabled?s.turbulence/Math.sqrt(3):0);
  const turbulent=s.enabled&&s.turbulence>0,k=turbulent?TAU/s.wavelength:0;
  write.call(this,4,k);write.call(this,5,turbulent?mod(this.origin[0],s.wavelength)*k:0);write.call(this,6,turbulent?mod(this.origin[2],s.wavelength)*k:0);write.call(this,7,turbulent?this.phase:0);
  write.call(this,8,n);write.call(this,9,s.enabled?1:0);write.call(this,11,s.enabled&&this.quality==='performance'?1:0);
  for(let i=0;i<n;i++){const z=this.zones[i],j=12+i*8;for(let k=0;k<3;k++){write.call(this,j+k,z.position[k]);write.call(this,j+4+k,z.velocity[k]);}write.call(this,j+3,z.radius);}
  this.gpuLength=12+n*8;if(changed||this.gpuChanged)this.gpuRevision++;
 }
 sample(position){
  const s=this.frameSettings;if(!s.enabled)return [0,0,0];
  const v=s.velocity.map(x=>x*this.gain);
  if(s.turbulence){const w=s.wavelength,x=mod(mod(this.origin[0],w)+position[0],w)/w*TAU,z=mod(mod(this.origin[2],w)+position[2],w)/w*TAU,t=this.phase,a=s.turbulence/Math.sqrt(3);
   v[0]+=a*Math.sin(z+t);v[1]+=a*Math.sin(x-z+t);v[2]+=a*Math.sin(x-t);
  }
  for(let zone=0;zone<this.zoneCount;zone++){const q=this.zones[zone],p=q.position,dx=position[0]-p[0],dy=position[1]-p[1],dz=position[2]-p[2],d2=dx*dx+dy*dy+dz*dz;
   if(d2>=q.radius*q.radius)continue;const t=1-Math.sqrt(d2)/q.radius,k=t*t*(3-2*t);for(let i=0;i<3;i++)v[i]+=q.velocity[i]*k;
  }
  return v;
 }
 report(){return {enabled:this.frameSettings.enabled,zones:this.zoneCount,clippedZones:this.clipped,globalVelocity:this.frameSettings.velocity,gustGain:this.gain};}
}

// Only bypass an entire batch when every receiver is eligible AND every possible
// center/radius in its cached bounds must pass all transitions to the impostor.
// Mixed or uncertain batches keep the shader-side exact decision.
export function windBatchOnlyImpostors(b,camera){
 const l=b.lod,q=b.windBounds;
 if(!l?.spec.impostor||!q||b.impostorEligible!==b.items.length||!Number.isFinite(q.maxRadius))return false;
 const f=new Float32Array(l.data),u=new Uint32Array(l.data),{lo,hi,maxRadius:r}=q;
 if(!lo.every(Number.isFinite)||!hi.every(Number.isFinite)||!(f[4]>0)||!(r>0))return false;
 const row=[camera[3],camera[7],camera[11]],eye=camera.subarray(16,19);
 const margin=1e-4*(1+Math.max(...lo.map(Math.abs),...hi.map(Math.abs),Math.abs(camera[15]),...Array.from(eye,Math.abs),r));
 const depth=camera[15]+row.reduce((sum,v,i)=>sum+v*(v>=0?lo[i]:hi[i]),0)-margin;
 if(depth<=r+margin)return false;
 const distance=Math.hypot(...lo.map((v,i)=>Math.max(0,v-eye[i],eye[i]-hi[i])))-margin;
 const pixels=(r+margin)*f[4]/Math.max(.0001,depth-r-margin);
 for(let i=0;i<u[6]-1;i++){
  const meters=(i===u[6]-2)?(u[7]&4):(u[7]&2);
  if(meters?distance<f[i]+margin:pixels>=f[i])return false;
 }
 return u[6]>=2;
}

export const windFields=freezeSchema({enabled:{value:false},velocity:vector([0,0,0],-100,100),gust:number(0,0,1),period:number(8,.1,3600),turbulence:number(0,0,100),wavelength:number(32,.1,1e6),qualityPreset:choice('global',['global','performance','balanced','realistic']),weatherInfluence:number(.5,0,1)});
