import {number,integer,choice,color,manual,freezeSchema} from '../core/settings-schema.js';
import {LUT_LOOKS} from './color-lut.js';
import {resolveProcessPreset,processPresetField} from '../gpu/resource-policy.js';
// Presets are deliberately conservative starting points, not hardware benchmarks.
export const POST_PRESETS = Object.freeze({
 performance: Object.freeze({ao:{quality:'low',radius:.8,strength:.5},bloom:{quality:'low',mode:'physical',threshold:.85,intensity:.22,radius:1.1,halationIntensity:0,halationTint:[1,.45,.3],lightWrap:0},streak:{quality:'low',length:4,threshold:1.5,intensity:.10},flare:{hdr:true,intensity:.45},vignette:{intensity:.12},autoExposure:{key:.18,min:.5,max:2,speedUp:1.2,speedDown:2.5,compensation:0},grading:{contrast:1,saturation:1,intensity:1},lut:{resolution:17},aa:{quality:'low',intensity:.8},sharpen:{intensity:.25}}),
 balanced: Object.freeze({ao:{quality:'medium',radius:1,strength:.65},bloom:{quality:'medium',mode:'physical',threshold:.75,intensity:.32,radius:1.4,halationIntensity:.22,halationTint:[1,.45,.3],lightWrap:.30},streak:{quality:'low',length:5,threshold:1.2,intensity:.16},flare:{hdr:true,intensity:.65},vignette:{intensity:.18},autoExposure:{key:.18,min:.25,max:4,speedUp:1.2,speedDown:3,compensation:0},grading:{contrast:1.04,saturation:1,intensity:1},lut:{resolution:17},aa:{quality:'low',intensity:.9},sharpen:{intensity:.35}}),
 realistic: Object.freeze({ao:{quality:'high',radius:1.2,strength:.7},bloom:{quality:'high',mode:'physical',threshold:.70,intensity:.38,radius:1.5,halationIntensity:.35,halationTint:[1,.42,.28],lightWrap:.45},streak:{quality:'high',length:5,threshold:1.5,intensity:.12},flare:{hdr:true,intensity:.55},vignette:{intensity:.12},autoExposure:{key:.18,min:.125,max:8,speedUp:.8,speedDown:2.5,compensation:0},grading:{contrast:1.03,saturation:.98,intensity:1},lut:{resolution:33},aa:{quality:'high',intensity:1},sharpen:{intensity:.25}})
});
for(const preset of Object.values(POST_PRESETS))for(const values of Object.values(preset))Object.freeze(values);
export function applyPostPreset(post, processPreset, effect = null) {
    const budget = resolveProcessPreset(processPreset, post.r?.resourcePolicy);
    if (effect === null) {
        for (const key of postEffectNames) applyEffectBudget(post[key], key, processPreset, budget);
        return;
    }
    if (!Object.hasOwn(postGroups, effect)) throw Error('Unknown post effect: ' + effect);
    applyEffectBudget(post[effect], effect, processPreset, budget);
}

function applyEffectBudget(target, key, processPreset, budget) {
    if (budget !== 'manual') Object.assign(target, POST_PRESETS[budget][key]);
    target.processPreset = processPreset;
}
// The first triangular kernel is matched to the second integer stride: linear interpolation, no secondary peaks.
export function streakStride(length){return Number.isFinite(length)?Math.round(Math.max(1,Math.min(5,length))):5;}

export const GI_PROFILES=Object.freeze({performance:{samples:4,resolutionDivisor:4},balanced:{samples:8,resolutionDivisor:4},realistic:{samples:16,resolutionDivisor:2}});
export const giFields=freezeSchema({
    enabled:{value:false},
    processPreset:processPresetField,
    samples:manual(integer(GI_PROFILES.balanced.samples,4,16)),
    resolutionDivisor:manual(choice(GI_PROFILES.balanced.resolutionDivisor,[2,4])),
    radius:number(1.5,.05,10),
    intensity:number(1,0,4),
    debug:{value:false}
});

function postEffect(fields, always = {}) {
    const schema = {enabled:{value:false}, processPreset:processPresetField, ...always};
    for (const [name, descriptor] of Object.entries(fields)) schema[name] = manual(descriptor);
    return schema;
}
const postDefault=(effect,key,min,max)=>number(POST_PRESETS.performance[effect][key],min,max);
const postGroups={
    ao:postEffect({
        quality:choice('low',['low','medium','high']),
        radius:postDefault('ao','radius',.01,10),
        strength:postDefault('ao','strength',0,4)
    }, {mode:choice('horizon',['horizon','ssao'])}),
    bloom:postEffect({
        quality:choice('low',['low','medium','high']),
        halationIntensity:number(0,0,2),
        halationTint:color([1,.45,.3]),
        lightWrap:number(0,0,2),
        intensity:postDefault('bloom','intensity',0,4),
        threshold:postDefault('bloom','threshold',0,64),
        radius:postDefault('bloom','radius',.01,10),
        mode:choice(POST_PRESETS.performance.bloom.mode,['classic','physical'])
    }),
    streak:postEffect({quality:choice('low',['low','high']),length:integer(POST_PRESETS.performance.streak.length,1,5),threshold:postDefault('streak','threshold',.01,100),intensity:postDefault('streak','intensity',0,2)}),
    flare:postEffect({hdr:{value:POST_PRESETS.performance.flare.hdr},intensity:postDefault('flare','intensity',0,5)}),
    vignette:postEffect({intensity:postDefault('vignette','intensity',0,1)}),
    autoExposure:postEffect({key:postDefault('autoExposure','key',.02,.8),min:postDefault('autoExposure','min',.01,32),max:postDefault('autoExposure','max',.01,64),speedUp:postDefault('autoExposure','speedUp',.05,20),speedDown:postDefault('autoExposure','speedDown',.05,20),compensation:postDefault('autoExposure','compensation',-4,4)}),
    grading:postEffect({contrast:postDefault('grading','contrast',.5,2),saturation:postDefault('grading','saturation',0,2),intensity:postDefault('grading','intensity',0,1)}),
    lut:postEffect({resolution:choice(POST_PRESETS.performance.lut.resolution,[17,33])},{look:choice('natural',Object.keys(LUT_LOOKS)),intensity:number(.65,0,1)}),
    aa:postEffect({quality:choice('low',['low','high']),intensity:postDefault('aa','intensity',0,1)},{mode:choice('spatial',['spatial','temporal'])}),
    sharpen:postEffect({intensity:postDefault('sharpen','intensity',0,1)})
};

export const postEffectNames = Object.freeze(Object.keys(postGroups));

export const renderingFields=freezeSchema({
    tonemap:choice('neutral',['none','neutral','aces','reinhard','agx']),
    exposure:number(1,.001,100),
    ...postGroups
});

export function applyRenderingSettings(renderer, settings, gi, volume) {
    renderer.tonemap = settings.tonemap;
    renderer.exposure = settings.exposure;
    const post = renderer.postprocessing;
    for (const key of postEffectNames) {
        // Copy validated controls first. Only budget-owned values have preset overrides.
        const authored = settings[key];
        Object.assign(post[key], authored);
        applyPostPreset(post, authored.processPreset, key);
    }
    post.configureGI?.(gi);
    post.configureVolume?.(volume);
}
