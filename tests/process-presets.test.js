import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneSettings, sceneSettingsSchema, applySceneSettings} from '../src/core/scene-settings.js';
import {createSceneComponent, sceneComponentSchemas, sceneComponentOptions, validateSceneComponent} from '../src/core/scene.js';
import {ResourcePolicy} from '../src/gpu/resource-policy.js';
import {PostProcessing} from '../src/renderer/postprocessing.js';
import {WeatherController} from '../src/renderer/environment.js';
import {WindField} from '../src/renderer/wind.js';
import {LODManager} from '../src/renderer/lod.js';
import {fogPreset} from '../src/renderer/fog.js';
import {vfxSettings} from '../src/renderer/particle-settings.js';
import {volumeEffectSettings} from '../src/renderer/volume-settings.js';
import {gaussianSplatSettings} from '../src/renderer/gaussian-splat-settings.js';

const systems = [
    'environment.atmosphere', 'environment.lighting', 'environment.weather', 'environment.wind', 'environment.fog',
    'occlusion', 'shadows', 'globalIllumination', 'volumetricLighting', 'rendering.geometryLOD',
    'rendering.ao', 'rendering.bloom', 'rendering.streak', 'rendering.flare', 'rendering.vignette',
    'rendering.autoExposure', 'rendering.grading', 'rendering.lut', 'rendering.aa', 'rendering.sharpen'
];
const components = {particleSystem:vfxSettings, volumeEffect:volumeEffectSettings, gaussianSplat:gaussianSplatSettings};
const at = (object, path) => path.split('.').reduce((node, key) => node[key], object);

test('every scalable scene group and component declares processPreset and defaults to global', () => {
    const defaults = sceneSettings();
    for (const path of systems) {
        const schema = at(sceneSettingsSchema, path);
        const settings = at(defaults, path);
        assert.equal(schema.processPreset.value, 'global', path);
        assert.equal(settings.processPreset, 'global', path);
        for (const value of schema.processPreset.options) {
            settings.processPreset = value;
            assert.equal(at(sceneSettings(defaults), path).processPreset, value, path);
        }
        settings.processPreset = 'global';
        for (const [name, field] of Object.entries(schema)) {
            if (!field.manualPreset) continue;
            assert.ok(['processPreset','visualPreset','weatherPreset'].includes(field.manualPreset), path + '.' + name);
            assert.ok(schema[field.manualPreset].options.includes('manual'), path + '.' + name);
        }
    }
    for (const [type, resolve] of Object.entries(components)) {
        assert.equal(sceneComponentSchemas[type].processPreset, 'string', type);
        const component = createSceneComponent(type);
        assert.equal(component.processPreset, 'global', type);
        assert.equal(resolve().processPreset, 'global', type);
        for (const processPreset of sceneComponentOptions[type].processPreset) {
            assert.equal(resolve({...component, processPreset}).processPreset, processPreset, type);
        }
        assert.throws(() => validateSceneComponent(type, {...component, processPreset:'invalid'}));
    }
    assert.equal(fogPreset().processPreset, 'global');
    const partial = sceneSettings({environment:{atmosphere:{sunElevation:23, turbidity:3}}});
    assert.equal(partial.environment.atmosphere.processPreset, 'global');
    assert.equal(partial.environment.atmosphere.visualPreset, 'normal');
    assert.equal(defaults.environment.weather.weatherPreset, 'clear');
    assert.equal(defaults.environment.atmosphere.visualPreset, 'normal');
    assert.deepEqual(sceneSettings(JSON.parse(JSON.stringify(defaults))), defaults);
});

