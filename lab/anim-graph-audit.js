import {__xacteryxModule} from '../build/xacteryx-engine.min.js';
import {AnimGraphEditor,graphTemplate,validateGraphDocument} from '../editor/public/anim-graph-editor.js';

const {createSkeleton,createAnimationClip}=__xacteryxModule('src/animation/pose.js');
const {getAnimationRigDefinition}=__xacteryxModule('src/animation/pose.js');
const {World}=__xacteryxModule('src/core/world.js');
const {serializeScene}=__xacteryxModule('src/core/scene.js');
const {SimulationWorker}=__xacteryxModule('src/core/simulation-worker.js');
const {compileAnimGraph}=__xacteryxModule('src/animation/anim-graph.js');

// A real isolated SimulationWorker, using an in-memory authored asset and CPU rig.
// No operator project, GLB fixture or GPU asset is modified.
export async function auditAnimGraph(){
    const host=document.createElement('section');host.style.cssText='position:fixed;left:-20000px;width:1100px;height:700px';document.body.append(host);
    const asset={id:'audit.animgraph.json',path:'audit.animgraph.json'};
    let source=JSON.stringify(graphTemplate()),worker;
    const checks={};
    const editor=new AnimGraphEditor({host,read:async()=>source,save:async(_,text)=>{source=text;},validate:validateGraphDocument});
    try{
        checks.created=await editor.open(asset);
        const layer=editor.layer;
        layer.states.Run={clip:'Run',speed:1,loop:true,events:[{time:.1,name:'step',value:1}]};
        layer.transitions.push({from:'Idle',to:'Run',duration:0,hasExitTime:false,conditions:[{param:'speed',op:'>',value:.5}]});
        editor.document.parameters.speed.value=1;
        editor.changed();
        editor.fit();
        checks.workspace=!!host.querySelector('.age-header')&&!!host.querySelector('.age-svg')&&host.querySelectorAll('.age-node').length===3;
        await editor.persist();
        const saved=JSON.parse(source);
        const compiled=compileAnimGraph(saved);
        checks.saved=!editor.dirty&&saved.layers[0].transitions.length===1&&compiled.layers.length===1;
        const skeleton=createSkeleton([{name:'Root'}]);
        const idle=createAnimationClip(skeleton,{name:'Idle',duration:1,tracks:[{joint:0,path:'translation',times:[0,1],values:[0,0,0,0,0,0]}]});
        const run=createAnimationClip(skeleton,{name:'Run',duration:1,tracks:[{joint:0,path:'translation',times:[0,1],values:[2,0,0,2,0,0]}]});
        const modelId='asset-00000000-0000-4000-8000-000000000201';
        const world=new World(),actor=world.createActant('Animator audit');
        actor.addComponent('animator',{asset:modelId,graph:asset.id});
        const scene=serializeScene(actor,{format:'entities'});actor.destroy();
        const definition={animations:[0,1],rigs:[{key:'skin:0',...getAnimationRigDefinition(skeleton,[idle,run])}],morphs:[],meshes:[]};
        worker=await SimulationWorker.openScene(scene,{startPaused:true,simulation:{animationAssets:[[modelId,definition]],graphAssets:[[asset.id,saved]]}});
        for(let i=0;i<12;i++)await worker.request('step');
        const snapshot=await worker.snapshot();
        checks.worker=worker.closed===false&&!!snapshot.buffer?.byteLength;
        const poses=snapshot.poses?.length?snapshot.poses:worker.poses;
        const values=new Float32Array(snapshot.buffer);
        checks.poses=Array.isArray(poses)&&poses.length>0&&poses.some(p=>p.joints>0&&Number.isFinite(values[p.offset+12])&&Math.abs(values[p.offset+12]-2)<.05);
        return {scope:'DOM authoring, JSON save/reload and actual isolated SimulationWorker graph evaluation with animation pose transport',checks,passed:Object.values(checks).every(Boolean)};
    }catch(error){return {scope:'Animator Graph physical audit',checks,passed:false,error:String(error.stack??error)};}
    finally{worker?.dispose();host.remove();}
}
