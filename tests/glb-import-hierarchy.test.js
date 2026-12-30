import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EditorProjects} from '../editor/editor-projects.js';
import {newDocument,insertGLBHierarchy,editableGLBTransform,gestureTarget,meshReferenceChoices,assignMeshReference} from '../editor/public/authoring.js';
import {nodeMatrix} from '../src/assets/glb-data.js';

function glb(json){
    const source=Buffer.from(JSON.stringify(json)),padding=(4-source.length%4)%4;
    const chunk=Buffer.concat([source,Buffer.alloc(padding,32)]),buffer=Buffer.alloc(12+8+chunk.length);
    buffer.writeUInt32LE(0x46546c67,0);buffer.writeUInt32LE(2,4);buffer.writeUInt32LE(buffer.length,8);
    buffer.writeUInt32LE(chunk.length,12);buffer.writeUInt32LE(0x4e4f534a,16);chunk.copy(buffer,20);
    return buffer;
}
const baseGLB={asset:{version:'2.0'},scenes:[{nodes:[0,2]}],scene:0,
    nodes:[{name:'Main',children:[1],translation:[2,0,0]},{name:'Wheel',mesh:0,translation:[0,1,0]},{name:'Spare',mesh:0,scale:[2,2,2]}],
    meshes:[{name:'Wheel mesh',primitives:[{attributes:{},material:0}]}],materials:[{name:'Metal'}]};

async function setup(t){
    const dir=await mkdtemp(join(tmpdir(),'xacteryx-hierarchy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const service=new EditorProjects(dir),document=newDocument(),project=await service.run('create',{base:dir,name:'Models',document});
    const call=(op,data={})=>service.run(op,{project:project.path,...data});return {call,document,service};
}

test('rigid GLB import exposes source mesh and material and expands editable Actants',async t=>{
    const {call,document}=await setup(t),imported=await call('assetImport',{name:'Vehicle.glb',base64:glb(baseGLB).toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:imported.id});
    assert.equal(hierarchy.animated,false);assert.equal(hierarchy.nodes.length,3);
    assert.equal(hierarchy.primitives.length,1);
    assert.equal(hierarchy.primitives[0].handle,`${imported.id}:mesh:0`);
    assert.match(hierarchy.primitives[0].material,/^asset-/);
    const root=insertGLBHierarchy(document,hierarchy,document.root,'Vehicle.glb',[4,0,0]);
    const descendants=Object.values(document.entities).filter(node=>node.parent===root||node.parent===document.entities[root].children[0]);
    assert.ok(descendants.some(node=>node.name==='Wheel'));
    assert.ok(descendants.some(node=>node.name==='Spare'));
    assert.equal(Object.values(document.entities).filter(node=>Object.hasOwn(node, 'model')).length,0);
    for(const node of descendants.filter(node=>node.components.render)){
        assert.equal(node.components.render.enabled,true);
        assert.equal(node.components.render.mesh,`${imported.id}:mesh:0`);
        assert.equal(node.components.render.mobility,'static');
        assert.equal(node.components.render.lod,true);
        assert.equal(node.components.render.impostor,true);
    }
    assert.deepEqual(document.entities[document.entities[root].children[0]].position,[-2,0,0]);
});

test('skin GLB expands into editable Actants with a root animator and per-skin render handles',async t=>{
    const {call,document}=await setup(t),source=structuredClone(baseGLB);
    source.skins=[{joints:[0]}];source.nodes[1].skin=0;
    const imported=await call('assetImport',{name:'Animated.glb',base64:glb(source).toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:imported.id});
    assert.equal(hierarchy.animated,true);
    assert.deepEqual(hierarchy.skins,[{index:0,joints:[0],skeleton:null}]);
    assert.equal(hierarchy.nodes[1].skin,0);
    assert.equal(hierarchy.primitives[0].skinned,true);
    const root=insertGLBHierarchy(document,hierarchy,document.root,'Actor',[1,2,3]);
    const actor=document.entities[root],bone=document.entities[actor.children[0]];
    assert.deepEqual(actor.components.animator,{asset:imported.id,graph:'',enabled:true,clip:0,playing:true,loop:true,speed:1,fadeDuration:0});
    assert.equal(bone.glbNode,0);
    const skin=document.entities[bone.children[0]].components.render;
    assert.equal(skin.mesh,imported.id+':mesh:0');
    assert.equal(skin.impostor,false);
    assert.equal(skin.mobility,'dynamic');
    assert.equal(document.entities[actor.children[1]].components.render.mesh,imported.id+':mesh:1');
    assert.ok(Object.values(document.entities).every(node=>!Object.hasOwn(node, 'model')));
    assert.equal(hierarchy.nodes.length,3);
});

test('GLB transforms preserve mirrored coordinates, and animated Actant supports a detached gizmo target',()=>{
    const transform=editableGLBTransform(Array.from(nodeMatrix({translation:[3,2,1],scale:[2,3,4]})));
    assert.deepEqual(transform.position,[-3,2,1]);assert.deepEqual(transform.scale,[2,3,4]);
    const node={components:{animator:{asset:'asset-example'}},position:[1,2,3],rotation:[0,0,0],scale:[1,1,1]};
    const mirror={transform:{update:()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1])},parent:null,active:true,destroyed:false};
    const target=gestureTarget(node,mirror);
    assert.ok(target);target.transform.setPosition(5,6,7);
    assert.deepEqual(target.transform.position,[5,6,7]);
    assert.deepEqual(node.position,[1,2,3]);
});

