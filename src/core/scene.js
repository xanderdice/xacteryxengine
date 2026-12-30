import {bindSceneAnimations,planSceneAnimations,sceneMesh,releaseSceneMesh} from './scene-animation.js';
import {fixedProcessField} from '../gpu/resource-policy.js';
import {impliesMotion} from '../renderer/mobility.js';
import {sceneSettings} from './scene-settings.js';
import {describeSceneAnimation, sceneGLB} from '../assets/glb-instance-nodes.js';
import {animationGraphDocument} from '../assets/project-resources.js';
import {scriptBindings,validateScriptBindings} from './scripts.js';
import { assetIdValid, decodeExactBase64 } from '../assets/asset-input.js';
import { validGuid, validateTags, workerIdentityLimit, lightTypes } from './world.js';
import {PhysicsPresentation} from './physics-presentation.js';
import { SimulationInput } from './input.js';
import { validFollowOffset, cameraModes, cameraControllerDefaults, defaultFollowOffset } from './camera.js';
import { physicsComponentError } from '../physics/physics.js';
import { characterConfig } from '../physics/character.js';
import { audioBuses } from '../audio/audio.js';
import {gaussianSplatSettings,gaussianSplatPresets,splatSourceAxes,defaultSplatAxes} from '../renderer/gaussian-splat-settings.js';
import {volumeEffectSettings,volumePresetNames,volumeProcessPresets,volumeDefaultPreset} from '../renderer/volume-settings.js';
import {vfxSettings,vfxPresetNames,vfxDefaultPreset} from '../renderer/particle-settings.js';
import {validLocalPose,interpolatePosePalette} from '../animation/pose.js';
// Authored subtree interchange, not a snapshot of live systems or GPU resources.
const VERSION = 1;
const COORDINATES = 'LH-Y-up-Z-forward';
export const sceneLimits = Object.freeze({maxDepth:64,maxActants:10000});
const {maxDepth:MAX_DEPTH,maxActants:MAX_ACTANTS}=sceneLimits;
const schemas = {
    npc: {},
    camera: { followPlayer: 'boolean', followOffset: 3, target: 3, near: 'number', far: 'number', fov: 'number' },
    cameraController: { mode:'string',target:'actant',speed:'number',sensitivity:'number',distance:'number',height:'number',lookHeight:'number',collision:'boolean',collisionRadius:'number' },
    light: { type: 'string', color: 3, direction: 3, intensity: 'number', range: 'number',
        innerAngle: 'number', outerAngle: 'number', bakeMode: 'string', mobility: 'string', castShadows: 'boolean',
        shadowCascades: 'number', shadowDistance: 'number', shadowCasterDistance: 'number',
        shadowSplitLambda: 'number', shadowBias: 'number', shadowNormalBias: 'number',
        shadowSoftness: 'number', shadowStrength: 'number', shadowNear: 'number',
        volumetric:'boolean', volumetricIntensity:'number', shadowFilter: 'string', shadowAngularRadius: 'number', shadowMaxPenumbra: 'number' },
    lightProbe: {mode:'string',mobility:'string',bakeMode:'string',halfExtent:3,blendDistance:'number',resolution:'number',captureSky:'boolean',reflectionAsset:'string',bakeData:'string'},
    animator: {asset:'asset',graph:'asset',clip:'number',playing:'boolean',loop:'boolean',speed:'number',fadeDuration:'number'},
    render: { mesh: 'asset', material: 'asset', color: 4, castShadows: 'boolean',
        receiveShadows: 'boolean', lod: 'boolean', impostor: 'boolean', occluder: 'boolean', occlusionCull: 'boolean', mobility: 'string' },
    gaussianSplat: {asset:'string',sourceAxes:'string',processPreset:'string',lod:'boolean',relighting:'boolean',castShadows:'boolean',receiveShadows:'boolean',windResponse:'number'},
    volumeEffect: {effectPreset:'string',size:3,color:4,density:'number',speed:'number',seed:'number',processPreset:'string'},
    particleSystem: {effectPreset:'string',processPreset:'string',count:'number',lifetime:'number',size:'number',seed:'number',velocity:3,spread:3,acceleration:3,windResponse:'number',color:4},
    collider: { type: 'string', radius: 'number', halfExtents: 3, trigger: 'boolean', layer: 'number', mask: 'number' },
    rigidbody: { type: 'string', mass: 'number', gravityScale: 'number', restitution: 'number', friction: 'number', allowSleep: 'boolean', angular: 'boolean', angularDamping: 'number' },
    character: {
        playerInput: 'boolean',
        cameraRelative: 'boolean',
        radius: 'number',
        height: 'number',
        skin: 'number',
        stepHeight: 'number',
        slopeLimit: 'number',
        groundSnap: 'number',
        gravityScale: 'number',
        speed: 'number',
        jumpSpeed: 'number',
        layer: 'number',
        mask: 'number'
    },
    script: { asset: 'string', bindings: 'scriptBindings' },
    audioListener: { target: 3 },
    audioSource: { clip: 'string', bus: 'string', volume: 'number', loop: 'boolean', spatial: 'boolean', refDistance: 'number', maxDistance: 'number', rolloff: 'number' }
};
for(const schema of Object.values(schemas))Object.freeze(schema);
export const sceneComponentSchemas=Object.freeze(schemas);
const enums={
    cameraController:{mode:cameraModes},
    lightProbe:{mode:['diffuse','reflection','both'],mobility:['static','dynamic'],bakeMode:['auto','manual'],resolution:[32,64]},
    light:{type:lightTypes,bakeMode:['auto','static','mixed','dynamic'],mobility:['static','dynamic'],shadowFilter:['pcf','pcss']},
    particleSystem:{effectPreset:vfxPresetNames,processPreset:fixedProcessField.options},
    gaussianSplat:{sourceAxes:splatSourceAxes,processPreset:gaussianSplatPresets},
    volumeEffect:{effectPreset:volumePresetNames,processPreset:volumeProcessPresets},
    animator:{},
    render:{mobility:['static','dynamic']},
    collider:{type:['box','sphere','obb']},
    rigidbody:{type:['static','dynamic']},
    audioSource:{bus:audioBuses}
};
for(const values of Object.values(enums)){for(const list of Object.values(values))Object.freeze(list);Object.freeze(values);}
export const sceneComponentOptions=Object.freeze(enums);
// Values written when a component is created. Omit overrides whose absence
// lets the pose, shadow settings or an effect preset decide.
const componentDefaults = {
    npc: {},
    camera: {followPlayer:false, followOffset:defaultFollowOffset, near:.1, far:1000, fov:60},
    cameraController: cameraControllerDefaults,
    light: {
        type:'point', color:[1,1,1], intensity:1, range:10, innerAngle:20, outerAngle:35,
        bakeMode:'auto', mobility:'static', castShadows:false, shadowCascades:1, shadowSplitLambda:.75,
        volumetric:false, volumetricIntensity:1, shadowAngularRadius:.27, shadowMaxPenumbra:12
    },
    lightProbe:{mode:'both',mobility:'static',bakeMode:'auto',halfExtent:[4,3,4],blendDistance:1,resolution:32,captureSky:true,reflectionAsset:'',bakeData:''},
    animator:{asset:'',graph:'',clip:0,playing:true,loop:true,speed:1,fadeDuration:0},
    render: {
        mesh:'box', material:'matte', color:[1,1,1,1], castShadows:true, receiveShadows:true,
        lod:true, impostor:true, occlusionCull:true, mobility:'static'
    },
    gaussianSplat: gaussianSplatSettings({sourceAxes:defaultSplatAxes}),
    volumeEffect: {effectPreset:volumeDefaultPreset,processPreset:fixedProcessField.value},
    particleSystem: {effectPreset:vfxDefaultPreset,processPreset:fixedProcessField.value},
    collider: {type:'box', radius:.5, halfExtents:[.5,.5,.5], trigger:false, layer:1, mask:0xffffffff},
    rigidbody: {type:'dynamic', mass:1, gravityScale:1, restitution:0, friction:.5, allowSleep:false, angular:false, angularDamping:.05},
    character: {
        playerInput:false, cameraRelative:false, radius:.35, height:1.8, skin:.02, stepHeight:.28,
        slopeLimit:45, groundSnap:.12, gravityScale:1, speed:4, jumpSpeed:5, layer:1, mask:0xffffffff
    },
    script: {bindings:[]},
    audioListener: {},
    audioSource: {clip:'', bus:'master', volume:1, loop:false, spatial:true, refDistance:1, maxDistance:100, rolloff:1}
};

// A suggestion must not pin a preset override or change the basis of a legacy splat.
export function sceneComponentDefaultValue(type, key, component = {}) {
    if (!Object.hasOwn(schemas, type)) throw Error('Unknown scene component');
    if (key === 'enabled') return true;
    if (!Object.hasOwn(schemas[type], key)) return undefined;
    if (type === 'particleSystem') return vfxSettings({effectPreset:component.effectPreset})[key];
    if (type === 'volumeEffect') return volumeEffectSettings({effectPreset:component.effectPreset})[key];
    if (type === 'gaussianSplat' && key === 'sourceAxes') return gaussianSplatSettings().sourceAxes;
    if (type === 'script' && key === 'asset') return '';
    const value = componentDefaults[type][key];
    return Array.isArray(value) ? value.slice() : value;
}

export function createSceneComponent(type) {
    if (!Object.hasOwn(schemas, type)) throw Error('Unknown scene component');
    return {enabled:true, ...structuredClone(componentDefaults[type])};
}

function inheritsMotion(node, entities) {
    for (let depth = 0; node; depth++) {
        if (depth >= MAX_DEPTH) fail('hierarchy limit');
        if (!plain(node.components)) fail('invalid components');
        const {rigidbody, script, character, render} = node.components;
        if (impliesMotion(rigidbody, script, character, render)) return true;
        if (!node.parent || !Object.hasOwn(entities, node.parent)) break;
        node = entities[node.parent];
    }
    return false;
}

// Older v2 renders omitted their static defaults. Never turn an inferred
// dynamic render into an explicit LOD/impostor opt-in during a save.
const renderDefaults = ['color', 'castShadows', 'receiveShadows', 'occlusionCull'];
const staticRenderDefaults = [...renderDefaults, 'lod', 'impostor'];
export function normalizeSceneComponentDefaults(document) {
    if (document?.version !== 2 || !document.entities) return document;
    let entities;
    for (const id in document.entities) {
        if (!Object.hasOwn(document.entities, id)) continue;
        const node = document.entities[id];
        const render = node?.components?.render;
        if (!render) continue;
        const missingLOD = render.lod === undefined || render.impostor === undefined;
        const useStaticDefaults = missingLOD && (render.mobility === 'static' || !inheritsMotion(node, document.entities));
        let updated;
        for (const key of useStaticDefaults ? staticRenderDefaults : renderDefaults) {
            if (render[key] !== undefined) continue;
            updated ??= {...render};
            updated[key] = sceneComponentDefaultValue('render', key);
        }
        if (!updated) continue;
        entities ??= {...document.entities};
        entities[id] = {...node, components:{...node.components, render:updated}};
    }
    return entities ? {...document, entities} : document;
}
// Only known solver-written state may be omitted when capturing a live component.
// Documents remain strict: runtime fields in input are rejected.
const transient={
    cameraController:new Set(['viewDelta','controlState']),
    rigidbody:new Set(['velocity','angularVelocity','sleeping','sleepTime','sleepPosition']),
    character:new Set(['moveInput','jumpRequested','verticalVelocity','grounded','groundNormal','collisionFlags','velocity'])
};
export function sceneActantCount(root, exclude = null) {
    const queue = [root];
    let first = 0;
    let depth = 0;
    while (first < queue.length) {
        if (depth >= MAX_DEPTH) fail('hierarchy limit');
        const end = queue.length;
        for (; first < end; first++) {
            for (const child of queue[first].children) {
                if (child === exclude) continue;
                if (queue.length >= MAX_ACTANTS) fail('hierarchy limit');
                queue.push(child);
            }
        }
        depth++;
    }
    return queue.length;
}

const fail = message => { throw Error('Scene: ' + message); };
const plain = v => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
function fields(value, allowed) {
    if (!plain(value) || Object.keys(value).some(k => !allowed.includes(k))) fail('invalid or unsupported fields');
}
const nodeFields = ['parent', 'name', 'enabled', 'transform', 'components', 'tags', 'glbNode'];
const entityFields = [
    'resource_id', 'name', 'enabled', 'parent', 'children', 'position', 'rotation', 'scale',
    'matrix', 'components', 'tags', 'glbNode'
];

