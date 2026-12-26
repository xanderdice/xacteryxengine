import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sceneSettings} from '../src/core/scene-settings.js';
import {createSceneComponent} from '../src/core/scene.js';
import {dayNightSun} from '../src/renderer/renderer.js';
import {EnvironmentManager,skyWGSL} from '../src/renderer/environment.js';
import {resolveSharedVolume,packVolume,VOLUME_BYTES,volumeDefaults,volumeWGSL} from '../src/renderer/volumetric.js';
import {CAMERA_TYPE,CAMERA_BYTES,CAMERA_BASE_BYTES,packCameraFog} from '../src/renderer/fog.js';
import {renderWGSL} from '../src/renderer/shaders.js';
import {particleWGSL} from '../src/renderer/particles.js';
import {gaussianProjectWGSL} from '../src/renderer/gaussian-splat.js';
import {WindField,WIND_WORDS} from '../src/renderer/wind.js';
import {World} from '../src/core/world.js';

const policy=quality=>({plan:{animationPreset:quality}});

test('scene v2 environment defaults and quality overrides remain backward compatible',()=>{
 const defaults=sceneSettings().environment;
 assert.equal(defaults.atmosphere.cycleEnabled,false);
 assert.equal(defaults.atmosphere.timeOfDay,12);
 assert.equal(defaults.atmosphere.dayDurationSeconds,600);
 assert.equal(defaults.wind.qualityPreset,'global');
 assert.equal(defaults.wind.weatherInfluence,.5);
 assert.equal(createSceneComponent('render').mobility,'static');
 for(const qualityPreset of ['global','performance','balanced','realistic']){
  const settings=sceneSettings({environment:{atmosphere:{qualityPreset},weather:{qualityPreset},wind:{qualityPreset}}});
  assert.equal(settings.environment.wind.qualityPreset,qualityPreset);
  assert.equal(settings.environment.weather.qualityPreset,qualityPreset);
  assert.equal(settings.environment.atmosphere.qualityPreset,qualityPreset);
 }
 assert.throws(()=>sceneSettings({environment:{wind:{weatherInfluence:2}}}));
 assert.throws(()=>sceneSettings({environment:{atmosphere:{timeOfDay:25}}}));
 assert.throws(()=>sceneSettings({environment:{atmosphere:{dayDurationSeconds:-1}}}));
});