test('Inspector mesh picker includes all imported rigid GLB primitives alongside native meshes',()=>{
    const hierarchy={animated:false,nodes:[{mesh:0,name:'Wheel'}],primitives:[
        {mesh:0,primitive:0,handle:'asset-model:mesh:0'},
        {mesh:0,primitive:1,handle:'asset-model:mesh:1'}]};
    const choices=meshReferenceChoices([{path:'Vehicles/Car.glb',hierarchy}],{entities:{}});
    assert.deepEqual(choices.slice(0,3).map(choice=>choice.id),['box','sphere','capsule']);
    assert.deepEqual(choices.slice(3).map(choice=>choice.id),['asset-model:mesh:0','asset-model:mesh:1']);
    assert.match(choices[4].path,/Car\.glb \/ Wheel \/ Primitive 1/);
});

test('multi-primitive rigid GLB retains both primitives as separate editable child Actants',async t=>{
    const {call,document}=await setup(t),source=structuredClone(baseGLB);
    source.meshes[0].primitives.push({attributes:{},material:0});
    const imported=await call('assetImport',{name:'Multiple.glb',base64:glb(source).toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:imported.id});
    const root=insertGLBHierarchy(document,hierarchy,document.root,'Multiple.glb',[0,0,0]);
    const wheel=Object.values(document.entities).find(node=>node.name==='Wheel'&&node.parent!==document.root);
    assert.ok(wheel);assert.equal(wheel.components.render,undefined);
    assert.equal(wheel.children.length,2);
    assert.deepEqual(wheel.children.map(id=>document.entities[id].components.render.mesh),[
        `${imported.id}:mesh:0`,`${imported.id}:mesh:1`]);
    assert.ok(document.entities[root].children.length===2);
    assert.equal(Object.values(document.entities).filter(node=>Object.hasOwn(node, 'model')).length,0);
});

test('native capsule is a real built-in render mesh, not an unresolved inspector option',async()=>{
    const {createBuiltinAssets}=await import('../src/assets/project-resources.js');
    const assets=createBuiltinAssets({createMesh:geometry=>geometry,createMaterial:options=>options});
    assert.ok(assets.get('capsule').vertices.length>0);
    assert.ok(assets.get('capsule').indices.length>0);
});

test('single rigid primitive creates exactly one render Actant with insertion transform',async t=>{
    const {call,document}=await setup(t);
    const source={asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,
        nodes:[{name:'Only',mesh:0,translation:[2,1,0]}],meshes:[{primitives:[{attributes:{},material:0}]}],materials:[{name:'Single'}]};
    const imported=await call('assetImport',{name:'Single.glb',base64:glb(source).toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:imported.id});
    const before=Object.keys(document.entities).length;
    const id=insertGLBHierarchy(document,hierarchy,document.root,'Single.glb',[4,0,0]);
    assert.equal(Object.keys(document.entities).length,before+1);
    assert.equal(document.entities[id].name,'Single.glb');
    assert.equal(document.entities[id].children.length,0);
    assert.equal(document.entities[id].components.render.mesh,`${imported.id}:mesh:0`);
    assert.deepEqual(document.entities[id].position,[2,1,0]);
});

test('multi-piece group has editable TRS and its children retain local transforms',async t=>{
    const {call,document}=await setup(t);
    const imported=await call('assetImport',{name:'Group.glb',base64:glb(baseGLB).toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:imported.id});
    const id=insertGLBHierarchy(document,hierarchy,document.root,'Group.glb',[4,0,0]);
    const group=document.entities[id],children=group.children.map(child=>structuredClone(document.entities[child]));
    assert.equal(group.components.render,undefined);
    group.position=[5,1,0];group.rotation=[0,.4,0];group.scale=[2,2,2];
    assert.deepEqual(group.position,[5,1,0]);
    assert.deepEqual(group.rotation,[0,.4,0]);
    assert.deepEqual(group.scale,[2,2,2]);
    assert.deepEqual(group.children.map(child=>document.entities[child]),children);
});

