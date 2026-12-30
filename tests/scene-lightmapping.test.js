import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {World} from '../src/core/world.js';
import {sceneSettings, validateSceneSettingsAssets} from '../src/core/scene-settings.js';
import {referencedAssets} from '../src/core/scene-references.js';
import {createWorkerScenePresentation, serializeScene, instantiateScene} from '../src/core/scene.js';
import {loadGLB} from '../src/assets/glb.js';
import {glbBakeHash} from '../src/assets/glb-lightmaps.js';
import {encodeGLBLightmapPackage} from '../src/assets/glb-lightmap-package.js';
import {ProjectResources} from '../src/assets/project-resources.js';
import {ResourcePolicy} from '../src/gpu/resource-policy.js';
import {Renderer} from '../src/renderer/renderer.js';
import {EditorProjects} from '../editor/editor-projects.js';
import {openTestWorker} from './fixtures/simulation-worker-node.js';

const packageId = 'asset-00000000-0000-4000-8000-000000000001';
const glbId = 'asset-00000000-0000-4000-8000-000000000002';
const other = 'asset-00000000-0000-4000-8000-000000000003';
const paths = new Map([[packageId, 'Atlas.wglm'], [glbId, 'Floor.glb']]);
const settings = {lightmapping: {bakingLights: 'autobake', bakedLightmaps: {[packageId]: glbId}}};

function sceneDocument() {
    const world = new World(), root = world.createActant('Floor');
    for (const name of ['left', 'right']) {
        const child = world.createActant(name, true, {guid: name});
        root.addChild(child);
    }
    const scene = serializeScene(root, {format: 'entities'});
    for (const [i, id] of scene.entities[scene.root].children.entries()) {
        const node = scene.entities[id];
        node.glbNode = i;
        node.components.render = {enabled: true, mesh: glbId + ':mesh:0', material: 'matte', mobility: 'static'};
    }
    scene.settings = structuredClone(settings);
    return scene;
}

// Two nodes sharing one indexed geometry, each with a different atlas chart.
function floorGLB() {
    const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]);
    const data = {
        asset: {version: '2.0'}, scenes: [{nodes: [0, 1]}], nodes: [{mesh: 0}, {mesh: 0}],
        meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_1: 1}}]}],
        buffers: [{byteLength: vertices.byteLength}],
        bufferViews: [{buffer: 0, byteLength: 36}, {buffer: 0, byteOffset: 36, byteLength: 24}],
        accessors: [
            {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
            {bufferView: 1, componentType: 5126, count: 3, type: 'VEC2'}
        ]
    };
    const json = JSON.stringify(data);
    const size = Math.ceil(json.length / 4) * 4;
    const bytes = Buffer.alloc(28 + size + vertices.byteLength);
    [0x46546c67, 2, bytes.length, size, 0x4e4f534a].forEach((v, i) => bytes.writeUInt32LE(v, 4 * i));
    bytes.write(json.padEnd(size), 20);
    bytes.writeUInt32LE(vertices.byteLength, 20 + size);
    bytes.writeUInt32LE(0x004e4942, 24 + size);
    bytes.set(new Uint8Array(vertices.buffer), 28 + size);
    return bytes;
}

async function bake(bytes) {
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const receivers = [0, 1].map(node => ({node, primitive: 0, matrix, rect: [.5, 1, node / 2, 0]}));
    const sourceHash = await glbBakeHash(bytes);
    const pages = [{width: 2, height: 1, receivers, rgb: new Float32Array(6).fill(.5)}];
    return new Uint8Array(await encodeGLBLightmapPackage({version: 2, kind: 'indirect', sourceHash, pages}));
}

