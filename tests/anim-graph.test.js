import test from 'node:test';
import assert from 'node:assert/strict';
import {createSkeleton,createAnimationClip,createPoseBuffer} from '../src/animation/pose.js';
import {compileAnimGraph,createAnimGraphInstance,parseAnimGraph} from '../src/animation/anim-graph.js';

const rig=createSkeleton([{name:'Root'},{name:'UpperBody',parent:0},{name:'Hand',parent:1}]);
function clip(name,x){return createAnimationClip(rig,{name,duration:1,tracks:[{joint:0,path:'translation',times:[0,1],values:[x,0,0,x,0,0]}]});}
const clips={Idle:clip('Idle',0),Run:clip('Run',4),Walk:clip('Walk',2),Wave:clip('Wave',0)};
const resolver=(name)=>clips[name];
function graph(layers,parameters={}){return {parameters,layers};}
function layer(states,extra={}){return {defaultState:'Idle',states, ...extra};}
function instance(data){const compiled=compileAnimGraph(data);return createAnimGraphInstance(compiled,rig,resolver);}
function step(i,dt=0.1){const pose=createPoseBuffer(rig);i.update(dt,pose);return pose;}

test('parse and compile cache reuse, independent instances',()=>{
 const data=parseAnimGraph(JSON.stringify(graph([layer({Idle:{clip:'Idle'}})])));
 assert.strictEqual(compileAnimGraph(data),compileAnimGraph(data));
 const a=instance(data),b=instance(data);a.play('Idle');assert.notStrictEqual(a,b);
 assert.equal(step(a).localTRS[0],0);assert.equal(step(b).localTRS[0],0);
});
test('parameter transitions and triggers',()=>{
 const data=graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}},{transitions:[{from:'Idle',to:'Run',conditions:[{param:'go',op:'==',value:true}]}]})],{go:{type:'trigger'}});
 const i=instance(data);i.setTrigger('go');step(i);assert.equal(i.getStateInfo().state,'Run');assert.equal(i.getParameter('go'),false);
});
test('exit time gates transition',()=>{
 const data=graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}},{transitions:[{from:'Idle',to:'Run',hasExitTime:true,exitTime:0.5}]})]);
 const i=instance(data);step(i,0.2);assert.equal(i.getStateInfo().state,'Idle');step(i,0.4);assert.equal(i.getStateInfo().state,'Run');
});
test('direct play and fade',()=>{
 const i=instance(graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}})]));i.play('Run',0.5);step(i,0.25);
 assert.equal(i.getStateInfo().transitioning,true);step(i,0.3);assert.equal(i.getStateInfo().transitioning,false);
});
test('1d blend tree',()=>{
 const i=instance(graph([layer({Idle:{blendTree:{type:'1d',param:'speed',children:[{clip:'Idle',threshold:0},{clip:'Run',threshold:1}]}}})],{speed:{type:'float',value:0.5}}));
 assert.equal(step(i).localTRS[0],2);
});
test('2d blend tree',()=>{
 const i=instance(graph([layer({Idle:{blendTree:{type:'2d',paramX:'x',paramY:'y',children:[{clip:'Idle',x:0,y:0},{clip:'Run',x:1,y:0},{clip:'Walk',x:0,y:1},{clip:'Run',x:1,y:1}]}}})],{x:{type:'float',value:0},y:{type:'float',value:1}}));
 assert.equal(step(i).localTRS[0],2);
});
test('masked overwrite and additive',()=>{
 const data=graph([layer({Idle:{clip:'Idle'}}),layer({Idle:{clip:'Run'}},{mask:['UpperBody'],blendMode:'overwrite'})]);
 const i=instance(data);assert.equal(step(i).localTRS[0],0);
 const add=instance(graph([layer({Idle:{clip:'Idle'}}),layer({Idle:{clip:'Run'}},{mask:['UpperBody'],blendMode:'additive'})]));
 assert.equal(step(add).localTRS[0],0);
});
test('events across loop and large dt',()=>{
 const data=graph([layer({Idle:{clip:'Idle',events:[{time:0.25,name:'step'}]}})]);
 const i=instance(data),pose=createPoseBuffer(rig);let count=0;
 i.update(3.6,pose,()=>count++);assert.equal(count,4);
});

