import test from 'node:test';
import assert from 'node:assert/strict';
import {
    InputPacket, SnapshotPacket, INPUT_BYTES, HEADER_BYTES, SNAPSHOT_HEADER,
    MSG_INPUT, MSG_SNAPSHOT, MSG_WELCOME, controlPacket, readControl, messageType, newer
} from '../src/net/protocol.js';
import {encodeSnapshotDelta} from '../src/core/snapshot-delta.js';

const command = {sequenceId:123, fixedFrame:456, buttons:255, moveX:-.5, moveZ:1, yaw:4, pitch:-.125};

test('input has a fixed header and exact 25-byte body, rejects corruption and non-finite axes', () => {
    const tx = new InputPacket(), rx = new InputPacket();
    const bytes = tx.write(command, 9, 100);
    assert.equal(INPUT_BYTES, HEADER_BYTES + 25);
    assert.equal(bytes.length, INPUT_BYTES);
    assert.equal(messageType(bytes), MSG_INPUT);
    assert.equal(rx.read(bytes), rx);
    for (const [key,value] of Object.entries(command)) assert.equal(rx[key],value);
    assert.equal(rx.ackSequenceId,9);
    assert.equal(rx.serverTick,100);
    for (const index of [0,2,3,4]) {
        const bad = bytes.slice();
        bad[index] ^= 32;
        assert.throws(() => rx.read(bad));
    }
    assert.throws(() => rx.read(bytes.subarray(0,40)));
    for (const value of [NaN, Infinity, 1.01]) {
        tx.view.setFloat32(25,value,true);
        assert.throws(() => rx.read(bytes), /movement/);
    }
    assert.ok(newer(0,0xffffffff));
    assert.ok(!newer(0xfffffffe,2));
});

test('binary snapshot body matches the Worker codec, detects gaps, resyncs on full, validates before mutation', () => {
    const state = new Uint32Array(513), tx = new SnapshotPacket(state.length), rx = new SnapshotPacket(state.length);
    const send = (n, full = false) => {
        const length = tx.write(state,n,33,n+5,4,full);
        tx.commit(state);
        return tx.bytes.slice(0,length);
    };
    const first = send(1);
    assert.equal(first.length,SNAPSHOT_HEADER+state.byteLength);
    assert.equal(messageType(first),MSG_SNAPSHOT);
    assert.ok(rx.read(first));
    state[512] = 0x80000000;
    const delta = send(2);
    assert.deepEqual(delta.slice(SNAPSHOT_HEADER),new Uint8Array(encodeSnapshotDelta(rx.base.buffer,state.buffer)));
    const corrupt = delta.slice();
    corrupt[SNAPSHOT_HEADER] |= 1;
    assert.throws(() => rx.read(corrupt), /payload/);
    assert.equal(rx.base[512],0);
    assert.ok(rx.read(delta));
    assert.equal(rx.encoding,1);
    assert.equal(rx.serverTick,7);
    assert.equal(rx.ackSequenceId,33);
    assert.equal(rx.topologyRevision,4);
    assert.deepEqual(rx.base,state);
    assert.equal(rx.read(delta),false);
    state[100] = 123;
    send(3);
    assert.equal(rx.read(send(4)),false);
    assert.equal(rx.base[100],0);
    assert.ok(rx.read(send(5,true)));
    assert.deepEqual(rx.base,state);
    assert.throws(() => rx.read(first.slice(0,-4)),/full|size/);
});

test('steady-state input, full and delta reuse storage over 2,000 exchanges', () => {
    const input = new InputPacket(), tx = new SnapshotPacket(2048), rx = new SnapshotPacket(2048);
    const state = new Uint32Array(2048);
    const buffers = [input.bytes,input.view,tx.bytes,tx.base,tx.payload,rx.bytes,rx.base,rx.values];
    let bytes = 0;
    for (let i = 1; i <= 2000; i++) {
        state[i%state.length] = i;
        assert.equal(input.read(input.write(command)),input);
        const length = tx.write(state,i,i,i,1);
        tx.commit(state);
        assert.ok(rx.read(tx.bytes,length));
        bytes += length;
    }
    assert.ok(bytes < 2000*state.byteLength*.05);
    assert.deepEqual(rx.base,state);
    const after = [input.bytes,input.view,tx.bytes,tx.base,tx.payload,rx.bytes,rx.base,rx.values];
    buffers.forEach((object,i) => assert.equal(object,after[i]));
});

test('control messages preserve non-ASCII scene names', () => {
    const data = {scene:{name:'Noche en Córdoba'}};
    assert.deepEqual(readControl(controlPacket(MSG_WELCOME,2,data)),data);
});
