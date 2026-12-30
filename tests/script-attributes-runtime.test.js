import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../src/core/world.js';
import {Script, ScriptSystem, parseScriptAttributesSchema} from '../src/core/scripts.js';

const id = 'asset-00000000-0000-4000-8000-000000000001';
class Health extends Script {
    static attributes = {
        health: {type:'number', default:100, min:0, max:100, step:1},
        immortal: {type:'boolean', default:false},
        label: {type:'string', default:'NPC'},
        target: {type:'actant', default:''}
    };
    onInitialize() { this.current = this.attributes.health; }
    onAttributeChanged(key, value) { this.lastChange = [key, value]; }
}

test('declarative schema and strict validation', () => {
    assert.equal(parseScriptAttributesSchema(Health).health.max,100);
    assert.throws(() => parseScriptAttributesSchema(class Bad extends Script {static attributes={bad:{type:'number',min:5,max:1}};}),/bounds/);
});

test('live instance lookup, authority, updates and destruction', () => {
    const world=new World(), engine={world}, scripts=new ScriptSystem(engine);
    const a=world.createActant(), b=world.createActant();
    scripts.register(id,Health,'/assets/Health.js');
    const entry=scripts.add(a,Health,{health:40},true,'shared');
    entry.asset=id; entry.file='/assets/Health.js';
    scripts.sync();
    assert.equal(a.getScript('Health'),scripts.records.get(entry).instance);
    assert.equal(a.getScript('Health.js'),a.getScript(id));
    assert.equal(a.getScript(Health),a.getScript(id));
    assert.equal(a.getScripts().length,1);
    assert.equal(b.getScript(id),null);
    assert.equal(a.getScript(id).attributes.immortal,false);
    assert.equal(a.getScript(id).attributes.label,'NPC');
    assert.equal(a.getScript(id).attributes.target,'');
    scripts.setAttribute(a,id,'health',55);
    assert.deepEqual(a.getScript(id).lastChange,['health',55]);
    assert.throws(()=>scripts.setAttribute(a,id,'health',101),/Invalid number/);
    assert.throws(()=>scripts.setAttribute(a,id,'unknown',1),/Undeclared/);
    entry.enabled=false;
    assert.equal(a.getScript(id),null);
    entry.enabled=true;
    a.destroy();
    assert.equal(a.getScript(id),null);
    scripts.sync();
    scripts.dispose();
    assert.equal(world.scriptSystem,null);
});

test('server-only script is excluded from client runtime', () => {
    const world=new World(), system=new ScriptSystem({world},{runtimeRole:'client'}), a=world.createActant();
    assert.equal(system.add(a,Health,{},true,'server'),null);
    assert.equal(a.getScript('Health'),null);
    system.dispose();
});

import {extractDeclaredScriptAttributes} from '../editor/public/script-attributes.js';
test('editor extracts declarative metadata without executing user source', () => {
    const source = `export default class Player extends Script {
      // static attributes = { fake: {type:'number'} }
      static attributes = {
        speed: { type: 'number', default: 2, min: 0, max: 10, step: .5 },
        alive: { type: 'boolean', default: true },
        label: { type: 'string', default: 'Player' },
        target: { type: 'actant', default: '' },
      };
    }`;
    const result = extractDeclaredScriptAttributes(source);
    assert.equal(result.speed.max, 10);
    assert.equal(result.alive.default, true);
    assert.equal(result.label.default, 'Player');
    assert.equal(result.target.type, 'actant');
    assert.deepEqual(extractDeclaredScriptAttributes('static attributes = { bad: { type: run() } }'), {});
});

import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {serializeScene} from '../src/core/scene.js';
import {EditorProjects} from '../editor/editor-projects.js';
import {openProjectDualSession, inspectDualScript, editDualScript} from '../editor/dual-project.js';

test('authoritative Dual session inspects and edits live script without mutating authored scene', async t => {
    const base = await mkdtemp(join(tmpdir(), 'xacteryx-script-live-'));
    t.after(() => rm(base, {recursive:true, force:true}));
    const world = new World();
    const root = world.createActant('Room');
    const target = world.createActant('Enemy');
    root.addChild(target);
    const scene = serializeScene(root, {format:'entities'});
    const service = new EditorProjects(base);
    const created = await service.run('create', {base, name:'ScriptLive', document:scene});
    const project = await service.project(created.path);
    const asset = await service.run('assetCreate', {project:created.path, name:'Health', kind:'script'});
    await writeFile(join(project.assets, 'Health.js'), `
        export default class Health {
            static attributes = {maxHealth:{type:'number',default:100,min:0,max:200},regeneration:{type:'number',default:1,min:0,max:20}};
            constructor({engine,actant,attributes}){this.engine=engine;this.actant=actant;this.attributes=attributes;}
            onInitialize(){this.health=25;this.changed='';}
            onUpdate(){this.health=Math.min(this.attributes.maxHealth,this.health+this.attributes.regeneration*this.dt);}
            onAttributeChanged(key,value){this.changed=key+':'+value;}
        }
    `);
    scene.entities[target.guid].components.script = {enabled:true, bindings:[{asset:asset.id, authority:'server', enabled:true, attributes:{maxHealth:80}}]};
    const authored = JSON.stringify(scene);
    const http = createServer((req,res) => {res.writeHead(404);res.end();});
    http.listen(0,'127.0.0.1');
    await once(http,'listening');
    t.after(() => http.close());
    const refreshed = await service.project(created.path);
    const session = await openProjectDualSession(http, refreshed, scene, {origin:`http://127.0.0.1:${http.address().port}`});
    t.after(() => session.stop());
    session.room.step();
    const before = await inspectDualScript(session,target.guid);
    const script = before.actant.scripts[0];
    assert.equal(script.attributes.maxHealth,80);
    assert.ok(script.state.health > 25);
    assert.equal(script.authority,'server');
    session.room.step();
    const afterStep = await inspectDualScript(session,target.guid);
    assert.ok(afterStep.actant.scripts[0].state.health > script.state.health);
    const afterEdit = await editDualScript(session,{guid:target.guid,asset:asset.id,key:'maxHealth',value:120});
    assert.equal(afterEdit.actant.scripts[0].attributes.maxHealth,120);
    assert.equal(afterEdit.actant.scripts[0].state.changed,'maxHealth:120');
    await assert.rejects(editDualScript(session,{guid:target.guid,asset:asset.id,key:'maxHealth',value:250}),/Invalid number/);
    assert.equal(JSON.stringify(scene),authored);
});

