import {scriptBindings} from './scripts.js';
import {scriptDocuments} from './scene-references.js';

// A script file cannot be private in one binding and downloadable in another.
// Validate the entire selection, including prefabs, before publishing anything.
export function collectAuthorityAssets(document) {
    const client = new Set(), server = new Set();
    for (const scene of Array.isArray(document) ? document : [document]) {
        if (scene.version === 1) for (const node of scene.nodes) {
            let found = false;
            for (const component of node.components) if (component.type === 'script') {
                if (found) throw Error('Duplicate script component');
                found = true;
            }
        }
        for (const component of scriptDocuments(scene)) {
            if (component?.bindings !== undefined && component.asset) throw Error('Ambiguous script component');
            for (const binding of scriptBindings(component)) {
                const privateOnly = binding.authority === 'server';
                if ((privateOnly ? client : server).has(binding.asset)) {
                    throw Error('Conflicting script authority for ' + binding.asset);
                }
                (privateOnly ? server : client).add(binding.asset);
            }
        }
    }
    return {clientScriptAssets: [...client], serverScriptAssets: [...server]};
}

export function sanitizeSceneForClient(document) {
    const split = collectAuthorityAssets(document);
    const clean = structuredClone(document);
    const flat = clean.version === 2;
    if (!flat && clean.version !== 1) throw Error('Invalid scene version');
    for (const node of flat ? Object.values(clean.entities) : clean.nodes) {
        const components = node.components;
        const script = flat ? components.script : components.find(c => c.type === 'script')?.data;
        if (!script?.bindings) continue;
        script.bindings = script.bindings.filter(binding => binding.authority !== 'server');
        if (!script.bindings.length) {
            if (flat) delete components.script;
            else components.splice(components.findIndex(c => c.type === 'script'), 1);
        }
    }
    if (clean.assets && split.serverScriptAssets.length) {
        const excluded = new Set(split.serverScriptAssets);
        clean.assets = clean.assets.filter(asset => !excluded.has(asset.id ?? asset));
    }
    return {document: clean, ...split};
}
