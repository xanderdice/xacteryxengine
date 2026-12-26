import {processPresets, resourcePlan} from '../gpu/resource-policy.js';
import {choice, freezeSchema} from '../core/settings-schema.js';

export const geometryProcessField = freezeSchema(choice('global', [...processPresets, 'quality']));

// Scene presets select one of the three profiles used by GPU thresholds and cached meshes.
export function resolveGeometryLODProfile(geometry, plan) {
    const selected = geometry?.processPreset ?? geometryProcessField.value;
    if (!geometryProcessField.options.includes(selected)) throw Error('Invalid geometry LOD process preset');
    if (selected === 'realistic') return 'quality';
    if (selected === 'auto') return resourcePlan('auto', plan?.memoryHint).lodProfile;
    if (selected === 'global' || selected === 'manual') {
        return plan?.lodProfile ?? resourcePlan(plan?.profile, plan?.memoryHint).lodProfile;
    }
    return selected;
}

export function applyGeometryLOD(renderer) {
    const settings = renderer.sceneGeometryLOD;
    if (settings) renderer.lod.enabled = settings.mode !== 'off';
    renderer.lod.configure({
        processPreset: settings?.processPreset ?? geometryProcessField.value,
        mode: settings?.processPreset === 'manual' ? 'manual-pixels' : 'auto',
        errorPixels: settings?.errorPixels,
        impostor: settings?.impostorPixels
    });
}
