import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {packagedRuntimeOpticalSettings} from '../lab/packaged-runtime-settings.js';
import {sceneSettings, applySceneSettings} from '../src/core/scene-settings.js';
import {postEffectNames} from '../src/renderer/post-presets.js';

test('packaged runtime combined optical settings use the canonical scene contract', () => {
    const settings = sceneSettings(packagedRuntimeOpticalSettings);
    const effects = ['bloom', 'streak', 'autoExposure', 'grading', 'lut'];
    for (const effect of effects) {
        assert.equal(settings.rendering[effect].enabled, true, effect);
        assert.equal(settings.rendering[effect].processPreset, 'global', effect);
    }
    assert.equal(settings.environment.weather.weatherPreset, 'clear');
    assert.equal(settings.environment.weather.processPreset, 'global');
    assert.equal(settings.environment.atmosphere.visualPreset, 'normal');
    assert.equal(settings.environment.atmosphere.processPreset, 'global');
    assert.equal(settings.environment.fog.processPreset, 'global');
    assert.equal(settings.volumetricLighting.enabled, true);
    assert.equal(settings.shadows.enabled, false);

    // Exercise the actual application path, including postprocessing, with a
    // small renderer contract rather than a simulated WebGPU presentation.
    const postprocessing = Object.fromEntries(postEffectNames.map(name => [name, {}]));
    postprocessing.configureGI = function (gi) { this.gi = gi; };
    postprocessing.configureVolume = function (volume) { this.volume = volume; };
    const environment = {
        source: null,
        proceduralSource: null,
        preparedHDR: null,
        setSources() {},
        ambient: {color: [], intensity: 0},
        weather: {configureQuality() {}, transitionTo() {}, disable() {}},
        wind: {configure() {}}
    };
    const engine = {
        renderer: {environment, postprocessing, shadows: {configureQuality() {}}},
        physics: {gravity: []}
    };
    const applied = applySceneSettings(engine, packagedRuntimeOpticalSettings);
    assert.deepEqual(applied, settings);
    for (const effect of effects) {
        assert.equal(postprocessing[effect].enabled, true, effect);
        assert.equal(postprocessing[effect].processPreset, 'global', effect);
    }
    assert.equal(engine.renderer.tonemap, 'neutral');
    assert.equal(engine.renderer.clearColor[1], .45078578283822346);
    assert.equal(postprocessing.volume.enabled, true);
});

test('laboratory scene payloads contain no obsolete preset property names', async () => {
    const files = async directory => {
        const entries = await readdir(new URL(directory, import.meta.url), {withFileTypes: true});
        return (await Promise.all(entries.map(async entry => {
            const path = `${directory}${entry.name}`;
            return entry.isDirectory() ? files(`${path}/`) : entry.name.endsWith('.js') ? [path] : [];
        }))).flat();
    };
    for (const file of await files('../lab/')) {
        const source = await readFile(new URL(file, import.meta.url), 'utf8');
        assert.doesNotMatch(source, /\b(?:qualityPreset|preset|profile)\s*:/, file);
    }
    const audit = await readFile(new URL('../lab/packaged-runtime-audit.js', import.meta.url), 'utf8');
    assert.match(audit, /applySceneSettings\(engine,packagedRuntimeOpticalSettings\)/);
});
