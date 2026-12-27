import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {accessor,parseGLB,prepareGLBSkins,loadGLB} from '../src/assets/glb.js';
import {samplePose} from '../src/animation/pose.js';
import {World} from '../src/core/world.js';
const bytes=await readFile(new URL('./fixtures/animated-robot.glb',import.meta.url));
function addView(a,data){const b=new Uint8Array(data.buffer,data.byteOffset,data.byteLength),offset=Math.ceil(a.bin.length/4)*4,bin=new Uint8Array(offset+b.length);bin.set(a.bin);bin.set(b,offset);a.bin=bin;a.json.buffers[0].byteLength=bin.length;return a.json.bufferViews.push({buffer:0,byteOffset:offset,byteLength:b.length})-1;}
function add(a,data,type,componentType){return a.json.accessors.push({bufferView:addView(a,data),type,componentType,count:data.length/({SCALAR:1,VEC3:3,VEC4:4}[type])})-1;}
function encode(a){const raw=Buffer.from(JSON.stringify(a.json)),n=Math.ceil(raw.length/4)*4,b=Math.ceil(a.bin.length/4)*4,out=Buffer.alloc(28+n+b);[0x46546c67,2,out.length,n,0x4e4f534a].forEach((x,i)=>out.writeUInt32LE(x,i*4));out.fill(32,20,20+n);raw.copy(out,20);out.writeUInt32LE(b,20+n);out.writeUInt32LE(0x004e4942,24+n);out.set(a.bin,28+n);return out;}
function mixed(){const a=parseGLB(bytes),j=a.json,p=j.meshes[0].primitives[0];p.targets=[{POSITION:j.accessors.push({type:'VEC3',componentType:5126,count:168})-1}];j.meshes[0].weights=[0];const input=add(a,new Float32Array([0,3]),'SCALAR',5126),output=add(a,new Float32Array([0,1]),'SCALAR',5126),trs=add(a,new Float32Array([0,0,0,1,0,0]),'VEC3',5126);const morph={sampler:0,target:{node:8,path:'weights'}};j.animations.push({name:'Facial',samplers:[{input,output}],channels:[morph]});j.animations[1].channels.push({sampler:j.animations[1].samplers.push({input,output})-1,target:morph.target});j.nodes.push({name:'Rigid attachment',mesh:1});j.scenes[0].nodes.push(9);j.meshes.push({primitives:[{attributes:{POSITION:p.attributes.POSITION,NORMAL:p.attributes.NORMAL,TEXCOORD_0:p.attributes.TEXCOORD_0},indices:p.indices}]});j.animations[1].channels.push({sampler:j.animations[1].samplers.push({input,output:trs})-1,target:{node:9,path:'translation'}});return a;}
function mock(){const world=new World(),assets=new Set(),meshes=new Set(),r={skinning:{createAsset(g,j,w,s,morph){const a={g,j,w,s,morph};assets.add(a);return a;},createMesh(a,actor,morphState){const m={skinAsset:a,skinActor:actor,morphState};meshes.add(m);return m;},releaseMesh:m=>meshes.delete(m),releaseAsset:a=>assets.delete(a)},createMesh:g=>g,createMaterial:o=>o};return {engine:{world,createActant:n=>world.createActant(n),renderer:r},assets,meshes};}
test('mixed GLB preserves skeletal channels and duration; preserves morph and counts skipped rigid channels',()=>{const a=mixed(),p=prepareGLBSkins(a,a.json.scenes[0]),base=prepareGLBSkins(parseGLB(bytes),{nodes:[0,8]});assert.deepEqual(p.animations.map(x=>x.name),['Idle','Walk','Facial']);assert.equal(p.animations[1].duration,3);assert.equal(p.compatibility.ignoredMorphChannels,0);assert.equal(p.compatibility.morphChannels,2);assert.equal(p.compatibility.ignoredNodeChannels,1);assert.equal(p.compatibility.omittedClips,0);assert.equal(p.compatibility.frozenRigidMeshes,1);assert.deepEqual(samplePose(p.rigs.get(0).skeleton,p.rigs.get(0).clips[1],.25).palette,samplePose(base.rigs.get(0).skeleton,base.rigs.get(0).clips[1],.25).palette);});
test('mixed GLB loads morph mesh, keeps clips and releases assets; strict mode rejects rigid animation',async()=>{const a=mixed(),{engine,assets,meshes}=mock(),model=await loadGLB(engine,encode(a));assert.equal(model.meshes.length,2);assert.equal(model.animators.length,1);assert.equal(model.compatibility.morphTargets,1);assert.equal(model.compatibility.morphPrimitives,1);assert.equal(model.warnings.length,2);assert.equal([...engine.world.query('render')].length,2);assert.equal(model.animations.length,3);model.destroy();assert.equal(assets.size,0);assert.equal(meshes.size,0);assert.equal([...engine.world.query('render')].length,0);await assert.rejects(loadGLB(engine,encode(a),{strict:true}),/fuera/);assert.equal(assets.size,0);});
test('morph-only clip does not prevent a skinned model without skeletal clips from loading',async()=>{const a=mixed();a.json.animations=[a.json.animations[2]];const {engine}=mock(),m=await loadGLB(engine,encode(a));assert.equal(m.animators.length,1);assert.equal(m.animations.length,1);assert.equal(m.animators[0].getComponent('animator').clip.name,'Facial');m.destroy();});
test('sparse accessor uses implicit zero base and normalized values',()=>{const a=parseGLB(bytes),indices=addView(a,new Uint8Array([1,3])),values=addView(a,new Uint8Array([255,128,0,64])),i=a.json.accessors.push({type:'VEC2',componentType:5121,normalized:true,count:4,sparse:{count:2,indices:{bufferView:indices,componentType:5121},values:{bufferView:values}}})-1;assert.deepEqual([...accessor(a,i).data],[0,0,1,Math.fround(128/255),0,0,0,Math.fround(64/255)]);});
test('sparse overrides a dense base and rejects duplicate indices or out-of-bounds values',()=>{const a=parseGLB(bytes),i=add(a,new Float32Array([1,2,3,4]),'SCALAR',5126),indices=addView(a,new Uint16Array([0,2])),values=addView(a,new Float32Array([8,9]));a.json.accessors[i].sparse={count:2,indices:{bufferView:indices,componentType:5123},values:{bufferView:values}};assert.deepEqual([...accessor(a,i).data],[8,2,9,4]);const v=a.json.bufferViews[indices],dv=new DataView(a.bin.buffer);dv.setUint16(v.byteOffset+2,0,true);assert.throws(()=>accessor(a,i),/sparse/);dv.setUint16(v.byteOffset+2,4,true);assert.throws(()=>accessor(a,i),/sparse/);a.json.accessors[i].sparse.values.byteOffset=100;assert.throws(()=>accessor(a,i),/límites/);});
test('invalid node targets still fail instead of being swallowed',()=>{const a=mixed();a.json.animations[0].channels[0].target.node=9999;assert.throws(()=>prepareGLBSkins(a,a.json.scenes[0]),/target inválido/);});

