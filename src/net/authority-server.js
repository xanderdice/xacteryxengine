import {createSimulationEndpoint} from '../core/simulation-worker-runtime.js';
import {sanitizeSceneForClient} from '../core/scene-authority.js';
import {SimulationInput} from '../core/input.js';
import {newGuid} from '../core/world.js';
import {sceneLimits} from '../core/scene.js';
import {movePlayer} from './prediction.js';
import {createWorldCollision} from './world-collision.js';
import {
    InputPacket, SnapshotPacket, controlPacket, newer, MAX_SNAPSHOT_BYTES,
    MSG_WELCOME, MSG_SPAWN_PLAYER, MSG_DESPAWN_PLAYER, MSG_TOPOLOGY
} from './protocol.js';

function renderDefinitions(scene, playerRender) {
    const registry = new Map();
    function add(render) {
        if (!render) return;
        registry.set(render.mesh, 'mesh');
        registry.set(render.material, 'material');
    }
    for (const node of Object.values(scene.entities)) {
        add(node.components.render);
        const splat = node.components.gaussianSplat;
        if (splat?.asset) registry.set(splat.asset, 'gaussianSplat');
    }
    add(playerRender);
    return [...registry];
}

function playerConnection(actant, send) {
    const input = new SimulationInput();
    const sample = {focused:true, character:{x:0,z:0,jump:false}, camera:{...input.camera}};
    return {
        clientGuid:newGuid(), playerActantGuid:actant.guid, actant, send,
        input, sample, packet:new InputPacket(),
        position:new Float64Array(3), velocity:new Float32Array(3),
        controls:{moveX:0, moveZ:0, jump:false, buttons:0, yaw:0, pitch:0},
        queue:Array.from({length:8}, () => new InputPacket()), head:0, queued:0, overflow:false,
        get pending() { return this.queued > 0; },
        lastReceived:0, lastFrame:0, lastProcessedSequenceId:0,
        snapshot:null, sequence:0, credit:0, lastKeyframe:0, forceFull:true
    };
}

