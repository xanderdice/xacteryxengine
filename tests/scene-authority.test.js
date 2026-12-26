import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {World} from '../src/core/world.js';
import {serializeScene, validateSceneComponent} from '../src/core/scene.js';
import {ScriptSystem, validateScriptBindings} from '../src/core/scripts.js';
import {collectAuthorityAssets, sanitizeSceneForClient} from '../src/core/scene-authority.js';
import {EditorProjects} from '../editor/editor-projects.js';

function binding(authority, asset = 'asset-' + crypto.randomUUID()) {
    return {asset, enabled:true, attributes:{}, ...(authority ? {authority} : {})};
}
function documentWith(bindings, format = 'entities') {
    const world = new World(), root = world.createActant('Room');
    root.addComponent('script', {bindings});
    root.addComponent('light', {type:'point'});
    return serializeScene(root, {format});
}

test('binding authority round trip, strict validation and legacy omission', () => {
    const bindings = [binding(), binding('shared'), binding('client'), binding('server')];
    const data = documentWith(bindings);
    assert.deepEqual(data.entities[data.root].components.script.bindings, bindings);
    for (const authority of ['owner', '', null, false, 1, undefined]) {
        const list = [{...binding(), authority}];
        assert.throws(() => validateScriptBindings(list), /authority/);
        assert.throws(() => validateSceneComponent('script', {enabled:true,bindings:list}), /authority/);
    }
    assert.throws(() => new ScriptSystem({}, {runtimeRole:'admin'}), /role/);
});

test('standalone, server and client prepare and execute only admitted bindings', () => {
    for (const runtimeRole of ['standalone','server','client']) {
        const world = new World(), engine = {world, runtimeRole, clock:{step:1/60}};
        const root = world.createActant(), calls = [];
        const scripts = new ScriptSystem(engine), expected = [];
        const bindings = [binding('server'), binding('client'), binding('shared'), binding()];
        for (const item of bindings) {
            if (runtimeRole !== 'standalone' && item.authority && item.authority !== 'shared' && item.authority !== runtimeRole) continue;
            expected.push(item.asset);
            scripts.register(item.asset, class { onUpdate() { calls.push(item.asset); } });
        }
        root.addComponent('script', {bindings});
        assert.equal(scripts.prepare(root), expected.length);
        scripts.step(1/60);
        assert.deepEqual(calls, expected);
        scripts.dispose();
    }
});

test('sanitization removes private attributes, assets and empty scripts from v2 and prefab nodes', () => {
    const secret = binding('server'), client = binding('client');
    secret.attributes.password = 'private attribute';
    const original = documentWith([client, secret, secret]);
    original.assets = [{id:secret.asset, path:'private.js'}, {id:client.asset, path:'public.js'}];
    const result = sanitizeSceneForClient(original);
    assert.deepEqual(result.serverScriptAssets, [secret.asset]);
    assert.deepEqual(result.clientScriptAssets, [client.asset]);
    assert.deepEqual(result.document.assets, [original.assets[1]]);
    assert.equal(JSON.stringify(result.document).includes(secret.asset), false);
    assert.doesNotMatch(JSON.stringify(result.document), /private/);
    assert.equal(original.entities[original.root].components.script.bindings.length, 3);
    const v2 = sanitizeSceneForClient(documentWith([secret])).document;
    assert.deepEqual(Object.keys(v2.entities[v2.root].components), ['light']);
    const prefab = sanitizeSceneForClient(documentWith([secret], 'nodes')).document;
    assert.deepEqual(prefab.nodes[0].components.map(c => c.type), ['light']);
    assert.throws(() => collectAuthorityAssets([original,documentWith([binding('shared',secret.asset)])]), /Conflicting/);
});

test('project split keeps private scripts and their helpers out of the client build and preserves originals', async t => {
    const base = await mkdtemp(join(tmpdir(), 'xe-split-'));
    t.after(() => rm(base, {recursive:true, force:true}));
    const service = new EditorProjects(base);
    const project = await service.run('create', {base, name:'Split', document:documentWith([])});
    const call = (op, data) => service.run(op, {project:project.path, ...data});
    const add = name => call('assetCreate',{kind:'script',name});
    const client = await add('Visible'), server = await add('Secret');
    await add('SharedHelper');
    await add('PrivateHelper');
    const file = name => join(project.path,'assets',name+'.js');
    await writeFile(file('Visible'), 'import "./SharedHelper.js"; export default class Visible {}');
    await writeFile(file('Secret'), 'import "./PrivateHelper.js"; export default class Secret {}');
    const document = documentWith([binding('client',client.id),binding('server',server.id)]);
    await call('sceneSave',{name:'Main.json',document});
    const result = await call('projectBuild',{trustedScripts:true});
    assert.deepEqual(result.authority,{clientScriptAssets:[client.id],serverScriptAssets:[server.id]});
    const files = result.files.map(f => f.path);
    assert.ok(files.includes('assets/SharedHelper.js'));
    assert.ok(files.includes('assets/Visible.js'));
    assert.doesNotMatch(files.join(' '),/Secret|PrivateHelper/);
    for (const path of ['index.html','assets/scenes/Main.json']) {
        const source = await readFile(join(result.path,path),'utf8');
        assert.ok(!source.includes(server.id));
        assert.doesNotMatch(source,/Secret|PrivateHelper/);
    }
    const scene = join(project.path,'scenes','Main.json');
    assert.ok((await readFile(scene,'utf8')).includes(server.id));
    const cli = spawnSync(process.execPath,['--experimental-vm-modules','tools/build.js','--authority',scene],{encoding:'utf8'});
    assert.equal(cli.status,0,cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout), result.authority);
    const play = await call('playSession',{scene:'Main.json'});
    const session = service.playSessions.get(play.id);
    assert.equal(session.paths.has('Secret.js'),false);
    assert.equal(session.paths.has('PrivateHelper.js'),false);
    assert.equal(session.paths.has('SharedHelper.js'),true);
    assert.ok(!JSON.stringify(session.document).includes(server.id));
    await writeFile(file('Visible'),'import "./Secret.js"; export default class Invalid {}');
    await assert.rejects(call('projectBuild',{trustedScripts:true}), /preflight/);
});
