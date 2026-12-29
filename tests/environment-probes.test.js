import test from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createSceneComponent,validateSceneComponent,sceneComponentSchemas} from '../src/core/scene.js';
import {MAX_LOCAL_PROBES,prepareLocalProbes,encodeProbeBake,decodeProbeBake,bakeLightProbe} from '../src/renderer/environment.js';
import {Renderer} from '../src/renderer/renderer.js';

const probe=(overrides={})=>({...createSceneComponent('lightProbe'),...overrides});
test('Light Probe schema is independent of lights and rejects malformed volumes',()=>{
    assert.ok(sceneComponentSchemas.lightProbe);
    assert.equal(probe().mode,'both');
    assert.equal(probe().mobility,'static');
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',probe({mobility:'dynamic'})));
    assert.throws(()=>validateSceneComponent('lightProbe',probe({mobility:'moving'})));
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',{enabled:true,mode:'both'}));
    assert.equal(probe().bakeMode,'auto');
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',probe({bakeMode:'manual'})));
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',probe({bakeMode:'auto'})));
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',{enabled:true,mode:'both'})); // Legacy scene defaults to auto.
    for(const bakeMode of ['once','automatic','',null,42])
        assert.throws(()=>validateSceneComponent('lightProbe',probe({bakeMode}))); 
    for(const data of [probe({halfExtent:[0,3,4]}),probe({blendDistance:4}),probe({resolution:128}),probe({bakeData:'{'})])
        assert.throws(()=>validateSceneComponent('lightProbe',data));
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',probe()));
});
test('Compact Light Probe SH and six mip reflection faces survive binary16 base64 roundtrip',()=>{
    const sh=new Float32Array(36).fill(.25),reflection=Array.from({length:6},(_,mip)=>{
        const size=32>>mip;
        return {size,faces:Array.from({length:6},()=>new Uint16Array(size*size*4).fill(0x3c00))};
    });
    const json=encodeProbeBake(sh,reflection);
    assert.ok(json.length<256*1024);
    assert.doesNotThrow(()=>validateSceneComponent('lightProbe',probe({bakeData:json})));
    const decoded=decodeProbeBake(json);
    assert.deepEqual([...decoded.sh], [...sh]);
    assert.deepEqual([...decoded.reflection[0].faces[0]], [...reflection[0].faces[0]]);
    assert.equal(decoded.reflection.length,6);
    assert.throws(()=>validateSceneComponent('lightProbe',probe({bakeData:JSON.stringify({sh:[1]})})));
});
test('Probe selection uses camera proximity, four-probe bound and does not reupload unchanged data',()=>{
    const calls=[],components=[6,1,5,2,4,3].map((x,i)=>({enabled:true,mode:'diffuse',halfExtent:[4,3,4],blendDistance:1,bakeData:'',reflectionAsset:'',actant:{guid:String(i),active:true,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1])}}}));
    const source=()=>[1,1,1];
    const renderer={world:{query:function*(){yield* components;}},environment:{source,processPreset:'performance',setProbes:p=>calls.push(p)},resourcePolicy:{plan:{tier:'small'}},probeCandidates:[],probeSelection:[],probeSignature:'',probeBakeCache:new WeakMap(),probeFallbackSource:null,probeFallbackSH:null};
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.equal(calls.length,1);
    assert.equal(calls[0].length,MAX_LOCAL_PROBES);
    assert.deepEqual(calls[0].map(p=>p.center[0]),[1,2,3,4]);
    assert.equal(calls[0][0].sh.byteLength,144);
    assert.ok(calls[0].every(p=>!p.reflection));
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.equal(calls.length,1);
});
test('A single static authored probe is not republished when only the camera moves',()=>{
    const component={enabled:true,mode:'both',mobility:'static',halfExtent:[4,3,4],blendDistance:1,bakeData:'',reflectionAsset:'',actant:{active:true,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}}};
    let uploads=0;
    const renderer={world:{query:function*(){yield component;}},environment:{source:null,revision:1,data:new Float32Array(36),processPreset:'balanced',setProbes:()=>uploads++},probeCandidates:[],probeSelection:[],probeBakeCache:new WeakMap()};
    for(let i=0;i<100;i++)Renderer.prototype.syncSceneProbes.call(renderer,[i*.1,0,0]);
    assert.equal(uploads,1);
});
test('Bake validates active component before allocating a GPU resource',async()=>{
    await assert.rejects(bakeLightProbe({},null),/active Light Probe/);
    await assert.rejects(bakeLightProbe({}, {active:true,getComponent:()=>null}),/active Light Probe/);
});
test('On-demand diffuse bake captures six faces and restores probe, gizmos and renderer size',async()=>{
    const previous=globalThis.GPUTextureUsage;
    globalThis.GPUTextureUsage={RENDER_ATTACHMENT:1,COPY_SRC:2};
    const probe={enabled:true,mode:'diffuse',reflectionAsset:''},actant={active:true,destroyed:false,getComponent:()=>probe,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,2,3,4,1])}};
    let renders=0,destroyed=0;
    const renderer={width:320,height:180,format:'bgra8unorm',gizmos:{enabled:true},world:{},resources:{texture:()=>({createView:()=>({})}),release:()=>destroyed++},render:()=>{renders++;renderer.width=renderer.height=32;},readHDR:async()=>new Uint16Array(32*32*4).fill(0x3c00),resize:({width,height})=>{renderer.width=width;renderer.height=height;},hdrView:{},probeSignature:'old'};
    try{
        const baked=await bakeLightProbe(renderer,actant);
        assert.equal(renders,6);
        assert.equal(destroyed,1);
        assert.equal(renderer.width,320);
        assert.equal(renderer.height,180);
        assert.equal(probe.enabled,true);
        assert.equal(renderer.gizmos.enabled,true);
        assert.equal(decodeProbeBake(baked).sh.length,36);
    }finally{globalThis.GPUTextureUsage=previous;}
});

