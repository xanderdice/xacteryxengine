import {createAnimGraphInstance} from '../animation/anim-graph.js';
import {retargetAnimationClip} from '../animation/retarget.js';
import {sceneGLB,registerSceneMorphs} from '../assets/glb-instance-nodes.js';
import {MorphState} from '../animation/morph.js';

// The authored mesh ID denotes shared geometry. Only the renderer owns the
// per-actor output mesh, and several render components can share that output.
const outputs=new WeakMap();
export function sceneMesh(mesh){return outputs.get(mesh)?.descriptor??mesh;}

const consumers=new WeakMap();
export function releaseSceneMesh(actant) {
    const mesh = consumers.get(actant);
    if (!mesh) return;

    consumers.delete(actant);
    const entry = outputs.get(mesh);
    if (!entry) throw Error('Scene: missing skinned output owner');

    entry.users--;
    if (entry.users === 0) {
        outputs.delete(mesh);
        entry.manager.releaseMesh(mesh);
        entry.source.release();
    }
}

function bindOutput(manager,component,descriptor,actor,state,root,source){
    const mesh=manager.createMesh(descriptor.skinAsset,actor,state,{sharePose:true});
    let entry=outputs.get(mesh);
    if(!entry){
        source.acquire();
        outputs.set(mesh,entry={descriptor,manager,source,users:0});
    }
    entry.users++;
    // glTF skin palettes are in model space. A morph-only primitive, in
    // contrast, still inherits its own node transform.
    if(descriptor.rig.startsWith('skin:'))mesh.skinRoot=root;
    component.mesh=mesh;
    const {actant}=component;
    consumers.set(actant,mesh);
    actant.onDestroy(()=>releaseSceneMesh(actant));
}

function clipIndex(model,index){
    if(!model.animations.length&&index===0)return -1;
    const slot=model.animations.findIndex(a=>a.sourceIndex===index);
    if(slot<0)throw Error('Scene: missing animator clip '+index);
    return slot;
}

function animatorRoot(plan,i,asset){
    for(;i>=0;i=plan[i].parent){
        const group=plan[i].animation;
        if(group&&(!asset||group.data.asset===asset))return group;
    }
}

// Validate all associations before creating Actants or acquiring GPU outputs.
// Source indices survive renamed bones, sibling reordering and prefab copies.
export function planSceneAnimations(plan,assets){
    const groups=[];
    for(const [i,node] of plan.entries()){
        if(node.glbNode!==undefined&&(!Number.isSafeInteger(node.glbNode)||node.glbNode<0))
            throw Error('Scene: invalid GLB node index');
        const data=node.components.find(([type])=>type==='animator')?.[1];
        if(data?.asset){
            const model=assets.get(data.asset),source=sceneGLB(model);
            if(!source||model.root?.destroyed)throw Error('Scene: missing animator asset '+data.asset);
            const slot=clipIndex(model,data.clip??0);
            node.animation={i,data,model,source,slot,nodes:new Map(),parts:new Map()};
            groups.push(node.animation);
        }
        if(node.glbNode!==undefined){
            const group=animatorRoot(plan,i);
            if(group&&!group.nodes.has(node.glbNode))group.nodes.set(node.glbNode,i);
        }
        const render=node.components.find(([type])=>type==='render')?.[1];
        if(!render)continue;
        const match=/^(.+):mesh:(\d+)$/.exec(node.meshId);
        const descriptor=match&&sceneGLB(assets.get(match[1]))?.meshes.get(Number(match[2]));
        if(!descriptor){
            if(render.mesh.skinAsset)throw Error('Scene: unregistered skinned mesh');
            continue;
        }
        if(render.mesh!==descriptor&&render.mesh.id!==node.meshId)throw Error('Scene: mismatched GLB mesh');
        const group=animatorRoot(plan,i,match[1]);
        if(!group)throw Error('Scene: skinned or morph mesh requires a compatible animator');
        let sourceNode=node.glbNode??plan[node.parent]?.glbNode??descriptor.node;
        if(!group.source.morphs.has(sourceNode))sourceNode=descriptor.node;
        const key=descriptor.rig.startsWith('morph:')?'morph:'+sourceNode:descriptor.rig;
        const rig=group.source.rigs.get(key);
        if(!rig||descriptor.skinAsset&&rig.skeleton!==descriptor.skinAsset.skeleton)
            throw Error('Scene: incompatible skin skeleton');
        let part=group.parts.get(key);
        if(!part)group.parts.set(key,part={rig,renders:[]});
        part.renders.push({i,descriptor,sourceNode});
    }
    for(const group of groups){
        for(const [key,rig] of group.source.rigs){
            if(!group.parts.has(key)&&!key.startsWith('morph:'))group.parts.set(key,{rig,renders:[]});
        }
        const used=new Set();
        for(const part of group.parts.values()){
            const joints=[];
            for(const [source,joint] of part.rig.map??[]){
                const target=group.nodes.get(source);
                if(target!=null&&!used.has(target)){
                    joints.push({joint,target});
                    used.add(target);
                }
            }
            part.joints=joints;
            part.owner=group.i;
            if(group.primary){
                part.owner=part.renders[0]?.i??joints[0]?.target;
                if(part.owner===undefined)continue;
                if(part.owner===group.i||plan[part.owner].animation)throw Error('Scene: conflicting animator owners');
            }else group.primary=part;
            if(part.renders.length)plan[part.owner].poseRig=part.rig;
        }
    }
    return groups;
}