test('morph-only non-skinned GLB uses identity skin, independent weights and node transform',async()=>{const a=mixed(),j=a.json,p=j.meshes[0].primitives[0];delete p.attributes.JOINTS_0;delete p.attributes.WEIGHTS_0;delete j.nodes[8].skin;j.animations=[j.animations[2]];j.nodes[8].translation=[3,0,0];j.meshes[0].extras={targetNames:['jawOpen']};j.nodes[8].weights=[.25];const {engine,assets}=mock(),m=await loadGLB(engine,encode(a),{strict:true});const mesh=m.meshes.find(x=>x.morphState),c=[...engine.world.query('render')].find(c=>c.mesh===mesh);assert.equal(c.actant.transform.update()[12],-3);assert.equal(mesh.skinAsset.s.jointCount,1);assert.equal(mesh.skinAsset.morph.targetCount,1);assert.deepEqual(m.morphs[0].targets,['jawOpen']);assert.equal(mesh.morphState.defaults[0],.25);assert.equal(mesh.morphState.sample(mesh.skinActor.getComponent('animator').clip,1.5)[0],.5);m.setMorphWeights(8,[-.5]);assert.equal(mesh.morphState.sample(null,0)[0],-.5);m.resetMorphWeights(8);assert.equal(mesh.morphState.sample(null,0)[0],.25);m.destroy();assert.equal(assets.size,0);});
test('mixed rigid and morph GLB instances retain both resources when original dies',async()=>{const {engine,assets,meshes}=mock(),model=await loadGLB(engine,encode(mixed())),clone=model.instantiate({compact:true});assert.equal(clone.meshes.length,2);assert.equal(clone.meshes[0],model.meshes[0]);assert.equal(clone.meshes[1].skinAsset,model.meshes[1].skinAsset);assert.equal(clone.materials[0],model.materials[0]);assert.equal([...engine.world.query('render')].length,4);model.destroy();assert.equal(assets.size,1);assert.equal(meshes.size,1);assert.equal([...engine.world.query('render')].length,2);clone.destroy();assert.equal(assets.size,0);assert.equal(meshes.size,0);assert.equal([...engine.world.query('render')].length,0);});

