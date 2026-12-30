import test from 'node:test';
import assert from 'node:assert/strict';
import {sharedRenderMeshIdentity} from '../lab/glb-lod-audit.js';

test('external GLB audit accepts multiple shared render primitives across three instances',()=>{
    const meshes=Array.from({length:48},()=>({}));
    assert.equal(sharedRenderMeshIdentity([meshes,[...meshes],[...meshes]]),true);
    assert.equal(sharedRenderMeshIdentity([[meshes[0]],[meshes[0]],[meshes[0]]]),true);
});

test('external GLB audit rejects per-instance GPU duplication, missing and reordered primitives',()=>{
    const meshes=[{},{},{}];
    assert.equal(sharedRenderMeshIdentity([meshes,[...meshes],[{},meshes[1],meshes[2]]]),false);
    assert.equal(sharedRenderMeshIdentity([meshes,meshes.slice(0,2),meshes]),false);
    assert.equal(sharedRenderMeshIdentity([meshes,[meshes[1],meshes[0],meshes[2]],meshes]),false);
    assert.equal(sharedRenderMeshIdentity([[],[],[]]),false);
});
