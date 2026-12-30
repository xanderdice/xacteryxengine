import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {EditorProjects} from '../editor/editor-projects.js';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {scriptFilename, scriptClassName, scriptExportedClass, scriptInspectorLabel} from '../editor/public/script-names.js';
import {formatViewportStats, formatViewportMemory} from '../editor/public/viewport-stats.js';

test('script naming normalizes .js suffix and creates valid PascalCase identifiers', () => {
    assert.equal(scriptFilename('Player.js'), 'Player.js');
    assert.equal(scriptFilename('Player.js.js'), 'Player.js');
    assert.equal(scriptFilename('mi-enemigo'), 'mi-enemigo.js');
    assert.equal(scriptClassName('mi-enemigo.js'), 'MiEnemigo');
    assert.equal(scriptClassName('mi_jugador.js'), 'MiJugador');
    assert.equal(scriptClassName('playerController.js'), 'PlayerController');
    assert.equal(scriptClassName('123enemy.js'), 'Script123enemy');
    assert.equal(scriptClassName('---.js'), 'Script');
});

test('project asset creation uses normalized filename and generated class', async t => {
    const root = await mkdtemp(join(tmpdir(), 'xacteryx-script-ui-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const service = new EditorProjects(root);
    const world = new World();
    const scene = serializeScene(world.createActant('Root'), {format:'entities'});
    const project = await service.run('create', {base:root, name:'Scripts', document:scene});
    for (const [input, filename, className] of [
        ['Player.js', 'Player.js', 'Player'],
        ['mi-enemigo', 'mi-enemigo.js', 'MiEnemigo'],
        ['PlayerController.js.js', 'PlayerController.js', 'PlayerController']
    ]) {
        const created = await service.run('assetCreate', {project:project.path, kind:'script', name:input});
        assert.equal(created.name, filename);
        const source = await readFile(join(project.path, 'assets', filename), 'utf8');
        assert.match(source, new RegExp(`export default class ${className} extends Script`));
        assert.equal(scriptExportedClass(source), className);
    }
});

test('Inspector script labels use the filename and actual class, omitting anonymous classes', () => {
    assert.equal(scriptExportedClass('export default class CustomPlayer extends Script {}'), 'CustomPlayer');
    assert.equal(scriptExportedClass('class EnemyLogic {}\nexport default EnemyLogic'), 'EnemyLogic');
    assert.equal(scriptExportedClass('export default class extends Script {}'), null);
    assert.equal(scriptInspectorLabel('actors/Player.js', 'CustomPlayer'), 'Player.js (CustomPlayer)');
    assert.equal(scriptInspectorLabel('actors/Anonymous.js', null), 'Anonymous.js');
});

test('viewport statistics show FPS, mesh/total draws, camera triangles and memory totals', () => {
    const result = formatViewportStats(16.6666667, 2, 10, 1038348, 10485760, {
        usedJSHeapSize:5242880, totalJSHeapSize:12582912
    });
    assert.deepEqual(result, {
        fps:'60.0', draws:'2/10', triangles:'1038348', vram:'10.00 MiB', heap:'5.00 MiB/12.00 MiB'
    });
    assert.equal(formatViewportMemory(512 * 1024), '512.0 KiB');
    assert.equal(formatViewportStats(0, null, null, null, 0, undefined).heap, 'N/D');
    assert.equal(formatViewportStats(0, null, null, null, 0, undefined).draws, '—/—');
});