test('lightmapping owns a detached, one-to-one WGLM to GLB map and both resource references', () => {
    const input = structuredClone(settings);
    const result = sceneSettings(input);
    input.lightmapping.bakedLightmaps[packageId] = other;
    assert.deepEqual(result.lightmapping, settings.lightmapping);
    assert.deepEqual(sceneSettings().lightmapping.bakedLightmaps, {});
    for (const bakedLightmaps of [null, [], 42, Object.create(null), new Date(), {bad: glbId}, {[packageId]: 'bad'},
        {[packageId]: packageId}, {[packageId]: glbId, [other]: glbId}]) {
        assert.throws(() => sceneSettings({lightmapping: {bakedLightmaps}}), /bakedLightmaps/);
    }
    for (const doc of [{version: 1, nodes: [], settings}, {version: 2, entities: {}, settings}]) {
        assert.deepEqual([...referencedAssets(doc)], [packageId, glbId]);
        assert.equal(referencedAssets(doc, {includeBakeSources: false}).size, 0);
    }
    assert.deepEqual([...referencedAssets(sceneDocument(), {includeBakeSources: false})], [glbId]);
    validateSceneSettingsAssets(result, null, paths);
    for (const [id, path] of [[packageId, 'Bad.glb'], [glbId, 'Bad.wglm']]) {
        assert.throws(() => validateSceneSettingsAssets(result, null, new Map(paths).set(id, path)), /wglm/);
    }
});

test('editor derives both assets and rejects a stale WGLM digest when packaging', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'xacteryx-lightmap-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    const service = new EditorProjects(dir);
    const bytes = floorGLB();
    await writeFile(join(dir, paths.get(glbId)), bytes);
    await writeFile(join(dir, paths.get(packageId)), await bake(bytes));
    const check = () => service.sceneDocument({assets: dir}, paths, sceneDocument(), null, true);
    const document = await check();
    assert.deepEqual(document.assets.map(entry => entry.id), [packageId, glbId]);
    bytes[bytes.length - 1] ^= 1;
    await writeFile(join(dir, paths.get(glbId)), bytes);
    await assert.rejects(check(), /stale GLB lightmap/);
});

function runtime() {
    const world = new World();
    const matte = {};
    const renderer = {
        world, meshes: new Set(), materials: new Set([matte]),
        resources: {bytes: 0, release() {}},
        textureManager: {bytes: 0, budgetBytes: 4096, releaseOwner() {}},
        device: {limits: {maxBufferSize: 1048576, maxTextureDimension2D: 1024}},
        createMesh(data) {
            this.meshes.add(data);
            return data;
        },
        createMaterial(data) {
            this.materials.add(data);
            return data;
        },
        prepareLightmapPipeline() {},
        createLightmap(width, height) {
            return {width, height};
        },
        createLightmapVariant(base, lightmap) {
            return this.createMaterial({...base, lightmap, instanceAtlas: true});
        },
        setLightmapChart: Renderer.prototype.setLightmapChart
    };
    renderer.resourcePolicy = new ResourcePolicy(renderer.resources, 4);
    const engine = {world, root: world.root, renderer, createActant: name => world.createActant(name)};
    engine.loadGLB = (input, options) => loadGLB(engine, input, options);
    return {engine, renderer, matte};
}

async function floorResources() {
    const {engine, renderer, matte} = runtime();
    const bytes = floorGLB(), sidecar = await bake(bytes);
    const reads = [];
    const resources = new ProjectResources(engine, [['matte', matte]], async id => {
        reads.push(id);
        if (id === other) return {path: 'Broken.wglm', bytes: new Uint8Array([0])};
        return {path: paths.get(id), bytes: id === glbId ? bytes : sidecar};
    });
    return {engine, renderer, reads, resources};
}

