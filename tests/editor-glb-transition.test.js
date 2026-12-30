import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {World} from '../src/core/world.js';
import {loadGLB} from '../src/assets/glb.js';
import {ProjectResources} from '../src/assets/project-resources.js';
import {instantiateScene,serializeScene,createSceneComponent,validateSceneComponent} from '../src/core/scene.js';
import {referencedAssets} from '../src/core/scene-references.js';
import {nodeDocument,insertNode} from '../editor/public/authoring.js';

const id='asset-00000000-0000-4000-8000-000000000001';
const mesh=id+':mesh:0',material=id+':material:0';
const animator={...createSceneComponent('animator'),asset:id,clip:1};

function document(){
    const root=nodeDocument('Root',null);
    return {version:2,coordinates:'LH-Y-up-Z-forward',origin:[0,0,0],root:root.resource_id,entities:{[root.resource_id]:root}};
}
function addRig(scene){
    const actor=insertNode(scene,nodeDocument('Robot',scene.root,{animator:{...animator}}));
    const child=insertNode(scene,nodeDocument('Skin',actor,{render:{enabled:true,mesh,material}}));
    return {actor,child};
}

test('one resident GLB supplies two independent Actant hierarchies in either clip order',async()=>{
    const bytes=await readFile(new URL('./fixtures/animated-robot.glb',import.meta.url));
    const world=new World(),meshes=new Set(),materials=new Set(),assets=new Set();
    const renderer={world,meshes,materials,createMaterial(data){materials.add(data);return data;},
        skinning:{assets,
            createAsset(g,j,w,skeleton){const asset={skeleton};assets.add(asset);return asset;},
            createMesh(skinAsset,skinActor){const mesh={skinAsset,skinActor};meshes.add(mesh);return mesh;},
            releaseMesh(mesh){assert.ok(meshes.delete(mesh));},
            releaseAsset(asset){assert.ok(assets.delete(asset));}
        }};
    const engine={world,root:world.root,renderer,createActant:name=>world.createActant(name),
        loadGLB:(input,options)=>loadGLB(engine,input,options)};
    for (const firstClip of [0, 1]){
        let reads=0;
        const resources=new ProjectResources(engine,[],async()=>{reads++;return {bytes,path:'Animated.glb'};});
        const scene=document();
        const firstActor = addRig(scene).actor;
        scene.entities[firstActor].components.animator.clip = firstClip;
        await resources.prepare(scene);
        const first=await resources.load(id);
        assert.equal(resources.assets.get(id),first.model);
        assert.ok(assets.has(resources.assets.get(mesh).skinAsset));
        assert.ok(materials.has(resources.assets.get(material)));
        const secondActor = addRig(scene).actor;
        scene.entities[secondActor].components.animator.clip = 1 - firstClip;
        await resources.prepare(scene);
        assert.equal(reads,1);
        const root=instantiateScene(engine,scene,{assets:resources.assets});
        const renders=[...world.query('render')];
        assert.equal(renders.length,2);
        assert.notEqual(renders[0].mesh,renders[1].mesh);
        assert.equal(renders[0].mesh.skinAsset,renders[1].mesh.skinAsset);
        const capture=serializeScene(root,{assets:resources.assets,format:'entities'});
        for(const node of Object.values(scene.entities)){
            assert.deepEqual(capture.entities[node.resource_id].components,node.components);
            assert.deepEqual(capture.entities[node.resource_id].children, node.children);
        }
        root.destroy();
        assert.equal(meshes.size,1);
        resources.dispose();
        assert.equal(meshes.size+assets.size+materials.size+resources.assets.size,0);
    }
});

test('animator defaults, validation and dependencies work in both scene formats',()=>{
    const config=createSceneComponent('animator');
    assert.deepEqual(config,{enabled:true,asset:'',graph:'',clip:0,playing:true,loop:true,speed:1,fadeDuration:0});
    assert.deepEqual(validateSceneComponent('animator',{enabled:true,asset:id}),{...config,asset:id});
    for(const invalid of [{clip:1.5},{clip:-1},{fadeDuration:-.01},{speed:Infinity},{asset:{}},{playing:'yes'}])
        assert.throws(()=>validateSceneComponent('animator',{...animator,...invalid}),/animator/);
    const scene=document();
    scene.entities[scene.root].components.animator=animator;
    assert.deepEqual([...referencedAssets(scene)],[id]);
    assert.deepEqual([...referencedAssets({version:1,nodes:[{components:[{type:'animator',data:animator}]}]})],[id]);
});
