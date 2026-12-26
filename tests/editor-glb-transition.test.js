import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

test('GLB resource mode switch recreates the resource owner, and simultaneous modes are rejected',async()=>{
    const source=await readFile(new URL('../editor/public/main.js',import.meta.url),'utf8');
    const start=source.indexOf('function glbModes(document){');
    const end=source.indexOf('async function replace(next,nextView=null',start);
    assert.ok(start>0&&end>start);
    const helpers=runInNewContext(`${source.slice(start,end)}\n({glbModes,requiresGLBResourceTransition})`);
    const native={entities:{a:{model:{asset:'asset-example'},components:{}}}};
    const flat={entities:{a:{components:{render:{mesh:'asset-example:mesh:0'}}}}};
    assert.equal(helpers.requiresGLBResourceTransition(native,flat),true);
    assert.equal(helpers.requiresGLBResourceTransition(flat,native),true);
    assert.equal(helpers.requiresGLBResourceTransition(flat,flat),false);
    const mixed={entities:{...native.entities,b:flat.entities.a}};
    assert.throws(()=>helpers.requiresGLBResourceTransition(native,mixed),/simultáneamente/);
});