function attachAnimator(actor,group,part,primary,assets){
    const {data,model,slot}=group,{skeleton,clips}=part.rig;
    const c=actor.addComponent('animator',{...data,skeleton,clips,clip:clips[slot]??null});
    let current=slot;
    Object.defineProperties(c,{
        _clipSlot:{get(){return current;}},
        clipIndex:{get(){return primary?.clipIndex??model.animations[current]?.sourceIndex??0;}},
        clip:{
            enumerable:true,
            get(){return clips[primary?primary._clipSlot:current]??null;},
            set(value){
                const index=typeof value==='number'?clipIndex(model,value):clips.indexOf(value);
                if(index<0&&value!==null&&value!==0)throw Error('Scene: incompatible animator clip');
                current=index;
            }
        }
    });
    if (data.graph && !primary && assets) {
        const graph = assets.get(data.graph);
        if (!graph?.layers) throw Error('Scene: missing animator graph ' + data.graph);
        const resolved = new Map();
        const resolve = (name, asset, targetRig) => {
            const key = `${asset}:${name}`;
            if (resolved.has(key)) return resolved.get(key);
            let found;
            if (!asset || asset === data.asset) {
                found = clips.find(clip => clip.name === name);
            } else {
                const external = sceneGLB(assets.get(asset));
                if (!external) throw Error('Scene: missing external animation ' + asset);
                for (const sourceRig of external.rigs.values()) {
                    found = sourceRig.clips.find(clip => clip.name === name);
                    if (found) break;
                }
            }
            if (!found) throw Error('Scene: missing graph clip ' + key);
            const clip = found.skeleton === targetRig ? found : retargetAnimationClip(found, targetRig).clip;
            resolved.set(key, clip);
            return clip;
        };
        c._animGraph = createAnimGraphInstance(graph, skeleton, resolve);
        c._animGraphAsset = graph;
    }
    if (primary?._animGraph) c._animGraph = primary._animGraph;
    c._scenePose=part.renders.length>0 || !!c._animGraph;
    if(primary){
        c._scenePrimary=primary;
        for(const key of ['enabled','playing','loop','speed','fadeDuration','seek','playRevision']){
            Object.defineProperty(c,key,{get(){return primary[key];}});
        }
    }
    return c;
}

// Shared by direct scene instantiation, the authoritative Worker and the
// graphics projection. The projection keeps no ticking Animator.
export function bindSceneAnimations(groups,entities,renderer,external=null,driveNodes=true,assets=null){
    for(const group of groups){
        const root=entities[group.i],morphs=[];
        if(!group.primary){
            if(!external)root.addComponent('animator',{...group.data,_scenePose:false});
            continue;
        }
        let primary;
        for(const part of group.parts.values()){
            if(part.owner===undefined||external&&!part.renders.length)continue;
            const actor=entities[part.owner];
            const c=attachAnimator(actor,group,part,primary,assets);
            primary??=c;
            if(!external&&driveNodes&&part.joints.length){
                c._sceneJoints=part.joints.map(({joint,target})=>{
                    const actant=entities[target];
                    actant._sceneJoint=true;
                    return {offset:joint*10,actant};
                });
            }
            const states=new Map();
            if(!renderer)c._sceneRenders=[];
            for(const {i,descriptor,sourceNode} of part.renders){
                let record;
                const render=entities[i].getComponent('render');
                // Keep only identities in the topology tables. A removed mesh
                // must not retain its Actant or GPU buffers through the rig.
                const consumer=renderer?render.actant.guid:{guid:render.actant.guid,mesh:render.mesh};
                if(!renderer)c._sceneRenders.push(consumer);
                if(descriptor.hasMorphs){
                    record=states.get(sourceNode);
                    if(!record){
                        const m=group.source.morphs.get(sourceNode);
                        const state=new MorphState(m.defaults,m.names,m.tracks);
                        const key='node:'+sourceNode;
                        record={actor,key,state,renders:[]};
                        states.set(sourceNode,record);
                        if(external){
                            state.bindExternal();
                            external.morph(root,record);
                        }else morphs.push(record);
                    }
                    record.renders.push(consumer);
                }
                if(renderer)bindOutput(renderer.skinning,render,descriptor,actor,record?.state??null,root,group.source);
            }
            if(external){
                external.rigs?.set(actor,c.skeleton);
                actor.removeComponent('animator');
            }
        }
        if(morphs.length)registerSceneMorphs(root,morphs);
    }
}
