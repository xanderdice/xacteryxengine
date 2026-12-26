// Run after `npm run build`: node --expose-gc tools/benchmark-editor-scale.mjs
// Isolated CPU benchmark; it does not launch the editor, Worker, or WebGPU.
import {performance} from 'node:perf_hooks';
import {planSceneEdit,hierarchyChanged,sameValue} from '../editor/public/scene-edits.js';
import {hierarchyItems} from '../editor/public/panel-tools.js';
import {branchMarked} from '../editor/public/authoring.js';

const ITERATIONS=Number(process.env.BENCH_ITERATIONS??200);
const WARMUP=Number(process.env.BENCH_WARMUP??12);
const sizes=process.env.BENCH_SIZE?[Number(process.env.BENCH_SIZE)]:[5000,10000];
const sameJSON=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const poseKeys=['enabled','position','rotation','scale'];
const effectTypes=['particleSystem','volumeEffect'];

// Baseline mirrors the former JSON equality path and its full-document guard.
// It is intentionally separate from the current implementation under test.
function baselinePlan(previous,next,cursorId=null){
    if(sameJSON(previous,next))return {kind:'none'};
    const {entities:a,settings:as,metadata:am,...restA}=previous;
    const {entities:b,settings:bs,metadata:bm,...restB}=next;
    if(!sameJSON(restA,restB)||!sameJSON(Object.keys(a),Object.keys(b)))return {kind:'reload'};
    // Scene settings normalization is shared: only the equality mechanism differs.
    const before=sceneSettings(as),after=sceneSettings(bs),settingsChanged=!sameJSON(before,after),entries=[];
    for(const [guid,node] of Object.entries(a)){
        const candidate=b[guid];
        if(sameJSON(node,candidate))continue;
        if(node.model||node.matrix||candidate.model||candidate.matrix)return {kind:'reload'};
        const other=n=>({...Object.fromEntries(Object.entries(n).filter(([key])=>!poseKeys.includes(key)&&key!=='components')),components:Object.fromEntries(Object.entries(n.components).filter(([type])=>!effectTypes.includes(type)))});
        if(!sameJSON(other(node),other(candidate)))return {kind:'reload'};
        const patch=Object.fromEntries(poseKeys.filter(key=>!sameJSON(node[key],candidate[key])).map(key=>[key,candidate[key]]));
        const effects=Object.fromEntries(effectTypes.filter(type=>!sameJSON(node.components[type],candidate.components[type])).map(type=>[type,candidate.components[type]??null]));
        if(Object.keys(effects).length)patch.effects=effects;
        if(patch.effects&&guid===previous.root)return {kind:'reload'};
        if(Object.keys(patch).length)entries.push({guid,patch});
    }
    const cursor=a=>a.metadata?.editorCursor??[0,0,0];
    if(!sameJSON(cursor(previous),cursor(next))){if(!cursorId)return {kind:'reload'};entries.push({guid:cursorId,patch:{position:cursor(next)}});}
    if(settingsChanged){
        const refs=s=>[s.environment.background.asset,s.environment.lighting.asset];
        if(entries.length||!sameJSON(before.physics,after.physics)||!sameJSON(refs(before),refs(after)))return {kind:'reload'};
        return {kind:'graphics',before,after};
    }
    return entries.length?{kind:'transforms',entries}:{kind:'none'};
}
function baselineHierarchy(previous,next){
    const a=previous.entities,b=next.entities;
    if(previous.root!==next.root||!sameJSON(Object.keys(a),Object.keys(b)))return true;
    for(const [id,node] of Object.entries(a)){
        const other=b[id];
        if(['name','enabled','parent','children','tags','model'].some(key=>!sameJSON(node[key],other[key]))||!sameJSON(Object.keys(node.components),Object.keys(other.components))||!sameJSON(node.components.script,other.components.script))return true;
    }
    return false;
}
function baselineLocked(previous,next,marks){
    // Original guard: JSON-serialize every locked node, even with zero marks.
    for(const [id,node] of Object.entries(previous.entities))
        if(branchMarked(previous,id,marks)&&!sameJSON(node,next.entities[id]))return true;
    return false;
}
function currentLocked(previous,next,marks){
    if(marks.size)for(const [id,node] of Object.entries(previous.entities))
        if(branchMarked(previous,id,marks)&&node!==next.entities[id]&&!sameValue(node,next.entities[id]))return true;
    return false;
}
function makeScene(size){
    const entities={};
    for(let i=0;i<size;i++){
        const id=`actant-${String(i).padStart(5,'0')}`;
        const parent=i===0?null:`actant-${String(Math.floor((i-1)/4)).padStart(5,'0')}`;
        const components=i%7===0?{light:{enabled:true,type:'point',intensity:2}}:i%5===0?{script:{enabled:true,asset:'scripts/movement.js',properties:{speed:1}}}:{render:{enabled:true,mesh:'box',color:[.7,.6,.5,1]}};
        entities[id]={resource_id:id,name:`Actant ${i}`,enabled:true,parent,children:[],position:[i%13,Math.floor(i/13)%7,i%11],rotation:[0,0,0],scale:[1,1,1],components,tags:[`layer-${i%8}`]};
        if(parent)entities[parent].children.push(id);
    }
    return {version:2,coordinates:'LH-Y-up-Z-forward',origin:[0,0,0],root:'actant-00000',entities,metadata:{editorCursor:[0,0,0]},settings:sceneSettings()};
}
function edited(scene,type){
    // Structural sharing isolates the classification/cache cost from cloning cost.
    const entities={...scene.entities};
    const id=`actant-${String(Math.floor(Object.keys(entities).length/2)).padStart(5,'0')}`;
    if(type==='transform')entities[id]={...entities[id],position:[99,1,2]};
    if(type==='rename')entities[id]={...entities[id],name:'Renamed actant'};
    if(type==='add'){
        const newId='actant-added';
        entities[newId]={resource_id:newId,name:'New actant',enabled:true,parent:scene.root,children:[],position:[0,0,0],rotation:[0,0,0],scale:[1,1,1],components:{render:{enabled:true,mesh:'box'}},tags:['new']};
        entities[scene.root]={...entities[scene.root],children:[...entities[scene.root].children,newId]};
    }
    return {...scene,entities};
}
function percentile(sorted,p){return sorted[Math.ceil(sorted.length*p)-1];}
function measure(fn){
    for(let i=0;i<WARMUP;i++)fn();
    global.gc?.();
    const before=process.memoryUsage().heapUsed;
    const samples=new Array(ITERATIONS);
    for(let i=0;i<ITERATIONS;i++){
        const start=performance.now();fn();samples[i]=performance.now()-start;
    }
    const delta=process.memoryUsage().heapUsed-before;
    const sorted=[...samples].sort((a,b)=>a-b),total=samples.reduce((a,b)=>a+b,0);
    return {total,mean:total/ITERATIONS,p50:percentile(sorted,.5),p95:percentile(sorted,.95),p99:percentile(sorted,.99),heapKiB:delta/1024};
}
function check(a,b,label){if(a!==b)throw Error(`Baseline/current mismatch: ${label}: ${a} !== ${b}`);}
function result(size,caseName,oldFn,newFn){
    if(process.env.BENCH_CASE&&!caseName.includes(process.env.BENCH_CASE))return null;
    if(process.env.BENCH_TYPE&&!caseName.startsWith(process.env.BENCH_TYPE+':'))return null;
    check(JSON.stringify(oldFn()),JSON.stringify(newFn()),`${size} ${caseName}`);
    const baseline=measure(oldFn),current=measure(newFn);
    const improvement=100*(1-current.total/baseline.total);
    return {actants:size,case:caseName,baselineMs:baseline.total,currentMs:current.total,cpuReductionPct:improvement,baselineMeanMs:baseline.mean,currentMeanMs:current.mean,baselineP50Ms:baseline.p50,currentP50Ms:current.p50,baselineP95Ms:baseline.p95,currentP95Ms:current.p95,baselineP99Ms:baseline.p99,currentP99Ms:current.p99,baselineHeapKiB:baseline.heapKiB,currentHeapKiB:current.heapKiB};
}
// Import through the same built engine API as the real editor.
const {engineAPI}=await import('../editor/public/engine-api.js');
const {sceneSettings}=engineAPI;
const rows=[];
for(const size of sizes){
    const scene=makeScene(size);
    for(const type of ['transform','rename','add']){
        const next=edited(scene,type);
        rows.push(result(size,`${type}: planSceneEdit`,()=>baselinePlan(scene,next),()=>planSceneEdit(scene,next)));
        rows.push(result(size,`${type}: hierarchyChanged`,()=>baselineHierarchy(scene,next),()=>hierarchyChanged(scene,next)));
    }
    const sameScene={...scene,entities:{...scene.entities}};
    for(const [name,marks] of [['unlocked',new Set()],['locked',new Set([`actant-${String(Math.floor(size/2)).padStart(5,'0')}`])]]){
        rows.push(result(size,`${name}: locked guard`,()=>baselineLocked(scene,sameScene,marks),()=>currentLocked(scene,sameScene,marks)));
    }
    // Actual hierarchyItems, including search index creation, vs the editor's cached path.
    const fields=['name','tags','component','script'];
    const build=()=>{
        const items=hierarchyItems(scene,'',fields,new Set(),new Map(),true);
        return {items,index:new Map(items.map((item,i)=>[item.id,i]))};
    };
    const cached=build();
    rows.push(result(size,'transform: hierarchy cache',()=>build().items.length,()=>cached.items.length));
}
for(let i=rows.length-1;i>=0;i--)if(rows[i]===null)rows.splice(i,1);
console.log(`Node ${process.version}; iterations=${ITERATIONS}; warmup=${WARMUP}; GC=${global.gc?'exposed (before each sample group)':'not exposed'}; deterministic scenes; structural-sharing edits`);
console.table(rows.map(r=>({actants:r.actants,case:r.case,baselineMs:r.baselineMs.toFixed(2),currentMs:r.currentMs.toFixed(2),reductionPct:r.cpuReductionPct.toFixed(1),oldP95:r.baselineP95Ms.toFixed(3),newP95:r.currentP95Ms.toFixed(3),oldHeapKiB:r.baselineHeapKiB.toFixed(1),newHeapKiB:r.currentHeapKiB.toFixed(1)})));
console.log(JSON.stringify({iterations:ITERATIONS,warmup:WARMUP,rows},null,2));
