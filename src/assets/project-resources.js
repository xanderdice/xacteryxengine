import {parseAnimGraph,compileAnimGraph} from '../animation/anim-graph.js';

// Preserve the authored document for the Worker wire format; compiled Maps are not JSON.
const graphDocuments = new WeakMap();
export function animationGraphDocument(graph) { return graphDocuments.get(graph); }
import { lodSourceHash, lodArtifactIdentity, serializeLODArtifact, deserializeLODArtifact } from './lod-artifact.js';
import {splatFormat} from './gaussian-splat.js';
import {environmentCubeDocument,isEnvironmentAsset,isEnvironmentFaceAsset,isEnvironmentCubeAsset,isEnvironmentVideoAsset} from './environment-document.js';
import {prepareEnvironmentHDRStream, prepareEnvironmentImages, releaseEnvironmentSky, releaseEnvironmentIBL, iblSize, lightingFields, IBL_SIZES} from '../renderer/environment.js';
import { renderDocuments, referencedAssets } from '../core/scene-references.js';
import { loadRasterTexture, materialMapColorSpace } from './glb.js';
import { releaseGLBResources } from './glb-instances.js';
import { materialSnapshot, createAuthoredMaterial, textureMime, isMaterialAsset, sameMaterialMaps } from './material-document.js';
import { CooperativeWork } from '../core/cooperative-work.js';
import { materialUsesTexture } from '../gpu/resources.js';
import { isAudioAsset } from '../audio/audio.js';
import { LEGACY_ASSET_LIMIT, ASSET_LIMIT } from './asset-input.js';
import {sceneSettings, validateSceneSettingsAssets} from '../core/scene-settings.js';
import {boxGeometry,sphereGeometry,capsuleGeometry} from '../renderer/geometry.js';

export function createBuiltinAssets(renderer){
    return new Map([['box',renderer.createMesh(boxGeometry())],['sphere',renderer.createMesh(sphereGeometry())],['capsule',renderer.createMesh(capsuleGeometry())],['matte',renderer.createMaterial({roughness:.65})]]);
}
export function encodeAsset(bytes){let result='';for(let i=0;i<bytes.length;i+=32768)result+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(result);}
export function decodeAsset(text){const data=atob(text);return Uint8Array.from(data,c=>c.charCodeAt(0));}
export const assetBytes=file=>file.bytes??decodeAsset(file.base64);
export async function hudImage(read,id,signal){
    const file=await read(id,LEGACY_ASSET_LIMIT,signal),mime=textureMime(file.path);
    if(!mime||mime==='image/ktx2')throw Error('HUD requires a raster image');
    signal?.throwIfAborted();const url=URL.createObjectURL(new Blob([assetBytes(file)],{type:mime}));
    return {url,release:()=>URL.revokeObjectURL(url)};
}
// Keep the actual importer ownership alive, without rendering its template root.
// All authored instances reference the same engine-owned meshes and materials.
export function environmentLoadOptions(settings,id){
    const b=settings?.environment?.background,l=settings?.environment?.lighting;
    return {includeSky:b?.asset===id&&b.type!=='solid',lighting:l};
}
export class ProjectResources {
    constructor(engine,builtins,read,modelLinks=async()=>[],{textureCache=null,lodProvider=null,lodMode='auto',lodProfile='balanced'}={}){this.lodProvider=lodProvider;this.lodMode=lodMode;this.lodProfile=lodProfile;this.textureCache=textureCache;this.engine=engine;this.assets=new Map(builtins);this.read=read;this.modelLinks=modelLinks;this.loaded=new Map();}
    async prepareEnvironmentSettings(settings,signal){
        const retained=new Set(this.loaded.keys());
        try{for(const id of new Set([settings.environment.background.asset,settings.environment.lighting.asset]))if(id)await this.load(id,{...environmentLoadOptions(settings,id),signal});}
        catch(error){this.releaseExcept(retained);throw error;}
    }
    // A paused scene can still own the old atlas while the next scene loads.
    // Detach its handles transactionally and retire it only after the GPU fence.
    finishReplacements(replaced, commit) {
        for (const {item, entries} of replaced) {
            if (commit) {
                item.model.destroy();
                continue;
            }
            const next = this.loaded.get(item.id);
            if (next) {
                next.model.destroy();
                for (const key of next.keys) this.assets.delete(key);
            }
            this.loaded.set(item.id, item);
            for (const [key, value] of entries) this.assets.set(key, value);
        }
        replaced.length = 0;
    }