export function validateSceneNodeFields(node, version) {
    fields(node, version === 2 ? entityFields : nodeFields);
}

function vector(value, length) {
    if (!(Array.isArray(value) || ArrayBuffer.isView(value)) || value.length !== length) fail('invalid vector');
    const out = Array.from(value);
    if (!out.every(v => typeof v === 'number' && Number.isFinite(Math.fround(v)))) fail('invalid vector values');
    return out;
}
// Opaque application metadata is never interpreted by the runtime.
function validateDocumentMetadata(scene) {
    if (scene.metadata !== undefined && !plain(scene.metadata)) fail('invalid scene metadata');
    if (Object.hasOwn(scene, 'settings')) sceneSettings(scene.settings);
}
// Component-specific validation remains in the scene document authority.
const componentValidators = {
    lightProbe(out) {
        const probe = {...componentDefaults.lightProbe, ...out};
        if (!enums.lightProbe.mode.includes(probe.mode) || !enums.lightProbe.mobility.includes(probe.mobility) ||
            !enums.lightProbe.bakeMode.includes(probe.bakeMode) || !enums.lightProbe.resolution.includes(probe.resolution) ||
            !probe.halfExtent.every(value => value > 0) || probe.blendDistance <= 0 ||
            probe.blendDistance > Math.min(...probe.halfExtent)) fail('invalid lightProbe volume');
        if (probe.reflectionAsset !== '' && !assetIdValid(probe.reflectionAsset)) fail('invalid lightProbe reflectionAsset');
        if (probe.bakeData) {
            if (probe.bakeData.length >= 256 * 1024) fail('lightProbe bakeData too large');
            let baked;
            try { baked = JSON.parse(probe.bakeData); } catch { fail('invalid lightProbe bakeData JSON'); }
            if (!plain(baked) || Object.keys(baked).some(key => !['sh', 'reflection'].includes(key)) ||
                !baked.sh && !baked.reflection) fail('invalid lightProbe bakeData');
            if (baked.sh && (!Array.isArray(baked.sh) || baked.sh.length !== 36 ||
                !baked.sh.every(Number.isFinite))) fail('invalid lightProbe SH');
            if (baked.reflection) {
                const cube = baked.reflection;
                if (!plain(cube) || cube.size !== 32 || !Array.isArray(cube.levels) ||
                    cube.levels.length !== 6) fail('invalid lightProbe reflection');
                for (let mip = 0; mip < 6; mip++) {
                    const size = 32 >> mip;
                    const level = cube.levels[mip];
                    if (!Array.isArray(level) || level.length !== 6) fail('invalid lightProbe reflection faces');
                    for (const face of level) {
                        try {
                            decodeExactBase64(face, size * size * 8, 'lightProbe reflection base64');
                        } catch (error) {
                            fail(error.message);
                        }
                    }
                }
            }
        }
    },
    animator(out) {
        if (!Number.isSafeInteger(out.clip ?? 0) || (out.clip ?? 0) < 0 ||
            (out.fadeDuration ?? 0) < 0) fail('invalid animator configuration');
    },
    rigidbody(out) {
        if (!enums.rigidbody.type.includes(out.type) || (out.mass ?? 1) < .0001 ||
            (out.restitution ?? 0) < 0 || (out.restitution ?? 0) > 1 ||
            (out.friction ?? .5) < 0 || (out.friction ?? .5) > 1 ||
            (out.angularDamping ?? .05) < 0) fail('invalid rigidbody configuration');
    },
    character(out) {
        try { characterConfig(out); } catch (error) { fail(error.message); }
        if ((out.speed ?? 4) < 0 || (out.jumpSpeed ?? 5) < 0) fail('invalid character speed');
        for (const key of ['layer', 'mask']) {
            if (out[key] !== undefined && (!Number.isInteger(out[key]) || out[key] < 0 ||
                out[key] > 0xffffffff)) fail('invalid character collision filter');
        }
    },
    script(out) {
        if (out.bindings !== undefined) {
            if (out.asset) fail('script bindings cannot coexist with legacy asset');
            delete out.asset;
        }
        if (out.asset !== undefined && out.asset !== '' && !assetIdValid(out.asset)) {
            fail('invalid script asset reference');
        }
    },
    audioSource(out) {
        if (out.clip && (!out.clip.startsWith('asset-') || !validGuid(out.clip))) fail('invalid audio clip reference');
        if (!audioBuses.includes(out.bus ?? 'master') || (out.volume ?? 1) < 0 ||
            (out.volume ?? 1) > 1) fail('invalid audio bus or volume');
        if ((out.refDistance ?? 1) <= 0 || (out.maxDistance ?? 100) < (out.refDistance ?? 1) ||
            (out.rolloff ?? 1) < 0) fail('invalid audio spatial distances');
    },
    gaussianSplat(out) {
        try { gaussianSplatSettings(out); } catch (error) { fail(error.message); }
    },
    volumeEffect(out) {
        try { volumeEffectSettings(out); } catch (error) { fail(error.message); }
    },
    particleSystem(out) {
        try { vfxSettings(out); } catch (error) { fail(error.message); }
    },
    render(out) {
        if (!out.mesh || !out.material) fail('render requires mesh and material');
        if (out.mobility !== undefined && !enums.render.mobility.includes(out.mobility)) {
            fail('invalid render mobility');
        }
    },
    light(out) {
        if (!enums.light.type.includes(out.type)) fail('unsupported light type');
        if (out.bakeMode !== undefined && !enums.light.bakeMode.includes(out.bakeMode)) fail('invalid bake mode');
        if (out.mobility !== undefined && !enums.light.mobility.includes(out.mobility)) fail('invalid light mobility');
    },
    collider(out) {
        if (!enums.collider.type.includes(out.type ?? 'box')) fail('unsupported collider type');
        if ((out.radius ?? .5) <= 0 || out.halfExtents?.some(value => value <= 0)) {
            fail('invalid collider dimensions');
        }
    },
    cameraController(out) {
        const {mode, speed, sensitivity, distance, collisionRadius} = {...cameraControllerDefaults, ...out};
        if (!cameraModes.includes(mode) || speed < 0 || sensitivity < 0 ||
            distance <= 0 || collisionRadius <= 0) fail('invalid camera controller configuration');
    },
    camera(out) {
        if (out.followOffset !== undefined && !validFollowOffset(out.followOffset)) {
            fail('invalid camera follow offset');
        }
        if (!((out.near ?? .1) > 0 && (out.far ?? 1000) > (out.near ?? .1) &&
            (out.fov ?? 60) > 0 && (out.fov ?? 60) < 180)) fail('invalid camera projection');
    }
};

function componentData(type, data, resolveAsset, capture) {
    if (!Object.hasOwn(schemas, type) || !plain(data)) fail('unsupported component ' + type);
    const schema = schemas[type], out = {};
    if (type === 'script' && !Object.hasOwn(data,'asset') && !Object.hasOwn(data,'bindings')) fail('unsupported component script without authored asset');
    if (typeof data.enabled !== 'boolean') fail('invalid component enabled');
    out.enabled = data.enabled;
    for (const [key, value] of Object.entries(data)) {
        if (key === 'enabled' || capture && (key === 'actant' || transient[type]?.has(key) || type === 'script' && key === 'scripts')) continue;
        if (!Object.hasOwn(schema, key)) fail('unsupported ' + type + '.' + key);
        const kind = schema[key];
        if(kind==='scriptBindings')out[key]=validateScriptBindings(value);
        else if (type==='animator'&&(key==='asset'||key==='graph')){
            if(typeof value!=='string')fail('invalid animator asset');
            out[key]=value;
        }
        else if (kind === 'asset') out[key] = resolveAsset(value);
        else if(kind==='actant'){if(value!==''&&!validGuid(value)&&!(!capture&&Number.isInteger(value)&&value>=0))fail('invalid actant reference');out[key]=value;}
        else if (typeof kind === 'number') out[key] = vector(value, kind);
        else {
            if (typeof value !== kind || kind === 'number' && !Number.isFinite(Math.fround(value))) fail('invalid ' + type + '.' + key);
            out[key] = value;
        }
    }
    componentValidators[type]?.(out);
    if (type === 'animator') return {...componentDefaults.animator, ...out};
    return out;
}
function assetRegistry(assets) {
    if (!(assets instanceof Map)) fail('assets must be a Map');
    const reverse = new Map();
    for (const [key, asset] of assets) {
        if (typeof key !== 'string' || !key || !asset || typeof asset !== 'object' || reverse.has(asset)) fail('invalid or ambiguous asset registry');
        reverse.set(asset, key);
    }
    return reverse;
}
function bindLightmap(render, asset, node) {
    const receivers = sceneGLB(asset)?.charts?.get(render.mesh);
    if (!receivers) return;
    if (node === undefined && receivers.size !== 1) fail('ambiguous lightmap receiver');
    const chart = node === undefined ? receivers.values().next().value : receivers.get(node);
    if (!chart) return;
    render.lightmapChart = {...chart, authoredMaterial: render.material};
    render.material = chart.material;
}

