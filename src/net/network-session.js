import {Clock} from '../core/clock.js';
import {World, validGuid} from '../core/world.js';
import {ScriptSystem} from '../core/scripts.js';
import {createWorkerScenePresentation} from '../core/scene.js';
import {PredictionBuffer} from './prediction.js';
import {createWorldCollision} from './world-collision.js';
import {InputPacket, SnapshotPacket, MAX_SNAPSHOT_BYTES, MAX_CONTROL_BYTES, MSG_WELCOME, MSG_SNAPSHOT, messageType, readControl, newer, snapshotRevision} from './protocol.js';

const idle = Object.freeze({moveX:0, moveZ:0});
const noRender = () => {};
const live = Object.freeze({manualFrame:false});
const manual = Object.freeze({manualFrame:true});

// This socket boundary owns the browser-provided ArrayBuffer. The codecs
// themselves operate on borrowed bytes and never retain the event.
function socketMessage(event) {
    const session = this;
    try {
        // Browser WebSocket supplies an external ArrayBuffer per event. The
        // platform requires one borrowed view to copy it; all decoding views,
        // decoded state and snapshot storage are persistent thereafter.
        if (!(event.data instanceof ArrayBuffer) || event.data.byteLength > MAX_CONTROL_BYTES) {
            throw Error('Invalid or oversized binary message');
        }
        // Large topology messages are cold-path only, never steady-state snapshots.
        if (event.data.byteLength > session.rx.length) {
            session.receive(new Uint8Array(event.data));
        } else {
            session.rx.set(new Uint8Array(event.data));
            session.receive(session.rx, event.data.byteLength);
        }
    } catch (error) {
        session.close();
        session.onError(error);
    }
}

