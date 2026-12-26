import {applySnapshotDeltaWords, encodeSnapshotDeltaInto} from '../core/snapshot-delta.js';

export const MSG_INPUT = 1;
export const MSG_SNAPSHOT = 2;
export const MSG_SPAWN_PLAYER = 3;
export const MSG_DESPAWN_PLAYER = 4;
export const MSG_WELCOME = 5;
export const MSG_TOPOLOGY = 6;

const MAGIC = 0x4558, VERSION = 1;
export const HEADER_BYTES = 16;
export const INPUT_BYTES = HEADER_BYTES + 25;
export const SNAPSHOT_HEADER = HEADER_BYTES + 13;
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
export const MAX_CONTROL_BYTES = 8 * 1024 * 1024;
export const newer = (a, b) => ((a - b) | 0) > 0;

function uint32(n) {
    return (n >>> 0) === n;
}

function header(view, type, sequence, ack, tick) {
    if (!uint32(sequence) || !uint32(ack) || !uint32(tick)) throw Error('Invalid packet counters');
    view.setUint16(0, MAGIC, true);
    view.setUint8(2, VERSION);
    view.setUint8(3, type);
    view.setUint32(4, sequence, true);
    view.setUint32(8, ack, true);
    view.setUint32(12, tick, true);
}

export function messageType(bytes, length = bytes.length) {
    if (!(bytes instanceof Uint8Array) || length < HEADER_BYTES ||
        (bytes[0] | bytes[1] << 8) !== MAGIC || bytes[2] !== VERSION ||
        bytes[3] < MSG_INPUT || bytes[3] > MSG_TOPOLOGY) throw Error('Invalid packet header');
    return bytes[3];
}

export function snapshotRevision(bytes, length = bytes.length) {
    if (length < SNAPSHOT_HEADER) throw Error('Truncated snapshot header');
    return (bytes[25] | bytes[26] << 8 | bytes[27] << 16 | bytes[28] << 24) >>> 0;
}

function validateInput(input) {
    if (!uint32(input.sequenceId) || !uint32(input.fixedFrame) ||
        !Number.isInteger(input.buttons) || input.buttons < 0 || input.buttons > 255 ||
        !Number.isFinite(input.moveX) || !Number.isFinite(input.moveZ) ||
        !Number.isFinite(input.yaw) || !Number.isFinite(input.pitch) ||
        Math.abs(input.moveX) > 1 || Math.abs(input.moveZ) > 1 ||
        Math.abs(input.yaw) > 1e6 || Math.abs(input.pitch) > 1e6) {
        throw Error('Invalid movement input');
    }
}

// The 25-byte body is independent of the common transport header. All wire
// numbers use little endian, including unaligned floats after the button mask.
export class InputPacket {
    constructor() {
        this.bytes = new Uint8Array(INPUT_BYTES);
        this.view = new DataView(this.bytes.buffer);
    }
    write(input, snapshotAck = 0, tick = 0) {
        validateInput(input);
        const v = this.view;
        header(v, MSG_INPUT, input.sequenceId, snapshotAck, tick);
        v.setUint32(16, input.sequenceId, true);
        v.setUint32(20, input.fixedFrame, true);
        v.setUint8(24, input.buttons);
        v.setFloat32(25, input.moveX, true);
        v.setFloat32(29, input.moveZ, true);
        v.setFloat32(33, input.yaw, true);
        v.setFloat32(37, input.pitch, true);
        return this.bytes;
    }
    read(bytes, length = bytes.length) {
        if (messageType(bytes, length) !== MSG_INPUT || length !== INPUT_BYTES) throw Error('Invalid input packet');
        if (bytes !== this.bytes) this.bytes.set(bytes);
        const v = this.view;
        this.sequenceId = v.getUint32(16, true);
        if (this.sequenceId !== v.getUint32(4, true)) throw Error('Invalid input sequence');
        this.ackSequenceId = v.getUint32(8, true);
        this.serverTick = v.getUint32(12, true);
        this.fixedFrame = v.getUint32(20, true);
        this.buttons = v.getUint8(24);
        this.moveX = v.getFloat32(25, true);
        this.moveZ = v.getFloat32(29, true);
        this.yaw = v.getFloat32(33, true);
        this.pitch = v.getFloat32(37, true);
        validateInput(this);
        return this;
    }
}

