import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {AuthorityServer} from '../src/net/authority-server.js';
import {NetworkSession} from '../src/net/network-session.js';
import {InputPacket, MSG_SNAPSHOT} from '../src/net/protocol.js';
import {PredictionBuffer} from '../src/net/prediction.js';
import {attachAuthorityWebSocket} from '../src/net/ws-server.js';

function level() {
    const world = new World(), root = world.createActant('Room');
    for (let i = 0; i < 12; i++) root.addChild(world.createActant('NPC'));
    return serializeScene(root, {format:'entities'});
}
function join(t, room, options = {}, admit = () => true) {
    const client = new NetworkSession({...options, send:bytes => room.receive(client.clientGuid,bytes)});
    t.after(() => client.close());
    const peer = room.connect((bytes,length) => {
        if (admit(bytes,length)) client.receive(bytes,length);
    });
    assert.equal(client.localPlayerGuid,peer.playerActantGuid);
    return client;
}
function near(a,b) { assert.ok(Math.abs(a-b)<1e-5, a+' != '+b); }
function x(session, guid) { return session.renderer.world.guids.get(guid).transform.updateSimulation()[12]; }

test('real endpoint, two players, immediate prediction, independent ACKs, remote interpolation and GPU mirror retirement',async t => {
    const room = await AuthorityServer.open(level(), {snapshotHz:60, playerRender:{enabled:true,mesh:'box',material:'matte',mobility:'dynamic'}});
    t.after(() => room.close());
    function graphics() {
        const mesh = {}, material = {};
        return {assets:new Map([['box',mesh],['matte',material]]),
            renderer:{world:new World(), meshes:new Set([mesh]), materials:new Set([material])}};
    }
    const a = join(t,room,graphics()), b = join(t,room,graphics());
    const owner = room.clients.get(a.clientGuid);
    assert.notEqual(owner.input,room.clients.get(b.clientGuid).input);
    room.step();
    assert.equal(a.snapshot.encoding,0);
    a.step({moveX:1});
    near(x(a,a.localPlayerGuid),4/60);
    near(owner.actant.transform.position[0],0);
    room.step();
    near(owner.actant.transform.position[0],4/60);
    assert.equal(a.snapshot.ackSequenceId,1);
    assert.equal(b.snapshot.ackSequenceId,0);
    assert.equal(a.snapshot.encoding,1);
    b.sample(1/120);
    near(x(b,a.localPlayerGuid),2/60);
    b.sample(1/120);
    near(x(b,a.localPlayerGuid),4/60);
    for (let i=0; i<140; i++) {
        a.step({moveX:1});
        b.step({moveZ:-1});
        room.step();
    }
    assert.equal(a.prediction.count,0);
    assert.equal(a.prediction.corrections,0);
    const gone = a.renderer.world.guids.get(b.localPlayerGuid);
    assert.ok(gone.getComponent('render'));
    assert.ok(room.disconnect(b.clientGuid));
    assert.ok(gone.destroyed);
    assert.equal(a.renderer.world.guids.has(b.localPlayerGuid),false);
    assert.equal(room.engine.world.guids.has(b.localPlayerGuid),false);
    a.step();
    room.step();
    assert.equal(a.snapshot.encoding,0);
    assert.equal(a.layout.players.length,1);
    near(x(a,a.localPlayerGuid),owner.actant.transform.position[0]);
});