test('animator alone keeps its GLB in the Play session and the exported game',async t=>{
    const {call,document,service}=await setup(t);
    const bytes=await readFile(new URL('../editor/public/audits/assets/morph-robot.glb',import.meta.url));
    const asset=await call('assetImport',{name:'Robot.glb',base64:bytes.toString('base64')});
    const hierarchy=await call('modelHierarchy',{id:asset.id});
    assert.deepEqual(hierarchy.animations,[
        {index:0,name:'Idle',duration:2},
        {index:1,name:'Walk',duration:1},
        {index:2,name:'Facial',duration:1}
    ]);
    assert.ok(hierarchy.nodes.some(node=>node.hasMorphs&&node.skin===0));
    assert.ok(hierarchy.primitives.some(p=>p.skinned&&p.handle===asset.id+':mesh:0'));
    const root=insertGLBHierarchy(document,hierarchy,document.root,'Robot',[0,0,0]);
    document.entities[root].components.animator.clip=1;
    for(const node of Object.values(document.entities))delete node.components.render;
    await call('sceneSave',{name:'Main.json',document});
    const {id}=await call('playSession',{scene:'Main.json'});
    const session=service.playSessions.get(id);
    assert.equal(session.manifest.assets[asset.id],'Robot/Robot.glb');
    assert.equal(session.document.entities[root].components.animator.clip,1);
    await call('playSessionClose',{id});
    const result=await call('projectBuild',{trustedScripts:true});
    assert.deepEqual(await readFile(join(result.path,'assets','Robot','Robot.glb')),bytes);
    const exported=JSON.parse(await readFile(join(result.path,'assets','scenes','Main.json'),'utf8'));
    assert.deepEqual(exported.entities[root].components.animator,document.entities[root].components.animator);
});

test('mesh picker offers skinned and morph primitives and assigns a compatible animator atomically', () => {
    const asset = 'asset-00000000-0000-4000-8000-000000000001';
    const hierarchy = {
        source: asset,
        nodes: [{index: 7, mesh: 0, name: 'Face'}],
        primitives: [
            {handle: `${asset}:mesh:0`, mesh: 0, primitive: 0, node: 7, skinned: true, hasMorphs: true},
            {handle: `${asset}:mesh:1`, mesh: 0, primitive: 1, node: 7, skinned: false, hasMorphs: false}
        ]
    };
    const scene = {
        entities: {
            root: {parent: null, components: {}},
            face: {parent: 'root', components: {render: {mesh: 'box', material: 'matte'}}},
            other: {parent: 'root', components: {render: {mesh: 'box', material: 'matte'}}}
        }
    };
    const choices = meshReferenceChoices([{path: 'Face.glb', hierarchy}], scene, new Set());
    assert.equal(choices.length, 5);
    assert.equal(choices[3].skinned, true);
    assert.equal(choices[3].hasMorphs, true);
    assert.equal(choices[3].nodeIndex, 7);
    assignMeshReference(scene, ['face'], choices[3]);
    assert.equal(scene.entities.face.components.render.mesh, `${asset}:mesh:0`);
    assert.equal(scene.entities.face.components.render.mobility, 'dynamic');
    assert.equal(scene.entities.face.components.animator.asset, asset);
    assert.equal(scene.entities.face.components.animator.clip, 0);
    assert.equal(scene.entities.face.glbNode, 7);
    assignMeshReference(scene, ['other'], choices[4]);
    assert.equal(scene.entities.other.components.animator, undefined);
    assert.equal(scene.entities.other.components.render.mesh, `${asset}:mesh:1`);
    const previous = scene.entities.face.components.animator;
    assignMeshReference(scene, ['face'], choices[3]);
    assert.equal(scene.entities.face.components.animator, previous);
});

test('mesh picker respects a matching animator on an ancestor', () => {
    const asset = 'asset-00000000-0000-4000-8000-000000000001';
    const scene = {
        entities: {
            root: {parent: null, components: {animator: {asset}}},
            child: {parent: 'root', components: {render: {mesh: 'box', material: 'matte'}}}
        }
    };
    assignMeshReference(scene, ['child'], {id: `${asset}:mesh:0`, assetId: asset, skinned: true, nodeIndex: 2});
    assert.equal(scene.entities.child.components.animator, undefined);
    assert.equal(scene.entities.child.glbNode, 2);
});