// Stage 1B-1: resources and the native AnimationSystem path, without Worker commands.
import {World} from '../src/core/world.js';
import {AnimationSystem} from '../src/animation/animator.js';
import {ProjectResources} from '../src/assets/project-resources.js';
import {serializeScene,instantiateScene} from '../src/core/scene.js';

test('ProjectResources compiles controller, preloads external animations and replaces graph on reload',async()=>{
    const id='controller.animgraph.json', external='walk.glb';
    let speed=1;
    const read=async key=>key===id
        ? {path:id,bytes:new TextEncoder().encode(JSON.stringify(graph([layer({Idle:{clip:'Idle',asset:external,speed}})])))}
        : {path:external,bytes:new Uint8Array()};
    const resources=new ProjectResources({renderer:{}},[],read);
    // A preloaded model can satisfy the graph's external animation dependency.
    resources.loaded.set(external,{kind:'model'});
    const first=await resources.load(id);
    assert.equal(first.kind,'animgraph');
    assert.strictEqual(resources.assets.get(id),first.graph);
    const {animationGraphDocument}=await import('../src/assets/project-resources.js');
    assert.equal(animationGraphDocument(first.graph).layers[0].states.Idle.asset,external);
    assert.equal(first.dependencies.has(external),true);
    speed=2;
    const next=await resources.reloadAnimGraph(id);
    assert.notStrictEqual(next,first.graph);
    assert.equal(animationGraphDocument(next).layers[0].states.Idle.speed,2);
    assert.equal(next.layers[0].states.get('Idle').speed,2);
});

test('AnimationSystem graph path reuses pose buffers and preserves legacy clip playback',()=>{
    const world=new World(),system=new AnimationSystem(world);
    const controller=compileAnimGraph(graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}})]));
    const graphActor=world.createActant('Graph'),legacyActor=world.createActant('Legacy');
    const graphComponent=graphActor.addComponent('animator',{skeleton:rig,clip:clips.Idle});
    graphComponent._animGraph=createAnimGraphInstance(controller,rig,resolver);
    legacyActor.addComponent('animator',{skeleton:rig,clip:clips.Run});
    system.update(0.1);
    const pose=system.getPose(graphActor);
    assert.equal(pose.localTRS[0],0);
    assert.equal(system.getPose(legacyActor).model[12],4);
    graphComponent._animGraph.play('Run');
    system.update(0.1);
    assert.strictEqual(system.getPose(graphActor),pose);
    assert.equal(pose.model[12],4);
});

test('animator graph reference is retained by scene component serialization',()=>{
    const world=new World(),actor=world.createActant('Actor');
    actor.addComponent('animator',{graph:'controller.animgraph.json',asset:'',clip:0});
    const engine={world,root:world.root,renderer:{meshes:new Set(),materials:new Set()}};
    const serialized=serializeScene(actor);
    const restored=instantiateScene(engine,serialized);
    assert.equal(restored.getComponent('animator').graph,'controller.animgraph.json');
    assert.equal(serializeScene(restored).nodes[0].components.find(c=>c.type==='animator').data.graph,'controller.animgraph.json');
});

import {registerSceneGLB} from '../src/assets/glb-instance-nodes.js';
test('Scene binds a graph to embedded GLB clips and AnimationSystem evaluates it',()=>{
    const model={root:{destroyed:false},animations:[{sourceIndex:0}]};
    const source={rigs:new Map([['skin:0',{skeleton:rig,clips:[clips.Idle,clips.Run]}]]),morphs:new Map(),meshes:new Map()};
    registerSceneGLB(model,source);
    const controller=compileAnimGraph(graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}})]));
    const assets=new Map([['character.glb',model],['controller.animgraph.json',controller]]);
    const world=new World(),engine={world,root:world.root,renderer:{meshes:new Set(),materials:new Set()}};
    const actor=world.createActant('Authoring');
    actor.addComponent('animator',{asset:'character.glb',graph:'controller.animgraph.json',clip:0});
    const document=serializeScene(actor);
    actor.destroy();
    const instantiated=instantiateScene(engine,document,{assets});
    const component=instantiated.getComponent('animator');
    assert.ok(component._animGraph);
    const system=new AnimationSystem(world);
    system.update(0.1);
    assert.equal(system.getPose(instantiated).model[12],0);
    component._animGraph.play('Run');
    system.update(0.1);
    assert.equal(system.getPose(instantiated).model[12],4);
});

