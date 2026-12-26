import test from 'node:test';
import assert from 'node:assert/strict';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {AuthorityServer} from '../src/net/authority-server.js';
import {NetworkSession} from '../src/net/network-session.js';

function scene(type = 'box') {
    const world = new World(), root = world.createActant('Room');
    const wall = world.createActant('Wall');
    wall.transform.setPosition(1, .9, 0);
    wall.addComponent('collider',{type,halfExtents:[.1,.9,3]});
    root.addChild(wall);
    return serializeScene(root,{format:'entities'});
}

for (const type of ['box','obb']) test(`actual World ${type} blocks server and client prediction without drift`,async t => {
    const room = await AuthorityServer.open(scene(type),{snapshotHz:60});
    t.after(()=>room.close());
    const client = new NetworkSession({send:bytes=>room.receive(client.clientGuid,bytes)});
    t.after(()=>client.close());
    room.connect((bytes,length)=>client.receive(bytes,length));
    room.step();
    for(let i=0;i<35;i++) {
        client.step({moveX:1});
        room.step();
        assert.ok(Math.abs(client.prediction.position[0]-room.players[0].position[0])<1e-5);
    }
    assert.ok(client.prediction.position[0] < .91);
    assert.equal(client.prediction.corrections,0);
});

test('preallocated receive views survive repeated binary snapshots without resizing',async t => {
    const room=await AuthorityServer.open(scene(),{snapshotHz:60});
    t.after(()=>room.close());
    let client, snapshots=0;
    const receive=(bytes,length)=>{
        if(!client)throw Error('Missing client');
        // A single persistent buffer carries every input and snapshot. No
        // per-message view is needed by NetworkSession or SnapshotPacket.
        for(let i=0;i<length;i++)client.rx[i]=bytes[i];
        const accepted=client.receive(client.rx,length);
        if(accepted&&bytes[3]===2)snapshots++;
        return accepted;
    };
    client=new NetworkSession({send:bytes=>room.receive(client.clientGuid,bytes)});
    t.after(()=>client.close());
    room.connect(receive);
    const views=[client.rxBuffer,client.rx,client.rxView,client.rxF32,client.snapshot.bytes,client.snapshot.view];
    for(let i=0;i<100;i++){
        client.step({moveX:1});
        room.step();
    }
    assert.ok(snapshots>0);
    assert.equal(client.prediction.corrections,0);
    assert.deepEqual([client.rxBuffer,client.rx,client.rxView,client.rxF32,client.snapshot.bytes,client.snapshot.view],views);
});