test('authoritative wall rejects client speed, rewinds and replays pending inputs without a camera cut',async t => {
    const room = await AuthorityServer.open(level(), {snapshotHz:60,constrain(peer) {
        if (peer.position[0] > .04) {
            peer.position[0] = .04;
            peer.velocity[0] = 0;
        }
    }});
    t.after(() => room.close());
    const client = join(t,room,{prediction:{speed:15}});
    const peer = room.clients.get(client.clientGuid);
    room.step();
    client.step({moveX:1});
    room.step();
    near(client.prediction.position[0],peer.actant.transform.position[0]);
    near(client.prediction.position[0],.04);
    assert.equal(client.prediction.velocity[0],0);
    assert.equal(client.prediction.corrections,1);
    near(x(client,client.localPlayerGuid),.25);
    client.sample(.5);
    near(x(client,client.localPlayerGuid),.04+.21*Math.exp(-8));
    const ring = new PredictionBuffer({capacity:2});
    const slots = ring.slots.slice();
    const cmd = {sequenceId:1,moveX:1,moveZ:0,buttons:0,yaw:0,pitch:0};
    ring.predict(cmd,.25);
    ring.predict({...cmd,sequenceId:2},.25);
    assert.equal(ring.predict({...cmd,sequenceId:3},.25),false);
    assert.ok(ring.reconcile(1,[.1,0,0],[0,0,0]));
    assert.equal(ring.count,1);
    near(ring.position[0],1.1);
    assert.ok(!ring.reconcile(1,[.1,0,0],[0,0,0]));
    assert.throws(()=>ring.reconcile(3,[0,0,0],[0,0,0]),/Unsent/);
    assert.equal(ring.slots[0],slots[0]);
    assert.equal(ring.slots[1],slots[1]);
});

test('dropped delta never corrupts other peers, bounded input backlog drains after a keyframe',async t => {
    const room = await AuthorityServer.open(level(),{fixedHz:10,snapshotHz:10});
    t.after(() => room.close());
    let captures = 0;
    const a = join(t,room,{prediction:{capacity:4}},packet => packet[3] !== MSG_SNAPSHOT || ++captures !== 2);
    const b = join(t,room);
    room.step();
    for (let i=0; i<13; i++) {
        a.step({moveX:1});
        b.step();
        room.step();
        if (i === 1) {
            assert.equal(a.serverTick,1);
            assert.equal(b.serverTick,3);
        }
    }
    assert.equal(a.serverTick,room.serverTick);
    assert.equal(a.prediction.count,0);
    near(a.prediction.position[0],room.clients.get(a.clientGuid).position[0]);
});

test('replayed and oversized inputs cannot buy simulation time or advance acknowledgements',async t => {
    const room = await AuthorityServer.open(level(),{maxClients:1,snapshotHz:60});
    t.after(() => room.close());
    const peer = room.connect(()=>{});
    assert.throws(()=>room.connect(()=>{}),/unavailable/);
    const packet = new InputPacket();
    for (let i = 1; i <= 25; i++) {
        const bytes = packet.write({sequenceId:i,fixedFrame:i,buttons:0,moveX:1,moveZ:1,yaw:0,pitch:0});
        assert.ok(room.receive(peer.clientGuid,bytes));
        assert.equal(room.receive(peer.clientGuid,bytes),false);
    }
    assert.equal(peer.lastProcessedSequenceId,0);
    packet.view.setFloat32(25,NaN,true);
    assert.throws(()=>room.receive(peer.clientGuid,packet.bytes),/movement/);
    room.step();
    near(Math.hypot(...peer.position),4/60);
    assert.equal(peer.lastProcessedSequenceId,25);
    room.step();
    near(Math.hypot(...peer.position),4/60);
});

test('server and client run trusted role registrations with no private welcome data',async t => {
    const doc = level(), log = [];
    const bindings = ['server','client','shared'].map(authority => ({asset:'asset-'+crypto.randomUUID(),enabled:true,authority}));
    doc.entities[doc.root].components.script = {enabled:true,bindings};
    const registerScripts = registry => {
        for (const b of bindings) if (registry.allows(b.authority)) {
            registry.register(b.asset,class { onUpdate(){log.push(registry.runtimeRole+'-'+b.authority);} });
        }
    };
    const room = await AuthorityServer.open(doc,{snapshotHz:60,registerScripts});
    t.after(() => room.close());
    const client = join(t,room,{registerScripts});
    assert.ok(!JSON.stringify(client.scene).includes(bindings[0].asset));
    room.step();
    client.step();
    assert.deepEqual(log,['server-server','server-shared','client-client','client-shared']);
});