test('authored tangent fallback is reported once per shared primitive',async()=>{
 const a=parseGLB(bytes),p=a.json.meshes[0].primitives[0],count=a.json.accessors[p.attributes.POSITION].count,tangent=new Float32Array(count*4);
 for(let i=0;i<count;i++)tangent.set([1,0,0,1],i*4);
 p.attributes.TANGENT=add(a,tangent,'VEC4',5126);
 const {engine,assets}=mock(),m=await loadGLB(engine,encode(a));
 assert.equal(m.compatibility.authoredTangentPrimitives,1);assert.ok(m.warnings.some(x=>x.includes('Tangentes GLB explícitas omitidas: 1')));
 m.destroy();assert.equal(assets.size,0);
});

test('original animation indices survive omitted incompatible clips',()=>{const a=mixed();const unsupported=structuredClone(a.json.animations[0]);unsupported.channels=unsupported.channels.slice(0,1);unsupported.channels[0].target.node=8;a.json.animations.unshift(unsupported);const result=prepareGLBSkins(a,a.json.scenes[0]);assert.equal(result.compatibility.omittedClips,1);assert.deepEqual(result.animations.map(x=>x.sourceIndex),[1,2,3]);});

test('geometry starts the bounded resource worker before copying and preserves output',async()=>{
    const {BrowserWorkerAdapter}=await import('./helpers/browser-worker.js');
    const previous=globalThis.Worker,input=encode(mixed()),direct=mock(),candidate=mock();
    const baseline=await loadGLB(direct.engine,input);
    const observed=[];
    class TracedWorker extends BrowserWorkerAdapter{
        constructor(url){super(url);observed.push('create');}
        postMessage(message,transfer){observed.push(message.input.kind);super.postMessage(message,transfer);}
        terminate(){observed.push('terminate');super.terminate();}
    }
    globalThis.Worker=TracedWorker;
    try{
        const model=await loadGLB(candidate.engine,input);
        try{
            assert.deepEqual(model.meshes[0].vertices,baseline.meshes[0].vertices);
            assert.deepEqual(model.meshes[0].indices,baseline.meshes[0].indices);
            const report=model.importPerformance,stages=Object.keys(report.stages);
            assert.ok(stages.includes('geometryWorkerPrepare'));
            assert.ok(stages.indexOf('geometryWorkerPrepare')<stages.indexOf('geometrySourceAllocate'));
            assert.ok(stages.indexOf('geometrySourceCopy')<stages.indexOf('geometryWorkerStart'));
            assert.ok(report.texturePreparation.workerLifetimeCreateMaxMs>=0);
            assert.equal(observed[0],'create');assert.equal(observed.filter(x=>x==='create').length,1);
            assert.ok(observed.includes('geometry'));assert.equal(observed.at(-1),'terminate');
            assert.equal(candidate.engine.renderer.assetJobs,null);
        }finally{model.destroy();}
    }finally{baseline.destroy();if(previous===undefined)delete globalThis.Worker;else globalThis.Worker=previous;}
});

test('geometry cancellation during worker construction rolls back the leased idle worker',async()=>{
    const {BrowserWorkerAdapter}=await import('./helpers/browser-worker.js');
    const previous=globalThis.Worker,controller=new AbortController(),{engine}=mock();
    let created=0,terminated=0,posted=0;
    class CancellingWorker extends BrowserWorkerAdapter{
        constructor(url){super(url);created++;controller.abort(Error('cancel geometry startup'));}
        postMessage(...args){posted++;super.postMessage(...args);}
        terminate(){terminated++;super.terminate();}
    }
    globalThis.Worker=CancellingWorker;
    try{
        await assert.rejects(loadGLB(engine,encode(mixed()),{signal:controller.signal}),/cancel geometry startup/);
        assert.equal(created,1);assert.equal(posted,0);assert.equal(terminated,1);
        assert.equal(engine.renderer.assetJobs,null);assert.equal(engine.renderer.assetTask,null);
        assert.equal(engine.lastGLBImport.success,false);
        assert.ok(engine.lastGLBImport.stages.geometryWorkerPrepare);
    }finally{if(previous===undefined)delete globalThis.Worker;else globalThis.Worker=previous;}
});

