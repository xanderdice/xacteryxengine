import {registerGLBSourceActant} from './glb-identity.js';
import {createAnimationRig, getAnimationRigDefinition} from '../animation/pose.js';
import {createMorphTrack, morphWeights} from '../animation/morph.js';

// GPU assets and CPU-only animation data share the same scene binding contract.
const sceneMorphs = new WeakMap();
export function getSceneMorphs(root) {
    return sceneMorphs.get(root);
}
const sceneAssets=new WeakMap();
export function registerSceneGLB(model, data){sceneAssets.set(model,data);}
export function sceneGLB(model){return sceneAssets.get(model);}
export function registerSceneMorphs(root, entries){sceneMorphs.set(root,entries);}
export function instantiateGLBNodes(engine,nodes,{name,identity=null,needed=null}={}){
    const entities=[];
    try{
        for(const [i,d] of nodes.entries()){
            if(needed&&!needed.has(i))continue;
            const e=!i&&identity?engine.world.createActant(name,true,identity):engine.createActant(i?d.name:name);
            entities[i]=e;
            if(i)entities[d.parent].addChild(e);else e.setEnabled(false);
            if(d.sourceKey)registerGLBSourceActant(entities[0],e,d.sourceKey);
            if(d.matrix)e.transform.setLocalMatrix(d.matrix);
            else e.transform.setPosition(...d.position).setRotation(...d.rotation).setScale(...d.scale);
            if(d.animator)e.addComponent('animator',d.animator);
        }
        return entities;
    }catch(error){for(const e of entities.reverse())e?.destroy();throw error;}
}
export function applyGLBClip(actor,clip,{loop=true,speed=1,playing=true,seek=0,fade=0}={}){
    actor.updateComponent('animator',{clip,loop,speed,playing,seek,fadeDuration:fade,playRevision:(actor.getComponent('animator').playRevision??0)+1});
}

// The scene already owns all Actants. Transfer only the data needed for
// animation, never an import hierarchy, geometry or WebGPU resource.
export function describeSceneAnimation(asset) {
    const source = sceneGLB(asset);
    if (!source || asset.root.destroyed) throw Error('Invalid scene animation asset');
    const rigs = [];
    for (const [key, rig] of source.rigs) {
        const definition = getAnimationRigDefinition(rig.skeleton, rig.clips);
        if (rig.map) definition.sourceNodes = Array.from(rig.map.keys());
        rigs.push({key, ...definition});
    }
    const morphs = [];
    for (const [node, m] of source.morphs) {
        const {clips} = source.rigs.get(m.rig);
        const tracks = [];
        for (const [clip, track] of m.tracks) {
            tracks.push({
                index: clips.indexOf(clip),
                interpolation: track.interpolation,
                times: track.times.slice(),
                values: track.values.slice()
            });
        }
        morphs.push({node, rig: m.rig, defaults: m.defaults.slice(), names: [...m.names], tracks});
    }
    const meshes = [];
    for (const {index, node, rig, hasMorphs} of source.meshes.values()) {
        meshes.push({index, node, rig, hasMorphs});
    }
    const animations = asset.animations.map(({sourceIndex}) => sourceIndex);
    if (animations.some(index => !Number.isSafeInteger(index) || index < 0)) {
        throw Error('Scene animation requires imported clips');
    }
    return {animations, rigs, meshes, morphs};
}

const validIndex = index => Number.isSafeInteger(index) && index >= 0;

export function readSceneAnimation(definition) {
    const {animations, rigs, morphs, meshes} = definition ?? {};
    for (const list of [animations, rigs, morphs, meshes]) {
        if (!Array.isArray(list) || list.length > 10000) throw Error('Invalid scene animation data');
    }
    if (!animations.every(validIndex) || new Set(animations).size !== animations.length) {
        throw Error('Invalid scene animation clips');
    }
    const source = {rigs: new Map(), meshes: new Map(), morphs: new Map()};
    let totalJoints = 0;
    for (const entry of rigs) {
        const {key, sourceNodes, joints} = entry;
        if (!Array.isArray(joints) || joints.length > 10000 - totalJoints) {
            throw Error('Invalid scene animation joint count');
        }
        totalJoints += joints.length;
        if (typeof key !== 'string' || !/^(?:motion|(?:skin|morph):\d+)$/.test(key) ||
            source.rigs.has(key) || entry.clips?.length !== animations.length) {
            throw Error('Invalid scene animation rig');
        }
        const rig = createAnimationRig(entry);
        if (sourceNodes !== undefined) {
            if (!Array.isArray(sourceNodes) || sourceNodes.length !== rig.skeleton.jointCount ||
                !sourceNodes.every(validIndex) || new Set(sourceNodes).size !== sourceNodes.length) {
                throw Error('Invalid GLB rig source nodes');
            }
            rig.map = new Map(sourceNodes.map((id, joint) => [id, joint]));
        }
        source.rigs.set(key, rig);
    }
    let totalWeights = 0;
    for (const m of morphs) {
        const rig = source.rigs.get(m.rig);
        const count = m.defaults?.length;
        if (!rig || !validIndex(m.node) || source.morphs.has(m.node) ||
            m.rig.startsWith('morph:') && m.rig !== 'morph:' + m.node ||
            !Number.isInteger(count) || count < 1 || count > 1024 || (totalWeights += count) > 10000 ||
            !Array.isArray(m.names) || m.names.length !== count || m.names.some(n => typeof n !== 'string') ||
            !Array.isArray(m.tracks) || m.tracks.length > rig.clips.length) {
            throw Error('Invalid scene morph definition');
        }
        const tracks = new Map();
        for (const {index, times, values, interpolation} of m.tracks) {
            const clip = rig.clips[index];
            if (!validIndex(index) || !clip || tracks.has(clip) || !(times instanceof Float32Array) ||
                !(values instanceof Float32Array) || times.some(t => t > Math.fround(clip.duration))) {
                throw Error('Invalid scene morph track');
            }
            tracks.set(clip, createMorphTrack(times, values, count, interpolation));
        }
        source.morphs.set(m.node, {defaults: morphWeights(m.defaults, count), names: m.names, tracks});
    }
    for (const entry of meshes) {
        if (!validIndex(entry.index) || !validIndex(entry.node) || source.meshes.has(entry.index) ||
            !source.rigs.has(entry.rig) || typeof entry.hasMorphs !== 'boolean' ||
            entry.hasMorphs && source.morphs.get(entry.node) === undefined) {
            throw Error('Invalid GLB deformation handle');
        }
        source.meshes.set(entry.index, entry);
    }
    const asset = {animations: animations.map(sourceIndex => ({sourceIndex}))};
    registerSceneGLB(asset, source);
    return asset;
}