function checkRender(data) {
    if(data.material?.lightmap)fail('baked render requires its original import pipeline');
    if(data.mesh?.skinAsset&&!data.mesh.rig)fail('unregistered skinned render requires its original import pipeline');
}
function ownsMesh(renderer,mesh){
    return renderer.meshes.has(mesh)||!!(mesh?.rig&&mesh.skinAsset&&renderer.skinning?.assets.has(mesh.skinAsset));
}
function captureComponent(type,data,reverse){
    if(type==='render'){
        if (data.lightmapChart?.authoredMaterial) {
            const {lightmapChart, ...authored} = data;
            if (lightmapChart.material !== data.material || lightmapChart.mesh !== data.mesh) {
                fail('stale lightmap receiver');
            }
            data = {...authored, material: lightmapChart.authoredMaterial};
        }
        if(data.mesh?.skinAsset)data={...data,mesh:sceneMesh(data.mesh)};
        checkRender(data);
    }
    if(type==='animator'&&data._scenePose!==undefined){
        const {enabled,asset,graph,playing,loop,speed,fadeDuration}=data;
        data={enabled,asset,graph:graph??'',clip:data.clipIndex??data.clip??0,playing,loop,speed,fadeDuration};
    }
    return componentData(type,data,value=>{
        if(!reverse.has(value))fail('unregistered render asset');
        return reverse.get(value);
    },true);
}
// Capture only authored values and persistent IDs, never live resource owners.
export function captureSceneComponent(type,data,assets){
    return captureComponent(type,data,assetRegistry(assets));
}
function transformData(t) {
    if (t.matrixOverride&&!t.actant?._sceneJoint) return { matrix: vector(t.matrixOverride,16) };
    return { position: vector(t.position,3), rotation: vector(t.rotation,3), scale: vector(t.scale,3) };
}
// Build an authored node document without walking an unrelated scene.
export function sceneNodeDocument(world,nodes){
    return {version:VERSION,coordinates:COORDINATES,origin:vector(world.origin,3),nodes};
}
export function serializeScene(root, { assets = new Map(), format = 'nodes', exclude = null } = {}) {
    if(!['nodes','entities'].includes(format))fail('unknown scene format');
    if (!root || root.destroyed || root === root.world.root || root.world.actants.get(root.id) !== root) fail('requires a live non-World root');
    const flat=format==='entities';
    const reverse=assetRegistry(assets),nodes=flat?null:[],entities=flat?{}:null,queue=[[root,-1,0]],cameraReferences=[];
    for (let i = 0; i < queue.length; i++) {
        const [actant,parent,depth] = queue[i];
        if (i >= MAX_ACTANTS || depth >= MAX_DEPTH) fail('hierarchy limit');
        if(typeof actant.name!=='string'||typeof actant.enabled!=='boolean')fail('invalid actant');
        const components = flat ? {} : [];
        if(actant.components.has('rigidbody')||actant.components.has('character')){
            const error=physicsComponentError(actant.getComponent('rigidbody'),actant.getComponent('character'),actant.getComponent('collider'));if(error)fail(error);
        }
        for (const [type,c] of actant.components) {
            if(type==='animator'&&c._scenePrimary)continue;
            const data=captureComponent(type,c,reverse);
            if(flat)components[type]=data;
            else{
                components.push({type,data});
                if(type==='cameraController'&&data.target)cameraReferences.push(data);
            }
        }
        for (const child of actant.children) if(child!==exclude)queue.push([child,i,depth+1]);
        const source=actant.glbNode===undefined?null:{glbNode:actant.glbNode};
        const transform=transformData(actant.transform),tags=actant._tags?.size?{tags:actant.tags.list()}:null;
        if(flat){
            // Parents precede children in the same breadth-first traversal. Emit
            // the final document directly, without retaining a second node graph.
            const id=actant.guid,parentId=parent<0?null:queue[parent][0].guid;
            if(Object.hasOwn(entities,id))fail('duplicate actant GUID');
            entities[id]={resource_id:id,name:actant.name,enabled:actant.enabled,parent:parentId,children:[],...transform,components,...source,...tags};
            if(parentId!==null)entities[parentId].children.push(id);
        }else nodes.push({parent,name:actant.name,enabled:actant.enabled,transform,components,...source,...tags});
    }
    if(format==='nodes'){
        // V1 is a portable subtree: internal references use node indexes, external
        // references retain their GUID. V2 stores GUIDs exclusively.
        if(cameraReferences.length){
            const indices=new Map(queue.map(([actant],i)=>[actant.guid,i]));
            for(const c of cameraReferences)if(indices.has(c.target))c.target=indices.get(c.target);
        }
        return sceneNodeDocument(root.world,nodes);
    }
    return {version:2,coordinates:COORDINATES,origin:vector(root.world.origin,3),root:root.guid,entities};
}
// The 0.10.38/39 authored vfx name meant particles. Migrate only that name,
// preserving every override; never silently merge two competing components.
export function migrateEffectComponents(document){
    if(document?.version===2&&plain(document.entities)){
        let entities;
        for(const [id,node] of Object.entries(document.entities))if(plain(node?.components)&&Object.hasOwn(node.components,'vfx')){
            if(Object.hasOwn(node.components,'particleSystem'))fail('conflicting legacy vfx and particleSystem');
            const {vfx,...components}=node.components;components.particleSystem=vfx;
            entities??={...document.entities};entities[id]={...node,components};
        }
        return entities?{...document,entities}:document;
    }
    if(document?.version===1&&Array.isArray(document.nodes)){
        let nodes;
        for(const [i,node] of document.nodes.entries())if(Array.isArray(node?.components)&&node.components.some(c=>c?.type==='vfx')){
            if(node.components.some(c=>c?.type==='particleSystem'))fail('conflicting legacy vfx and particleSystem');
            nodes??=document.nodes.slice();nodes[i]={...node,components:node.components.map(c=>c?.type==='vfx'?{...c,type:'particleSystem'}:c)};
        }
        return nodes?{...document,nodes}:document;
    }
    return document;
}
// Map-style document -> the same validated node plan; never create a second ECS.
function readActantMap(scene){
    fields(scene,['version','coordinates','origin','root','entities','metadata','assets','settings']);
    validateDocumentMetadata(scene);
    if(scene.coordinates!==COORDINATES||!plain(scene.entities)||!validGuid(scene.root))fail('invalid actant map');
    const keys=Object.keys(scene.entities);if(!keys.length||keys.length>MAX_ACTANTS||!keys.every(validGuid)||!Object.hasOwn(scene.entities,scene.root))fail('invalid actant IDs');
    const nodes=[],ids=[],seen=new Set([scene.root]),queue=[[scene.root,-1,0]];
    for(let i=0;i<queue.length;i++){
        const [id,parent,depth]=queue[i],e=scene.entities[id];
        if(depth>=MAX_DEPTH)fail('hierarchy limit');
        validateSceneNodeFields(e, 2);
        if(e.resource_id!==id||e.parent!==(parent<0?null:ids[parent])||!Array.isArray(e.children)||!plain(e.components))fail('invalid actant links');
        const transform=Object.hasOwn(e,'matrix')?{matrix:e.matrix}:{position:e.position,rotation:e.rotation,scale:e.scale};
        if(Object.hasOwn(e,'matrix')&&['position','rotation','scale'].some(k=>Object.hasOwn(e,k)))fail('mixed matrix and TRS');
        const components=Object.entries(e.components).map(([type,data])=>({type,data}));
        nodes.push({parent,name:e.name,enabled:e.enabled,transform,components,...(e.glbNode!==undefined?{glbNode:e.glbNode}:{}),...(Object.hasOwn(e,'tags')?{tags:e.tags}:{})});
        ids.push(id);
        for(const child of e.children){
            if(!validGuid(child)||!Object.hasOwn(scene.entities,child)||seen.has(child))fail('invalid child link');
            seen.add(child);
            queue.push([child,i,depth+1]);
        }
    }
    if(seen.size!==keys.length)fail('unreachable entities');
    return {ids,scene:{version:VERSION,coordinates:scene.coordinates,origin:scene.origin,nodes,...(scene.settings?{settings:scene.settings}:{})}};
}
// Inspector validates authored patches using the same component codec used for save/load.
export function validateSceneComponent(type,data,context){
    return validateSceneComponents(type,[data],context)[0];
}
// A synchronous authoring batch validates the asset registry once, not per target.
export function validateSceneComponents(type,documents,{assets=new Map(),renderer}={}){
    if(!Array.isArray(documents)||documents.length>MAX_ACTANTS)fail('invalid component batch');
    const reverse=assetRegistry(assets);
    const resolve=value=>{if(!reverse.has(value))fail('unregistered render asset');return value;};
    return documents.map(data=>{
        const result=componentData(type,data,resolve,true);
        if(type==='render'){
            checkRender(result);
            if(renderer&&(!ownsMesh(renderer,result.mesh)||!renderer.materials.has(result.material)))fail('render asset not owned by this renderer or wrong kind');
        }
        return result;
    });
}
// Only registered immutable logical handles cross into a dynamic Worker.
// The authored render schema remains the source of truth in both contexts.
function sameWorkerComponent(data,previous,assets){
    // The previous descriptor was fully validated. Reuse it on unrelated
    // World revisions rather than allocate and serialize all render metadata.
    if(previous&&plain(data)&&Object.hasOwn(data,'actant')&&Object.keys(data).length===Object.keys(previous).length+1){
        let same=true;
        for(const key in previous){
            const value=data[key],before=previous[key];
            if(!Object.hasOwn(data,key)){same=false;break;}
            if(assets&&(key==='mesh'||key==='material')){if(value!==assets.get(before)){same=false;break;}}
            else if(Array.isArray(before)){
                if(!(Array.isArray(value)||ArrayBuffer.isView(value))||value.length!==before.length){same=false;break;}
                for(let i=0;i<before.length;i++)if(value[i]!==before[i]){same=false;break;}
                if(!same)break;
            }else if(value!==before){same=false;break;}
        }
        if(same)return true;
    }
    return false;
}
export function captureWorkerRender(data,assets,previous){
    if(sameWorkerComponent(data,previous,assets))return previous;
    if(data.mesh?.kind!=='mesh'||data.material?.kind!=='material')fail('invalid worker render asset kind');
    return componentData('render',data,value=>{
        if(assets.get(value?.id)!==value)fail('unregistered worker render asset');
        return value.id;
    },true);
}
export const workerEffectTypes=Object.freeze(['particleSystem','volumeEffect','gaussianSplat']);
export function captureWorkerEffect(type,data,previous){
    return sameWorkerComponent(data,previous)?previous:componentData(type,data,()=>fail('unexpected effect asset'),true);
}
export function captureWorkerLight(data,previous){
    return sameWorkerComponent(data,previous)?previous:componentData('light',data,()=>fail('unexpected worker light asset'),true);
}
// Shared input constraints for scene codecs and programmatic Worker components.
export function validateWorkerControlComponent(type,data,inputSupported,validTarget){
    if(!inputSupported&&(type==='character'&&data.playerInput===true||type==='camera'&&data.followPlayer===true))fail('headless input not supported');
    if(type==='cameraController'){
        if(!inputSupported&&!['fixed','lookAt','topDown'].includes(data.mode??'fixed'))fail('headless interactive camera not supported');
        if(data.target!==undefined&&data.target!==''&&!validTarget(data.target))fail('headless camera target outside scene');
    }
}
// Supported components for authored Worker prefabs.
export const workerDynamicComponentTypes=Object.freeze(['npc','collider','rigidbody','character','script','animator','render','light','lightProbe',...workerEffectTypes,'camera','cameraController','audioSource','audioListener']);
export const isPrefabAsset=name=>typeof name==='string'&&/\.prefab\.json$/i.test(name);
export const runtimePrefabBudget=8*1024*1024;
export function runtimePrefabSelection(ids=[]){
    if(!Array.isArray(ids)||ids.length>1000||new Set(ids).size!==ids.length||!ids.every(assetIdValid))fail('invalid runtime prefab selection');
    return ids;
}
export function prefabDocument(document){
    document=migrateEffectComponents(document);
    if(!document||document.version!==VERSION||document.coordinates!==COORDINATES||!Array.isArray(document.nodes)||!document.nodes.length||document.nodes.length>MAX_ACTANTS||Object.keys(document).some(key=>!['version','coordinates','origin','nodes'].includes(key)))throw Error('Invalid prefab document');
    for (const node of document.nodes) validateSceneNodeFields(node, VERSION);
    return document;
}
export function runtimePrefabDocument(document){
    document=prefabDocument(document);
    for(const node of document.nodes){
        if(!node||!Array.isArray(node.components)||node.components.some(c=>!c||!workerDynamicComponentTypes.includes(c.type)))fail('runtime prefab requires supported components');
    }
    return document;
}
export function runtimePrefabEntries(entries){
    if(!Array.isArray(entries)||entries.length>1000||entries.some(entry=>!Array.isArray(entry)||entry.length!==2))fail('invalid runtime prefab catalog');
    runtimePrefabSelection(entries.map(([id])=>id));
    let nodes=0;
    for(const [,document] of entries){
        runtimePrefabDocument(document);
        nodes+=document.nodes.length;
        if(nodes>MAX_ACTANTS)fail('runtime prefab catalog node budget exceeded');
    }
    return entries;
}
const workerVisualTypes=new Set(['render','light','lightProbe',...workerEffectTypes,'camera']);
export const workerAudioTypes=Object.freeze(['audioSource','audioListener']);
export function captureWorkerAudioComponents(a){
    return Object.fromEntries(workerAudioTypes.filter(type=>a.getComponent(type)).map(type=>[type,componentData(type,a.getComponent(type),()=>fail('unexpected worker audio asset'),true)]));
}
function scenePlan(engine, scene, {assets,parent,maxActants,workerPresentation=false,remoteInput=false,remoteAudio=false,runtimePrefab=false}) {
    scene=migrateEffectComponents(scene);
    if (engine.disposed || engine.deviceLoss || engine.renderer?.disposed) fail('engine unavailable');
    const { world, renderer } = engine;
    // A headless scene admits only explicitly registered CPU assets.
    // Never substitute fake resources or silently omit an unsupported component.
    const headless=!renderer,worker=headless||workerPresentation;
    const inputSupported=workerPresentation?remoteInput===true:headless&&engine.input instanceof SimulationInput;
    assetRegistry(assets);
    if(runtimePrefab)prefabDocument(scene);
    if(worker&&((scene?.version!==2&&!(runtimePrefab&&headless&&engine.workerRenderAssets))||headless&&[...assets].some(([id,a])=>engine.workerRenderAssets?.get(id)!==a)||scene?.assets?.length))fail('headless scene requires v2 identities and no resource manifest');
    if (!parent || parent.world !== world || parent.destroyed || world.actants.get(parent.id) !== parent) fail('invalid parent');
    if(!Number.isInteger(maxActants)||maxActants<1||maxActants>MAX_ACTANTS)fail('invalid actant budget');
    let documentOrder;
    if(scene?.assets!==undefined&&!Array.isArray(scene.assets))fail('invalid scene assets');
    if(scene?.version===2){
        const mapped=readActantMap(scene);
        scene=mapped.scene;
        documentOrder=mapped.ids;
    }else{
        // V2 already validates metadata and its normalized node document.
        fields(scene,['version','coordinates','origin','nodes','metadata','assets','settings']);
        validateDocumentMetadata(scene);
    }
    if (scene.version !== VERSION || scene.coordinates !== COORDINATES) fail('incompatible version or coordinates');
    // A replacement game is validated before the previous session closes.
    // Worker prefabs are authored at zero and instantiate in parent-local space.
    const authoredOrigin=workerPresentation||runtimePrefab&&engine.workerRenderAssets;
    if (!vector(scene.origin,3).every((v,i) => v === (authoredOrigin?0:world.origin[i]))) fail('origin mismatch');
    if (!Array.isArray(scene.nodes) || !scene.nodes.length || scene.nodes.length > maxActants) fail('invalid node count');
    // Validate and resolve the whole descriptor before touching the World.
    const depths = [], plan = [], cameraReferences = [];
    const baked = new Map();
    for (const [packageId, sourceId] of Object.entries(scene.settings?.lightmapping?.bakedLightmaps ?? {})) {
        baked.set(sourceId, packageId);
    }
    const headlessIds=worker?new Set(documentOrder):null;
    let parentDepth = 0;
    for (let p = parent; p.parent; p = p.parent) parentDepth++;
    for (let i = 0; i < scene.nodes.length; i++) {
        const n = scene.nodes[i];
        validateSceneNodeFields(n, VERSION);
        if (!Number.isInteger(n.parent) || (i === 0 ? n.parent !== -1 : n.parent < 0 || n.parent >= i) || typeof n.name !== 'string' || typeof n.enabled !== 'boolean') fail('invalid node');
        const depth = i === 0 ? 0 : depths[n.parent]+1;
        if (depth+parentDepth+1 > MAX_DEPTH) fail('hierarchy limit');
        depths.push(depth);
        const t = n.transform;
        fields(t,['matrix','position','rotation','scale']);
        let transform;
        if (Object.hasOwn(t,'matrix')) {
            fields(t,['matrix']); transform = { matrix: vector(t.matrix,16) };
        } else transform = { position: vector(t.position,3), rotation: vector(t.rotation,3), scale: vector(t.scale,3) };
        if (!Array.isArray(n.components) || n.components.length > Object.keys(schemas).length) fail('invalid components');
        const seen = new Set(), components = [];
        for (const c of n.components) {
            fields(c,['type','data']);
            if (seen.has(c.type)) fail('duplicate component');
            if(runtimePrefab&&!workerDynamicComponentTypes.includes(c.type))fail('unsupported runtime prefab component '+c.type);
            if(worker&&!['npc','camera','cameraController','collider','rigidbody','character','script','animator'].includes(c.type)&&!(workerPresentation&&workerVisualTypes.has(c.type))&&!(headless&&engine.workerRenderAssets&&['render','light','lightProbe',...workerEffectTypes].includes(c.type))&&!((workerPresentation?remoteAudio:engine.remoteAudio===true)&&workerAudioTypes.includes(c.type)))fail('unsupported headless component '+c.type);
            seen.add(c.type);
            const data = componentData(c.type,c.data,key => {
                if (typeof key !== 'string' || !assets.has(key)) fail('missing render asset ' + key);
                return assets.get(key);
            },false);
            if(runtimePrefab&&c.type==='script'&&!scriptBindings(data).length)fail('runtime prefab requires authored script bindings');
            if(runtimePrefab&&c.type==='cameraController'&&data.target!==undefined&&data.target!==''&&typeof data.target!=='number')fail('runtime prefab camera target must be local');
            if(worker&&['character','camera','cameraController'].includes(c.type))validateWorkerControlComponent(c.type,data,inputSupported,target=>headlessIds.has(target)||runtimePrefab&&Number.isInteger(target)&&target>=0&&target<scene.nodes.length);
            if(c.type==='gaussianSplat'&&data.asset&&assets.get(data.asset)?.kind!=='gaussianSplat')fail('missing or invalid Gaussian asset '+data.asset);
            if (c.type === 'render') {
                checkRender(data);
                if(headless)captureWorkerRender(data,engine.workerRenderAssets);
                else if (!ownsMesh(renderer,data.mesh) || !renderer.materials.has(data.material)) fail('render asset not owned by this renderer or wrong kind');
            }
            if(c.type==='cameraController'&&data.target!==undefined&&data.target!==''){
                if(typeof data.target==='number'&&(documentOrder||data.target>=scene.nodes.length))fail('invalid camera target node');
                cameraReferences.push(i);
            }
            components.push([c.type,data]);
        }
        if(seen.has('rigidbody')||seen.has('character')){
            const get=type=>components.find(c=>c[0]===type)?.[1];
            const error=physicsComponentError(get('rigidbody'),get('character'),get('collider'));if(error)fail(error);
        }
        let tags;try{tags=n.tags===undefined?undefined:validateTags(n.tags);}catch(error){fail(error.message);}
        const meshId=seen.has('render')?n.components.find(c=>c.type==='render').data.mesh:undefined;
        const node = {parent: n.parent, name: n.name, enabled: n.enabled, transform, components, tags, meshId, glbNode: n.glbNode};
        if (baked.size) {
            const animator = components.find(([type]) => type === 'animator')?.[1];
            if (animator && baked.has(animator.asset)) fail('baked GLB cannot be animated');
            node.animated = !!animator || plan[n.parent]?.animated;
            const sourceId = meshId?.split(':')[0];
            if (baked.has(sourceId)) {
                const render = components.find(([type]) => type === 'render')[1];
                if (node.animated || render.mobility === 'dynamic') fail('baked GLB requires rigid static render');
                if (!headless) {
                    const asset = assets.get(sourceId);
                    if (asset?.lightmapPackage !== baked.get(sourceId)) fail('missing baked GLB package');
                    bindLightmap(render, asset, n.glbNode ?? plan[n.parent]?.glbNode);
                }
            }
        }
        plan.push(node);
    }
    const animations=planSceneAnimations(plan,assets);
    return {plan, documentOrder, cameraReferences, animations, baked};
}
// Validate before closing the previous session, without acquiring mirror identities.
export function validateWorkerGameScene(engine,document,assets){
    const {plan}=scenePlan(engine,document,{assets,parent:engine.root,maxActants:MAX_ACTANTS,workerPresentation:true,remoteInput:true,remoteAudio:true});
    const active=[];let camera=false;
    for(const node of plan){
        const enabled=node.enabled&&(node.parent<0||active[node.parent]);
        active.push(enabled);
        if(enabled&&node.components.some(([type,data])=>type==='camera'&&data.enabled!==false))camera=true;
    }
    if(!camera)fail('scene requires an active camera');
}
export function validateRuntimePrefab(engine,document,assets){
    const {plan}=scenePlan(engine,document,{assets,parent:engine.root??engine.world.root,maxActants:MAX_ACTANTS,runtimePrefab:true});
    if(!engine.scripts||engine.systems?.scripts===false)return;
    for(const node of plan){
        for(const [type,data] of node.components){
            if(type!=='script')continue;
            for(const binding of scriptBindings(data)){
                if(engine.scripts.allows(binding.authority) && !engine.scripts.types.has(binding.asset))fail('Script no registrado: '+binding.asset);
            }
        }
    }
}
export function instantiateScene(engine, scene, { assets = new Map(), parent = engine.root, maxActants=MAX_ACTANTS, replaceRoot=null, runtimePrefab=false } = {}) {
    const {world}=engine,{plan,documentOrder,cameraReferences,animations}=scenePlan(engine,scene,{assets,parent,maxActants,runtimePrefab});
    // Restore identities only for this scene replacement. A second instance of a
    // document in the same World receives fresh GUIDs for any conflicting IDs.
    if(replaceRoot&&(replaceRoot.world!==world||replaceRoot.destroyed||replaceRoot===world.root))fail('invalid replacement root');
    const identities=plan.map((_,i)=>{
        const guid=documentOrder?.[i];if(!guid)return null;
        const existing=world.guids.get(guid);if(!existing)return {guid};
        for(let e=existing;e;e=e.parent)if(e===replaceRoot)return {guid,replace:existing};
        return null;
    });
    const entities = [];
    try {
        for (const [i,n] of plan.entries()) {
            const identity=identities[i];
            const e = world.createActant(n.name, false, identity);
            entities.push(e);
            e.setEnabled(n.enabled);
            if(n.tags)e.tags.set(n.tags);
            const t = n.transform;
            if (t.matrix) e.transform.setLocalMatrix(t.matrix);
            else e.transform.setPosition(...t.position).setRotation(...t.rotation).setScale(...t.scale);
            if (n.parent !== -1) entities[n.parent].addChild(e);
            if(n.glbNode!==undefined)e.glbNode=n.glbNode;
            for(const [type,data] of n.components){
                if(type==='animator'){
                    if(!data.asset)e.addComponent(type,{...data,_scenePose:false});
                }else e.addComponent(type,data);
            }
        }
        bindSceneAnimations(animations,entities,engine.renderer,null,engine.systems?.animation!==false,assets);
        if(cameraReferences.length){
            const remapped=documentOrder&&new Map(documentOrder.map((id,i)=>[id,entities[i].guid]));
            for(const i of cameraReferences){const c=entities[i].getComponent('cameraController');
                if(typeof c.target==='number')c.target=entities[c.target].guid;
                else if(remapped?.has(c.target))c.target=remapped.get(c.target);
            }
        }
        parent.addChild(entities[0]);
        return entities[0];
    } catch (error) {
        for (let i = entities.length-1; i >= 0; i--) entities[i].destroy();
        throw error;
    }
}