test('real GLB and WGLM bind per-node charts to standard render in local and Worker scenes', async () => {
    const {engine, renderer, reads, resources} = await floorResources();
    const document = sceneDocument();
    const {assets} = resources;
    const {client, worker} = openTestWorker();
    let projection;
    function checkReceivers() {
        for (const [i, guid] of ['left', 'right'].entries()) {
            const render = engine.world.guids.get(guid).getComponent('render');
            assert.equal(render.mesh, assets.get(glbId + ':mesh:0'));
            assert.equal(render.material.lightmap.width, 2);
            assert.deepEqual(render.lightmapChart.rect, [.5, 1, i / 2, 0]);
        }
    }
    try {
        await resources.prepare(document);
        await resources.prepare(document);
        assert.deepEqual(reads, [packageId, glbId]);
        validateSceneSettingsAssets(sceneSettings(settings), assets);
        for (const invalid of [{animator: {enabled: true, asset: glbId}}, {animator: {enabled: false, asset: ''}},
            {render: {...document.entities.left.components.render, mobility: 'dynamic'}}]) {
            const scene = structuredClone(document);
            Object.assign(scene.entities.left.components, invalid);
            assert.throws(() => instantiateScene(engine, scene, {assets}), /baked GLB/);
            assert.throws(() => createWorkerScenePresentation(renderer, scene, {assets}), /baked GLB/);
        }
        const root = instantiateScene(engine, document, {assets});
        checkReceivers();
        const saved = serializeScene(root, {format: 'entities', assets});
        assert.deepEqual(saved.entities, document.entities);
        root.destroy();
        projection = createWorkerScenePresentation(renderer, document, {assets});
        const ready = await client.request('init', {scene: projection.simulationDocument, options: projection.simulationOptions, startPaused: true});
        projection.bindTargets(ready.targets);
        projection.apply(await client.snapshot());
        checkReceivers();
        await client.close();
    } finally {
        client.dispose();
        await worker.terminate();
        projection?.dispose({gpuIdle: true});
        resources.dispose();
    }
    assert.equal(renderer.meshes.size, 0);
    assert.equal(renderer.materials.size, 1);
    assert.equal(engine.world.actants.size, 1);
});

test('a deferred prefab borrows the active GLB without retiring its atlas or mesh', async () => {
    const {renderer, reads, resources} = await floorResources();
    const data = sceneDocument().entities.left.components.render;
    const prefab = {version: 1, nodes: [{components: [{type: 'render', data}]}]};
    try {
        await resources.prepare(sceneDocument());
        const original = resources.assets.get(glbId);
        const mesh = resources.assets.get(data.mesh);
        await resources.prepare(prefab, null, undefined, {prefab: true});
        assert.deepEqual(reads, [packageId, glbId]);
        assert.equal(resources.assets.get(glbId), original);
        assert.equal(resources.assets.get(data.mesh), mesh);
        assert.ok(renderer.meshes.has(mesh));
        assert.ok(!original.root.destroyed);
    } finally {
        resources.dispose();
    }
    assert.equal(renderer.meshes.size, 0);
});

test('replacing a scene atlas is reversible and a failed import retains the live handles', async () => {
    const {renderer, resources} = await floorResources();
    const plain = sceneDocument();
    delete plain.settings;
    const invalid = sceneDocument();
    invalid.settings.lightmapping.bakedLightmaps = {[other]: glbId};
    try {
        await resources.prepare(sceneDocument());
        const previous = resources.assets.get(glbId);
        const mesh = resources.assets.get(glbId + ':mesh:0');
        const replacements = [];
        await resources.prepare(plain, null, undefined, {replacements});
        const unbaked = resources.assets.get(glbId);
        assert.notEqual(unbaked, previous);
        assert.equal(unbaked.lightmapPackage, undefined);
        assert.ok(!previous.root.destroyed);
        resources.finishReplacements(replacements, false);
        assert.equal(unbaked.root.destroyed, true);
        await assert.rejects(resources.prepare(invalid), /lightmap/i);
        assert.equal(resources.assets.get(glbId), previous);
        assert.equal(resources.assets.get(glbId + ':mesh:0'), mesh);
        assert.ok(renderer.meshes.has(mesh));
        await resources.prepare(plain);
        assert.equal(previous.root.destroyed, true);
        assert.ok(!renderer.meshes.has(mesh));
    } finally {
        resources.dispose();
    }
    assert.equal(renderer.meshes.size, 0);
    assert.equal(renderer.materials.size, 1);
});