// A prepared HDR source is a descriptor, not a callable directional sampler.
test('Unbaked probe uses prepared SH without calling a non-function environment source',()=>{
    const component={enabled:true,mode:'diffuse',halfExtent:[4,3,4],blendDistance:1,bakeData:'',reflectionAsset:'',actant:{active:true,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}}};
    const calls=[];
    const source={kind:'preparedHDR'};
    const preparedSH=new Float32Array(36).fill(.125);
    const renderer={world:{query:function*(){yield component;}},environment:{source,revision:1,preparedHDR:{sh:preparedSH},data:new Float32Array(36),processPreset:'balanced',setProbes:probes=>calls.push(probes.map(p=>({sh:p.sh.slice()})))},probeCandidates:[],probeSelection:[],probeBakeCache:new WeakMap()};
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.equal(calls.length,1);
    assert.equal(calls[0][0].sh[0],.125);
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.equal(calls.length,1);
    renderer.environment.preparedHDR.sh=new Float32Array(36).fill(.5);
    renderer.environment.revision++;
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.equal(calls[1][0].sh[0],.5);
});

test('Capture sky toggle restores writable background without assigning read-only skyVisible',async()=>{
    const previous=globalThis.GPUTextureUsage;
    globalThis.GPUTextureUsage={RENDER_ATTACHMENT:1,COPY_SRC:2};
    const probe={enabled:true,mode:'diffuse',captureSky:false,reflectionAsset:''};
    const actant={active:true,getComponent:()=>probe,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}};
    const environment={background:true,enabled:true,probes:[],get skyVisible(){return this.background&&this.enabled;}};
    let captures=0;
    const renderer={width:32,height:32,format:'bgra8unorm',world:{},environment,resources:{texture:()=>({createView:()=>({})}),release:()=>{}},render:()=>{assert.equal(environment.skyVisible,false);captures++;},readHDR:async()=>new Uint16Array(32*32*4).fill(0x3c00),hdrView:{},resize:()=>{}};
    try{await bakeLightProbe(renderer,actant);assert.equal(captures,6);assert.equal(environment.background,true);assert.equal(probe.enabled,true);}
    finally{globalThis.GPUTextureUsage=previous;}
});