// Each peer retains its own delivered base. Encode into scratch first and
// commit only after transport admission, so a skipped send never poisons it.
export class SnapshotPacket {
    constructor(words) {
        if (!Number.isInteger(words) || words < 1 || words > MAX_SNAPSHOT_BYTES / 4) throw Error('Invalid snapshot capacity');
        // Align the payload without transmitting padding.
        const storage = new ArrayBuffer(32 + words * 4);
        this.bytes = new Uint8Array(storage, 3);
        this.view = new DataView(storage, 3);
        this.payload = new Uint32Array(storage, 32);
        this.base = new Uint32Array(words);
        this.values = new Float32Array(this.base.buffer);
        this.ready = false;
        this.sequenceId = 0;
        this.topologyRevision = -1;
    }
    write(current, sequence, ack, tick, revision, forceFull = false) {
        if (!uint32(revision) || current.length !== this.base.length) throw Error('Invalid snapshot layout');
        const canDelta = this.ready && !forceFull && revision === this.topologyRevision && sequence === ((this.sequenceId + 1) >>> 0);
        const count = canDelta ? encodeSnapshotDeltaInto(this.base, current, this.payload) : 0;
        if (!count) this.payload.set(current);
        const v = this.view;
        header(v, MSG_SNAPSHOT, sequence, ack, tick);
        v.setUint32(16, tick, true);
        v.setUint32(20, ack, true);
        v.setUint8(24, count ? 1 : 0);
        v.setUint32(25, revision, true);
        return SNAPSHOT_HEADER + (count || current.length) * 4;
    }
    commit(current) {
        this.base.set(current);
        this.sequenceId = this.view.getUint32(4, true);
        this.topologyRevision = this.view.getUint32(25, true);
        this.ready = true;
    }
    read(bytes, length = bytes.length) {
        if (messageType(bytes, length) !== MSG_SNAPSHOT || !Number.isInteger(length) || length > bytes.length ||
            length > this.bytes.length || length <= SNAPSHOT_HEADER || (length - SNAPSHOT_HEADER) % 4) throw Error('Invalid snapshot size');
        if (bytes !== this.bytes) {
            for (let i = 0; i < length; i++) this.bytes[i] = bytes[i];
        }
        const v = this.view, sequence = v.getUint32(4, true), ack = v.getUint32(8, true);
        const tick = v.getUint32(12, true), encoding = v.getUint8(24), revision = v.getUint32(25, true);
        if (ack !== v.getUint32(20, true) || tick !== v.getUint32(16, true) || encoding > 1) throw Error('Invalid snapshot header');
        if (!encoding && length !== this.bytes.length) throw Error('Invalid full snapshot');
        if (this.ready && (!newer(sequence, this.sequenceId) || !newer(tick, this.serverTick))) return false;
        if (encoding) {
            if (!this.ready || revision !== this.topologyRevision || sequence !== ((this.sequenceId + 1) >>> 0)) return false;
            applySnapshotDeltaWords(this.base, this.payload, (length - SNAPSHOT_HEADER) / 4);
        } else {
            this.base.set(this.payload);
        }
        this.ready = true;
        this.sequenceId = sequence;
        this.ackSequenceId = ack;
        this.serverTick = tick;
        this.encoding = encoding;
        this.topologyRevision = revision;
        return true;
    }
}

// Cold path only. Scene v2 and topology descriptors cross once per join or
// structural revision, never as part of an input or a snapshot.
export function controlPacket(type, tick, data) {
    if (!Number.isInteger(type) || type < MSG_SPAWN_PLAYER || type > MSG_TOPOLOGY) throw Error('Invalid control type');
    const payload = new TextEncoder().encode(JSON.stringify(data));
    if (payload.length + HEADER_BYTES > MAX_CONTROL_BYTES) throw Error('Control packet exceeds budget');
    const bytes = new Uint8Array(HEADER_BYTES + payload.length);
    header(new DataView(bytes.buffer), type, 0, 0, tick);
    bytes.set(payload, HEADER_BYTES);
    return bytes;
}

export function readControl(bytes, length = bytes.length) {
    if (messageType(bytes, length) < MSG_SPAWN_PLAYER || length > MAX_CONTROL_BYTES) throw Error('Invalid control packet');
    return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(HEADER_BYTES, length)));
}
