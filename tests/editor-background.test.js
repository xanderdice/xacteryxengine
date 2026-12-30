import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate as settle} from 'node:timers/promises';
import {EditorProjects} from '../editor/editor-projects.js';
import {ProjectSession} from '../editor/public/projects.js';
import {renderSceneSettings, snapshotJSON} from '../editor/public/scenes.js';
import {planSceneEdit, setSceneSetting, waitForBackground} from '../editor/public/scene-edits.js';
import {insertNode, newDocument, nodeDocument, viewportDefaults, viewportDocument} from '../editor/public/authoring.js';
import {sceneSettings} from '../src/core/scene-settings.js';
import {environmentLoadOptions} from '../src/assets/project-resources.js';
import {openTestWorker} from './fixtures/simulation-worker-node.js';

// Exercise the actual Inspector handlers without adding a browser dependency.
// Replacing a select's options deliberately resets its value to the first one.
function formElement() {
    const ownerDocument = {
        createElement(tag) {
            return {
                tag, ownerDocument, children: [], dataset: {}, style: {},
                get isConnected() { return this === root || !!this.parent?.isConnected; },
                get previousElementSibling() {
                    return this.parent.children[this.parent.children.indexOf(this) - 1];
                },
                setAttribute(name, value) { this[name] = value; },
                append(...items) {
                    for (const item of items) {
                        item.parent = this;
                        this.children.push(item);
                    }
                },
                prepend(item) { this.children.unshift(item); },
                replaceChildren(...items) {
                    for (const old of this.children) old.parent = null;
                    this.children = [];
                    this.append(...items);
                    if (tag === 'select') this.value = items[0]?.value;
                }
            };
        }
    };
    const root = ownerDocument.createElement('form');
    return root;
}

const asset = (path, panorama = true) => ({id: 'asset-' + crypto.randomUUID(), path, panorama});
const images = ['Sky.PNG', 'Beach.jpg', 'Park.jpeg', 'Clouds.webp', 'Sun.hdr', 'Cube.env.json'].map(path => asset(path));
const videos = [asset('Sea.mp4'), asset('Stars.webm')];
const invalid = [asset('Wall.png', false), asset('Sky.exr'), asset('Sky.png.txt')];
const catalogue = [...images, ...videos, ...invalid];

function inspector(document = newDocument(), list = () => catalogue, apply = () => {}) {
    const form = formElement();
    const plans = [];
    function render() {
        renderSceneSettings(form, null, sceneSettings(document.settings), async (path, value) => {
            const next = structuredClone(document);
            setSceneSetting(next, path, value);
            const plan = planSceneEdit(document, next);
            try {
                await apply(next, plan);
                document = next;
                plans.push(plan.kind);
            } finally {
                render();
            }
        }, list);
    }
    function fields(group = 'background') {
        const body = (parent, name) => parent.children.find(row => row.children[0]?.textContent === name).children[1];
        const rows = group === 'background' ? body(form, 'background').children
            : body(body(form, 'environment'), group).children;
        return Object.fromEntries(rows.filter(row => row.tag === 'label' || row.className?.includes('vector-property'))
            .map(row => [row.children[0].textContent, row.children[1]]));
    }
    async function choose(key, value, group) {
        const input = fields(group)[key];
        assert.ok(input && !input.disabled, key);
        if (input.tag === 'select') assert.ok(input.children.some(option => option.value === value), value);
        if (input.type === 'checkbox') input.checked = value;
        else if (input.type === 'number') {
            input.value = String(value);
            input.valueAsNumber = value;
            input.validity = {valid: value >= input.min && value <= input.max};
        } else input.value = value;
        await input.onchange();
        await settle();
    }
    render();
    return {fields, choose, plans, form, get document() { return document; }};
}

test('Solid and Procedural expose only background controls and never edit atmosphere', async () => {
    let reads = 0;
    const ui = inspector(newDocument(), () => { reads++; return catalogue; });
    assert.deepEqual(Object.keys(ui.fields()), ['Tipo', 'Color']);
    assert.equal(ui.fields().Color.children[0].type, 'color');
    assert.equal(ui.fields('lighting')['Imagen IBL independiente'], undefined);
    await ui.choose('Tipo', 'procedural');
    assert.deepEqual(Object.keys(ui.fields()), ['Tipo', 'Intensidad']);
    await ui.choose('Intensidad', 1.4);
    const {atmosphere, background} = ui.document.settings.environment;
    assert.equal(atmosphere.enabled, false);
    assert.equal(background.intensity, 1.4);
    assert.equal(background.type, 'procedural');
    assert.equal(background.asset, '');
    assert.equal(reads, 0);
});

