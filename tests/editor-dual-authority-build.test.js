import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {EditorProjects} from '../editor/editor-projects.js';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {openProjectDualSession,privateScriptRequest} from '../editor/dual-project.js';
import {exportSplitBuild} from '../editor/split-build.js';

async function fixture(t){
 const base=await mkdtemp(join(tmpdir(),'xacteryx-dual-build-'));
 t.after(()=>rm(base,{recursive:true,force:true}));
 const world=new World(),root=world.createActant('Room');
 for(let i=0;i<12;i++)root.addChild(world.createActant('Fixture'));
 const wall=world.createActant('Wall');wall.transform.setPosition(1,1,0);wall.addComponent('collider',{type:'box',halfExtents:[.1,1,2]});root.addChild(wall);
 const scene=serializeScene(root,{format:'entities'});
 const service=new EditorProjects(base),created=await service.run('create',{base,name:'DualGame',document:scene});
 const project=await service.project(created.path);
 const scripts={};
 for(const authority of ['server','shared','client']){
  const asset=await service.run('assetCreate',{project:created.path,name:authority,kind:'script'});
  scripts[authority]=asset.id;
  await writeFile(join(project.assets,authority+'.js'),authority==='server' ? `export default class server {\n    static attributes={speed:{type:'number',default:3,min:0,max:10}};\n    constructor({attributes}){this.attributes=attributes;}\n    onInitialize(){this.ticks=0;}\n    onUpdate(){this.ticks++;}\n    onAttributeChanged(key,value){this.changed=key+':'+value;}\n  }\n` : `export default class ${authority} { constructor({attributes}){this.attributes=attributes;} onUpdate() {} }\n`);
 }
 scene.entities[scene.root].components.script={enabled:true,bindings:Object.entries(scripts).map(([authority,asset])=>({authority,asset,enabled:true}))};
 await service.run('sceneSave',{project:created.path,name:'Main.json',document:scene});
 const p=await service.project(created.path);p.scene=scene;
 return {base,p,scene,scripts};
}
async function waitFor(predicate,timeout=4000){const end=Date.now()+timeout;while(Date.now()<end){if(predicate())return;await delay(25);}throw Error('Timed out');}
async function socket(port,path,origin){
 return new Promise((resolve,reject)=>{
  const peer=connect(port,'127.0.0.1');let response='';
  peer.once('error',reject);
  peer.on('data',function receive(chunk){
   response+=chunk.toString('latin1');
   if(response.includes('\r\n\r\n')){
    peer.off('data',receive);
    if(!response.startsWith('HTTP/1.1 101'))reject(Error('Upgrade rejected: '+response.slice(0,150)));
    else resolve(peer);
   }
  });
  peer.once('connect',()=>peer.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
 });
}

test('project dual session protects private scripts, admits two native binary clients and closes them',async t=>{
 const {p,scene}=await fixture(t);
 const http=createServer((req,res)=>{res.writeHead(404);res.end();});
 http.listen(0,'127.0.0.1');await once(http,'listening');
 t.after(()=>http.close());
 const port=http.address().port,origin=`http://127.0.0.1:${port}`;
 const session=await openProjectDualSession(http,p,scene,{origin});
 t.after(()=>session.stop());
 assert.equal(session.summary.server,1);
 assert.equal(session.clientScene.entities[scene.root].components.script.bindings.length,2);
 assert.equal(privateScriptRequest(session,'/__play/abc/assets/server.js'),true);
 const a=await socket(port,session.wsPath,origin);
 const b=await socket(port,session.wsPath,origin);
 t.after(()=>{a.destroy();b.destroy();});
 await waitFor(()=>session.room.players.length===2);
 session.room.step();
 assert.ok(session.room.serverTick>=1);
 session.stop();
 await waitFor(()=>session.room.closed&&session.room.players.length===0);
});

test('split export keeps server-only modules private and boots real Node WebSocket server',async t=>{
 const {base,p,scene}=await fixture(t);
 const outputDir=join(base,'dist');
 const report=await exportSplitBuild(p,{outputDir});
 assert.equal(report.scripts.server,1);
 assert.equal(report.scripts.shared,1);
 assert.equal(report.scripts.client,1);
 await assert.rejects(stat(join(report.clientDir,'assets','server.js')),{code:'ENOENT'});
 assert.ok((await stat(join(report.serverDir,'assets','server.js'))).isFile());
 assert.ok((await stat(join(report.serverDir,'server.js'))).isFile());
 const clean=JSON.parse(await readFile(join(report.clientDir,'scene.json')));
 assert.equal(clean.entities[scene.root].components.script.bindings.length,2);
 const complete=JSON.parse(await readFile(join(report.serverDir,'scene.json')));
 assert.equal(complete.entities[scene.root].components.script.bindings.length,3);
 const port=30000+Math.floor(Math.random()*20000);
 const child=spawn(process.execPath,[join(report.serverDir,'server.js')],{env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let stderr='';child.stderr.on('data',b=>stderr+=b);
 t.after(()=>child.kill());
 await waitFor(()=>child.exitCode!==null||stderr.length>0,350).catch(()=>{});
 if(child.exitCode!==null)throw Error('Server exited: '+stderr);
 let ws;
 for(let i=0;i<100&&!ws;i++){
  try{ws=await socket(port,'/ws',`http://127.0.0.1:${port}`);}catch{await delay(40);}
 }
 assert.ok(ws,'Exported server failed: '+stderr);
 ws.destroy();
});

test('editor HTTP start/status/stop, private script 403 and two WebSocket upgrades',async t=>{
 const {p,scene,scripts}=await fixture(t);
 const port=30000+Math.floor(Math.random()*20000);
 const child=spawn(process.execPath,['editor/server.js'],{cwd:new URL('../',import.meta.url),env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
 let stderr='';child.stderr.on('data',b=>stderr+=b);
 t.after(()=>child.kill());
 const origin=`http://127.0.0.1:${port}`;
 async function post(path,body,headers={}){
  const response=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 }
 let available=false;
 for(let i=0;i<100;i++){
  try{const r=await fetch(origin+'/__engine/version');if(r.ok){available=true;break;}}catch{}
  await delay(30);
 }
 assert.ok(available,'Editor did not start: '+stderr);
 const opened=await post('/__editor/project',{op:'open',data:{path:p.root}},{'X-WebGPU-Editor':'1'});
 assert.equal(opened.status,200,JSON.stringify(opened.data));
 const started=await post('/api/dual-authority/start',{project:p.root,scene});
 assert.equal(started.status,200,JSON.stringify(started.data));
 assert.equal(started.data.authoritySummary.server,1);
 await delay(120);
 const live=await (await fetch(origin+`/api/dual-authority/inspect?session=${started.data.sessionId}&guid=${scene.root}`)).json();
 assert.equal(live.ok,true);
 assert.equal(live.inspection.actant.scripts[0].attributes.speed,3);
 const changed=await post('/api/dual-authority/script-attribute',{sessionId:started.data.sessionId,guid:scene.root,asset:scripts.server,key:'speed',value:6});
 assert.equal(changed.status,200,JSON.stringify(changed.data));
 assert.equal(changed.data.inspection.actant.scripts[0].attributes.speed,6);
 const forbidden=await fetch(origin+'/__play/abc/assets/server.js');
 assert.equal(forbidden.status,403);
 const a=await socket(port,started.data.wsPath,origin);
 const b=await socket(port,started.data.wsPath,origin);
 t.after(()=>{a.destroy();b.destroy();});
 let status;
 for(let i=0;i<60;i++){
  status=await (await fetch(origin+'/api/dual-authority/status')).json();
  if(status.clients===2)break;
  await delay(25);
 }
 assert.equal(status.clients,2);
 const exported=await post('/api/export/split',{project:p.root,scene,outputDir:join(p.root,'dist')});
 assert.equal(exported.status,200,JSON.stringify(exported.data));
 assert.equal(exported.data.scripts.server,1);
 assert.ok(exported.data.clientFiles.some(file=>file.path==='index.html'));
 const stopped=await post('/api/dual-authority/stop',{});
 assert.equal(stopped.status,200);
 assert.equal((await (await fetch(origin+'/api/dual-authority/status')).json()).active,false);
});

test('editor Dual-Authority UI wires endpoints and translated controls without syntax errors', async () => {
 const {readFile} = await import('node:fs/promises');
 const {execFileSync} = await import('node:child_process');
 const root = new URL('../', import.meta.url);
 const paths=['editor/public/main.js','editor/public/play.js','editor/public/i18n.js','editor/server.js'];
 for(const path of paths){
  const file=new URL(path,root);
  execFileSync(process.execPath,['--check',fileURLToPath(file)],{stdio:'pipe'});
 }
 const main=await readFile(new URL('editor/public/main.js',root),'utf8');
 const play=await readFile(new URL('editor/public/play.js',root),'utf8');
 const html=await readFile(new URL('editor/public/index.html',root),'utf8');
 const i18n=await readFile(new URL('editor/public/i18n.js',root),'utf8');
 for(const endpoint of ['/api/dual-authority/start','/api/dual-authority/stop','/api/dual-authority/status','/api/export/split'])assert.ok(main.includes(endpoint),endpoint);
 assert.match(play,/NetworkSession/);
 assert.match(play,/\/api\/dual-authority\/client/);
 for(const id of ['gamePlayDual','gameSecondClient','dualTelemetry','exportSplit','splitExportDialog'])assert.ok(html.includes(`id="${id}"`),id);
 for(const label of ['Play Dual','+ 2º Cliente','Scripts Server protegidos','Error reconciliación (m)'])assert.ok(i18n.includes(label),label);
});

test('Step C: two project players own distinct actants and independent authoritative movement',async t=>{
 const {p,scene}=await fixture(t);
 const http=createServer((req,res)=>{res.writeHead(404);res.end();});
 http.listen(0,'127.0.0.1');await once(http,'listening');
 t.after(()=>http.close());
 const session=await openProjectDualSession(http,p,scene,{origin:`http://127.0.0.1:${http.address().port}`});
 t.after(()=>session.stop());
 const a=session.room.connect(()=>true),b=session.room.connect(()=>true);
 assert.notEqual(a.playerActantGuid,b.playerActantGuid);
 assert.notEqual(a.clientGuid,b.clientGuid);
 const {InputPacket}=await import('../src/net/protocol.js');
 const packet=new InputPacket();
 // Only A moves. B receives no movement input and remains stationary.
 const bytes=packet.write({sequenceId:1,fixedFrame:1,moveX:1,moveZ:0,buttons:0,yaw:0,pitch:0},0,0);
 assert.equal(session.room.receive(a.clientGuid,bytes),true);
 for(let i=0;i<8;i++)session.room.step();
 assert.ok(a.actant.transform.position[0]>0,'Player A must move');
 assert.equal(b.actant.transform.position[0],0,'Player B must not inherit A input');
 assert.equal(session.room.players.length,2);
});

test('Step C: split package serves only public files, shared/client modules and isolated headers',async t=>{
 const {base,p}=await fixture(t);
 const report=await exportSplitBuild(p,{outputDir:join(base,'dist')});
 const {verifySplitBoot}=await import('../lab/split-boot.js');
 const result=await verifySplitBoot();
 assert.equal(result.splitBuildBootVerified,true,JSON.stringify(result));
 assert.equal(result.webSocketConnected,true);
 assert.equal(result.privateHttp,404);
 assert.equal(result.serverHttp,404);
 assert.equal(result.isolated,true);
 const client=await readFile(join(report.clientDir,'client.js'),'utf8');
 assert.match(client,/new NetworkSession/);
 assert.match(client,/createDualControls/);
 assert.match(client,/renderDualTelemetry/);
 const scripts=JSON.parse(await readFile(join(report.clientDir,'scripts.json')));
 assert.equal(Object.keys(scripts).length,2);
 assert.ok(!Object.values(scripts).includes('server.js'));
});

test('Step C: Play HUD uses measured RTT/reconciliation and reuses DOM text when unchanged',async()=>{
 const {renderDualTelemetry}=await import('../editor/public/dual-telemetry.js');
 const hud={textContent:''},session={serverTick:37,rttMs:24.875,lastReconciliationError:.01234};
 assert.equal(renderDualTelemetry(hud,session,1,2),true);
 assert.match(hud.textContent,/Tick 37/);
 assert.match(hud.textContent,/Clientes 2/);
 assert.match(hud.textContent,/RTT 24\.9 ms/);
 assert.match(hud.textContent,/Reconciliación 0\.0123 m/);
 assert.match(hud.textContent,/Server protegidos 1/);
 const value=hud.textContent;
 renderDualTelemetry(hud,session,1,2);
 assert.equal(hud.textContent,value);
});
