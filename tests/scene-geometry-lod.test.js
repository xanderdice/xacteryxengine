import test from 'node:test';
import assert from 'node:assert/strict';
import {sceneSettings,applyValidatedSceneSettings} from '../src/core/scene-settings.js';

test('geometry LOD scene settings serialize with safe defaults and validate input',()=>{
    const defaults=sceneSettings().rendering.geometryLOD;
    assert.deepEqual(defaults,{mode:'auto',processPreset:'global',errorPixels:3,impostorPixels:24,impostors:true});
    for(const mode of ['auto','baked-only','off'])for(const processPreset of ['global','performance','balanced','realistic','quality','auto','manual']){
        const value=sceneSettings({rendering:{geometryLOD:{mode,processPreset,impostors:false}}});
        assert.deepEqual(sceneSettings(JSON.parse(JSON.stringify(value))),value);
    }
    assert.throws(()=>sceneSettings({rendering:{geometryLOD:{mode:'unknown'}}}),/Invalid scene setting/);
    assert.throws(()=>sceneSettings({rendering:{geometryLOD:{processPreset:'ultra'}}}),/Invalid scene setting/);
});