test('content choices survive budget changes, including manual and global post effects', () => {
    const policy = new ResourcePolicy({bytes:0}, 4);
    policy.configure('balanced');
    const weather = new WeatherController();
    const environment = {ambient:{}, weather, wind:new WindField({origin:[0,0,0]}, policy)};
    const renderer = {environment, resourcePolicy:policy, shadows:{}};
    const post = renderer.postprocessing = new PostProcessing(renderer);
    renderer.lod = new LODManager(renderer);
    const settings = applySceneSettings({renderer}, {
        environment:{
            weather:{enabled:true, weatherPreset:'rain', processPreset:'performance'},
            atmosphere:{visualPreset:'cinematic', processPreset:'balanced'},
            fog:{enabled:true, processPreset:'realistic', density:.035}
        },
        rendering:{
            ao:{enabled:true, mode:'horizon'},
            bloom:{enabled:true, processPreset:'manual', radius:2.5, mode:'classic'},
            geometryLOD:{processPreset:'manual', errorPixels:5}
        }
    });
    assert.equal(weather.frame.rain, 1);
    assert.equal(weather.processing.rainCount, 800);
    assert.equal(renderer.fog.density, .035);
    assert.equal(renderer.fog.start, .75);
    assert.equal(renderer.lod.mode, 'manual-pixels');
    assert.equal(renderer.lod.manualErrorPixels, 5);
    assert.equal(post.ao.processPreset, 'global');
    assert.equal(post.ao.quality, 'medium');
    policy.configure('realistic');
    post.refreshPresets();
    weather.refreshQuality(policy);
    assert.equal(weather.frame.rain, 1);
    assert.equal(weather.processing.rainCount, 800);
    assert.equal(settings.environment.atmosphere.visualPreset, 'cinematic');
    assert.equal(post.ao.quality, 'high');
    assert.equal(post.ao.mode, 'horizon');
    assert.equal(post.bloom.mode, 'classic');
    assert.equal(post.bloom.radius, 2.5);
    assert.equal(post.bloom.processPreset, 'manual');
    for (const type of ['particleSystem','volumeEffect']) {
        const resolve = components[type];
        const effect = createSceneComponent(type);
        assert.equal(effect.effectPreset, 'fire');
        const smoke = {...effect, effectPreset:'smoke'};
        const fast = resolve({...smoke, processPreset:'performance'});
        assert.deepEqual(fast, {...resolve(smoke), processPreset:'performance'});
        assert.notDeepEqual(fast.color, resolve(effect).color);
    }
});

test('scene and component codecs reject superseded property names instead of silently changing intent', () => {
    assert.throws(() => sceneSettings({rendering:{geometryLOD:{profile:'balanced'}}}));
    assert.throws(() => sceneSettings({rendering:{aa:{preset:'performance'}}}));
    assert.throws(() => sceneSettings({rendering:{bloom:true}}));
    assert.throws(() => sceneSettings({environment:{weather:{preset:'rain'}}}));
    assert.throws(() => sceneSettings({occlusion:{processing:'manual'}}));
    for (const type of ['particleSystem','volumeEffect']) {
        assert.throws(() => validateSceneComponent(type, {enabled:true, preset:'fire'}));
    }
});

test('0.10.133 HDR halation and aerial scattering settings round-trip without changing legacy defaults',()=>{
 const legacy=sceneSettings({rendering:{bloom:{enabled:true}},volumetricLighting:{enabled:true}});
 assert.equal(legacy.rendering.bloom.halationIntensity,0);
 assert.equal(legacy.rendering.bloom.lightWrap,0);
 assert.deepEqual(legacy.rendering.bloom.halationTint,[1,.45,.3]);
 assert.equal(legacy.volumetricLighting.aerialScattering,0);
 const authored=sceneSettings({rendering:{bloom:{processPreset:'manual',enabled:true,halationIntensity:.7,halationTint:[1,.2,.1],lightWrap:.3}},volumetricLighting:{processPreset:'manual',enabled:true,aerialScattering:.6,aerialDepthFalloff:25}});
 assert.deepEqual(sceneSettings(JSON.parse(JSON.stringify(authored))),authored);
 assert.throws(()=>sceneSettings({rendering:{bloom:{halationIntensity:5}}}),/Invalid scene setting/);
 assert.throws(()=>sceneSettings({volumetricLighting:{aerialDepthFalloff:0}}),/Invalid scene setting/);
});