import {Worker as NodeWorker} from 'node:worker_threads';
import {SimulationWorker} from '../src/core/simulation-worker.js';
import {setTimeout as delay} from 'node:timers/promises';

test('real SimulationWorker thread inspects and edits attributes during resume', async t => {
    const healthId = 'asset-00000000-0000-4000-8000-000000000091';
    const aiId = 'asset-00000000-0000-4000-8000-000000000092';
    const source = `
        import {parentPort} from 'node:worker_threads';
        import {createSimulationEndpoint} from ${JSON.stringify(new URL('../src/core/simulation-worker-runtime.js',import.meta.url).href)};
        class Health {
            static attributes={maxHealth:{type:'number',default:100,min:0,max:200},regeneration:{type:'number',default:1,min:0,max:20}};
            constructor({engine,actant,attributes}){this.engine=engine;this.actant=actant;this.attributes=attributes;}
            onInitialize(){this.health=30;this.lastChange='';}
            onUpdate(){this.health=Math.min(this.attributes.maxHealth,this.health+this.attributes.regeneration*this.dt);}
            onAttributeChanged(key,value){this.lastChange=key+':'+value;}
        }
        class EnemyAI {
            constructor({engine,actant,attributes}){this.engine=engine;this.actant=actant;this.attributes=attributes;}
            onInitialize(){this.same=this.actant.getScript('Health')!==null;this.other=this.engine.world.guids.get(this.attributes.target)?.getScript('Health')!==null;}
        }
        EnemyAI.attributes={target:{type:'actant',default:''}};
        const endpoint=createSimulationEndpoint((message,transfer=[])=>parentPort.postMessage(message,transfer),{
            registerScripts:registry=>{registry.register(${JSON.stringify(healthId)},Health);registry.register(${JSON.stringify(aiId)},EnemyAI);}
        });
        parentPort.on('message',message=>endpoint.receive(message));
    `;
    const thread = new NodeWorker(new URL('data:text/javascript,'+encodeURIComponent(source)),{type:'module'});
    const client = new SimulationWorker({
        addEventListener(type,fn){thread.on(type,type==='message'?data=>fn({data}):fn);},
        postMessage:(message,transfer)=>thread.postMessage(message,transfer),
        terminate:()=>thread.terminate()
    });
    t.after(()=>client.dispose());
    const world = new World(), root=world.createActant('Room'),a=world.createActant('A'),b=world.createActant('B');
    root.addChild(a);root.addChild(b);
    const scene=serializeScene(root,{format:'entities'});
    scene.entities[a.guid].components.script={enabled:true,bindings:[
        {asset:healthId,enabled:true,authority:'shared'},
        {asset:aiId,enabled:true,authority:'shared',attributes:{target:b.guid}}
    ]};
    scene.entities[b.guid].components.script={enabled:true,bindings:[{asset:healthId,enabled:true,authority:'shared'}]};
    const original=JSON.stringify(scene);
    await client.request('init',{scene,startPaused:true,options:{runtimeRole:'standalone'}});
    await client.resume();
    await delay(90);
    const inspected=await client.inspectActant(a.guid);
    assert.equal(inspected.actant.scripts.length,2);
    assert.ok(inspected.actant.scripts[0].state.health>30);
    assert.equal(inspected.actant.scripts[1].state.same,true);
    assert.equal(inspected.actant.scripts[1].state.other,true);
    const changed=await client.setScriptAttribute(a.guid,healthId,'maxHealth',150);
    assert.equal(changed.actant.scripts[0].attributes.maxHealth,150);
    assert.equal(changed.actant.scripts[0].state.lastChange,'maxHealth:150');
    await assert.rejects(client.setScriptAttribute(a.guid,healthId,'maxHealth',500),/Invalid number/);
    assert.equal(JSON.stringify(scene),original);
});