// Explicit split: visual resources stay with their renderer.
function finiteRange(values,start,end){for(let i=start;i<end;i++)if(!Number.isFinite(values[i]))return false;return true;}
function equalRange(a,start,b,other,count){for(let i=0;i<count;i++)if(a[start+i]!==b[other+i])return false;return true;}
function validateMatrixPayload(values,matrixFloats,includeInactive,message){
    for(let o=0;o<matrixFloats;o+=17)if((values[o]!==0&&values[o]!==1)||(includeInactive||values[o]===1)&&!finiteRange(values,o+1,o+17))fail(message);
}
function validateLocalInterpolation(values,skeleton,o,local,flag,previous=null){
    const active=values[o]===1;
    // The retained exact sample already passed quaternion validation. Topology
    // preflight cannot reuse it, because offsets and ownership may have changed.
    const same=active&&previous&&previous[o]===1&&equalRange(values,local,previous,local,flag-local);
    if(values[flag]!==0&&values[flag]!==1||active&&!same&&!validLocalPose(skeleton,values,local,flag))fail('invalid interpolation pose');
    if(!active)for(let i=local;i<=flag;i++)if(values[i]!==0)fail('invalid interpolation pose');
}
function validateCombinedPayload(snapshot,values,matrixFloats,visualOffset,combined){
    if(snapshot.visualCamera===undefined){
        if(combined)for(let i=visualOffset;i<values.length;i++)if(values[i]!==0)fail('unexpected combined interpolation matrices');
        return null;
    }
    if(!combined||!snapshot.visual||!Number.isFinite(snapshot.alpha)||snapshot.alpha<0||snapshot.alpha>1)fail('invalid combined interpolation sample');
    const sampled=values.subarray(visualOffset);
    for(let o=0;o<matrixFloats;o+=17)if(sampled[o]!==values[o]||!finiteRange(sampled,o+1,o+17))fail('invalid combined interpolation matrix');
    if(snapshot.visualCamera?.guid!==snapshot.camera?.guid||snapshot.visualCamera&&['near','far','fov'].some(k=>snapshot.visualCamera.projection?.[k]!==snapshot.camera?.projection?.[k]))fail('invalid combined interpolation camera');
    return sampled;
}