test('Scene resolves external animation clips and retargets them before graph evaluation',()=>{
    const sourceRig=createSkeleton([{name:'Root'},{name:'UpperBody',parent:0},{name:'Hand',parent:1}]);
    const externalClip=createAnimationClip(sourceRig,{name:'Dance',duration:1,tracks:[
        {joint:0,path:'rotation',times:[0,1],values:[0,0,0,1,0,0.3826834,0,0.9238795]}
    ]});
    const character={root:{destroyed:false},animations:[{sourceIndex:0}]};
    const dance={root:{destroyed:false},animations:[{sourceIndex:0}]};
    registerSceneGLB(character,{rigs:new Map([['skin:0',{skeleton:rig,clips:[clips.Idle]}]]),morphs:new Map(),meshes:new Map()});
    registerSceneGLB(dance,{rigs:new Map([['skin:0',{skeleton:sourceRig,clips:[externalClip]}]]),morphs:new Map(),meshes:new Map()});
    const controller=compileAnimGraph(graph([layer({Idle:{clip:'Idle'},Dance:{clip:'Dance',asset:'dance.glb'}})]));
    const assets=new Map([['character.glb',character],['dance.glb',dance],['controller.animgraph.json',controller]]);
    const world=new World(),engine={world,root:world.root,renderer:{meshes:new Set(),materials:new Set()}};
    const authored=world.createActant('Character');
    authored.addComponent('animator',{asset:'character.glb',graph:'controller.animgraph.json'});
    const document=serializeScene(authored);authored.destroy();
    const instance=instantiateScene(engine,document,{assets});
    const graphInstance=instance.getComponent('animator')._animGraph;
    graphInstance.play('Dance');
    const system=new AnimationSystem(world);system.update(0.5);
    assert.ok(system.getPose(instance).localTRS[4]>0.1);
});

test('authoritative simulation endpoint exposes Animator Graph controls and events to scripts', async () => {
    const {createSimulationEndpoint} = await import('../src/core/simulation-worker-runtime.js');
    const {describeSceneAnimation} = await import('../src/assets/glb-instance-nodes.js');
    const {Script} = await import('../src/core/scripts.js');
    const character = {root:{destroyed:false},animations:[{sourceIndex:0},{sourceIndex:1}]};
    registerSceneGLB(character,{rigs:new Map([['skin:0',{skeleton:rig,clips:[clips.Idle,clips.Run]}]]),morphs:new Map(),meshes:new Map()});
    const controller = graph([layer({Idle:{clip:'Idle',events:[{time:0.1,name:'foot',value:7}]},Run:{clip:'Run'}},
        {transitions:[{from:'Idle',to:'Run',conditions:[{param:'go',op:'==',value:true}]}]}),
        layer({Idle:{clip:'Idle'}},{mask:['UpperBody'],weight:0})],
        {speed:{type:'float',value:0},go:{type:'trigger'}});
    const asset='asset-00000000-0000-4000-8000-000000000201';
    const scriptAsset='asset-00000000-0000-4000-8000-000000000202';
    const world=new World(),author=world.createActant('Graph Actor');
    author.addComponent('animator',{asset,graph:'controller.animgraph.json'});
    author.addComponent('script',{bindings:[{asset:scriptAsset,enabled:true,attributes:{}}]});
    const document=serializeScene(author,{format:'entities'});author.destroy();
    const observed=[];
    class Controller extends Script {
        onInitialize() {
            const animator=this.actant.animator;
            assert.equal(animator, this.actant.getComponent('animator'));
            animator.onEvent((name,value)=>observed.push([name,value]));
            animator.setFloat('speed',0.5);
            animator.setLayerWeight(1,0.5);
            assert.equal(animator.getStateInfo(1).weight,0.5);
        }
        onUpdate() {
            const animator=this.actant.animator;
            if (this.engine.clock.fixedFrame === 1) animator.setTrigger('go');
            if (this.engine.clock.fixedFrame === 2) animator.play('Idle',0,0);
            if (this.engine.clock.fixedFrame === 3) animator.blendLayerWeight(1,1,0.1);
        }
    }
    let response;
    const endpoint=createSimulationEndpoint(message=>{response=message;},{registerScripts:scripts=>scripts.register(scriptAsset,Controller)});
    try {
        await endpoint.receive({id:1,type:'init',scene:document,startPaused:true,
            options:{animationAssets:[[asset,describeSceneAnimation(character)]],graphAssets:[['controller.animgraph.json',controller]]}});
        assert.equal(response.ok,true, response.error);
        for(let i=0;i<12;i++) {
            await endpoint.receive({id:2+i,type:'step'});
            assert.equal(response.ok,true,response.error);
        }
        assert.ok(observed.some(([name,value])=>name==='foot'&&value===7));
        await endpoint.receive({id:50,type:'snapshot'});
        assert.equal(response.ok,true,response.error);
        assert.ok(response.poses?.length>0 || response.buffer?.byteLength>0);
    } finally {endpoint.dispose();}
});