    async prepare(document, session = null, signal, {replacements = null, prefab = false} = {}) {
        const replaced = replacements ?? [];
        const retained=new Set(this.loaded.keys()),staged=[];
        try{
            if(session)for(const {id,document:recipe} of document.assets??[]){
                const item=this.loaded.get(id);if(item?.kind!=='material'||!recipe||JSON.stringify(item.document)===JSON.stringify(recipe))continue;
                const file=await this.read(id,LEGACY_ASSET_LIMIT,signal),next=materialSnapshot(JSON.parse(new TextDecoder().decode(assetBytes(file))));
                if(JSON.stringify(next)!==JSON.stringify(recipe))throw Error('Material changed during scene load; reopen scene');
                staged.push([id,item,await this.buildMaterial(next,item,key=>this.read(key,Infinity,signal),signal)]);
            }
            const settings = sceneSettings(document.settings);
            const packages = new Map();
            for (const [packageId, sourceId] of Object.entries(settings.lightmapping.bakedLightmaps)) {
                packages.set(sourceId, packageId);
            }
            const ids = referencedAssets(document, {includeAudio: false, includeScripts: false, includeBakeSources: false});
            for (const sourceId of packages.keys()) ids.add(sourceId);
            for (const node of document.version === 2 ? Object.values(document.entities ?? {}) : document.nodes ?? []) {
                const animator = document.version === 2 ? node.components?.animator : node.components?.find(c => c.type === 'animator')?.data;
                if (animator?.graph) ids.add(animator.graph);
            }
            for (const id of ids) {
                const item = this.loaded.get(id);
                // A prefab borrows the active scene's mesh handles. Only a scene
                // transition may change the atlas while renderers still use it.
                if (prefab && item?.kind === 'model') continue;
                const packageId = packages.get(id);
                if (item?.kind === 'model' && item.model.lightmapPackage !== packageId) {
                    const entries = item.keys.map(key => [key, this.assets.get(key)]);
                    replaced.push({item, entries});
                    for (const key of item.keys) this.assets.delete(key);
                    this.loaded.delete(id);
                }
                await this.load(id, {signal, packageId, ...environmentLoadOptions(settings, id)});
            }
        } catch (error) {
            for (const [, item, next] of staged) {
                releaseGLBResources(this.engine.renderer, [], [next.material], [], next.owner === item.owner ? null : next.owner);
            }
            this.finishReplacements(replaced, false);
            this.releaseExcept(retained);
            throw error;
        }
        if (!replacements) this.finishReplacements(replaced, true);
        for(const [id,item,next] of staged)this.commitMaterial(id,item,next,session);
        for(const render of renderDocuments(document))if(render?.material){const item=this.loaded.get(render.material.split(':')[0]);if(item?.aliases?.has(render.material))render.material=item.aliases.get(render.material);}
        return staged.length;
    }
    // Audio references are authored metadata, not resident renderer resources.
    async playAudio(actant,{signal,reuseActive=false}={}){
        signal?.throwIfAborted();
        const source=actant.getComponent('audioSource'),id=source?.clip,audio=this.engine.audio;
        if(!id||!source.enabled||!actant.active)throw Error('No active audio clip');
        await audio.unlock();signal?.throwIfAborted();
        if(actant.getComponent('audioSource')!==source||source.clip!==id||!source.enabled||!actant.active)throw Error('Audio target changed during load');
        // Immutable game packages may reuse an already-resident authored clip.
        // No new persistent PCM cache; native arbitrary AudioBuffers are excluded.
        if(reuseActive)for(const voice of audio.active.values())if(voice.authoredClip===id){
            const result=audio.play(actant,voice.source.buffer);result.authoredClip=id;return result;
        }
        const policy=this.engine.renderer.resourcePolicy,limit=Math.min(LEGACY_ASSET_LIMIT,policy.streamingSourceBudget());
        const file=await this.read(id,limit,signal);signal?.throwIfAborted();
        if(!isAudioAsset(file.path))throw Error('Expected an audio asset');
        const bytes=assetBytes(file);if(!bytes.length||bytes.byteLength>limit)throw Error('Audio exceeds source budget');
        const buffer=await audio.decode(bytes.byteOffset===0&&bytes.byteLength===bytes.buffer.byteLength?bytes.buffer:bytes.slice().buffer);
        signal?.throwIfAborted();
        if(actant.getComponent('audioSource')!==source||source.clip!==id||!source.enabled||!actant.active)throw Error('Audio target changed during load');
        const voice=audio.play(actant,buffer);if(voice)voice.authoredClip=id;return voice;
    }
    async buildMaterial(document,previous=null,read=this.read,signal){
        signal?.throwIfAborted();
        // Callers pass a validated render recipe, never a full authoring document.
        const r=this.engine.renderer,maps=document.maps??{},oldMaps=previous?.document.maps??{};
        // Parameter-only edits must not decode/upload unchanged maps again.
        if(previous&&sameMaterialMaps(maps,oldMaps)){
            return {kind:'material',document,material:createAuthoredMaterial(r,document,previous.textures),owner:previous.owner,textures:previous.textures};
        }
        const owner={},work=new CooperativeWork(this.engine),textures={},recipes=new Map(),abort=()=>work.abort(signal.reason);
        signal?.addEventListener('abort',abort,{once:true});
        try{
            for(const [slot,id] of Object.entries(maps)){
                const colorSpace=materialMapColorSpace(slot),normal=slot==='normalMap',key=`${id}:${colorSpace}:${normal}`;
                if(!recipes.has(key)){
                    const file=await read(id),mime=textureMime(file.path);
                    if(!mime)throw Error('Expected a supported texture asset');
                    const bytes=assetBytes(file);work.adjustInputBytes(bytes.byteLength);
                    let handle;
                    try{
                        const options={owner,colorSpace,normal,cache:this.textureCache?.(id,'image'),forceCompression:file.reimport===true};
                        if(mime==='image/ktx2')handle=await r.loadKTX2(bytes,options);
                        else handle=await loadRasterTexture(r,bytes,mime,options,work);
                        work.check();recipes.set(key,handle);
                    }finally{work.releaseInput();}
                }
                textures[slot]=recipes.get(key);
            }
            work.check();return {kind:'material',document,material:createAuthoredMaterial(r,document,textures),owner,textures};
        }catch(error){r.textureManager?.releaseOwner(owner,h=>materialUsesTexture(r.materials,h));throw error;}
        finally{signal?.removeEventListener('abort',abort);work.releaseInput();work.releaseDecoded();}
    }
    async prepareHDR(file,{signal,includeSky=true,includeIBL=true,profileSize=IBL_SIZES.at(-1)}={}){
        if(signal?.aborted){await file.stream?.cancel();signal.throwIfAborted();}if(!/\.hdr$/i.test(file.path)){await file.stream?.cancel();throw Error('Expected an HDR environment asset');}
        const renderer=this.engine.renderer,work=new CooperativeWork(this.engine),options={maxSourceBytes:ASSET_LIMIT,work,signal,renderer,includeSky,includeIBL,profileSize};
        if(file.stream)return prepareEnvironmentHDRStream(file.stream,IBL_SIZES.at(-1),options);
        const bytes=assetBytes(file);if(bytes.byteLength>(renderer.resourcePolicy?.streamingSourceBudget?.()??128*1048576))throw Error('HDR source exceeds import budget');
        const stream=new ReadableStream({start(controller){controller.enqueue(bytes);controller.close();}});
        return prepareEnvironmentHDRStream(stream,IBL_SIZES.at(-1),options);
    }
    async prepareEnvironment(file,{signal,includeSky=true,includeIBL=true,profileSize=IBL_SIZES.at(-1)}={}){
        if(/\.hdr$/i.test(file.path))return this.prepareHDR(file,{signal,includeSky,includeIBL,profileSize});
        if(!isEnvironmentAsset(file.path))throw Error('Expected environment image or cubemap asset');
        const renderer=this.engine.renderer,work=new CooperativeWork(this.engine),cube=isEnvironmentCubeAsset(file.path),size=IBL_SIZES.at(-1);
        let faces=null;if(cube){const bytes=assetBytes(file);if(bytes.byteLength>2*1048576)throw Error('Environment descriptor exceeds limit');faces=environmentCubeDocument(JSON.parse(new TextDecoder().decode(bytes))).faces;}
        if(cube)file=null;
        const read=async(name,signal)=>{
            if(!cube){const bytes=assetBytes(file);file=null;return bytes;}
            const source=await this.read(faces[name],ASSET_LIMIT,signal);
            if(!isEnvironmentFaceAsset(source.path))throw Error('Expected an image for cube face '+name);
            return assetBytes(source);
        };
        const environment=await prepareEnvironmentImages(read,size,{projection:cube?'cube':'panorama',renderer,work,signal,includeSky,includeIBL,profileSize});
        if(faces)environment.sourceAssets=Object.values(faces);return environment;
    }
    async load(id, {signal, forPreview = false, packageId, includeSky = true, lighting} = {}) {
        signal?.throwIfAborted();
        const item = this.loaded.get(id);
        if (item) {
            if (item.model?.lightmapPackage !== packageId) throw Error('Lightmap package mismatch for ' + id);
            return item;
        }
        const renderer = this.engine.renderer;
        let bakedLightmaps, maxInputBytes, packagePath;
        if (packageId !== undefined) {
            const budget = renderer.resourcePolicy.streamingSourceBudget();
            const sidecar = await this.read(packageId, Math.min(budget, 48 * 1048576), signal);
            packagePath = sidecar.path;
            bakedLightmaps = assetBytes(sidecar);
            maxInputBytes = budget - bakedLightmaps.byteLength;
            if (!bakedLightmaps.byteLength || maxInputBytes <= 0) throw Error('Invalid lightmap package or source budget');
        }
        const profileSize=renderer.device&&lighting?iblSize(lighting.processPreset??lightingFields.processPreset.value,renderer.resourcePolicy,lighting.cubeSize??lightingFields.cubeSize.value):IBL_SIZES.at(-1);
        let file = await this.read(id, maxInputBytes ?? Infinity, signal, {
            streamHDR: !bakedLightmaps, seekableGLB: !bakedLightmaps, seekableSplat: !bakedLightmaps
        });
        if (bakedLightmaps) {
            const settings = sceneSettings({lightmapping: {bakedLightmaps: {[packageId]: id}}});
            const paths = new Map([[packageId, packagePath], [id, file.path]]);
            validateSceneSettingsAssets(settings, null, paths);
            signal?.throwIfAborted();
        }
        if (/\.animgraph\.json$/i.test(file.path)) {
            const document = parseAnimGraph(new TextDecoder().decode(assetBytes(file)));
            const graph = compileAnimGraph(document);
            const dependencies = new Set();
            for (const layer of graph.layers) for (const state of layer.states.values()) {
                if (state.asset) dependencies.add(state.asset);
                for (const point of state.points ?? []) if (point.asset) dependencies.add(point.asset);
            }
            if (dependencies.has(id)) throw Error('Animation graph cannot reference itself');
            const retained = new Set(this.loaded.keys());
            try {
                for (const dependency of dependencies) await this.load(dependency, {signal});
            } catch (error) {
                this.releaseExcept(retained);
                throw error;
            }
            graphDocuments.set(graph, document);
            const entry = {kind:'animgraph', graph, dependencies};
            this.assets.set(id, graph);
            this.loaded.set(id, entry);
            return entry;
        }
        if(isEnvironmentVideoAsset(file.path)){
            if(!file.videoURL)throw Error('Expected seekable video URL, not asset bytes');
            const environment=await renderer.environment.prepareVideo(file.videoURL,{size:IBL_SIZES.at(-1),signal,dynamic:false});
            if(signal?.aborted){environment.producer.close();signal.throwIfAborted();}
            const item={kind:'environmentHDR',environment};this.assets.set(id,environment);this.loaded.set(id,item);return item;
        }
        if(isEnvironmentAsset(file.path)){
            const pending=this.prepareEnvironment(file,{signal,includeSky,profileSize});file=null;const environment=await pending;
            if(signal?.aborted){releaseEnvironmentSky(this.engine.renderer,environment);signal.throwIfAborted();}
            const reopen=async(signal,options)=>this.prepareEnvironment(await this.read(id,Infinity,signal,{streamHDR:true}),{signal,...options});
            environment.reopenSky=signal=>reopen(signal,{includeIBL:false});
            environment.reopenIBL=(profileSize,signal)=>reopen(signal,{includeSky:false,profileSize});
            environment.reopenCombined=(profileSize,signal)=>reopen(signal,{profileSize});
            if(environment.background&& !['native','not-required'].includes(environment.background.status))console.warn('Environment background uses IBL fallback',environment.background);
            const item={kind:'environmentHDR',environment};this.assets.set(id,environment);this.loaded.set(id,item);return item;
        }
        signal?.throwIfAborted();
        const format=splatFormat(file.path);
        if(format){
            const asset=await this.engine.loadSplat(file.assetURL??file.blob??assetBytes(file),{id,format,signal});
            if(signal?.aborted){asset.destroy();signal.throwIfAborted();}
            for(const warning of asset.warnings)console.warn(warning);
            this.assets.set(id,asset);
            this.loaded.set(id,asset);
            return asset;
        }
        if(isMaterialAsset(file.path)){
            const document=materialSnapshot(JSON.parse(new TextDecoder().decode(assetBytes(file)))),item=await this.buildMaterial(document,null,key=>this.read(key,Infinity,signal),signal);
            this.assets.set(id,item.material);this.loaded.set(id,item);return item;
        }
        if(!/\.glb$/i.test(file.path))throw Error('Expected GLB or material asset');
        const canonical=new Map();
        let glbInput=file.assetURL??file.blob??assetBytes(file);
        let lodCache=null;
        if (bakedLightmaps && (glbInput.byteLength ?? glbInput.size) > maxInputBytes) {
            throw Error('GLB and lightmap exceed source budget');
        }
        if (this.lodProvider && this.lodMode !== 'off' && !forPreview && !bakedLightmaps) {
            // Hash the actual source bytes, not a filename, mtime or untrusted manifest field.
            const bytes=glbInput instanceof Uint8Array ? glbInput :
                glbInput instanceof Blob ? new Uint8Array(await glbInput.arrayBuffer()) :
                new Uint8Array(await (async()=>{
                    const response=await fetch(glbInput,{signal});
                    if(!response.ok)throw Error(`GLB source HTTP ${response.status}`);
                    return response.arrayBuffer();
                })());
            glbInput=bytes;
            const identity=lodArtifactIdentity(await lodSourceHash(bytes),this.lodProfile);
            const provider=this.lodProvider;
            lodCache={mode:this.lodMode,identity,
                read:meshIndex=>provider.read({id,meshIndex,identity,signal}),
                write:provider.write ? (meshIndex,bytes)=>provider.write({id,meshIndex,identity,bytes,signal}) : null,
                encode:levels=>serializeLODArtifact(levels,identity),
                decode:bytes=>deserializeLODArtifact(bytes,identity)};
        }
        const model = await this.engine.loadGLB(glbInput, {
            lodCache,
            sceneAnimation: true,
            lodOptions: lodCache ? {...lodCache.identity?.parameters} : undefined,
            signal,
            name: file.path.split('/').pop(),
            streaming: false,
            autoImpostor: false,
            textureCache: index => this.textureCache?.(id, 'image' + index),
            forceCompression: file.reimport === true,
            bakedLightmaps,
            maxInputBytes,
            prepareImport: async (json, signal) => {
                const animated = json.animations?.length || json.skins?.length ||
                    json.meshes?.some(mesh => mesh.primitives?.some(p => p.targets?.length));
                if (animated && bakedLightmaps) throw Error('Baked GLB requires rigid static content');
                const links = new Map();
                for (const descriptor of await this.modelLinks(id, signal)) {
                    const primitives = json.meshes?.[descriptor.index]?.primitives;
                    if (!primitives || primitives.length !== descriptor.primitives.length) throw Error('GLB mesh descriptor mismatch');
                    for (const [i, p] of primitives.entries()) {
                        const materialId = descriptor.primitives[i].material;
                        if (!materialId) continue;
                        if (p.material !== undefined && !Number.isInteger(p.material) ||
                            links.has(p.material) && links.get(p.material) !== materialId) {
                            throw Error('Conflicting GLB material link');
                        }
                        links.set(p.material, materialId);
                    }
                }
                const overrides = new Map();
                for (const [index, materialId] of links) {
                    const item = await this.load(materialId, {signal});
                    if (item.kind !== 'material') throw Error('Expected linked material');
                    overrides.set(index, item.material);
                    canonical.set(item.material, materialId);
                }
                const autoLOD = !bakedLightmaps && !animated && !forPreview && this.lodMode !== 'off' &&
                    (this.lodMode !== 'baked-only' || !!lodCache);
                return {materialOverrides: overrides.size ? overrides : null, autoLOD};
            }
        });
        return this.registerGLB(id, model, canonical, packageId);
    }