test('panoramas and videos filter by registered format, commit type and ID together and pin the selection', async () => {
    const ui = inspector();
    for (const [mode, assets, caption] of [['hdr', images, 'Imagen panorámica'], ['video', videos, 'Video panorámico']]) {
        const previous = ui.document;
        await ui.choose('Tipo', mode);
        assert.equal(ui.document, previous);
        const expected = ['Tipo', caption, 'Intensidad'];
        if (mode === 'video') expected.push('Repetir', 'FPS del fondo (0 = original)');
        assert.deepEqual(Object.keys(ui.fields()), expected);
        assert.equal(ui.fields().Intensidad.disabled, true);
        assert.deepEqual(ui.fields()[caption].children.map(option => option.value), ['', ...assets.map(item => item.id)]);
        for (const item of assets) {
            await ui.choose(caption, item.id);
            const {background, lighting} = ui.document.settings.environment;
            assert.equal(background.type, mode);
            assert.equal(background.asset, item.id);
            assert.equal(ui.fields()[caption].value, item.id);
            assert.equal(ui.fields().Tipo.value, mode);
            assert.ok(!ui.fields().Intensidad.disabled);
            assert.deepEqual(lighting, previous.settings.environment.lighting);
            assert.equal(ui.plans.at(-1), 'reload');
        }
    }
    await ui.choose('Repetir', false);
    assert.equal(ui.document.settings.environment.background.videoLoop, false);
    assert.equal(ui.plans.at(-1), 'graphics');
    await ui.choose('Video panorámico', '');
    assert.equal(ui.fields().Tipo.value, 'procedural');
    assert.equal(ui.document.settings.environment.background.asset, '');
});

test('image intensity and video cadence are typed graphics edits within the engine limits', async () => {
    const ui = inspector();
    await ui.choose('Tipo', 'hdr');
    await ui.choose('Imagen panorámica', images[0].id);
    await ui.choose('Intensidad', 1.75);
    assert.equal(ui.document.settings.environment.background.intensity, 1.75);
    assert.equal(ui.plans.at(-1), 'graphics');
    await ui.choose('Tipo', 'video');
    await ui.choose('Video panorámico', videos[1].id);
    const rate = 'FPS del fondo (0 = original)';
    await ui.choose(rate, 24);
    assert.equal(ui.document.settings.environment.background.videoFrameRate, 24);
    assert.equal(ui.plans.at(-1), 'graphics');
    const previous = ui.document;
    await ui.choose(rate, 61);
    assert.equal(ui.document, previous);
    assert.equal(Number(ui.fields()[rate].value), 24);
    await ui.choose(rate, 0);
    assert.equal(ui.document.settings.environment.background.videoFrameRate, 0);
});

test('a missing image stays identified until replaced, and clearing a selection is explicit', async () => {
    const scene = newDocument();
    const missing = asset('Moved.png').id;
    Object.assign(scene.settings.environment.background, {type: 'hdr', asset: missing});
    const ui = inspector(scene);
    await settle();
    const input = ui.fields()['Imagen panorámica'];
    assert.equal(input.value, missing);
    input.value = '';
    input.selectedIndex = -1;
    await input.onchange();
    assert.equal(input.value, missing);
    assert.equal(ui.document, scene);
    await ui.choose('Imagen panorámica', images[0].id);
    assert.equal(ui.document.settings.environment.background.asset, images[0].id);
    await ui.choose('Imagen panorámica', '');
    assert.equal(ui.document.settings.environment.background.type, 'procedural');
    assert.equal(ui.document.settings.environment.background.asset, '');
});

