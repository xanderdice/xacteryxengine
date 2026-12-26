import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {AuthorityServer} from '../src/net/authority-server.js';
import {NetworkSession} from '../src/net/network-session.js';

// Static world collision is deliberately pure and shared by both peers.
// This verifies that rewind uses the same collision path as initial prediction.
function staticWall(position, velocity) {
    if (position[0] > .15) {
        position[0] = .15;
        velocity[0] = 0;
    }
}

test('shared static collision prevents divergent wall prediction and replays pending inputs', async t => {
    const world = new World();
    const room = await AuthorityServer.open(serializeScene(world.createActant('Room'), {format:'entities'}), {
        snapshotHz:60, collision:staticWall
    });
    t.after(() => room.close());
    const client = new NetworkSession({prediction:{collision:staticWall}, send:bytes => room.receive(client.clientGuid, bytes)});
    t.after(() => client.close());
    room.connect((bytes,length) => client.receive(bytes,length));
    room.step();
    for (let i=0; i<20; i++) {
        client.step({moveX:1});
        room.step();
        assert.ok(Math.abs(client.prediction.position[0] - room.players[0].position[0]) < 1e-5);
    }
    assert.equal(client.prediction.corrections,0);
    assert.equal(client.prediction.position[0],.15);
});