    registerGLB(id, model, canonical, packageId) {
        const keys = [], aliases = new Map();
        const register = (key, resource) => {
            if (!resource || this.assets.has(key)) throw Error('Invalid or duplicate imported resource ' + key);
            this.assets.set(key, resource);
            keys.push(key);
        };
        try {
            if (packageId) {
                const fallback = model.warnings.find(w => w.includes('GLB lightmap fallback'));
                if (fallback) throw Error(fallback);
                if (model.animations.length || model.morphs.length || model.animators?.length) {
                    throw Error('Baked GLB requires rigid static content');
                }
                model.lightmapPackage = packageId;
            }
            model.root.setEnabled(false);
            register(id, model);
            const meshes = model.primitives ?? model.meshes;
            for (const [index, mesh] of meshes.entries()) register(id + ':mesh:' + index, mesh);
            for (const [index, material] of model.materials.entries()) {
                if (material.lightmap) continue;
                const key = id + ':material:' + index;
                if (canonical.has(material)) aliases.set(key, canonical.get(material));
                else register(key, material);
            }
            const item = {kind: 'model', id, model, keys, aliases};
            this.loaded.set(id, item);
            return item;
        } catch (error) {
            for (const key of keys) this.assets.delete(key);
            model.destroy();
            throw error;
        }
    }