test('Explicitly installed environment probes survive camera updates without authored probes',()=>{
    const calls=[];
    const renderer={world:{query:function*(){}},environment:{source:()=>[0,0,0],revision:3,setProbes:p=>calls.push(p)},probeCandidates:[],probeSelection:[],probeCandidatePool:[],probeSelectedCount:0};
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    renderer.environment.revision++;
    Renderer.prototype.syncSceneProbes.call(renderer,[1,0,0]);
    assert.equal(calls.length,0,'Manual probes must not be cleared by camera/source changes');
});

test('Ambient mode local SH activates without IBL and preserves the ambient fallback',()=>{
    const source=readFileSync(new URL('../src/renderer/environment.js',import.meta.url),'utf8');
    assert.match(source,/this\.data\[39\]=Number\(this\.enabled\|\|probesActive\)/);
    assert.match(source,/this\.data\[36\]=this\.enabled.*probesActive\?1:0/);
    assert.match(source,/this\.data\.fill\(0,40,ENV_WORDS\)/);
});

// A physical viewport may already own an expensive Hi-Z pyramid. Capturing a
// probe at 32x32 must not retire that allocation before the next normal frame.
test('Offscreen Light Probe capture preserves viewport Hi-Z and exact GPU accounting',async()=>{
    const {OcclusionManager}=await import('../src/renderer/occlusion.js');
    const previous=globalThis.GPUTextureUsage;
    globalThis.GPUTextureUsage={RENDER_ATTACHMENT:1,COPY_SRC:2,TEXTURE_BINDING:4};
    const live=new Map();
    const resources={
        get bytes(){return [...live.values()].reduce((sum,bytes)=>sum+bytes,0);},
        texture(label,descriptor,bytes){const resource={label,createView:()=>({})};live.set(resource,bytes);return resource;},
        buffer(label,bytes){const resource={label};live.set(resource,bytes);return resource;},
        release(resource){if(resource)live.delete(resource);},
        inventory(){return {trackedBytes:this.bytes,byResource:[...live].map(([resource,bytes])=>({label:resource.label,bytes}))};}
    };
    const hdr=resources.texture('HDR color',{},320*180*8);
    const depth=resources.texture('depth',{},320*180*4);
    const pyramid=resources.texture('Hi-Z max depth pyramid',{},173384);
    const uniform=resources.buffer('Hi-Z parameters',16);
    const occlusion={r:{probeBakeInProgress:false},resources,enabled:true,active:true,dirty:true,texture:pyramid,uniform,depth,valid:true,drawCalls:0,dispatches:0,release(){throw Error('Viewport pyramid was released during capture');}};
    const probe={enabled:true,mode:'diffuse',captureSky:true,reflectionAsset:''};
    const actant={active:true,getComponent:()=>probe,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}};
    let captures=0;
    const renderer={width:320,height:180,format:'bgra8unorm',resources,occlusion,world:{},hdr,hdrView:{},depth,depthView:{},
        device:{createTexture:()=>({createView:()=>({}),destroy:()=>{}})},
        render(_camera,_timing,target){
            assert.ok(target,'Expected an offscreen capture');
            OcclusionManager.prototype.prepare.call(occlusion,target);
            assert.equal(occlusion.active,false);
            captures++;
        },
        readHDR:async()=>new Uint16Array(32*32*4).fill(0x3c00)
    };
    occlusion.r=renderer;
    const before=resources.inventory();
    try{
        await bakeLightProbe(renderer,actant);
        const after=resources.inventory();
        assert.equal(captures,6);
        assert.equal(after.trackedBytes-before.trackedBytes,0);
        assert.ok(live.has(pyramid));
        assert.ok(live.has(uniform));
        assert.equal(occlusion.active,true);
        assert.equal(occlusion.dirty,true);
        assert.equal(occlusion.enabled,true);
        assert.equal(renderer.hdr,hdr);
        assert.equal(renderer.depth,depth);
        assert.equal(renderer.width,320);
        assert.equal(renderer.height,180);
    }finally{globalThis.GPUTextureUsage=previous;}
});


