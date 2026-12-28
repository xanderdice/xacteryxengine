import {worldFields,resolveChunkSize} from '../streaming/world-grid.js';
import {occlusionFields,readBake} from '../renderer/visibility-cells.js';
import {assetIdValid} from '../assets/asset-input.js';
import {freezeSchema,fieldValid,choice,number,manual} from './settings-schema.js';
import {applyGeometryLOD,geometryProcessField} from '../renderer/lod-quality.js';
import {backgroundFields,lightingFields,weatherFields,atmosphereFields,applyEnvironmentSettings} from '../renderer/environment.js';
import {fogFields,fogPreset} from '../renderer/fog.js';
import {windFields} from '../renderer/wind.js';
import {physicsFields} from '../physics/physics.js';
import {renderingFields,applyRenderingSettings,giFields} from '../renderer/post-presets.js';
import {adaptiveQualityFields} from '../renderer/adaptive-quality.js';
import {shadowFields} from '../renderer/shadows.js';
import {volumeFields} from '../renderer/volumetric.js';
import {lightmappingFields} from '../renderer/material-policy.js';

// Scene owns composition, persistence and cross-system invariants, not effect defaults.
export const sceneSettingsSchema=freezeSchema({
    environment:{background:backgroundFields,lighting:lightingFields,atmosphere:atmosphereFields,fog:fogFields,weather:weatherFields,wind:windFields},
    world:worldFields,
    occlusion:occlusionFields,
    physics:physicsFields,
    rendering:{
        ...renderingFields,
        geometryLOD:{
            mode:choice('auto',['auto','baked-only','off']),
            processPreset:geometryProcessField,
            errorPixels:manual(number(3,.5,16)),
            impostorPixels:manual(number(24,2,256)),
            impostors:{value:true}
        }
    },
    shadows:shadowFields,
    globalIllumination:giFields,
    volumetricLighting:volumeFields,
    lightmapping: {
        ...lightmappingFields,
        bakedLightmaps: {value: {}, hidden: true}
    }
});
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
function readBakedLightmaps(input) {
    if (!plain(input)) throw Error('Invalid bakedLightmaps map');
    const sources = new Set();
    const result = {};
    for (const packageId of Reflect.ownKeys(input)) {
        const sourceId = input[packageId];
        if (!assetIdValid(packageId) || !assetIdValid(sourceId) || packageId === sourceId || sources.has(sourceId)) {
            throw Error('Invalid or duplicate bakedLightmaps association');
        }
        sources.add(sourceId);
        result[packageId] = sourceId;
    }
    return result;
}