test('rapid draft changes ignore detached handlers and late lists, with a single catalogue request', async () => {
    let resolve;
    let reads = 0;
    const pending = new Promise(done => { resolve = done; });
    const ui = inspector(newDocument(), () => { reads++; return pending; });
    await ui.choose('Tipo', 'hdr');
    const stale = ui.fields()['Imagen panorámica'];
    await ui.choose('Tipo', 'video');
    await ui.choose('Tipo', 'solid');
    await ui.choose('Tipo', 'video');
    resolve(catalogue);
    await settle();
    assert.equal(stale.isConnected, false);
    assert.equal(stale.onchange, undefined);
    assert.equal(reads, 1);
    assert.equal(ui.plans.length, 0);
    const picker = ui.fields()['Video panorámico'];
    picker.value = images[0].id;
    await picker.onchange();
    assert.equal(picker.value, '');
    assert.equal(ui.document.settings.environment.background.type, 'solid');
    await ui.choose('Video panorámico', videos[0].id);
    picker.value = videos[1].id;
    await picker.onchange();
    assert.equal(ui.fields()['Video panorámico'].value, videos[0].id);
    assert.deepEqual(ui.plans, ['reload']);
});

test('a catalogue failure is visible and a rejected asset load restores the previous scene and controls', async () => {
    const initial = newDocument();
    const offline = inspector(initial, async () => { throw Error('catalogue unavailable'); });
    await offline.choose('Tipo', 'hdr');
    assert.equal(offline.fields()['Imagen panorámica'].disabled, true);
    const contains = node => node.textContent === 'catalogue unavailable' || node.children.some(contains);
    assert.ok(contains(offline.form));
    const ui = inspector(initial, () => catalogue, () => { throw Error('Environment images must be opaque'); });
    await ui.choose('Tipo', 'hdr');
    await assert.rejects(ui.choose('Imagen panorámica', images[0].id), /opaque/);
    assert.equal(ui.document, initial);
    assert.equal(ui.fields().Tipo.value, 'solid');
    assert.deepEqual(ui.plans, []);
});

test('Lighting and Background may share an ID or use different assets independently', async () => {
    const ui = inspector();
    await ui.choose('Tipo', 'hdr');
    await ui.choose('Imagen panorámica', images[0].id);
    const original = ui.document.settings.environment.background;
    await ui.choose('mode', 'ibl', 'lighting');
    await ui.choose('source', 'asset', 'lighting');
    for (const {id} of images.slice(0, 2)) {
        await ui.choose('Imagen IBL independiente', id, 'lighting');
        assert.equal(ui.fields('lighting')['Imagen IBL independiente'].value, id);
        assert.deepEqual(ui.document.settings.environment.background, original);
    }
    const ibl = ui.document.settings.environment.lighting;
    await ui.choose('Tipo', 'solid');
    assert.equal(ui.document.settings.environment.background.asset, '');
    assert.deepEqual(ui.document.settings.environment.lighting, ibl);
    await ui.choose('mode', 'ambient', 'lighting');
    assert.equal(ui.fields('lighting')['Imagen IBL independiente'], undefined);
    assert.equal(ui.document.settings.environment.lighting.asset, images[1].id);
});