test('Bake output is tracked and released, and authored probes avoid stale list restoration',async()=>{
    const previous=globalThis.GPUTextureUsage;
    globalThis.GPUTextureUsage={RENDER_ATTACHMENT:1,COPY_SRC:2};
    const live=new Map(),outputLabels=[];
    const resources={get bytes(){return [...live.values()].reduce((a,b)=>a+b,0);},
        texture(label,descriptor,bytes){const texture={createView:()=>({})};live.set(texture,bytes);outputLabels.push(label);return texture;},
        release(texture){live.delete(texture);}};
    const component={enabled:true,actant:{active:true,destroyed:false}};
    const probe={enabled:true,mode:'diffuse',captureSky:false};
    const actant={active:true,getComponent:()=>probe,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}};
    const oldProbes=[{id:'old'}],environment={background:true,backgroundOnly:true,probes:oldProbes,setProbes(){throw Error('Authored probes must synchronize on next frame');}};
    const renderer={width:32,height:32,format:'bgra8unorm',resources,environment,
        world:{query:function*(){yield component;}},render:()=>{environment.probes=[];assert.equal(environment.backgroundOnly,false);},
        readHDR:async()=>new Uint16Array(32*32*4).fill(0x3c00)};
    try{
        const before=resources.bytes;
        await bakeLightProbe(renderer,actant);
        assert.equal(resources.bytes,before);
        assert.deepEqual(outputLabels,['Light Probe temporary output']);
        assert.equal(environment.background,true);
        assert.equal(environment.backgroundOnly,true);
        assert.notEqual(environment.probes,oldProbes);
    }finally{globalThis.GPUTextureUsage=previous;}
});

test('Bake restores explicit probes when there are no active authored components',async()=>{
    const previous=globalThis.GPUTextureUsage;
    globalThis.GPUTextureUsage={RENDER_ATTACHMENT:1,COPY_SRC:2};
    const probe={enabled:true,mode:'diffuse',captureSky:true};
    const actant={active:true,getComponent:()=>probe,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])}};
    const oldProbes=[{id:'manual'}],environment={probes:oldProbes,setProbes(next){this.probes=next;}};
    const renderer={width:32,height:32,format:'bgra8unorm',environment,
        resources:{texture:()=>({createView:()=>({})}),release:()=>{}},
        world:{query:function*(){}},render:()=>{environment.probes=[];},
        readHDR:async()=>new Uint16Array(32*32*4).fill(0x3c00)};
    try{await bakeLightProbe(renderer,actant);assert.equal(environment.probes,oldProbes);}
    finally{globalThis.GPUTextureUsage=previous;}
});

test('Inactive environment clears residual SH before uploading uniforms',()=>{
    const source=readFileSync(new URL('../src/renderer/environment.js',import.meta.url),'utf8');
    assert.match(source,/if\(!this\.enabled&&!probesActive&&this\.data\[0\]!==0\)this\.data\.fill\(0,0,36\)/);
});

test('Four nearest probes keep their GPU slots while camera distance ordering changes',()=>{
    const components=[1,2,3,4,40].map(x=>({enabled:true,mode:'diffuse',halfExtent:[5,5,5],blendDistance:1,bakeData:'',reflectionAsset:'',actant:{active:true,transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,0,0,1])}}}));
    const updates=[];
    const renderer={world:{revision:1,touchRevision:1,query:function*(){yield* components;}},environment:{source:null,revision:1,data:new Float32Array(36),processPreset:'balanced',setProbes:p=>updates.push(p.map(v=>v.center[0]))},probeCandidates:[],probeSelection:[],probeBakeCache:new WeakMap()};
    Renderer.prototype.syncSceneProbes.call(renderer,[0,0,0]);
    assert.deepEqual(updates[0],[1,2,3,4]);
    for(let x=0;x<=4;x+=.1)Renderer.prototype.syncSceneProbes.call(renderer,[x,0,0]);
    assert.equal(updates.length,1,'Distance order changes must not republish probes');
    Renderer.prototype.syncSceneProbes.call(renderer,[39,0,0]);
    assert.equal(updates.length,2);
    assert.deepEqual(updates[1],[40,2,3,4],'Only evicted slot is replaced');
    let queries=0;
    renderer.world.query=function*(){queries++;yield* components;};
    Renderer.prototype.syncSceneProbes.call(renderer,[39,0,0]);
    assert.equal(queries,0,'Stationary camera with unchanged revisions skips scanning');
});
