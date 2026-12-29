import {t} from './i18n.js';
import {engineAPI} from './engine-api.js';
const {sceneSettings}=engineAPI;
import {transformKeys, cursorPosition} from './authoring.js';

export function setSceneSetting(document, path, value) {
    const settings = sceneSettings(document.settings);
    let section = settings;
    for (const key of path.slice(0, -1)) section = section[key];
    section[path.at(-1)] = value;
    if (path[0] === 'world' && ['worldChunkSize', 'subdivision', 'maxSubdivisionDepth'].includes(path[1])) {
        settings.occlusion.bake = '';
    }
    document.settings = settings;
}

// A previously lighting-only texture can still be reopening when the
// first frame is submitted. Confirm the displayed frame before committing.
export async function waitForBackground(game, frame) {
    const renderer = game.engine.renderer;
    let report = renderer.stats.environmentBackground;
    if (report?.status === 'loading') {
        const signal = AbortSignal.timeout(15000);
        do {
            signal.throwIfAborted();
            frame = await game.waitForPresentation({after: frame.submitted, signal});
            report = renderer.stats.environmentBackground;
        } while (report?.status === 'loading');
    }
    if (!frame.renderState.skyVisible || !report || ['not-required', 'reload-failed', 'independent-sky-unavailable'].includes(report.status)) {
        const reason = report?.error ?? report?.reason ?? report?.status;
        throw Error(t('Fondo no disponible') + (reason ? ' · ' + reason : ''));
    }
}

// Compare JSON values without serializing entire trees.
export function sameValue(a,b){
    if(Object.is(a,b))return true;
    if(a===null||b===null||typeof a!=='object'||typeof b!=='object')return false;
    const arrays=Array.isArray(a);
    if(arrays!==Array.isArray(b))return false;
    if(arrays){
        if(a.length!==b.length)return false;
        for(let i=0;i<a.length;i++)if(!sameValue(a[i],b[i]))return false;
        return true;
    }
    if(Object.getPrototypeOf(a)!==Object.prototype||Object.getPrototypeOf(b)!==Object.prototype)return false;
    const keys=Object.keys(a);
    if(keys.length!==Object.keys(b).length)return false;
    for(const key of keys)if(!Object.hasOwn(b,key)||!sameValue(a[key],b[key]))return false;
    return true;
}
const same=sameValue;
const poseKeys=['enabled',...transformKeys];
// Classify only changes the existing API can commit without closing the scene.
// Editor viewport pose is saved independently of the simulation document.
export function planSceneEdit(previous,next,cursorId=null){
    const {entities:a,settings:as,metadata:am,...restA}=previous;
    const {entities:b,settings:bs,metadata:bm,...restB}=next;
    if(!same(restA,restB)||!same(Object.keys(a),Object.keys(b)))return {kind:'reload'};
    const before=sceneSettings(as),after=sceneSettings(bs),settingsChanged=!same(before,after),entries=[];
    for(const [guid,node] of Object.entries(a)){
        const candidate=b[guid];if(node===candidate||same(node,candidate))continue;
        // Changing rigs or playback rebuilds the Worker layout. Ordinary TRS edits stay incremental.
        if(node.matrix||candidate.matrix||
            !same(node.components.animator,candidate.components.animator))return {kind:'reload'};
        const effectTypes=['particleSystem','volumeEffect'];
        const other=n=>({...Object.fromEntries(Object.entries(n).filter(([key])=>!poseKeys.includes(key)&&key!=='components')),components:Object.fromEntries(Object.entries(n.components).filter(([type])=>!effectTypes.includes(type)))});
        if(!same(other(node),other(candidate)))return {kind:'reload'};
        const patch=Object.fromEntries(poseKeys.filter(key=>!same(node[key],candidate[key])).map(key=>[key,candidate[key]]));
        const effects=Object.fromEntries(effectTypes.filter(type=>!same(node.components[type],candidate.components[type])).map(type=>[type,candidate.components[type]??null]));
        if(Object.keys(effects).length)patch.effects=effects;
        // Root edits are not accepted by the paused Worker inspector.
        if(patch.effects&&guid===previous.root)return {kind:'reload'};
        if(Object.keys(patch).length)entries.push({guid,patch});
    }
    if(!same(cursorPosition(previous),cursorPosition(next))){if(!cursorId)return {kind:'reload'};entries.push({guid:cursorId,patch:{position:cursorPosition(next)}});}
    if(settingsChanged){
        // Physics belongs to the Worker. Asset changes require ProjectResources.
        const references = s => [s.environment.background.asset, s.environment.lighting.asset, s.lightmapping.bakedLightmaps];
        if(entries.length||!same(before.physics,after.physics)||!same(references(before),references(after)))return {kind:'reload'};
        return {kind:'graphics',before,after};
    }
    return entries.length?{kind:'transforms',entries}:{kind:'none'};
}
// Only properties consumed by the hierarchy or its search affect mounted rows.
export function hierarchyChanged(previous,next){
    const a=previous.entities,b=next.entities;
    if(previous.root!==next.root||!same(Object.keys(a),Object.keys(b)))return true;
    for(const [id,node] of Object.entries(a)){const other=b[id];
        if(node===other)continue;
        if(['name','enabled','parent','children','tags'].some(key=>!same(node[key],other[key]))||!same(Object.keys(node.components),Object.keys(other.components))||!same(node.components.script,other.components.script))return true;
    }return false;
}