function read(schema,input,path){
    if(!plain(input)||Object.keys(input).some(k=>!Object.hasOwn(schema,k)))throw Error('Invalid scene settings '+path);
    if (schema === fogFields && input.processPreset && input.processPreset !== 'global' &&
        (input.start === undefined || input.density === undefined)) {
        const defaults = fogPreset(input.mode, input.processPreset);
        input = {density:defaults.density, start:defaults.start, ...input};
    }
    const out={};
    for(const key of Object.keys(schema)){
        const d=schema[key];
        const value=input[key]??d.value,name=path+'.'+key;
        if(Object.hasOwn(input,key)&&input[key]===null)throw Error('Invalid scene setting '+name);
        if(!Object.hasOwn(d,'value')){out[key]=read(d,input[key]??{},name);continue;}
        if (d === sceneSettingsSchema.lightmapping.bakedLightmaps) {
            out[key] = readBakedLightmaps(Object.hasOwn(input, key) ? input[key] : d.value);
            continue;
        }
        if(d.assetKind?value!==''&&!assetIdValid(value):!fieldValid(d,value))throw Error('Invalid scene setting '+name);
        out[key]=Array.isArray(value)?value.slice():value;
    }return out;
}
export function sceneSettings(input={}){
    // 0.10.21 stored a per-scene ceiling. Project Quality now owns the scale;
    // accept valid old files without reviving a second resolution authority.
    if(plain(input?.rendering)&&Object.hasOwn(input.rendering,'resolutionScale')){
        const {resolutionScale,...rendering}=input.rendering;
        if(!fieldValid(adaptiveQualityFields.resolutionScale,resolutionScale))throw Error('Invalid scene setting settings.rendering.resolutionScale');
        input={...input,rendering};
    }
    // Read old scenes without keeping a second authority for shadow activation.
    if(plain(input?.rendering)&&Object.hasOwn(input.rendering,'shadows')){
        const {shadows,...rendering}=input.rendering;if(typeof shadows!=='boolean')throw Error('Invalid legacy shadow setting');
        input={...input,rendering,shadows:input.shadows??{enabled:shadows}};
    }
    const env=input?.environment;
    if(plain(env?.background)&&Object.hasOwn(env.background,'videoUpdateHz')){
        const {videoUpdateHz,...background}=env.background;
        if(!plain(env)||Object.hasOwn(env,'lighting')&&!plain(env.lighting)||!fieldValid(lightingFields.videoUpdateHz,videoUpdateHz))throw Error('Invalid legacy video update frequency');
        input={...input,environment:{...env,background,lighting:{videoUpdateHz,...env.lighting}}};
    }
    const out=read(sceneSettingsSchema,input,'settings');
    if(out.occlusion.bake)readBake(out.occlusion.bake);
    if(out.rendering.autoExposure.max<out.rendering.autoExposure.min)throw Error('Invalid auto exposure interval');
    if(out.environment.fog.end<=out.environment.fog.start)throw Error('Invalid fog interval');
    if(out.environment.background.type==='procedural'&&out.environment.background.asset)throw Error('Procedural background cannot use an HDR asset');
    if(['hdr','video'].includes(out.environment.background.type)&&!out.environment.background.asset)throw Error('HDR background requires an asset');
    const l=out.environment.lighting;
    if(l.source==='asset'&&!l.asset)throw Error('Independent IBL requires an asset');
    if(l.source!=='asset'&&l.asset)throw Error('Unexpected independent IBL asset');
    return out;
}
export function validateSceneSettingsAssets(settings, assets, paths = null) {
    for (const [packageId, sourceId] of Object.entries(settings.lightmapping.bakedLightmaps)) {
        if (paths) {
            if (!/\.wglm$/i.test(paths.get(packageId)) || !/\.glb$/i.test(paths.get(sourceId))) {
                throw Error('Expected a .wglm package and a .glb source');
            }
        } else if (assets?.get(sourceId)?.lightmapPackage !== packageId) {
            throw Error('Missing baked lightmap package for ' + sourceId);
        }
    }
    if (paths) return;
    const id=settings.environment.background.asset;
    if(id&&assets?.get(id)?.kind!=='environmentHDR')throw Error('Missing HDR environment asset '+id);
    if(id&&settings.environment.background.type!=='solid'&&((settings.environment.background.type==='video')!==(assets.get(id).videoSource!==undefined)))throw Error('Environment source type mismatch');
    const lighting=settings.environment.lighting.asset;
    if(lighting&&(assets?.get(lighting)?.kind!=='environmentHDR'||assets.get(lighting).videoSource!==undefined))throw Error('Independent IBL requires a static environment asset');
}
// Main owns GPU settings; the headless Worker only consumes physics.
export function applySceneSettings(engine,input={},assets=new Map()){
    return applyValidatedSceneSettings(engine,sceneSettings(input),assets);
}
// Internal consumers have already validated the document.
export function applyValidatedSceneSettings(engine,s,assets){
    const r=engine.renderer;
    if(r?.environment){
        validateSceneSettingsAssets(s,assets);
        applyEnvironmentSettings(r,s.environment,assets);
        applyRenderingSettings(r,s.rendering,s.globalIllumination,s.volumetricLighting);
        if(r.lod){
            r.sceneGeometryLOD={...s.rendering.geometryLOD};
            applyGeometryLOD(r);
        }
        if(r.impostors)r.impostors.enabled=s.rendering.geometryLOD.mode!=='off'&&s.rendering.geometryLOD.impostors;
        if(r.shadows.configureQuality)r.shadows.configureQuality(s.shadows);else r.shadows.enabled=s.shadows.enabled;
        r.bakingLights=s.lightmapping.bakingLights;
        const size=resolveChunkSize(s.world,r.projectChunkSize);
        engine.visualStreaming?.applyWorld?.(s.world,size);
        r.worldChunkSize=size;
        r.occlusion?.configure?.(s.occlusion,s.world,size);
    }
    engine.worldSettings=s.world;
    if(engine.physics)engine.physics.gravity=s.physics.gravity.slice();
    return s;
}