test('shared Camera WGSL has independent weather and far fog with stable wind offsets',()=>{
 assert.equal(CAMERA_BYTES,CAMERA_BASE_BYTES+WIND_WORDS*4+32);
 assert.match(CAMERA_TYPE,/fog:vec4f, fogParams:vec4f/);
 assert.match(CAMERA_TYPE,/weatherFog:vec4f, weatherFogParams:vec4f/);
 for(const shader of [renderWGSL,particleWGSL,gaussianProjectWGSL,skyWGSL]){
  assert.match(shader,/weatherFogParams/);
  assert.match(shader,/fogParams/);
 }
 assert.match(renderWGSL,/let weatherColor=applyWeatherFog\(color,distance,depth\)/);
 assert.match(renderWGSL,/return mix\(weatherColor,tint,amount\)/);
 assert.match(gaussianProjectWGSL,/rgb=applyWeatherFog\(rgb,/);
 assert.match(skyWGSL,/fogCamera\.weatherFog/);
});

test('Camera packs both distance fog and weather fog simultaneously without overwriting either',()=>{
 const camera=new Float32Array(CAMERA_BYTES/4);
 const distance={enabled:true,mode:'global',color:[.85,.15,.12],density:.035,intensity:1};
 const weather={fogDensity:.045,fogColor:[.08,.7,.9]};
 const offset=(CAMERA_BYTES-32)/4;
 const packed=packCameraFog(camera,distance,weather,null,100,[0,0,0,1],false);
 assert.deepEqual(Array.from(camera.subarray(60,64)),[Math.fround(.85),Math.fround(.15),Math.fround(.12),Math.fround(.035)]);
 assert.deepEqual(Array.from(camera.subarray(64,68)),[1,Math.fround(.65*100),Math.fround(.97*100),1]);
 assert.deepEqual(Array.from(camera.subarray(offset,offset+8)),[Math.fround(.08),Math.fround(.7),Math.fround(.9),Math.fround(.045),1,0,100,1]);
 assert.equal(packed.params[0],1);
 const original=Array.from(camera.subarray(60,68));
 packCameraFog(camera,distance,null,null,100,[0,0,0,1],false);
 assert.deepEqual(Array.from(camera.subarray(60,68)),original);
 assert.deepEqual(Array.from(camera.subarray(offset,offset+8)),Array(8).fill(0));
 packCameraFog(camera,{enabled:false},weather,null,100,[0,0,0,1],false);
 assert.equal(camera[64],0);
 assert.equal(camera[offset+3],Math.fround(.045));
});

test('day/night advances by authoritative time, preserves fixed hour and reuses sky sunlight',()=>{
 const settings={enabled:true,cycleEnabled:true,sunSource:'manual',timeOfDay:12,dayDurationSeconds:600,sunAzimuth:0,qualityPreset:'global'};
 const scratch={hour:0,direction:[0,0,0],color:[0,0,0],intensity:0};
 const noon=dayNightSun(settings,0,scratch);
 assert.equal(noon,scratch);
 assert.equal(noon.hour,12);
 assert.ok(noon.direction[1]<-.99);
 const night=dayNightSun(settings,300,scratch);
 assert.equal(night.hour,0);
 assert.ok(night.direction[1]>.99);
 assert.ok(night.intensity<.1);
 settings.dayDurationSeconds=0;
 assert.equal(dayNightSun(settings,300,scratch).hour,12);
 let published=0;
 const environment={atmosphereSettings:settings,atmosphereSun:null,atmosphereUpdateTime:-Infinity,r:{resourcePolicy:policy('balanced')},publishAtmosphere(){published++;}};
 EnvironmentManager.prototype.syncAtmosphereSun.call(environment,scratch.direction,scratch.color,scratch.intensity,1000);
 assert.equal(published,1);
 assert.deepEqual(environment.atmosphereSun.direction,scratch.direction);
 EnvironmentManager.prototype.syncAtmosphereSun.call(environment,scratch.direction,scratch.color,scratch.intensity,2000);
 assert.equal(published,1);
});

test('weather and authored volumetric light share one preallocated configuration and pass',()=>{
 const out={};
 const disabled={...volumeDefaults,enabled:false};
 assert.equal(resolveSharedVolume(out,disabled,null,null,'global',policy('balanced')),false);
 assert.equal(resolveSharedVolume(out,disabled,null,{fogDensity:.01},'global',policy('performance')),true);
 assert.equal(out.steps,8);
 assert.equal(out.resolutionDivisor,4);
 assert.equal(out.density,.01);
 assert.equal(resolveSharedVolume(out,disabled,null,{fogDensity:.02},'realistic',policy('performance')),true);
 assert.equal(out.steps,32);
 assert.equal(out.resolutionDivisor,2);
 const authored={...volumeDefaults,enabled:true,density:.03,intensity:2,steps:16,resolutionDivisor:4};
 assert.equal(resolveSharedVolume(out,authored,null,{fogDensity:.02},'performance',policy('realistic')),true);
 assert.equal(out.density,.05);
 assert.equal(out.steps,16);
 assert.equal(out.intensity,2);
 const data=new ArrayBuffer(VOLUME_BYTES);
 const renderer={view:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]),volumetricSun:0,lightUploadedCount:0,environment:{weather:{frame:{fogDensity:.02}}}};
 assert.equal(packVolume(data,renderer,out),true);
 assert.equal(new Uint32Array(data)[21],1);
 renderer.environment.weather.frame=null;
 assert.equal(packVolume(data,renderer,out),false);
 assert.match(volumeWGSL,/volume\.counts\.y>0u/);
 assert.match(volumeWGSL,/@fragment fn fs/);
 const post=readFileSync(new URL('../src/renderer/postprocessing.js',import.meta.url),'utf8');
 assert.match(post,/resolveSharedVolume\(volumeSettings/);
 assert.equal((post.match(/packVolume\(this\.volumeData/g)??[]).length,1);
});

test('wind quality follows global policy; prepare reuses GPU data, frame and zone storage',()=>{
 const world=new World(),wind=new WindField(world,policy('performance'));
 const zone=world.createActant();wind.createZone(zone,{velocity:[1,0,0]});
 wind.configure({enabled:true,velocity:[2,0,0],turbulence:1});
 assert.equal(wind.quality,'performance');
 const frame=wind.frameSettings,velocity=frame.velocity,gpu=wind.gpuData;
 wind.prepare(1,1.7);
 const firstZone=wind.zones[0],firstPosition=firstZone.position;
 assert.equal(wind.gpuData[11],1);
 assert.ok(Math.abs(wind.gpuData[0]-2.7)<1e-5);
 for(let i=0;i<20;i++)wind.prepare(1,1.7);
 assert.equal(wind.frameSettings,frame);
 assert.equal(wind.frameSettings.velocity,velocity);
 assert.equal(wind.gpuData,gpu);
 assert.equal(wind.zones[0],firstZone);
 assert.equal(wind.zones[0].position,firstPosition);
 wind.refreshQuality(policy('realistic'));
 wind.prepare(1);
 assert.equal(wind.gpuData[11],0);
 wind.configure({qualityPreset:'balanced'});
 assert.equal(wind.quality,'balanced');
 assert.throws(()=>wind.configure({qualityPreset:'invalid'}));
 assert.equal(wind.settings.qualityPreset,'balanced');
});