export class NetworkSession {
    constructor({renderer = {world:new World()}, assets = new Map(), send, registerScripts,
        input = null, prediction = {}, onError = console.error, onReady = null} = {}) {
        this.renderer = renderer;
        this.assets = assets;
        this.send = send;
        this.registerScripts = registerScripts;
        this.predictionOptions = prediction;
        this.input = input;
        this.onReady = onReady;
        this.onError = onError;
        this.retirement = {onError};
        this.packet = new InputPacket();
        this.rxBuffer = new ArrayBuffer(64 * 1024);
        this.rx = new Uint8Array(this.rxBuffer);
        this.rxView = new DataView(this.rxBuffer);
        this.rxF32 = new Float32Array(this.rxBuffer);
        this.intent = {sequenceId:0, fixedFrame:0, moveX:0, moveZ:0, buttons:0, yaw:0, pitch:0};
        this.controls = {};
        this.held = idle;
        this.fixed = this.fixed.bind(this);
        this.serverTick = this.frame = 0;
        // Fixed-size sequence/timestamp ring; no allocations in the input hot path.
        this.sentAt = new Float64Array(128);
        this.sentSequence = new Uint32Array(128);
        this.rttMs = NaN;
        this.lastReconciliationError = NaN;
        this.closed = false;
        this.ready = false;
    }
    connect(url) {
        if (this.closed || this.socket || this.send) throw Error('Session already bound');
        const socket = this.socket = new WebSocket(url);
        socket.binaryType = 'arraybuffer';
        socket.onmessage = socketMessage.bind(this);
        socket.onclose = () => this.close();
        socket.onerror = () => this.onError(Error('Network transport failed'));
        this.send = bytes => {
            if (socket.readyState !== 1 || socket.bufferedAmount > 16384) return false;
            socket.send(bytes);
            return true;
        };
        return this;
    }
    welcome(data) {
        if (this.ready || !validGuid(data.clientGuid) || !validGuid(data.playerActantGuid) ||
            !Number.isInteger(data.fixedHz) || data.fixedHz < 1 || data.fixedHz > 240 ||
            !Number.isInteger(data.snapshotHz) || data.snapshotHz < 1 || data.snapshotHz > data.fixedHz) throw Error('Invalid welcome');
        this.clientGuid = data.clientGuid;
        this.localPlayerGuid = data.playerActantGuid;
        this.scene = data.scene;
        this.clock = new Clock({fixedHz:data.fixedHz, runtimePolicy:'best-effort', fps:0});
        this.snapshotHz = data.snapshotHz;
        this.prediction = new PredictionBuffer({speed:data.speed, ...this.predictionOptions});
        this.projection = createWorkerScenePresentation(this.renderer, data.scene, {
            assets:this.assets, remoteInput:true, remoteAudio:true,
            network:{localPlayerGuid:this.localPlayerGuid, playerRender:data.playerRender, prediction:this.prediction}
        });
        try {
            // The client World has been hydrated from the sanitized scene.
            // Explicit collision overrides remain available for game-specific motors.
            if (!this.predictionOptions.collision) {
                this.prediction.collision = createWorldCollision(this.renderer.world);
            }
            this.projection.bindTargets(data.initial.targets, data.initial.poses, data.initial.morphs);
            this.setLayout(data.layout);
            const world = this.renderer.world;
            const runtime = {world, root:world.root, runtimeRole:'client', input:this.input, clock:this.clock,
                localPlayerGuid:this.localPlayerGuid, get time() { return this.clock.current; }};
            this.scripts = runtime.scripts = new ScriptSystem(runtime);
            this.registerScripts?.(this.scripts);
            this.scripts.prepare(world.root);
            this.ready = true;
            this.onReady?.(this);
        } catch (error) {
            this.close();
            throw error;
        }
    }
    setLayout(layout) {
        if (!Array.isArray(layout.players) || layout.players.length > 64 || !layout.players.every(validGuid) ||
            new Set(layout.players).size !== layout.players.length || !Number.isInteger(layout.snapshotFloats) ||
            layout.snapshotFloats < layout.targets.length * 17) throw Error('Invalid player roster');
        const player = layout.players.indexOf(this.localPlayerGuid);
        const target = layout.targets.findIndex(t => t.guid === this.localPlayerGuid);
        if (player < 0 || target < 0) throw Error('Missing local player');
        const packet = new SnapshotPacket(layout.snapshotFloats + layout.players.length * 3);
        if (packet.bytes.length > this.rx.length) {
            // Cold topology changes may grow the receive budget. Steady-state
            // snapshots never resize it or allocate decoding views.
            this.rxBuffer = new ArrayBuffer(packet.bytes.length);
            this.rx = new Uint8Array(this.rxBuffer);
            this.rxView = new DataView(this.rxBuffer);
            this.rxF32 = new Float32Array(this.rxBuffer, 0, Math.floor(this.rxBuffer.byteLength / 4));
        }
        this.projection.reconcileTopology(layout, this.retirement);
        this.scripts?.releaseDetached();
        this.localPlayer = this.renderer.world.guids.get(this.localPlayerGuid);
        this.layout = layout;
        this.positionOffset = target * 17 + 13;
        this.velocityOffset = layout.snapshotFloats + player * 3;
        this.snapshot = packet;
        this.publication = {values:packet.values.subarray(0,layout.snapshotFloats), topologyRevision:layout.topologyRevision,
            camera:null, timing:{fixedFrame:0}};
        this.requestFull = true;
    }
    receive(bytes, length = bytes.length) {
        if (this.closed) return false;
        const type = messageType(bytes, length);
        if (type === MSG_WELCOME) {
            this.welcome(readControl(bytes, length));
            return true;
        }
        if (!this.ready) throw Error('Expected welcome');
        if (type !== MSG_SNAPSHOT) {
            const event = readControl(bytes, length);
            if (event.layout.topologyRevision <= this.layout.topologyRevision) return false;
            this.setLayout(event.layout);
            return true;
        }
        const revision = snapshotRevision(bytes, length);
        if (revision < this.layout.topologyRevision) return false;
        if (revision !== this.layout.topologyRevision) throw Error('Unexpected snapshot topology');
        const packet = this.snapshot;
        if (!packet.read(bytes, length)) {
            this.requestFull = true;
            return false;
        }
        const elapsed = (packet.serverTick - this.serverTick) >>> 0;
        if (this.serverTick && !newer(packet.serverTick, this.serverTick)) throw Error('Invalid server tick');
        this.serverTick = packet.serverTick;
        this.requestFull = false;
        this.prediction.reconcile(packet.ackSequenceId, packet.values, packet.values, this.positionOffset, this.velocityOffset);
        this.lastReconciliationError = this.prediction.lastReconciliationError;
        const ack = packet.ackSequenceId, slot = ack & 127;
        if (ack && this.sentSequence[slot] === ack && this.sentAt[slot] > 0) {
            const sample = performance.now() - this.sentAt[slot];
            if (sample >= 0 && Number.isFinite(sample)) this.rttMs = Number.isFinite(this.rttMs) ? this.rttMs * .875 + sample * .125 : sample;
            this.sentAt[slot] = 0;
        }
        this.frame += elapsed;
        this.publication.timing.fixedFrame = this.frame;
        this.sampleAge = 0;
        this.sample(0);
        return true;
    }
    fixed(dt, timing) {
        this.scripts.step(dt);
        const command = this.intent, input = this.held;
        if (this.prediction.full) {
            // Re-send the last command, never simulate it twice. This breaks
            // the deadlock if a lossy transport dropped the last pending input.
            this.send(this.packet.write(command, 0, this.serverTick), this.packet.bytes.length);
            return;
        }
        command.sequenceId = (this.prediction.sequenceId + 1) >>> 0;
        command.fixedFrame = timing.fixedFrame >>> 0;
        if (this.input) {
            const controls = this.input.readCharacterControls(this.controls);
            command.moveX = controls.x;
            command.moveZ = controls.z;
            command.buttons = Number(controls.jump);
        } else {
            command.moveX = input.moveX ?? 0;
            command.moveZ = input.moveZ ?? 0;
            command.buttons = input.buttons ?? Number(!!input.jump);
        }
        command.yaw = input.yaw ?? 0;
        command.pitch = input.pitch ?? 0;
        const bytes = this.packet.write(command, this.requestFull ? 0 : this.snapshot.sequenceId, this.serverTick);
        if (this.send(bytes, bytes.length) !== false) {
            const slot = command.sequenceId & 127;
            this.sentSequence[slot] = command.sequenceId;
            this.sentAt[slot] = performance.now();
            this.prediction.predict(command, dt);
        }
    }
    sample(dt) {
        if (!this.ready) return;
        if (!Number.isFinite(dt) || dt < 0) throw Error('Invalid presentation delta');
        this.prediction.decay(dt);
        if (!this.snapshot.ready) {
            // A join may precede the first network sample by several fixed
            // steps. Present local movement immediately while waiting for it.
            const p = this.prediction.position, error = this.prediction.visualErrorOffset;
            if (!this.localPlayer.enabled) this.localPlayer.setEnabled(true);
            this.localPlayer.transform.setPosition(p[0]+error[0], p[1]+error[1], p[2]+error[2]);
            return;
        }
        this.sampleAge += dt;
        this.camera = this.projection.applyAndSample(this.publication, Math.min(1, this.sampleAge * this.snapshotHz))?.camera??null;
    }
    // Use update for a real monotonic timeline or step for deterministic hosts.
    update(now, input = idle) {
        if (!this.ready) return;
        const last = this.clock.last;
        this.held = input;
        this.clock.tick(now, this.fixed, noRender, live);
        this.sample(last === null ? 0 : Math.max(0, now-last) / 1000);
    }
    step(input = idle) {
        if (!this.ready) throw Error('Session not ready');
        this.held = input;
        this.clock.rebase();
        this.clock.tick(0, this.fixed, noRender, manual);
        this.sample(this.clock.step);
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        this.ready = false;
        if (this.socket) {
            this.socket.onmessage = this.socket.onerror = this.socket.onclose = null;
            this.socket.close();
        }
        try { this.scripts?.dispose(); }
        finally {
            this.projection?.dispose(this.retirement);
            this.snapshot = this.projection = this.publication = this.layout = this.scene = this.send = null;
            this.localPlayer = this.socket = this.scripts = this.assets = this.input = this.renderer = this.prediction = null;
        }
    }
}
