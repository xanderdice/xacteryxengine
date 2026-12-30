// Node-side physical audit: real split build, real child HTTP server, and real WS upgrade.
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {EditorProjects} from '../editor/editor-projects.js';
import {exportSplitBuild} from '../editor/split-build.js';
import {World} from '../build/xacteryx-engine.min.js';

async function freePort(){
 const {createServer:server}=await import('node:net');
 return new Promise((resolve,reject)=>{const socket=server();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolve(port));});});
}
async function upgrade(port){
 const {connect}=await import('node:net');
 return new Promise((resolve,reject)=>{
  const peer=connect(port,'127.0.0.1');let header='';
  peer.once('error',reject);
  peer.on('data',function read(bytes){header+=bytes.toString('latin1');if(header.includes('\r\n\r\n')){peer.off('data',read);if(header.startsWith('HTTP/1.1 101'))resolve(peer);else{peer.destroy();reject(Error('WS upgrade rejected'));}}});
  peer.once('connect',()=>peer.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`));
 });
}
export async function verifySplitBoot(){
 const base=await mkdtemp(join(tmpdir(),'xacteryx-split-physical-'));
 let child,peer;
 try{
  // This Node-only fixture serializer is not part of the browser public API.
  const {serializeScene}=await import('../src/core/scene.js');
  const world=new World(),root=world.createActant('Room');
  const scene=serializeScene(root,{format:'entities'});
  const projects=new EditorProjects(base);
  const created=await projects.run('create',{base,name:'SplitAudit',document:scene});
  const project=await projects.project(created.path);
  for(const authority of ['server','shared','client']){
   const asset=await projects.run('assetCreate',{project:created.path,name:authority,kind:'script'});
   await writeFile(join(project.assets,authority+'.js'),`export default class ${authority} { onUpdate() {} }\n`);
   (scene.entities[scene.root].components.script??={enabled:true,bindings:[]}).bindings.push({authority,asset:asset.id,enabled:true});
  }
  await projects.run('sceneSave',{project:created.path,name:'Main.json',document:scene});
  const reloaded=await projects.project(created.path);
  reloaded.scene=scene;
  const report=await exportSplitBuild(reloaded,{outputDir:join(base,'dist')});
  const port=await freePort();
  child=spawn(process.execPath,[join(report.serverDir,'server.js')],{env:{...process.env,PORT:String(port)},stdio:'ignore'});
  const origin=`http://127.0.0.1:${port}`;
  let response;
  for(let i=0;i<100;i++){
   try{response=await fetch(origin+'/index.html');if(response.ok)break;}catch{}
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  if(!response?.ok)throw Error('Exported HTTP server did not start');
  const headers=response.headers;
  const isolated=headers.get('cross-origin-opener-policy')==='same-origin'&&headers.get('cross-origin-embedder-policy')==='require-corp';
  const privateResponse=await fetch(origin+'/assets/server.js');
  const traversal=await fetch(origin+'/server/server.js');
  const publicScript=await fetch(origin+'/assets/client.js');
  peer=await upgrade(port);
  const result={splitBuildBootVerified:response.ok&&isolated&&privateResponse.status===404&&traversal.status===404&&publicScript.ok,clientHttp:response.status,privateHttp:privateResponse.status,serverHttp:traversal.status,publicScriptHttp:publicScript.status,isolated,webSocketConnected:true};
  return result;
 }finally{peer?.destroy();child?.kill();await rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