// Each visual mirror consumes the world matrix of its authored Actant GUID.
export function createWorkerScenePresentation(renderer,scene,{assets=new Map(),remoteInput=false,interpolatePhysics=false,interpolatePoses=false,remoteAudio=false,prefabs=[],deferredPrefabs=[],network=null}={}){
    scene=migrateEffectComponents(scene);
    if(!renderer?.world||renderer.disposed)fail('presentation renderer unavailable');
    const {world}=renderer,root=world.root;
    let ownedShifts=world.originShifts,originRevision=0;
    const validRoot=()=>world.originShifts===ownedShifts&&root.active&&root.transform.updateSimulation().every((v,i)=>v===(i%5===0?1:0));
    if(!validRoot()||world.origin.some(Boolean))fail('presentation requires identity World root and zero origin');
    const {plan, documentOrder, animations, baked} = scenePlan({world,renderer},scene,{assets,parent:root,maxActants:MAX_ACTANTS,workerPresentation:true,remoteInput,remoteAudio});
    runtimePrefabEntries(prefabs);runtimePrefabSelection(deferredPrefabs);
    if(prefabs.length+deferredPrefabs.length>1000||prefabs.some(([id])=>deferredPrefabs.includes(id)))fail('invalid deferred prefab catalog');
    if(documentOrder.some(guid=>world.guids.has(guid)))fail('presentation GUID already in use');
    const rootGuid=scene.root,mirrors=new Map(),owners=[],expected=new Map(),definitions=new Map(),expectedMorphs=new Map(),morphStates=new Map();
    const sourceKey=(guid,key)=>guid+'/'+key;
    const animationAssets = new Map();
    const graphDefinitions = new Map();
    const authoredRigs=new Map(),authoredMorphs=new Map();
    const audioActors=[],audioMatrices=new Map();
    const renderAssets=new Map(),renderStates=new Map(),lightStates=new Map(),effectStates=new Map(),cameraStates=new Set();
    function readEffects(data){
        let effects;for(const type of workerEffectTypes)if(data[type]!==undefined){effects??={};effects[type]=componentData(type,data[type],()=>fail('unexpected effect asset'),false);if(type==='gaussianSplat'&&effects[type].asset&&assets.get(effects[type].asset)?.kind!=='gaussianSplat')fail('unregistered Gaussian asset');}
        return effects;
    }
    function resolveRender(data){
        if(renderAssets.get(data?.mesh)?.kind!=='mesh'||renderAssets.get(data?.material)?.kind!=='material')fail('invalid worker render asset kind');
        const result=componentData('render',data,id=>{
            const entry=renderAssets.get(id);if(!entry)fail('unregistered worker render asset');return entry.asset;
        },false);
        checkRender(result);
        if(!ownsMesh(renderer,result.mesh)||!renderer.materials.has(result.material))fail('worker render resource released or wrong kind');
        return result;
    }
    function resolveLight(target){
        if(target.light===undefined){if(target.lightOrder!==undefined)fail('invalid worker light order');return null;}
        if(!Number.isInteger(target.lightOrder)||target.lightOrder<0||target.lightOrder>=MAX_ACTANTS)fail('invalid worker light order');
        return componentData('light',target.light,()=>fail('unexpected worker light asset'),false);
    }
    function lightSignature(target){return target.light===undefined?undefined:JSON.stringify([target.lightOrder,target.light]);}
    function addRenderAssets(render,staged=renderAssets){
        for(const kind of ['mesh','material']){
            const id=render[kind],asset=assets.get(id),entry=renderAssets.get(id)??staged.get(id);
            if(entry&&(entry.kind!==kind||entry.asset!==asset))fail('ambiguous worker render asset kind or identity');
            if(!entry)staged.set(id,{asset,kind});
        }
    }
    function addSplatAsset(data,staged=renderAssets){
        if(!data.asset)return;const asset=assets.get(data.asset),entry=renderAssets.get(data.asset)??staged.get(data.asset);
        if(asset?.destroy&&renderer.splats?.assets.get(data.asset)?.handle!==asset)fail('released or foreign Gaussian asset');
        if(asset?.kind!=='gaussianSplat'||entry&&(entry.kind!=='gaussianSplat'||entry.asset!==asset))fail('invalid Gaussian asset identity');
        if(!entry)staged.set(data.asset,{asset,kind:'gaussianSplat'});
    }
    function registerAnimation(id, staged = animationAssets, logical = definitions) {
        const asset = assets.get(id);
        if (animationAssets.has(id) || staged.has(id)) {
            if ((animationAssets.get(id) ?? staged.get(id)) !== asset) fail('worker animation asset identity changed');
            return;
        }
        logical.set(id, describeSceneAnimation(asset));
        staged.set(id, asset);
    }
    function registerGraph(id, graphs = graphDefinitions, staged = animationAssets, logical = definitions) {
        if (!id || graphDefinitions.has(id) || graphs.has(id)) return;
        const graph = assets.get(id);
        const document = animationGraphDocument(graph);
        if (!graph?.layers || !document) fail('missing authored animation graph ' + id);
        for (const layer of graph.layers) for (const state of layer.states.values()) {
            if (state.asset) registerAnimation(state.asset, staged, logical);
            for (const point of state.points ?? []) if (point.asset) registerAnimation(point.asset, staged, logical);
        }
        graphs.set(id, document);
    }
    // Validate catalog documents with the same codec before publishing mirrors.
    function prepareCatalogDocument(document,renders=renderAssets,staged=animationAssets,logical=definitions,graphs=graphDefinitions){
        validateRuntimePrefab({world,renderer},document,assets);
        for(const node of document.nodes){
            if(!remoteAudio&&node.components.some(c=>workerAudioTypes.includes(c.type)))fail('runtime prefab audio requires remote audio');
            for (const {type, data} of node.components) {
                if (type === 'animator' && data.asset) {
                    registerAnimation(data.asset, staged, logical);
                    if (data.graph) registerGraph(data.graph, graphs, staged, logical);
                }
                if (type === 'render') addRenderAssets(data, renders);
                if (type === 'gaussianSplat') addSplatAsset(data, renders);
            }
        }
    }
    for(const [,document] of prefabs)prepareCatalogDocument(document);
    function stagePrefab(document){
        if(closed||!deferredPrefabs.length)fail('deferred prefab registration unavailable');
        const renders = new Map(), staged = new Map(), logical = new Map(), graphs = new Map();
        prepareCatalogDocument(document, renders, staged, logical, graphs);
        if (interpolatePhysics && !interpolatePoses && [...staged.values()].some(asset => sceneGLB(asset).meshes.size)) {
            fail('deferred rig requires consumer pose interpolation');
        }
        return {
            renderAssets: [...renders].map(([id, {kind}]) => [id, kind]),
            animationAssets: [...logical],
            graphAssets: [...graphs],
            commit() {
                for (const [id, document] of graphs) graphDefinitions.set(id, document);
                for (const [id, entry] of renders) renderAssets.set(id, entry);
                for (const [id, asset] of staged) animationAssets.set(id, asset);
            }
        };
    }
    if (network?.playerRender) addRenderAssets(network.playerRender);
    let initialLightOrder=0;
    for(const [i,n] of plan.entries()){
        const guid=documentOrder[i];
        const description={};
        if(n.animation){
            registerAnimation(n.animation.data.asset);
            if (n.animation.data.graph) registerGraph(n.animation.data.graph);
            for(const part of n.animation.parts.values()){
                if(!part.renders.length)continue;
                const consumers=part.renders.map(({i})=>documentOrder[i]);
                authoredRigs.set(documentOrder[part.owner],{joints:part.rig.skeleton.jointCount,consumers});
            }
        }
        if(n.poseRig){
            description.joints=n.poseRig.skeleton.jointCount;
        }
        expected.set(guid,description);
        const render=scene.entities[guid].components.render;
        if(render){
            addRenderAssets(render);
            renderStates.set(guid,JSON.stringify(componentData('render',render,id=>id,false)));
        }
        const light=scene.entities[guid].components.light;
        if(light)lightStates.set(guid,lightSignature({lightOrder:initialLightOrder++,light:componentData('light',light,()=>{},false)}));
        const effects=readEffects(scene.entities[guid].components);
        if(effects){if(effects.gaussianSplat)addSplatAsset(effects.gaussianSplat);effectStates.set(guid,JSON.stringify(effects));}
        if(scene.entities[guid].components.camera)cameraStates.add(guid);
    }
    const hasRigs = authoredRigs.size > 0 || [...animationAssets.values()].some(asset => sceneGLB(asset).meshes.size);
    if(interpolatePhysics&&!interpolatePoses&&hasRigs)fail('producer rigid interpolation of skinned scenes requires consumer poses');
    if(interpolatePoses&&!animationAssets.size&&!deferredPrefabs.length)fail('consumer pose interpolation requires rigs');
    const combinedInterpolation=interpolatePoses&&interpolatePhysics;
    let simulationOptions={
        animationAssets: [...definitions],
        graphAssets: [...graphDefinitions],
        ...(prefabs.length?{prefabs}:{}),
        ...(deferredPrefabs.length?{deferredPrefabs}:{}),
        renderAssets:[...renderAssets].map(([id,{kind}])=>[id,kind]),
        ...(remoteInput?{remoteInput:true}:{}),
        ...(interpolatePhysics?{interpolatePhysics:true}:{}),
        ...(interpolatePoses?{interpolatePoses:true}:{})
    };
    definitions.clear();
    const skeletons=interpolatePoses?new Map():null,blended=interpolatePoses?new Set():null;
    let simulationDocument,indices=null,poseIndices=null,morphIndices=null,snapshotFloats=0,matrixFloats=0,visualMatrixOffset=0,closed=false,lastFrame=-1;
    // Bounded consumer history, for the interpolated projection. Copies remain
    // valid when the caller returns its transfer buffer to the Worker.
    let previous=null,current=null,scratch=null,sampleSerial=0,topologyRevision=0,liveGuids=null,issuedGuids=null;
    const publicationChanges=[];
    const noCamera = {camera:null, projection:null, view:null};
    const poseGroups = new Map();
    let localOffset = -1, havePair = false;
    function resetSnapshotHistory() {
        // All offsets and lengths belong to one topology revision.
        previous = current = scratch = null;
        havePair = false;
        if (!network || !indices) return;
        const entry = indices.find(row => row[0].guid === network.localPlayerGuid);
        localOffset = entry ? entry[1] : -1;
        if (localOffset < 0) return;
        previous = new Float32Array(snapshotFloats);
        current = new Float32Array(snapshotFloats);
        scratch = new Float32Array(snapshotFloats);
        for (const rows of [poseIndices, morphIndices]) for (const row of rows) {
            row.networkView = scratch.subarray(row[2], row[2] + row[3]);
        }
    }
    function originChanged(state){
        const {origin,originRevision:revision}=state;
        if(revision===undefined&&origin===undefined&&!originRevision)return false;
        if(!Number.isSafeInteger(revision)||revision<originRevision||
            !Array.isArray(origin)||origin.length!==3||origin[1]!==0||!origin.every(Number.isSafeInteger)||
            !Number.isSafeInteger(origin[0]-world.origin[0])||!Number.isSafeInteger(origin[2]-world.origin[2])||
            revision===originRevision&&origin.some((v,i)=>v!==world.origin[i]))
            fail('invalid or stale Worker origin');
        return revision!==originRevision;
    }
    function syncOrigin(state){
        if(closed||!validRoot())fail('presentation unavailable');
        if(!originChanged(state))return;
        const [x,,z]=state.origin;
        world.rebaseOrigin(x-world.origin[0],z-world.origin[2]);
        ownedShifts=world.originShifts;
        originRevision=state.originRevision;
        // An out-and-back trip can leave the same offset with a new epoch.
        previous=current=null;
        if(renderer.postprocessing?.temporal)renderer.postprocessing.temporal.valid=false;
        renderer.occlusion?.cells?.invalidate();
    }
    function hasRenderedOwners(actors){
        if(!actors.length||!renderer.batches?.size)return false;
        const removed=new Set(actors);
        for(const a of removed)for(const child of a.children)removed.add(child);
        for(const batch of renderer.batches.values())if(batch.items?.some(c=>removed.has(c.actant)))return true;
        return false;
    }
    function retireBatches(onError){renderer.resources.deferReleases(()=>renderer.rebuild(),onError);}
    function dispose({onError,gpuIdle=false,terminal=false}={}){
        if(closed)return;
        const rebuild=!terminal&&!renderer.disposed&&hasRenderedOwners(owners);
        const retire=!gpuIdle&&!terminal&&!renderer.disposed&&(rebuild || authoredRigs.size > 0);
        if(retire&&(typeof onError!=='function'||typeof renderer.resources?.deferReleases!=='function'||typeof renderer.device?.queue?.onSubmittedWorkDone!=='function'))fail('worker GPU retirement unavailable');
        closed=true;const destroyOwners=()=>{for(const a of owners)a.destroy();if(rebuild)renderer.rebuild();};
        if(retire)renderer.resources.deferReleases(destroyOwners,onError);else destroyOwners();
        if(originRevision&&world.originShifts===ownedShifts){
            world.rebaseOrigin(-world.origin[0],-world.origin[2]);
            if(renderer.postprocessing?.temporal)renderer.postprocessing.temporal.valid=false;
        }
        owners.length=0;
        mirrors.clear();
        expected.clear();
        expectedMorphs.clear();
        morphStates.clear();authoredMorphs.clear();authoredRigs.clear();
        audioActors.length=0;
        audioMatrices.clear();
        simulationOptions=null;
        indices=poseIndices=morphIndices=null;
        skeletons?.clear();
        blended?.clear();
        previous=current=scratch=null;
        liveGuids=issuedGuids=null;
        renderAssets.clear();
        renderStates.clear();
        lightStates.clear();
        effectStates.clear();
        cameraStates.clear();
        animationAssets.clear();
        publicationChanges.length = 0;
    }
    try{
        for(let i=0;i<plan.length;i++){
            const guid=documentOrder[i],n=plan[i],visual=n.components.filter(([type])=>workerVisualTypes.has(type)||remoteAudio&&workerAudioTypes.includes(type)||network&&(type==='script'||type==='collider'));
            if(!visual.length&&!network&&!n.poseRig&&!n.animation&&n.glbNode===undefined)continue;
            const a=world.createActant(n.name,true,{guid});owners.push(a);mirrors.set(guid,a);a.setEnabled(false);
            for(const [type,data] of visual)a.addComponent(type,data);
            const types=workerAudioTypes.filter(type=>a.getComponent(type));
            if(types.length)audioActors.push({a,types,stopRevision:0});
        }
        if(animations.length)bindSceneAnimations(animations,documentOrder.map(id=>mirrors.get(id)),renderer,{
            rigs:skeletons,
            morph(root,{actor,key,state,renders}){
                const id=sourceKey(root.guid,key);
                const record={actor:actor.guid,count:state.defaults.length,root:root.guid,renders};
                expectedMorphs.set(id,record);
                authoredMorphs.set(id,record);
                morphStates.set(id,state);
            }
        });
        if(remoteAudio)simulationOptions.remoteAudio=true;
        // Visibility records belong to presentation. Never clone them into the simulation.
        const settings=scene.settings?.occlusion?.bake
            ?{...scene.settings,occlusion:{...scene.settings.occlusion,bake:''}}:scene.settings;
        simulationDocument=structuredClone({version:scene.version,coordinates:scene.coordinates,origin:scene.origin,root:scene.root,entities:scene.entities,...(settings?{settings}:{})});
    }catch(error){dispose();throw error;}
    function deformationLayout(targetCount,byGuid,poses,morphs,morphDescriptions){
        if(!Array.isArray(poses)||!Array.isArray(morphs))fail('invalid worker topology deformation layout');
        const posePlan=[],morphPlan=[],seen=new Set();let floats=targetCount*17,jointTotal=0,morphTotal=0;
        for(const p of poses){
            const target=byGuid.get(p?.guid);
            if(!target?.description.joints||target.description.joints!==p.joints||p.offset!==floats||seen.has(p.guid)||(jointTotal+=p.joints)>10000)fail('invalid worker topology pose layout');
            seen.add(p.guid);const local=floats+p.joints*16,flag=local+p.joints*10;
            if(p.localOffset!==(interpolatePoses?local:undefined))fail('invalid worker topology pose layout');
            posePlan.push({key:target.key,matrix:target.offset,offset:floats,joints:p.joints,local,flag});floats=interpolatePoses?flag+1:local;
        }
        if(seen.size!==[...byGuid.values()].filter(t=>t.description.joints).length)fail('invalid worker topology pose layout');
        seen.clear();
        for(const m of morphs){
            const key=sourceKey(m?.rootGuid,m?.key),description=morphDescriptions.get(key),actor=byGuid.get(m?.actorGuid);
            if(!description||actor?.key!==description.actor||m.count!==description.count||m.offset!==floats||seen.has(key)||(morphTotal+=m.count)>10000)fail('invalid worker topology morph layout');
            seen.add(key);morphPlan.push({key,matrix:actor.offset,offset:floats,count:m.count,rootGuid:m.rootGuid,source:m.key});floats+=m.count;
        }
        if(seen.size!==morphDescriptions.size)fail('invalid worker topology morph layout');
        return {posePlan,morphPlan,floats};
    }
    function bindDeformations(layout,lookup,rigs,weights,work=new Map()){
        const poses=layout.posePlan.map(p=>{
            const a=lookup(p.key);if(!a)fail('presentation pose owner missing');
            const result=[a,p.matrix,p.offset,p.joints*16];
            if(interpolatePoses){
                const skeleton=rigs.get(a);
                if(!skeleton||skeleton.jointCount!==p.joints)fail('presentation local pose layout mismatch');
                result.push(skeleton,p.local,p.flag,work.get(a)??{});
            }
            return result;
        });
        const morphs=layout.morphPlan.map(m=>{
            const state=weights.get(m.key);
            if(!state||state.defaults.length!==m.count)fail('presentation morph owner missing');
            return [state,m.matrix,m.offset,m.count,m.rootGuid,m.source];
        });
        return {poses,morphs};
    }
    function bindTargets(targets,poses=[],morphs=[]){
        if(closed||indices)fail('presentation already bound or closed');
        if(!Array.isArray(targets)||targets.length!==expected.size||targets.some(t=>!validGuid(t?.guid))||new Set(targets.map(t=>t.guid)).size!==targets.length||!Array.isArray(poses)||!Array.isArray(morphs))fail('presentation target identities mismatch');
        const seen=new Set(),byGuid=new Map(),next=[];
        for(const [i,t] of targets.entries()){
            const key = t.guid, description = expected.get(key), a = mirrors.get(key);
            if (!description || seen.has(key)) fail('presentation target identities mismatch');
            if(t.render!==undefined)resolveRender(t.render);
            if((t.render===undefined?undefined:JSON.stringify(t.render))!==renderStates.get(t.guid))fail('initial worker render layout mismatch');
            resolveLight(t);
            const effects=readEffects(t);
            if((effects===undefined?undefined:JSON.stringify(effects))!==effectStates.get(t.guid))fail('initial worker effect layout mismatch');
            if(lightSignature(t)!==lightStates.get(t.guid)||t.camera!==undefined&&t.camera!==true||!!t.camera!==cameraStates.has(t.guid))fail('initial worker light or camera layout mismatch');
            seen.add(key);byGuid.set(t.guid,{a,description,key,offset:i*17});
            if(a)next.push([a,i*17,a.parent]);
        }
        const layout=deformationLayout(targets.length,byGuid,poses,morphs,expectedMorphs),bound=bindDeformations(layout,key=>mirrors.get(key),skeletons,morphStates);
        indices=next;
        poseIndices=bound.poses;
        morphIndices=bound.morphs;
        matrixFloats=targets.length*17;
        visualMatrixOffset=layout.floats;
        snapshotFloats=layout.floats+(combinedInterpolation?matrixFloats:0);
        skeletons?.clear();
        // Binding is single-use: release detached CPU clip definitions now that
        // the Worker owns its copies. Do not retain a second asset recipe.
        simulationOptions=null;expected.clear();expectedMorphs.clear();morphStates.clear();
        resetSnapshotHistory();
        liveGuids=new Set(targets.map(t=>t.guid));issuedGuids=new Set(liveGuids);
    }
    function preflightTopology(targets){
        if(!Array.isArray(targets)||!targets.length||targets.length>MAX_ACTANTS)fail('invalid worker topology layout');
        const byTarget=new Map();
        let identities=issuedGuids.size;
        for(const target of targets){
            const guid=target?.guid;
            if(!validGuid(guid)||typeof target.name!=='string'||byTarget.has(guid))fail('invalid worker topology layout');
            if(!issuedGuids.has(guid))identities++;
            else if(!liveGuids.has(guid))fail('retired worker GUID reused');
            byTarget.set(guid,target);
        }
        if(identities>workerIdentityLimit)fail('worker topology identity budget exceeded');
        const next=new Set(byTarget.keys());
        if(!next.has(rootGuid))fail('worker managed root removed');
        const usesSkin=guid=>renderAssets.get(byTarget.get(guid)?.render?.mesh)?.asset.skinAsset;
        const morphMap = new Map(), byGuid = new Map();
        for (const [i, t] of targets.entries()) {
            const rig = authoredRigs.get(t.guid);
            const description = rig?.consumers.some(usesSkin) ? rig : {};
            byGuid.set(t.guid, {key: t.guid, description, offset: i * 17, glbNode: t.glbNode});
        }
        for(const [id,description] of authoredMorphs){
            if(next.has(description.root)&&next.has(description.actor)&&description.renders.some(usesSkin))
                morphMap.set(id,description);
        }
        return {next, morphMap, byGuid};
    }

    // Spawned animated prefabs use the same component binding pass as the initial scene.
    // Only new actors are staged. Existing GPU outputs remain live until commit.
    function stageAnimations(targets, changes, byGuid, morphMap, staged, rigs, weights) {
        const added = targets.filter(t => !liveGuids.has(t.guid));
        const renders = new Map(changes.map(change => [change.t.guid, change.render]));
        const indices = new Map();
        const nodes = [];
        for (const target of added) {
            const components = [];
            if (target.animator) {
                const data = validateSceneComponent('animator', target.animator);
                if (!animationAssets.has(data.asset)) fail('unregistered worker animator');
                components.push(['animator', data]);
            }
            const render = renders.get(target.guid);
            if (render) components.push(['render', render]);
            const parent = indices.get(target.parent) ?? -1;
            indices.set(target.guid, nodes.length);
            nodes.push({parent, components, meshId: target.render?.mesh, glbNode: target.glbNode});
        }
        const groups = planSceneAnimations(nodes, animationAssets);
        const actors = new Array(nodes.length);
        const stagedRigs = new Map();
        function ensureActor(i) {
            if (actors[i]) return actors[i];
            const {name, guid} = added[i];
            const actor = world.createActant(name, true, {guid});
            staged.set(guid, actor);
            actor.setEnabled(false);
            actors[i] = actor;
            return actor;
        }
        for (const group of groups) {
            ensureActor(group.i);
            for (const part of group.parts.values()) {
                if (!part.renders.length) continue;
                const owner = ensureActor(part.owner);
                const consumers = [];
                for (const {i} of part.renders) {
                    const actor = ensureActor(i);
                    actor.addComponent('render', renders.get(actor.guid));
                    consumers.push(actor.guid);
                }
                const description = {joints: part.rig.skeleton.jointCount, consumers};
                byGuid.get(owner.guid).description = description;
                stagedRigs.set(owner.guid, description);
            }
        }
        bindSceneAnimations(groups, actors, renderer, {
            rigs,
            morph(root, {actor, key, state, renders}) {
                const id = sourceKey(root.guid, key);
                morphMap.set(id, {actor: actor.guid, count: state.defaults.length, root: root.guid, renders});
                weights.set(id, state);
            }
        });
        return stagedRigs;
    }

    function reconcileTopology(state,{onRemove,onError}={}){
        if(closed||!indices||!Number.isSafeInteger(state?.topologyRevision)||state.topologyRevision<topologyRevision)fail('invalid or stale worker topology revision');
        originChanged(state);
        if(state.topologyRevision===topologyRevision){if(state.targets!==undefined)fail('duplicate worker topology layout');return 0;}
        const targets=state.targets;
        const {next, morphMap, byGuid} = preflightTopology(targets);
        const removed=[...mirrors].filter(([guid])=>!next.has(guid));
        const stagedMirrors=new Map(),rigs=new Map(poseIndices.map(p=>[p[0],p[4]])),work=new Map(poseIndices.map(p=>[p[0],p[7]])),weights=new Map(morphIndices.map(m=>[sourceKey(m[4],m[5]),m[0]]));
        const lookup=key=>mirrors.get(key)??stagedMirrors.get(key),mirrorFor=t=>lookup(t.guid);
        const changes=[],nextRenderStates=new Map(),nextLightStates=new Map(),nextEffectStates=new Map(),nextCameraStates=new Set(),lightOrder=[],plannedCameras=new Map();
        for(const [i,t] of targets.entries()){
            const a=mirrors.get(t.guid),description=t.render,render=description===undefined?null:resolveRender(description),signature=description===undefined?undefined:JSON.stringify(description);
            if (render?.mesh.skinAsset && liveGuids.has(t.guid)) {
                const mesh=a?.getComponent('render')?.mesh;
                if(!mesh||sceneMesh(mesh)!==render.mesh)fail('invalid worker skin binding');
                render.mesh=mesh;
            }
            if (render && baked.size) {
                const sourceId = description.mesh.split(':')[0];
                if (baked.has(sourceId)) {
                    if (t.animator || render.mobility === 'dynamic') fail('baked GLB requires rigid static render');
                    const node = t.glbNode ?? byGuid.get(t.parent)?.glbNode;
                    bindLightmap(render, assets.get(sourceId), node);
                }
            }
            const light=resolveLight(t),lightKey=lightSignature(t),camera=t.camera===true;
            const effects=readEffects(t),effectKey=effects?JSON.stringify(effects):undefined;
            if(effects)nextEffectStates.set(t.guid,effectKey);
            if(t.camera!==undefined&&!camera)fail('invalid worker camera layout');
            if(signature!==undefined)nextRenderStates.set(t.guid,signature);
            if(light){
                if(lightOrder[t.lightOrder]!==undefined)fail('duplicate worker light order');
                lightOrder[t.lightOrder]=t.guid;nextLightStates.set(t.guid,lightKey);
            }
            if(camera){nextCameraStates.add(t.guid);plannedCameras.set(t.guid,i*17);}
            const renderChanged=signature!==renderStates.get(t.guid),lightChanged=lightKey!==lightStates.get(t.guid),effectsChanged=effectKey!==effectStates.get(t.guid),cameraChanged=camera!==cameraStates.has(t.guid);
            if(!renderChanged&&!lightChanged&&!effectsChanged&&!cameraChanged&&(a||!network))continue;
            if(!a&&(render||light||effects||camera||network)&&world.guids.has(t.guid))fail('worker visual GUID already in use');
            changes.push({t,a,render,light,effects,camera,renderChanged,lightChanged,effectsChanged,cameraChanged});
        }
        if(lightOrder.length!==nextLightStates.size)fail('invalid worker light order');
        const retireSkins=[];
        for(const [,a] of removed)if(a.getComponent('render')?.mesh.skinAsset)retireSkins.push(a);
        for(const change of changes){
            if(change.renderChanged&&change.a?.getComponent('render')?.mesh.skinAsset&&!change.render?.mesh.skinAsset)
                retireSkins.push(change.a);
        }
        const rebuild=hasRenderedOwners([...removed.map(([,a])=>a),...changes.filter(c=>c.renderChanged).map(c=>c.a).filter(Boolean)]);
        if((rebuild || retireSkins.length)&&(typeof renderer.resources?.deferReleases!=='function'||typeof renderer.rebuild!=='function'||typeof onError!=='function'||typeof renderer.device?.queue?.onSubmittedWorkDone!=='function'))fail('worker GPU retirement unavailable');
        let boundPoses, boundMorphs, nextVisualOffset, nextFloats, stagedRigs;
        try{
            if (targets.some(t => !liveGuids.has(t.guid) && (t.animator || renderAssets.get(t.render?.mesh)?.asset.skinAsset))) {
                stagedRigs = stageAnimations(targets, changes, byGuid, morphMap, stagedMirrors, rigs, weights);
            }
            const layout = deformationLayout(targets.length, byGuid, state.poses ?? [], state.morphs ?? [], morphMap);
            nextVisualOffset = layout.floats;
            nextFloats = layout.floats + (combinedInterpolation ? targets.length * 17 : 0);
            if (state.buffer !== undefined && (!(state.buffer instanceof ArrayBuffer) || state.buffer.byteLength !== nextFloats * 4)) {
                fail('invalid worker topology snapshot size');
            }
            const bound = bindDeformations(layout, lookup, rigs, weights, work);
            boundPoses = bound.poses;
            boundMorphs = bound.morphs;
            if(state.buffer!==undefined){
                const values=new Float32Array(state.buffer);
                validateMatrixPayload(values,targets.length*17,interpolatePoses,'invalid worker topology matrix');
                if(interpolatePoses&&(state.visual&&!combinedInterpolation||!Number.isSafeInteger(state.poseEpoch)||state.poseEpoch<0||current&&state.poseEpoch<current.poseEpoch))fail('invalid or stale pose epoch');
                const existingIndices=targets.flatMap((t,i)=>{const a=mirrorFor(t);return a?[[a,i*17,a.parent]]:[];});
                validateMatrices(state,values,existingIndices,plannedCameras,null,true);
                const frame=state.timing?.fixedFrame;
                if(!Number.isSafeInteger(frame)||frame<lastFrame||frame<0)fail('invalid or stale presentation snapshot');
                for(const [a,o,offset,count,skeleton,local,flag] of boundPoses){
                    const active=values[o]===1;
                    if(active)renderer.skinning.validateExternalPose(a,values.subarray(offset,offset+count),frame,interpolatePoses?sampleSerial+1:0);
                    if(interpolatePoses)validateLocalInterpolation(values,skeleton,o,local,flag);
                }
                for(const [m,o,offset,count] of boundMorphs)if(values[o]===1)m.validateExternalWeights(values.subarray(offset,offset+count),frame,interpolatePoses?sampleSerial+1:0);
                if(combinedInterpolation){
                    const sampled=validateCombinedPayload(state,values,targets.length*17,nextVisualOffset,true);
                    if(sampled)validateCameraData(state.visualCamera);
                }
            }
        }catch(error){
            for (const actor of stagedMirrors.values()) actor.destroy();
            throw error;
        }
        // All references, identities and matrices are checked before mutating owners.
        for(const guid of next)issuedGuids.add(guid);
        for (const [guid, actor] of stagedMirrors) {
            mirrors.set(guid, actor);
            owners.push(actor);
        }
        if (stagedRigs) {
            for (const [guid, rig] of stagedRigs) authoredRigs.set(guid, rig);
            for (const [key, record] of morphMap) authoredMorphs.set(key, record);
        }
        if (retireSkins.length)renderer.resources.deferReleases(()=>{
            for(const a of retireSkins)releaseSceneMesh(a);
        },onError);
        for(const [key,record] of authoredMorphs)if(!next.has(record.root))authoredMorphs.delete(key);
        for(const guid of authoredRigs.keys())if(!next.has(guid))authoredRigs.delete(guid);
        for(const [guid,a] of removed){if(!a.destroyed){onRemove?.(a);audioMatrices.delete(a);a.destroy();}mirrors.delete(guid);}
        if(removed.length){
            for(let i=owners.length-1;i>=0;i--)if(owners[i].destroyed)owners.splice(i,1);
            for(let i=audioActors.length-1;i>=0;i--)if(audioActors[i].a.destroyed)audioActors.splice(i,1);
        }
        for(const {t,a:existing,render,light,effects,camera,renderChanged,lightChanged,effectsChanged,cameraChanged} of changes){
            const a = existing ?? stagedMirrors.get(t.guid) ?? world.createActant(t.name, true, {guid: t.guid});
            if (!existing && !stagedMirrors.has(t.guid)) {
                owners.push(a);
                mirrors.set(t.guid, a);
                a.setEnabled(false);
            }
            if (renderChanged && !stagedMirrors.get(t.guid)?.getComponent('render')) {
                // Retire skinned GPU outputs only after submitted work completes.
                // retireSkins owns that release; component removal must not
                // destroy a resource still referenced by the GPU.
                a.removeComponent('render');
                if (render) a.addComponent('render', render);
            }
            if(lightChanged){
                const c=a.getComponent('light');
                if(!light)a.removeComponent('light');
                else if(!c)a.addComponent('light',light);
                else if(JSON.stringify(componentData('light',c,()=>{},true))!==JSON.stringify(light)){
                    for(const key of Object.keys(schemas.light))if(!Object.hasOwn(light,key))delete c[key];
                    a.updateComponent('light',light);
                }
            }
            if(effectsChanged)for(const type of workerEffectTypes){
                const current=a.getComponent(type),next=effects?.[type];
                if(!next){if(current)a.removeComponent(type);continue;}
                if(!current){a.addComponent(type,next);continue;}
                if(JSON.stringify(componentData(type,current,()=>{},true))===JSON.stringify(next))continue;
                for(const key of Object.keys(schemas[type]))if(!Object.hasOwn(next,key))delete current[key];
                a.updateComponent(type,next);
            }
            if(cameraChanged){if(camera)a.addComponent('camera',{enabled:false});else a.removeComponent('camera');}
        }
        // Preserve the producer's light registration order (light priority is
        // observable when the renderer's light budget is saturated).
        if(lightOrder.length>1){
            const ordered=lightOrder.map(guid=>mirrors.get(guid).getComponent('light')),set=new Set(ordered);
            const actual=[...world.components.get('light')].filter(c=>set.has(c));
            if(actual.some((c,i)=>c!==ordered[i]))for(const c of ordered){world.unregister('light',c);world.register('light',c);}
        }
        renderStates.clear();for(const [guid,signature] of nextRenderStates)renderStates.set(guid,signature);
        lightStates.clear();for(const [guid,signature] of nextLightStates)lightStates.set(guid,signature);
        effectStates.clear();for(const [guid,signature] of nextEffectStates)effectStates.set(guid,signature);
        cameraStates.clear();for(const guid of nextCameraStates)cameraStates.add(guid);
        indices=targets.flatMap((t,i)=>{const a=mirrorFor(t);return a?[[a,i*17,a.parent]]:[];});
        poseIndices=boundPoses;morphIndices=boundMorphs;
        matrixFloats=targets.length*17;snapshotFloats=nextFloats;visualMatrixOffset=nextVisualOffset;
        resetSnapshotHistory();
        liveGuids=next;topologyRevision=state.topologyRevision;
        // No image is needed to retire obsolete instance memberships. New owners
        // stay disabled until a matching snapshot publishes their matrices.
        if(rebuild)retireBatches(onError);
        return removed.length;
    }
    // Audio carries authoritative world matrices separately from interpolated graphics.
    // A poll without a presentation must not dirty the renderer's transforms.
    function applyAudio(state){
        if(closed||!indices||!remoteAudio||!Array.isArray(state)||state.length>MAX_ACTANTS)fail('invalid worker audio sample');
        if(!state.length&&!audioActors.length)return [];
        // Dynamic audio uses the existing exact audio sample as its roster.
        // Validate every identity and descriptor before touching any mirrors.
        const byGuid=new Map(audioActors.map(owner=>[owner.a.guid,owner])),seen=new Set();
        const next=state.map(entry=>{
            fields(entry,['guid','active','matrix','components','stopRevision']);
            const owner=byGuid.get(entry.guid),a=owner?.a??mirrors.get(entry.guid);
            if(!validGuid(entry.guid)||seen.has(entry.guid)||typeof entry.active!=='boolean'||!Number.isSafeInteger(entry.stopRevision)||entry.stopRevision<(owner?.stopRevision??0)||!plain(entry.components))fail('invalid worker audio identity');
            if(!liveGuids.has(entry.guid)||a?.destroyed||!a&&world.guids.has(entry.guid))fail('invalid worker audio identity');
            const types=Object.keys(entry.components);
            if(!types.length||types.some(type=>!workerAudioTypes.includes(type)))fail('invalid worker audio components');
            seen.add(entry.guid);
            const matrix=vector(entry.matrix,16),components=types.map(type=>[type,componentData(type,entry.components[type],()=>fail('unexpected worker audio asset'),false)]);
            return {owner,a,guid:entry.guid,types,active:entry.active,matrix,components,stopRevision:entry.stopRevision};
        });
        const stopped=[];
        // Keep audio-only mirrors until logical retirement, so a component can
        // be removed and added without reissuing the Actant identity.
        for(const owner of audioActors)if(!seen.has(owner.a.guid)){
            for(const type of owner.types)owner.a.removeComponent(type);
            audioMatrices.delete(owner.a);stopped.push(owner.a);
        }
        audioActors.length=0;audioMatrices.clear();
        for(const {owner, a:existing,guid,types,active,matrix,components,stopRevision} of next){
            const a=existing??world.createActant('Remote audio',true,{guid});
            if(!existing){owners.push(a);mirrors.set(guid,a);}
            if(owner){
                if(stopRevision!==owner.stopRevision||owner.types.includes('audioSource')&&!types.includes('audioSource'))stopped.push(a);
                for(const type of owner.types)if(!types.includes(type))a.removeComponent(type);
                owner.stopRevision=stopRevision;owner.types=types;
            }
            audioActors.push(owner??{a,types,stopRevision});
            if(a.enabled!==active)a.setEnabled(active);
            audioMatrices.set(a,matrix);
            for(const [type,data] of components){
                const c=a.getComponent(type);
                if(!c){a.addComponent(type,data);continue;}
                for(const key of Object.keys(schemas[type]))if(!Object.hasOwn(data,key))delete c[key];
                Object.assign(c,data);
            }
        }
        return stopped;
    }
    function validateMatrices(snapshot,values,matrixIndices=indices,plannedCameras=null,changes=null,finiteChecked=false){
        if(closed||!indices||renderer.disposed||!validRoot())fail('presentation unavailable');
        // Validate the complete relevant state before publishing any visual changes.
        if(changes)changes.length=0;
        const view=snapshot.camera,camera=view===null?null:mirrors.get(view?.guid);
        let activeCamera=plannedCameras?plannedCameras.has(view?.guid)&&values[plannedCameras.get(view.guid)]===1:false;
        let checkedRender=false,lastMesh,lastMaterial;
        for(let i=0;i<matrixIndices.length;i++){
            const entry=matrixIndices[i],a=entry[0],o=entry[1],parent=entry[2],active=values[o],render=a.getComponent('render');
            if(a.destroyed||a.parent!==parent||(active!==0&&active!==1))fail('invalid presentation matrix or owner');
            if(!plannedCameras&&a===camera&&active===1)activeCamera=true;
            let matrixChanged=false;
            if(active===1&&(!finiteChecked||changes)){
                const old=a.transform.matrixOverride;
                matrixChanged=!!changes&&!old;
                for(let k=0;k<16;k++){
                    const v=values[o+1+k];if(!finiteChecked&&!Number.isFinite(v))fail('invalid presentation matrix or owner');
                    if(changes&&!matrixChanged&&v!==old[k])matrixChanged=true;
                    if(finiteChecked&&matrixChanged)break;
                }
            }
            // Consecutive instances commonly share the same renderer resources.
            // Reuse validation only within this synchronous publication, never
            // across snapshots (a resource may be retired between them).
            if(render&&(!checkedRender||render.mesh!==lastMesh||render.material!==lastMaterial)){
                if(!renderer.meshes.has(render.mesh)||!renderer.materials.has(render.material))fail('presentation render resource released');
                lastMesh=render.mesh;lastMaterial=render.material;checkedRender=true;
            }
            if(changes&&(matrixChanged||a.enabled!==(active===1)))changes.push(matrixChanged?i+1:-(i+1));
        }
        if(view!==null&&(!activeCamera||!plannedCameras&&!camera?.getComponent('camera')))fail('invalid presentation camera');
        if (view === null) return noCamera;
        return {camera,projection:validateCameraData(view),view};
    }
    // A combined visual payload has the same owner, flags and projection as
    // the exact sample. Validate its separate target/data, not the owner roster twice.
    function validateCameraData(view){
        if(view===null)return null;
        if(!Array.isArray(view.target)||view.target.length!==3||!view.target.every(Number.isFinite))fail('invalid presentation camera');
        fields(view.projection,['near','far','fov']);
        const projection=componentData('camera',{enabled:true,...view.projection},()=>{},false);
        if(![projection.near,projection.far,projection.fov].every(Number.isFinite))fail('invalid presentation camera projection');
        return projection;
    }
    function validatePublication(snapshot,values,sample,finiteChecked=false){
        const view=validateMatrices(snapshot,values,indices,null,publicationChanges,finiteChecked),frame=snapshot.timing.fixedFrame;
        for (const row of poseIndices) if (values[row[1]] === 1) {
            renderer.skinning.validateExternalPose(row[0], row.networkView ?? values.subarray(row[2], row[2]+row[3]), frame, sample);
        }
        for (const row of morphIndices) if (values[row[1]] === 1) {
            row[0].validateExternalWeights(row.networkView ?? values.subarray(row[2], row[2]+row[3]), frame, sample);
        }
        return view;
    }
    function publish(snapshot,values,sample=0,validated=null){
        const {camera,projection,view}=validated??validatePublication(snapshot,values,sample),frame=snapshot.timing.fixedFrame;
        for (const row of morphIndices) if (values[row[1]] === 1) {
            row[0].publishExternalWeights(row.networkView ?? values.subarray(row[2], row[2]+row[3]), frame, sample);
        }
        const groups = poseIndices.length > 1 ? poseGroups : null;
        groups?.clear();
        for (const row of poseIndices) if (values[row[1]] === 1) {
            renderer.skinning.publishExternalPose(row[0], row.networkView ?? values.subarray(row[2], row[2]+row[3]), frame, sample, groups);
        }
        groups?.clear();
        for(const change of publicationChanges){
            const [a,o]=indices[Math.abs(change)-1],active=values[o]===1;
            if(a.enabled!==active)a.setEnabled(active);
            if(active&&change>0)a.transform.setLocalMatrix(values,o+1);
        }
        publicationChanges.length=0;
        if(camera){const c=camera.getComponent('camera');Object.assign(c,projection,{target:view.target.slice()});}
        lastFrame=frame;return camera;
    }
    function sameView(a,b){
        if(!a||!b)return a===b;
        return a.guid===b.guid&&Array.isArray(a.target)&&a.target.length===3&&a.target.every((v,i)=>v===b.target[i])&&a.projection?.near===b.projection.near&&a.projection?.far===b.projection.far&&a.projection?.fov===b.projection.fov;
    }
    function accept(snapshot,alpha){
        if(closed||!indices||renderer.disposed)fail('presentation unavailable');
        if(snapshot?.topologyRevision!==topologyRevision)fail('worker topology must be reconciled before snapshot');
        const frame=snapshot?.timing?.fixedFrame,buffer=snapshot?.buffer;
        if(!Number.isSafeInteger(frame)||frame<0||frame<lastFrame||!(buffer instanceof ArrayBuffer)||buffer.byteLength!==snapshotFloats*4)fail('invalid or stale presentation snapshot');
        const values=new Float32Array(buffer);
        const changed=originChanged(snapshot);
        if(!interpolatePoses){
            if(changed){
                validatePublication(snapshot,values,0);
                syncOrigin(snapshot);
            }
            return publish(snapshot,values);
        }
        const epoch=snapshot.poseEpoch;
        if(snapshot.visual&&!combinedInterpolation||!Number.isSafeInteger(epoch)||epoch<0||current&&epoch<current.poseEpoch)fail('invalid or stale pose epoch');
        validateMatrixPayload(values,matrixFloats,true,'invalid interpolation matrix');
        for(const [,o,,,skeleton,local,flag] of poseIndices)validateLocalInterpolation(values,skeleton,o,local,flag,current?.values);
        const sampled=validateCombinedPayload(snapshot,values,matrixFloats,visualMatrixOffset,combinedInterpolation),visual=sampled!==null;
        if(visual)validateCameraData(snapshot.visualCamera);
        if(changed){
            validatePublication(snapshot,values,sampleSerial+1,true);
            syncOrigin(snapshot);
        }
        const sameFrame=current&&frame===current.timing.fixedFrame,sameEpoch=sameFrame&&epoch===current.poseEpoch;
        // An edit or origin shift advances the authoritative pose epoch even
        // when the fixed simulation frame is paused. Only the same identity
        // (fixedFrame, poseEpoch) must reproduce an identical exact snapshot.
        if(sameEpoch&&(!sameView(snapshot.camera,current.camera)||
            !equalRange(values,0,current.values,0,visualMatrixOffset)))
            fail('conflicting exact presentation snapshot');
        // Validate the exact authoritative state, but do not publish an
        // intermediate pose that a live capture immediately overwrites.
        const checked=validatePublication(snapshot,values,sampleSerial+1,true);
        const exact=alpha===undefined?null:checked;
        const camera=exact?null:publish(snapshot,values,sampleSerial+1,checked);
        if(!exact)sampleSerial++;
        if(!sameEpoch){
            const next=previous??{values:new Float32Array(snapshotFloats)};
            next.values.set(values);next.timing={fixedFrame:frame};next.poseEpoch=epoch;
            next.camera=snapshot.camera===null?null:{guid:snapshot.camera.guid,target:snapshot.camera.target.slice(),projection:{...snapshot.camera.projection}};
            previous=current;current=next;
        }else if(combinedInterpolation)current.values.set(values.subarray(visualMatrixOffset),visualMatrixOffset);
        if (combinedInterpolation) {
            current.visual = visual;
            current.alpha = snapshot.alpha;
            if (visual && snapshot.visualCamera) {
                // Each history slot owns its camera cache; never share between
                // previous and current epochs or allocate in the hot path.
                const camera = current.visualCamera ?? (current.visualCamera = {
                    guid: '',
                    target: [0, 0, 0],
                    projection: { near: 0.1, far: 1000, fov: 60 }
                });
                const source = snapshot.visualCamera;
                camera.guid = source.guid;
                camera.target[0] = source.target[0];
                camera.target[1] = source.target[1];
                camera.target[2] = source.target[2];
                camera.projection.near = source.projection.near;
                camera.projection.far = source.projection.far;
                camera.projection.fov = source.projection.fov;
            } else {
                current.visualCamera = null;
            }
        }
        return exact?sampleInternal(alpha,{snapshot,values,validated:exact}):camera;
    }
    // Only the network consumer owns this history. Sample into scratch so
    // neither visual smoothing nor prediction can mutate the delta base.
    function sampleNetwork(snapshot, alpha) {
        if (closed || !indices || localOffset < 0 || !(alpha >= 0 && alpha <= 1) ||
            snapshot.topologyRevision !== topologyRevision || snapshot.values.length !== snapshotFloats ||
            snapshot.timing.fixedFrame < lastFrame) fail('invalid network presentation');
        if (snapshot.timing.fixedFrame !== lastFrame) {
            const next = previous;
            previous = current;
            current = next;
            current.set(snapshot.values);
            havePair = previous[localOffset] === 1;
        }
        scratch.set(current);
        if (havePair && alpha < 1) {
            for (let o = 0; o < matrixFloats; o += 17) {
                if (o !== localOffset && previous[o] === 1 && current[o] === 1) {
                    PhysicsPresentation.samplePosition(scratch, previous, current, alpha, o+13);
                }
            }
        }
        for (let i = 0; i < 3; i++) {
            scratch[localOffset + 13 + i] = network.prediction.position[i] + network.prediction.visualErrorOffset[i];
        }
        return publish(snapshot, scratch, ++sampleSerial);
    }
    function apply(snapshot){return accept(snapshot);}
    function applyAndSample(snapshot,alpha){
        if(!Number.isFinite(alpha)||alpha<0||alpha>1)fail('invalid interpolation fraction');
        return accept(snapshot,alpha);
    }
    // Presentation-only sample. The caller supplies a fraction; no timer,
    // extrapolation, additional worker request or clip evaluation occurs here.
    function sampleInternal(alpha,exact=null){
        if(!interpolatePoses||!current||closed)fail('consumer pose interpolation unavailable');
        if(!Number.isFinite(alpha)||alpha<0||alpha>1)fail('invalid interpolation fraction');
        // Combined mode must use the producer's fraction; its matrices were
        // sampled with the existing motion/teleport safeguards, not matrix lerp.
        const motion=combinedInterpolation&&current.visual&&alpha===current.alpha;
        const consecutive=alpha<1&&previous&&current.timing.fixedFrame===previous.timing.fixedFrame+1&&current.poseEpoch===previous.poseEpoch;
        let compatible=consecutive&&!motion&&sameView(current.camera,previous.camera)&&equalRange(current.values,0,previous.values,0,matrixFloats);
        if(motion&&consecutive){
            compatible=true;
            for(let o=0;o<matrixFloats;o+=17){
                if(current.values[o]!==previous.values[o]){compatible=false;break;}
                // Changed exact matrix without a producer visual correction:
                // conservatively snap (absolute setters, cuts, unknown motion).
                if(!equalRange(current.values,o+1,previous.values,o+1,16)&&equalRange(current.values,o+1,current.values,visualMatrixOffset+o+1,16)){compatible=false;break;}
            }
        }
        const pair=consecutive&&compatible&&(!combinedInterpolation||motion);

        let values=current.values,interpolatedRigs=0,view=current;
        if(pair){
            values=scratch??(scratch=new Float32Array(snapshotFloats));values.set(current.values);
            blended.clear();
            for(const [,o,offset,count,skeleton,local,flag,work] of poseIndices){
                if(values[o]!==1||values[flag]!==1)continue;
                if(!equalRange(previous.values,local,current.values,local,flag-local)&&!interpolatePosePalette(skeleton,previous.values.subarray(local,flag),current.values.subarray(local,flag),alpha,values.subarray(offset,offset+count),work))continue;
                if(alpha===0)values.set(previous.values.subarray(offset,offset+count),offset);
                blended.add(o);interpolatedRigs++;
            }
            for(const [,o,offset,count] of morphIndices)if(blended.has(o))for(let j=offset;j<offset+count;j++)values[j]=previous.values[j]*(1-alpha)+current.values[j]*alpha;
            if(motion&&(interpolatedRigs||!poseIndices.length)){values.set(current.values.subarray(visualMatrixOffset),0);view={...current,camera:current.visualCamera};}
        }
        const camera=exact&&!pair?publish(exact.snapshot,exact.values,sampleSerial+1,exact.validated):publish(view,values,sampleSerial+1);sampleSerial++;
        return {camera,interpolatedRigs};
    }
    function sample(alpha){return sampleInternal(alpha);}
    return {
        simulationDocument,
        usesRenderAsset:id=>renderAssets.has(id),
        get simulationOptions(){
            return simulationOptions;
        },
        bindTargets,
        syncOrigin,
        get originRevision(){return originRevision;},
        apply,
        reconcileTopology,
        ...(deferredPrefabs.length?{stagePrefab}:{}),
        ...(remoteAudio?{applyAudio,audioMatrices}:{}),
        ...(network ? {applyAndSample:sampleNetwork} : interpolatePoses ? {sample,applyAndSample} : {}),
        dispose,
        get mirrorCount(){
            return mirrors.size;
        }
    };
}