test('project GLB publishes first-use handles and animates rigid channels beside a skin and morph',async()=>{
    const {getGLBSimulationDefinition}=await import('../src/assets/glb-instances.js');
    const {openTestWorker}=await import('./fixtures/simulation-worker-node.js');
    const {insertGLBHierarchy,nodeDocument}=await import('../editor/public/authoring.js');
    const {nodeMatrix,glbPrimitiveLayout}=await import('../src/assets/glb-data.js');
    const {ProjectResources}=await import('../src/assets/project-resources.js');
    for(const morphOnly of [false,true]){
        const asset=mixed(),j=asset.json;
        if(morphOnly){
            delete j.nodes[8].skin;
            delete j.skins;
            const attributes=j.meshes[0].primitives[0].attributes;
            delete attributes.JOINTS_0;
            delete attributes.WEIGHTS_0;
            j.animations=[j.animations[2]];
            j.nodes.push({...j.nodes[8],weights:[.7]});
            j.scenes[0].nodes.push(10);
        }
        const nodes=[];
        function visit(index,parent=-1){
            const n=j.nodes[index];
            nodes.push({index,parent,mesh:n.mesh??null,name:n.name,skin:n.skin??null,matrix:Array.from(nodeMatrix(n))});
            for(const child of n.children??[])visit(child,index);
        }
        for(const index of j.scenes[0].nodes)visit(index);
        const id='asset-00000000-0000-4000-8000-000000000001';
        const primitives=glbPrimitiveLayout(j,nodes.map(node=>node.index)).map((p,i)=>({...p,handle:id+':mesh:'+i,material:'matte'}));
        const root=nodeDocument('Scene',null);
        const scene={version:2,root:root.resource_id,coordinates:'LH-Y-up-Z-forward',origin:[0,0,0],entities:{[root.resource_id]:root}};
        const actor=insertGLBHierarchy(scene,{nodes,primitives,animated:true,source:id},scene.root,'Mixed',[0,0,0]);
        scene.entities[actor].components.animator.clip=morphOnly?0:1;
        const {engine,assets,meshes}=mock();
        engine.loadGLB=(input,options)=>loadGLB(engine,input,options);
        const resources=new ProjectResources(engine,[],async()=>({path:'Mixed.glb',bytes:encode(asset)}));
        const {client,worker}=openTestWorker();
        try{
            await resources.prepare(scene);
            const model=resources.assets.get(id);
            assert.ok(resources.assets.get(id+':mesh:0').skinAsset);
            assert.equal(resources.assets.get(id+':mesh:1'),model.getStaticMesh(1,0));
            assert.equal(model.primitives.length,2);
            const definition=getGLBSimulationDefinition(model,{morph:true});
            const renderAssets=[['matte','material'],...primitives.map(p=>[p.handle,'mesh'])];
            const ready=await client.request('init',{scene,startPaused:true,options:{models:[[id,definition]],renderAssets}});
            assert.equal(ready.poses.length,morphOnly?2:1);
            assert.equal(ready.morphs.length,morphOnly?2:1);
            for(let i=0;i<30;i++)await client.step();
            const state=await client.snapshot(),values=new Float32Array(state.buffer);
            assert.ok(Math.abs(values[ready.morphs[0].offset]-1/6)<1e-5);
            if(morphOnly)assert.ok(Math.abs(values[ready.morphs[1].offset]-.7)<1e-5);
            else{
                const rigid=Object.values(scene.entities).find(n=>n.glbNode===9);
                const {actant}=await client.inspectActant(rigid.resource_id);
                assert.ok(Math.abs(actant.worldMatrix[12]+1/6)<1e-5);
            }
            await client.close();
        }finally{
            client.dispose();
            await worker.terminate();
            resources.dispose();
        }
        assert.equal(assets.size+meshes.size,0);
    }
});