async function eventually(predicate) {
    for (let i=0; i<300; i++) {
        if (predicate()) return;
        await delay(10);
    }
    assert.fail('Timed out waiting for WebSocket');
}

async function host(t) {
    const room = await AuthorityServer.open(level(), {snapshotHz:60});
    const http = createServer(), errors = [];
    const detach = attachAuthorityWebSocket(http,room,{authorize:request=>request.url==='/play',onError:error=>errors.push(error)});
    http.listen(0,'127.0.0.1');
    await once(http,'listening');
    t.after(async () => {
        detach();
        room.close();
        await new Promise(resolve=>http.close(resolve));
        assert.deepEqual(errors,[]);
    });
    return {port:http.address().port,room};
}

test('RFC 6455 upgrade, masked fragments across TCP reads, interleaved ping, close and player removal',async t => {
    const {room,port} = await host(t);
    const socket = connect(port,'127.0.0.1');
    t.after(()=>socket.destroy());
    const chunks = [];
    socket.on('data',chunk=>chunks.push(chunk));
    socket.write('GET /play HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n');
    await eventually(()=>chunks.length);
    assert.match(Buffer.concat(chunks).toString('latin1'),/101 Switching Protocols[\s\S]*s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
    function masked(op, bytes) {
        const frame = Buffer.from([op,128|bytes.length,1,2,3,4,...bytes]);
        for (let i=0;i<bytes.length;i++) frame[6+i]^=1+(i&3);
        return frame;
    }
    const input = new InputPacket().write({sequenceId:1,fixedFrame:1,moveX:1,moveZ:0,yaw:0,pitch:0,buttons:0});
    const first = masked(2,input.slice(0,7));
    socket.write(first.subarray(0,1));
    socket.write(Buffer.concat([first.subarray(1),masked(137,[99]),masked(128,input.slice(7))]));
    await eventually(()=>room.players[0]?.pending && Buffer.concat(chunks).includes(Buffer.from([138,1,99])));
    room.step();
    assert.equal(room.players[0].lastProcessedSequenceId,1);
    socket.write(masked(136,[3,232]));
    await eventually(()=>room.players.length===0);
});

if (typeof WebSocket === 'function') test('native WebSocket client receives welcome, full and delta from a headless room',async t => {
    const {room,port} = await host(t);
    const errors = [], client = new NetworkSession({onError:e=>errors.push(e)});
    t.after(()=>client.close());
    client.connect('ws://127.0.0.1:'+port+'/play');
    await eventually(()=>client.ready);
    for (let i=1; i<=3; i++) {
        client.step({moveZ:1});
        await eventually(()=>room.players[0]?.pending);
        room.step();
        await eventually(()=>client.serverTick===i);
    }
    assert.equal(client.snapshot.encoding,1);
    near(client.prediction.position[2],.2);
    assert.deepEqual(errors,[]);
    client.close();
    await eventually(()=>room.players.length===0);
});

test('steady-state server and two clients reuse binary buffers and collections without JSON, map, filter or cloning', async t => {
    const room = await AuthorityServer.open(level(),{snapshotHz:60});
    t.after(()=>room.close());
    const a = join(t,room), b = join(t,room);
    const move = {moveX:1};
    function tick() {
        a.step(move);
        b.step();
        room.step();
    }
    tick();
    tick();
    // Instrument only synchronous in-process ticks. Socket events and topology
    // admissions are outside the steady-state codec and prediction path.
    const originals = new Map();
    const targets = ['Map','Set','Float32Array','Float64Array','Uint8Array','Uint32Array','ArrayBuffer','DataView'];
    const stringify = JSON.stringify, map = Array.prototype.map, filter = Array.prototype.filter, clone = globalThis.structuredClone;
    let calls = 0;
    function construct(target,args) { calls++; return Reflect.construct(target,args); }
    function apply(target,receiver,args) { calls++; return Reflect.apply(target,receiver,args); }
    try {
        for (const name of targets) {
            originals.set(name,globalThis[name]);
            globalThis[name] = new Proxy(globalThis[name],{construct});
        }
        JSON.stringify = new Proxy(stringify,{apply});
        Array.prototype.map = new Proxy(map,{apply});
        Array.prototype.filter = new Proxy(filter,{apply});
        globalThis.structuredClone = new Proxy(clone,{apply});
        for (let i=0; i<180; i++) tick();
    } finally {
        JSON.stringify = stringify;
        Array.prototype.map = map;
        Array.prototype.filter = filter;
        globalThis.structuredClone = clone;
        for (const [name,original] of originals) globalThis[name] = original;
    }
    assert.equal(calls,0);
    assert.equal(b.serverTick,182);
});

test('lost last command at ring capacity is retried without double prediction or unbounded history', async t => {
    const room = await AuthorityServer.open(level(),{snapshotHz:60});
    t.after(()=>room.close());
    let drop = true;
    const client = new NetworkSession({prediction:{capacity:2},send:bytes=>{
        if (drop) return true;
        return room.receive(client.clientGuid,bytes);
    }});
    t.after(()=>client.close());
    room.connect((bytes,n)=>client.receive(bytes,n));
    client.step({moveX:1});
    client.step({moveX:1});
    assert.equal(client.prediction.count,2);
    drop = false;
    client.step({moveX:1});
    assert.equal(client.prediction.count,2);
    room.step();
    assert.equal(client.prediction.count,0);
    assert.equal(client.snapshot.ackSequenceId,2);
    near(client.prediction.position[0],4/60);
});

test('a delayed snapshot cannot resurrect a disconnected player or corrupt the new topology', async t => {
    const room = await AuthorityServer.open(level(),{snapshotHz:60});
    t.after(()=>room.close());
    let delayed;
    const a = join(t,room,{},(bytes,length)=>{
        if (bytes[3] === MSG_SNAPSHOT && !delayed) delayed = bytes.slice(0,length);
        return true;
    });
    const b = join(t,room);
    room.step();
    room.disconnect(b.clientGuid);
    room.step();
    assert.equal(a.receive(delayed),false);
    assert.equal(a.serverTick,2);
    assert.equal(a.renderer.world.guids.has(b.localPlayerGuid),false);
});

test('transport backpressure never commits a skipped delta or stalls another client',async t=>{
    const room = await AuthorityServer.open(level(),{snapshotHz:60});
    t.after(()=>room.close());
    const a = new NetworkSession({send:bytes=>room.receive(a.clientGuid,bytes)});
    t.after(()=>a.close());
    let blocked = false;
    room.connect((bytes,n)=>blocked ? false : a.receive(bytes,n));
    const b = join(t,room);
    room.step();
    blocked = true;
    for (let i=0;i<8;i++) {
        b.step({moveX:1});
        room.step();
    }
    assert.equal(a.serverTick,1);
    assert.equal(b.serverTick,9);
    blocked = false;
    room.step();
    assert.equal(a.snapshot.sequenceId,2);
    assert.equal(a.serverTick,10);
    assert.equal(a.snapshot.encoding,1);
    assert.deepEqual(a.snapshot.base,b.snapshot.base);
});

test('30 Hz client frame queues two 60 Hz inputs in order, predicting before the first publication',async t=>{
    const room = await AuthorityServer.open(level(),{snapshotHz:60});
    t.after(()=>room.close());
    const client = join(t,room);
    const moving = {moveX:1};
    client.update(0,moving);
    client.update(1000/30,moving);
    near(x(client,client.localPlayerGuid),8/60);
    room.step();
    assert.equal(client.snapshot.ackSequenceId,1);
    assert.equal(client.prediction.count,1);
    near(client.prediction.position[0],8/60);
    room.step();
    assert.equal(client.snapshot.ackSequenceId,2);
    assert.equal(client.prediction.corrections,0);
    near(room.players[0].position[0],8/60);
});