test('registered project images survive an actual scene save, reopen and viewport load with ambient lighting', async t => {
    const base = await mkdtemp(join(tmpdir(), 'xacteryx-background-'));
    t.after(() => rm(base, {recursive: true, force: true}));
    const service = new EditorProjects(base);
    const project = new ProjectSession((op, data) => service.run(op, data));
    const initial = await project.create(base, 'Sky', newDocument());
    const source = initial.document;
    project.adopt(initial);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAGElEQVQI12P8z4AdsKxmCCVNgpGBAbthAPUIBAlCQ2RNAAAAAElFTkSuQmCC';
    const image = await project.call('assetImport', {name: 'Sky.png', base64: png});
    const list = () => project.call('hdrAssets');
    const items = await list();
    assert.equal(items.find(item => item.id === image.id).panorama, true);
    const ui = inspector(source, () => items, async next => {
        const recipe = viewportDocument(next, viewportDefaults, 'view');
        assert.deepEqual(recipe.settings.environment, next.settings.environment);
        assert.ok(environmentLoadOptions(recipe.settings, image.id).includeSky);
        await project.save(snapshotJSON(next), {serialized: true});
    });
    await ui.choose('Tipo', 'hdr');
    await ui.choose('Imagen panorámica', image.id);
    const fresh = new EditorProjects(base);
    const reopened = await fresh.run('open', {path: initial.path});
    assert.deepEqual(reopened.document.settings.environment, ui.document.settings.environment);
    assert.equal(reopened.document.settings.environment.lighting.mode, 'ambient');
    assert.deepEqual(reopened.document.assets.map(item => item.id), [image.id]);
    const again = inspector(reopened.document, () => items);
    await settle();
    assert.equal(again.fields()['Imagen panorámica'].value, image.id);
    // A simple VP8 chunk may exceed the catalogue's header read limit.
    const webp = Buffer.alloc(300000);
    Buffer.from('UklGRlQAAABXRUJQVlA4IEgAAABwAwCdASoIAAQAAkA4JagCdGuA/gGEAfwD2/7sA/QAGBrNwqAA/vkwQQWP/pQhn8S//6UIZ/Ev/+5wP46/xfXXP/VNmQwAAAA=', 'base64').copy(webp);
    webp.writeUInt32LE(webp.length - 8, 4);
    webp.writeUInt32LE(webp.length - 20, 16);
    const path = join(initial.path, 'assets', 'Large.webp');
    await writeFile(path, webp);
    assert.equal((await list()).find(item => item.path === 'Large.webp').panorama, true);
    assert.deepEqual(await readFile(path), webp);
});

test('Background and Atmosphere edits never change the private viewport camera', async t => {
    const saved = JSON.parse(await readFile(new URL('../fixtures/background-scene.json', import.meta.url)));
    const scene = newDocument();
    scene.settings = sceneSettings(saved.settings);
    scene.settings.environment.background.type = 'hdr';
    scene.settings.environment.background.asset = scene.settings.environment.lighting.asset;
    const original = structuredClone(scene);
    const recipe = viewportDocument(scene, viewportDefaults, 'view');
    assert.deepEqual(scene, original);
    assert.equal(recipe.entities.view.components.camera.far, 10000);
    const {client} = openTestWorker();
    t.after(() => client.dispose());
    const options = {remoteInput: true, systems: {physics: false, scripts: false, audio: false},
        renderAssets: [['box', 'mesh'], ['matte', 'material']]};
    await client.request('init', {scene: recipe, options, startPaused: true});
    const snapshot = await client.snapshot();
    assert.equal(snapshot.camera.guid, 'view');
    assert.equal(snapshot.camera.projection.far, 10000);
    const changed = structuredClone(scene);
    changed.settings.environment.atmosphere.hazeEnabled = !changed.settings.environment.atmosphere.hazeEnabled;
    assert.equal(planSceneEdit(scene, changed).kind, 'graphics');
    assert.equal(viewportDocument(changed, viewportDefaults, 'view').entities.view.components.camera.far, 10000);
    const second = structuredClone(changed);
    second.settings.environment.background.type = 'solid';
    second.settings.environment.background.asset = '';
    assert.equal(viewportDocument(second, viewportDefaults, 'view').entities.view.components.camera.far, 10000);
    const first = Object.values(second.entities).find(node => node.components.camera);
    first.enabled = false;
    insertNode(second, nodeDocument('Second', second.root, {camera: {enabled: true, far: 450}}));
    assert.equal(viewportDocument(second, viewportDefaults, 'view').entities.view.components.camera.far, 10000);
});

test('a shared IBL asset must finish its sky upload before the new background is accepted', async () => {
    const stats = {environmentBackground: {status: 'loading'}};
    const frame = {renderState: {skyVisible: true}, submitted: 12};
    let waits = 0;
    const game = {
        engine: {renderer: {stats}},
        async waitForPresentation({after, signal}) {
            assert.equal(after, 12);
            assert.equal(signal.aborted, false);
            waits++;
            stats.environmentBackground = {status: 'native'};
            return {...frame, submitted: 13};
        }
    };
    await waitForBackground(game, frame);
    assert.equal(waits, 1);
    stats.environmentBackground = {status: 'reload-failed', error: 'bad source'};
    await assert.rejects(waitForBackground(game, frame), /bad source/);
    await assert.rejects(waitForBackground(game, {...frame, renderState: {skyVisible: false}}), /Fondo no disponible/);
});