    async reloadAnimGraph(id, {signal} = {}) {
        const previous = this.loaded.get(id);
        if (previous && previous.kind !== 'animgraph') throw Error('Not an animation graph');
        const file = await this.read(id, LEGACY_ASSET_LIMIT, signal);
        if (!/\.animgraph\.json$/i.test(file.path)) throw Error('Expected animation graph');
        const document = parseAnimGraph(new TextDecoder().decode(assetBytes(file)));
        const graph = compileAnimGraph(document);
        const dependencies = new Set();
        for (const layer of graph.layers) for (const state of layer.states.values()) {
            if (state.asset) dependencies.add(state.asset);
            for (const point of state.points ?? []) if (point.asset) dependencies.add(point.asset);
        }
        if (dependencies.has(id)) throw Error('Animation graph cannot reference itself');
        for (const dependency of dependencies) await this.load(dependency, {signal});
        signal?.throwIfAborted();
        graphDocuments.set(graph, document);
        this.loaded.set(id, {kind:'animgraph', graph, dependencies});
        this.assets.set(id, graph);
        return graph;
    }

    commitMaterial(id,item,replacement,session){
        const r=this.engine.renderer,old=item.material,{material}=replacement;
        // GLB resources and future clones share the updated import recipe.
        for(const model of this.loaded.values())if(model.kind==='model')model.model.replaceBorrowedMaterial(old,material);
        // The session owns ordinary renders, including skin/morph primitives and flat mirrors.
        const queue=[session.root];
        for(let i=0;i<queue.length;i++){
            const actor=queue[i];
            if(actor.getComponent('render')?.material===old)actor.updateComponent('render',{material});
            for(const child of actor.children)queue.push(child);
        }
        this.assets.set(id,material);const oldOwner=item.owner;Object.assign(item,replacement);releaseGLBResources(r,[],[old],[],oldOwner===item.owner?null:oldOwner);
    }
    // Keep direct references from the active scene and surviving history, plus
    // materials borrowed by retained GLB templates.
    releaseUnused(document,history=[]){
        const before=this.loaded.size;
        if(!before)return {before,after:0,released:0};
        const active=referencedAssets(document),retained=new Set(active),borrowed=new Set();
        for(const ids of history)for(const id of ids)retained.add(id);
        for(const id of retained){
            const item=this.loaded.get(id);
            if(item?.kind==='environmentHDR'&&!active.has(id)){
                const environment=item.environment;if(environment.videoSource!==undefined)this.engine.renderer.environment.closeVideo(environment);releaseEnvironmentIBL(environment);releaseEnvironmentSky(this.engine.renderer,environment);
                if(environment.background&&environment.background.status!=='not-required')environment.background={...environment.background,bytes:0,status:'not-required'};
            }
            if(item?.kind==='model')for(const material of item.model.materials)borrowed.add(material);
        }
        for (const id of retained) {
            const entry = this.loaded.get(id);
            if (entry?.kind === 'animgraph') for (const dependency of entry.dependencies) retained.add(dependency);
        }
        for(const [id,item] of this.loaded)if(item.kind==='material' &&borrowed.has(item.material))retained.add(id);
        this.releaseExcept(retained);return {before,after:this.loaded.size,released:before-this.loaded.size};
    }
    // Release preview-only imports (models before their borrowed materials).
    releaseExcept(retained){
        const r=this.engine.renderer,models=[],materials=[];
        // Snapshot only evictions, preserving insertion order within each kind.
        // Templates must be destroyed before materials they may borrow.
        for(const [id,item] of this.loaded){
            if(retained.has(id))continue;
            if(item.kind==='gaussianSplat'){item.destroy();this.assets.delete(id);this.loaded.delete(id);continue;}
            if(item.kind==='environmentHDR'){if(item.environment.videoSource!==undefined)r.environment.closeVideo(item.environment);releaseEnvironmentIBL(item.environment);releaseEnvironmentSky(r,item.environment);this.assets.delete(id);this.loaded.delete(id);continue;}
            if (item.kind === 'animgraph') {
                this.assets.delete(id);
                this.loaded.delete(id);
                continue;
            }
            (item.kind==='model'?models:materials).push([id,item]);
        }
        for(const [id,item] of models){
            item.model.destroy();for(const key of item.keys)this.assets.delete(key);this.loaded.delete(id);
        }
        for(const [id,item] of materials){
            releaseGLBResources(r,[],[item.material],[],item.owner);this.assets.delete(id);this.loaded.delete(id);
        }
    }
    dispose(){this.releaseExcept(new Set());}
}