// The browser audit uses the same scene/asset protocol. A graph-only rig must
// publish its real palette, not just an otherwise successful Worker snapshot.
import {openTestWorker} from './fixtures/simulation-worker-node.js';
import {getAnimationRigDefinition} from '../src/animation/pose.js';
test('real isolated Worker transports the current graph pose for a renderless rig',async()=>{
    const source=graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}},{transitions:[
        {from:'Idle',to:'Run',duration:0,conditions:[{param:'speed',op:'>',value:.5}]}
    ]})],{speed:{type:'float',value:1}});
    const model='asset-00000000-0000-4000-8000-000000000201';
    const world=new World(),actor=world.createActant('Graph transport');
    actor.addComponent('animator',{asset:model,graph:'audit.animgraph.json'});
    const scene=serializeScene(actor,{format:'entities'});actor.destroy();
    const {client,worker}=openTestWorker();
    try{
        const ready=await client.request('init',{scene,startPaused:true,options:{
            animationAssets:[[model,{animations:[0,1],rigs:[{key:'skin:0',...getAnimationRigDefinition(rig,[clips.Idle,clips.Run])}],morphs:[],meshes:[]}]],
            graphAssets:[['audit.animgraph.json',source]]
        }});
        assert.equal(ready.poses.length,1);
        for(let i=0;i<12;i++)await client.request('step');
        const snapshot=await client.snapshot();
        const pose=ready.poses[0],values=new Float32Array(snapshot.buffer);
        assert.equal(pose.joints,3);
        assert.ok(Number.isFinite(values[pose.offset+12]));
        assert.ok(Math.abs(values[pose.offset+12]-4)<.05);
    }finally{client.dispose();await worker.terminate();}
});

test('graph updates authored scene joints and attachments on every frame',()=>{
    const world=new World(),system=new AnimationSystem(world);
    const root=world.createActant('Graph'),joint=world.createActant('Joint'),attachment=world.createActant('Attachment');
    root.addChild(attachment);
    const component=root.addComponent('animator',{skeleton:rig});
    component._animGraph=instance(graph([layer({Idle:{clip:'Idle'},Run:{clip:'Run'}})]));
    component._sceneJoints=[{offset:0,actant:joint}];
    component.attachments=[attachment];
    system.update(.1);
    component._animGraph.play('Run');
    system.update(.1);
    assert.ok(Math.abs(joint.transform.updateSimulation()[12]-4)<.001);
    assert.ok(Math.abs(attachment.transform.updateSimulation()[12]-4)<.001);
    assert.ok(Math.abs(system.getRenderPose(root).palette[12]-4)<.001);
});
