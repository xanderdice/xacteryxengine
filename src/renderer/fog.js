import {processPresetField,resolveProcessPreset} from '../gpu/resource-policy.js';
import {number as numberField,choice,color,freezeSchema} from '../core/settings-schema.js';
// Native fog, shared between geometry and sky. Distances for the distance mode
// are fractions of the active camera far plane, not fixed world distances.
import {MAX_WIND_ZONES,WIND_WORDS} from './wind.js';
import {clamp} from '../core/math.js';
export const CAMERA_BASE_BYTES=288, CAMERA_BYTES=CAMERA_BASE_BYTES+WIND_WORDS*4+32;
export const CAMERA_TYPE=`struct WindZoneGPU { centerRadius:vec4f, velocity:vec4f }
struct Camera { vp:mat4x4f, eye:vec4f, planes:array<vec4f,6>, sun:vec4f, sunColor:vec4f, ambient:vec4f, options:vec4u, fog:vec4f, fogParams:vec4f, timing:vec4f, windVelocity:vec4f, windPhase:vec4f, windOptions:vec4f, windZones:array<WindZoneGPU,${MAX_WIND_ZONES}>, weatherFog:vec4f, weatherFogParams:vec4f }`;
export const FOG_MODES=Object.freeze({global:1,distance:2,dense:3});
const number=(v,fallback)=>Number.isFinite(v)?v:fallback;
// A preset seeds the optical controls. Changing the project budget never
// changes an authored horizon or the independent climate layer.
const fogProfiles = {
    performance:{density:.002, dense:.035, start:.5},
    balanced:{density:.004, dense:.055, start:.65},
    realistic:{density:.006, dense:.075, start:.75}
};
export function fogPreset(mode='global', processPreset='global', policy) {
    if (!Object.hasOwn(FOG_MODES, mode)) throw Error('Invalid fog mode');
    // A scene can be normalized without a device, including on the server.
    const inherited = processPreset === 'global' || processPreset === 'auto';
    const resolved = inherited && !policy ? 'balanced' : resolveProcessPreset(processPreset, policy);
    const profile = resolved === 'manual' ? fogProfiles.balanced : fogProfiles[resolved];
    const dense = mode === 'dense';
    return {
        mode, processPreset,
        color: dense ? [.48,.49,.47] : [.38,.46,.53],
        density: dense ? profile.dense : profile.density,
        start: profile.start, end:.97, intensity:1
    };
}
export function fogUniform(fog,far,clear,sky){
    const mode=fog.mode==='atmosphere'?4:FOG_MODES[fog.mode??'global']??1, intensity=fog.enabled?clamp(number(fog.intensity,1),0,1):0;
    const start=clamp(number(fog.start,.65),0,.98),end=clamp(number(fog.end,.97),start+.001,1);
    const color=(mode===2&&!sky?clear:fog.color??[.42,.48,.54]).slice(0,3).map(v=>Math.max(0,number(v,0)));
    return {color:[...color,intensity>0?clamp(number(fog.density,.006),0,10):0],params:[intensity>0?mode:0,start*far,end*far,intensity]};
}
// Camera's distance and climate fog occupy independent, fixed uniform slots.
// Keep both layers populated when weather and authored fog are enabled together.
export function packCameraFog(cameraF, fogSettings, weather, haze, far, clearColor, skyVisible) {
    const fog = fogUniform(fogSettings, far, clearColor, skyVisible);
    cameraF.set(fog.color, 60);
    cameraF.set(fog.params, 64);

    const weatherOffset = (CAMERA_BYTES - 32) / 4;
    const climateDensity = (weather?.fogDensity ?? 0) + (haze?.density ?? 0);
    if (climateDensity > 0) {
        const tint = weather?.fogDensity > 0 ? weather.fogColor : haze.color;
        cameraF.set([tint[0], tint[1], tint[2], Math.min(10, climateDensity), 1, 0, far, 1], weatherOffset);
    } else {
        cameraF.fill(0, weatherOffset, weatherOffset + 8);
    }
    return fog;
}

export function fogAmount(distance,depth,color,params){const [mode,start,end,intensity]=params;let a=0;const x=Math.max(0,distance)*color[3];if(mode===1||mode===4)a=1-Math.exp(-x);else if(mode===2){const t=clamp((depth-start)/Math.max(.0001,end-start),0,1);a=t*t*(3-2*t);}else if(mode===3)a=1-Math.exp(-x*x);return a*intensity;}
export const fogWGSL=`
fn fogAmount(distance:f32,depth:f32,color:vec4f,params:vec4f)->f32 {
 var amount=0.0;
 if(params.x==1.0||params.x==4.0){amount=1.0-exp(-distance*color.w);}
 else if(params.x==2.0){amount=smoothstep(params.y,params.z,depth);}
 else if(params.x==3.0){let optical=distance*color.w;amount=1.0-exp(-optical*optical);}
 return amount*params.w;
}`;

const fog=fogPreset('global','balanced');
export const fogFields=freezeSchema({
    enabled:{value:false},
    mode:choice(fog.mode,Object.keys(FOG_MODES)),
    processPreset:processPresetField,
    color:color(fog.color),
    density:numberField(fog.density,0,10),
    start:numberField(fog.start,0,.98),
    end:numberField(fog.end,.001,1),
    intensity:numberField(1,0,1)
});