// One authoritative scene per room. No network data is ever dispatched as a
// Worker command, asset URL, transform, simulation duration or script source.
export class AuthorityServer {
    static async open(scene, {
        fixedHz = 60, snapshotHz = 20, maxClients = 16, bytesPerSecond = 512 * 1024,
        speed = 4, movement = movePlayer, constrain = null, collision = null, playerRender = null,
        animationAssets = [], registerScripts = null
    } = {}) {
        if (scene?.version !== 2 || !Number.isInteger(fixedHz) || fixedHz < 1 || fixedHz > 240 ||
            !Number.isInteger(snapshotHz) || snapshotHz < 1 || !Number.isInteger(maxClients) || maxClients < 1 || maxClients > 64 ||
            !Number.isInteger(bytesPerSecond) || bytesPerSecond < 1024 || bytesPerSecond > 16*1024*1024 ||
            !Number.isFinite(speed) || speed < 0 || typeof movement !== 'function' ||
            (constrain !== null && typeof constrain !== 'function') ||
            (collision !== null && typeof collision !== 'function')) throw Error('Invalid room options');
        const {document} = sanitizeSceneForClient(scene);
        delete document.assets;
        delete document.metadata;
        const renderAssets = renderDefinitions(document, playerRender);
        const simulation = {...scene};
        delete simulation.assets;
        delete simulation.metadata;
        let initial;
        let response;
        const endpoint = createSimulationEndpoint(result => { initial = result; response = result; }, {registerScripts});
        try {
            await endpoint.receive({type:'init', scene:simulation, startPaused:true, clock:{fixedHz},
                options:{runtimeRole:'server', floatingOrigin:false, remoteInput:true, remoteAudio:true, renderAssets, animationAssets}});
            if (!initial?.ok) throw Error(initial?.error ?? 'Server initialization failed');
            // Player state and snapshots share world coordinates.
            const root = endpoint.engine.scenes.current;
            if (!root.active || !root.transform.updateSimulation().every((x,i) => x === Number(i % 5 === 0))) {
                throw Error('Player motion requires an active identity scene root');
            }
            const room = new AuthorityServer();
            Object.assign(room, {endpoint, initial, scene:document, fixedHz, snapshotHz:Math.min(snapshotHz,fixedHz),
                speed, movement, constrain, collision:collision ?? createWorldCollision(endpoint.engine.world, {physics:endpoint.engine.physics}), maxClients, bytesPerSecond, playerRender});
            room.inspectionQueue = Promise.resolve();
            room.inspectCommand = message => {
                const operation = room.inspectionQueue.then(async () => {
                    if (room.closed) throw Error('Authority session closed');
                    response = null;
                    await endpoint.receive(message);
                    if (!response?.ok) throw Error(response?.error ?? 'Authority inspection failed');
                    return response.inspection;
                });
                room.inspectionQueue = operation.catch(() => {});
                return operation;
            };
            room.layout = endpoint.layout();
            room.checkBudget(room.layout.snapshotFloats, 0);
            return room;
        } catch (error) {
            endpoint.dispose();
            throw error;
        }
    }
    constructor() {
        this.clients = new Map();
        this.players = [];
        this.phase = 0;
        this.timer = null;
        this.closed = false;
    }
    get engine() { return this.endpoint.engine; }
    get serverTick() { return this.engine.clock.fixedFrame >>> 0; }
    checkBudget(floats, players) {
        const bytes = (floats + 3 * players) * 4;
        if (bytes > MAX_SNAPSHOT_BYTES || bytes * (2*players + 1) > 32*1024*1024) throw Error('Room snapshot budget exceeded');
    }
    connect(send, close = null) {
        if (this.closed || typeof send !== 'function' || this.players.length >= this.maxClients ||
            this.layout.targets.length >= sceneLimits.maxActants) throw Error('Room unavailable');
        this.checkBudget(this.layout.snapshotFloats + 17, this.players.length + 1);
        const engine = this.engine, actant = engine.world.createActant('Player', false);
        engine.scenes.current.addChild(actant);
        if (this.playerRender) {
            const render = this.playerRender, registry = engine.workerRenderAssets;
            actant.addComponent('render', {...render, mesh:registry.get(render.mesh), material:registry.get(render.material)});
        }
        const peer = playerConnection(actant, send);
        peer.close = close;
        this.clients.set(peer.clientGuid, peer);
        this.players.push(peer);
        try {
            this.refresh(MSG_SPAWN_PLAYER, peer);
            return peer;
        } catch (error) {
            this.disconnect(peer.clientGuid);
            throw error;
        }
    }
    disconnect(id) {
        const peer = this.clients.get(id);
        if (!peer) return false;
        this.clients.delete(id);
        this.players.splice(this.players.indexOf(peer), 1);
        peer.actant.destroy();
        if (this.closed) peer.close?.();
        peer.snapshot = peer.send = peer.close = null;
        if (!this.closed) this.refresh(MSG_DESPAWN_PLAYER, peer);
        return true;
    }
    refresh(type, changed) {
        const layout = this.endpoint.layout(), players = this.players;
        this.checkBudget(layout.snapshotFloats, players.length);
        this.layout = layout;
        // Keep the endpoint matrix/pose layout intact. A roster-ordered
        // velocity suffix makes an exact rewind possible after a jump.
        layout.players = players.map(peer => peer.playerActantGuid);
        const words = layout.snapshotFloats + 3 * players.length;
        this.words = new Uint32Array(words);
        this.values = new Float32Array(this.words.buffer);
        this.transforms = new Float32Array(this.words.buffer, 0, layout.snapshotFloats);
        const event = {layout, clientGuid:changed?.clientGuid, playerActantGuid:changed?.playerActantGuid};
        const packet = controlPacket(type, this.serverTick, event);
        const welcome = type === MSG_SPAWN_PLAYER ? controlPacket(MSG_WELCOME, this.serverTick, {
            ...event, fixedHz:this.fixedHz, snapshotHz:this.snapshotHz, speed:this.speed,
            scene:this.scene, initial:this.initial, playerRender:this.playerRender
        }) : null;
        for (const peer of players) {
            peer.snapshot = new SnapshotPacket(words);
            peer.forceFull = true;
            peer.credit = Math.max(this.bytesPerSecond, peer.snapshot.bytes.length);
            const bytes = peer === changed ? welcome : packet;
            peer.send(bytes, bytes.length, peer.snapshot.bytes.length);
        }
    }
    receive(id, bytes) {
        const peer = this.clients.get(id);
        if (!peer) throw Error('Unknown player');
        const msg = peer.packet.read(bytes);
        if (!newer(msg.sequenceId, peer.lastReceived) || !newer(msg.fixedFrame, peer.lastFrame) ||
            newer(msg.ackSequenceId, peer.sequence) || newer(msg.serverTick, this.serverTick)) return false;
        // A slow display can submit several fixed steps together. Preserve
        // their order, but collapse an excessive burst to its latest intent.
        if (peer.queued === peer.queue.length || peer.overflow) {
            peer.queued = 0;
            peer.overflow = true;
        }
        const tail = (peer.head + peer.queued) % peer.queue.length;
        peer.packet = peer.queue[tail];
        peer.queue[tail] = msg;
        peer.queued++;
        peer.lastReceived = msg.sequenceId;
        peer.lastFrame = msg.fixedFrame;
        if (msg.ackSequenceId === 0 && peer.sequence) peer.forceFull = true;
        return true;
    }
    step() {
        if (this.closed) throw Error('Room closed');
        const dt = this.engine.clock.step, players = this.players;
        for (let i = 0; i < players.length; i++) {
            const peer = players[i], controls = peer.controls, input = peer.input.character;
            const transform = peer.actant.transform;
            if (peer.actant.destroyed) throw Error('Player must leave through disconnect');
            peer.position.set(transform.position);
            if (peer.pending) {
                const msg = peer.queue[peer.head], sample = peer.sample;
                sample.character.x = msg.moveX;
                sample.character.z = msg.moveZ;
                sample.character.jump = !!(msg.buttons & 1);
                sample.camera.buttons = msg.buttons & 31;
                peer.input.accept(sample);
                controls.yaw = msg.yaw;
                controls.pitch = msg.pitch;
                controls.buttons = msg.buttons;
            } else controls.buttons = 0;
            controls.moveX = input.x;
            controls.moveZ = input.z;
            controls.jump = input.jump;
            this.movement(peer.position, peer.velocity, controls, dt, this.speed);
            if (this.collision) this.collision(peer.position, peer.velocity, dt);
            if (this.constrain) this.constrain(peer, dt, this.engine);
            const p = peer.position;
            if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) throw Error('Invalid server movement');
            transform.setPosition(p[0], p[1], p[2]);
        }
        this.endpoint.advance();
        for (let i = 0; i < players.length; i++) {
            const peer = players[i];
            if (!peer.pending) continue;
            peer.lastProcessedSequenceId = peer.queue[peer.head].sequenceId;
            peer.head = (peer.head + 1) % peer.queue.length;
            peer.queued--;
            peer.overflow = false;
            peer.input.clear();
        }
        if (!players.length) return;
        if (this.endpoint.revision !== this.layout.topologyRevision) this.refresh(MSG_TOPOLOGY);
        this.phase += this.snapshotHz;
        if (this.phase < this.fixedHz) return;
        this.phase -= this.fixedHz;
        this.endpoint.pack(this.transforms);
        for (let i = 0; i < players.length; i++) this.values.set(players[i].velocity, this.layout.snapshotFloats + 3*i);
        const tick = this.serverTick;
        for (let i = 0; i < players.length; i++) {
            const peer = players[i], packet = peer.snapshot, seq = (peer.sequence + 1) >>> 0;
            const full = peer.forceFull || ((tick - peer.lastKeyframe) >>> 0) >= this.fixedHz;
            const length = packet.write(this.words, seq, peer.lastProcessedSequenceId, tick, this.layout.topologyRevision, full);
            peer.credit = Math.min(Math.max(this.bytesPerSecond, packet.bytes.length), peer.credit + this.bytesPerSecond / this.snapshotHz);
            if (peer.credit < length || peer.send(packet.bytes, length) === false) continue;
            packet.commit(this.words);
            peer.credit -= length;
            peer.sequence = seq;
            peer.forceFull = false;
            if (!packet.bytes[24]) peer.lastKeyframe = tick;
        }
    }
    start(onError = console.error) {
        if (this.closed || this.timer) throw Error('Room unavailable');
        const interval = 1000 / this.fixedHz;
        let next = performance.now() + interval;
        this.timer = setInterval(() => {
            try {
                const now = performance.now();
                for (let i = 0; i < 4 && now >= next; i++, next += interval) this.step();
                if (now - next > 1000) next = now + interval;
            } catch (error) {
                this.close();
                onError(error);
            }
        }, Math.max(1, Math.floor(interval)));
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        clearInterval(this.timer);
        while (this.players.length) this.disconnect(this.players.at(-1).clientGuid);
        this.endpoint.dispose();
        this.scene = this.layout = this.initial = this.values = this.words = this.transforms = null;
    }
}
