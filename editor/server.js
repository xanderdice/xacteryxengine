import {createHash} from 'node:crypto';
import {openProjectDualSession,privateScriptRequest,inspectDualScript,editDualScript} from './dual-project.js';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {World} from '../src/core/world.js';
import {serializeScene} from '../src/core/scene.js';
import {AuthorityServer} from '../src/net/authority-server.js';
import {attachAuthorityWebSocket} from '../src/net/ws-server.js';
import {realpath,stat,readFile} from 'node:fs/promises';
import {resolve,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {serveFile} from './media-stream.js';
import {EditorProjects,editorRequest,exportSplitBuild} from './editor-projects.js';
import {buildFingerprint} from '../tools/build-fingerprint.js';
import {productFixtureDirectory} from '../tools/product-fixtures.js';
const root=await realpath(fileURLToPath(new URL('../',import.meta.url)));
const {version}=JSON.parse(await readFile(resolve(root,'package.json'),'utf8'));
const port=Number(process.env.PORT??8918);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.css':'text/css; charset=utf-8','.wgsl':'text/plain; charset=utf-8','.glb':'model/gltf-binary','.ktx2':'image/ktx2','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.mp4':'video/mp4','.webm':'video/webm','.wav':'audio/wav','.mp3':'audio/mpeg','.ogg':'audio/ogg'};
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"};
const editorPath=process.argv.includes('--build')?'/build/editor.html':'/editor/public/';
// The native laboratory is also available from the source editor.
// Never silently compile at editor startup. The build is an explicit operator step.
const required=['editor.html','xacteryx-engine.min.js'];
const missing=[];
for(const name of required){
 const file=await stat(resolve(root,'build',name)).catch(()=>null);
 if(!file?.isFile())missing.push(name);
}
if(!missing.length){
 const compiled=await readFile(resolve(root,'build','xacteryx-engine.min.js'),'utf8');
 if(!compiled.startsWith(`// Xacteryx Engine — generated; do not edit.\n// Xacteryx source SHA256: ${buildFingerprint(root)}\n`))missing.push('runtime desactualizado');
}
if(missing.length){
 console.error(`Motor compilado no disponible (${missing.join(', ')}). Ejecutá START.bat para compilar e iniciar el editor.`);
 process.exitCode=1;
 throw Error('Xacteryx Engine requires a compiled runtime; run START.bat');
}
const projects=new EditorProjects(undefined,root);
let activeDualSession=null, dualOpening=false;
async function bodyJSON(req,limit=2*1024*1024){
 let size=0;const parts=[];
 for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('Request too large');parts.push(chunk);}
 return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
function replyJSON(res,value,status=200){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
function stopProjectDual(){const session=activeDualSession;activeDualSession=null;session?.stop();}
async function projectDualRequest(req,res,path){
 if(req.method==='GET'&&path.startsWith('/api/dual-authority/script/')){
  const session=activeDualSession,id=path.slice('/api/dual-authority/script/'.length);
  if(!session||!session.summary.clientScriptAssets.includes(id)){res.writeHead(404);res.end();return;}
  const file=session.files.get(id);
  if(!file){res.writeHead(404);res.end();return;}
  const bytes=await readFile(file.file);
  res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  res.end(req.method==='HEAD'?undefined:bytes);return;
 }
 if(req.method==='GET'&&path==='/api/dual-authority/client'){
  const session=activeDualSession;
  const url=new URL(req.url,'http://localhost');
  if(!session||url.searchParams.get('session')!==session.sessionId){replyJSON(res,{ok:false,error:'Session not found'},404);return;}
  replyJSON(res,{ok:true,sessionId:session.sessionId,wsPath:session.wsPath,clientScene:session.clientScene,clientScriptAssets:session.summary.clientScriptAssets,authoritySummary:{client:session.summary.client,shared:session.summary.shared,server:session.summary.server}});return;
 }
 if(req.method==='GET'&&path==='/api/dual-authority/inspect'){
  const session=activeDualSession,url=new URL(req.url,'http://localhost');
  if(!session||url.searchParams.get('session')!==session.sessionId){replyJSON(res,{ok:false,error:'Session not found'},404);return;}
  try{const inspection=await inspectDualScript(session,url.searchParams.get('guid'));replyJSON(res,{ok:true,inspection});}
  catch(error){replyJSON(res,{ok:false,error:error.message},400);}
  return;
 }
 if(req.method==='GET'&&path==='/api/dual-authority/status'){
  const session=activeDualSession;
  replyJSON(res,{active:!!session,sessionId:session?.sessionId??null,tick:session?.room.serverTick??0,clients:session?.room.players.length??0,serverScripts:session?.summary.server??0});return;
 }
 if(req.method!=='POST'||req.headers.origin!==`http://127.0.0.1:${port}`){replyJSON(res,{ok:false,error:'Forbidden'},403);return;}
 if(path==='/api/dual-authority/script-attribute'){
  try{
   const data=await bodyJSON(req,8192);
   if(!activeDualSession||data.sessionId!==activeDualSession.sessionId)throw Error('Session not found');
   const inspection=await editDualScript(activeDualSession,data);
   replyJSON(res,{ok:true,inspection});
  }catch(error){replyJSON(res,{ok:false,error:error.message},400);}
  return;
 }
 if(path==='/api/dual-authority/stop'){stopProjectDual();replyJSON(res,{ok:true});return;}
 if(path==='/api/dual-authority/start'){
  if(activeDualSession||dualOpening){replyJSON(res,{ok:false,error:'Session already active'},409);return;}
  dualOpening=true;
  try{
   const data=await bodyJSON(req);
   if(!projects.opened.has(data.project))throw Error('Project must be opened in editor');
   const project=await projects.project(data.project);
   const scene=data.scene??JSON.parse(await readFile(resolve(project.scenes,project.manifest.startScene),'utf8'));
   const session=await openProjectDualSession(server,project,scene,{origin:`http://127.0.0.1:${port}`});
   activeDualSession=session;
   replyJSON(res,{ok:true,sessionId:session.sessionId,wsPath:session.wsPath,clientScene:session.clientScene,authoritySummary:{client:session.summary.client,shared:session.summary.shared,server:session.summary.server}});
  }catch(error){replyJSON(res,{ok:false,error:error.message},400);}finally{dualOpening=false;}
  return;
 }
 if(path==='/api/export/split'){
  try{
   const data=await bodyJSON(req);
   if(!projects.opened.has(data.project))throw Error('Project must be opened in editor');
   const project=await projects.project(data.project);
   project.scene=data.scene??JSON.parse(await readFile(resolve(project.scenes,project.manifest.startScene),'utf8'));
   replyJSON(res,await exportSplitBuild(project,{outputDir:data.outputDir??resolve(project.root,'dist')}));
  }catch(error){replyJSON(res,{ok:false,error:error.message},400);}
  return;
 }
 replyJSON(res,{ok:false,error:'Unknown endpoint'},404);
}

// A fixed, local-only certification room. It never loads project code, files,
// private assets or arbitrary scene data from an HTTP request.
let dualRoom = null, detachDual = null, dualStarting = false;
const dualCounts = {server:0,shared:0};
const dualAssets = {
 server:'asset-00000000-0000-4000-8000-000000000101',
 shared:'asset-00000000-0000-4000-8000-000000000102',
 client:'asset-00000000-0000-4000-8000-000000000103'
};
function dualScene() {
 const world=new World(),room=world.createActant('Certification room');
 const wall=world.createActant('Static obstacle');
 wall.transform.setPosition(1,.9,0);
 wall.addComponent('collider',{type:'box',halfExtents:[.1,.9,3]});
 room.addChild(wall);
 // The production delta codec requires >=512 bytes of snapshot payload.
 // Static actants make this a real delta-replication audit, not a tiny full-only room.
 for(let i=0;i<12;i++)room.addChild(world.createActant('Static fixture '+i));
 room.addComponent('script',{bindings:Object.entries(dualAssets).map(([authority,asset])=>({asset,enabled:true,authority}))});
 return serializeScene(room,{format:'entities'});
}
function closeDual() {
 detachDual?.();detachDual=null;
 dualRoom?.close();dualRoom=null;
}
async function dualRequest(req,res,path) {
 if(req.method!=='GET'&&req.headers.origin!==`http://127.0.0.1:${port}`)throw Error('Forbidden');
 if(path==='/__lab/dual-authority/split-verify') {
  if(req.method!=='POST')throw Error('Forbidden');
  const {verifySplitBoot}=await import('../lab/split-boot.js');
  const result=await verifySplitBoot();
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(result));return;
 }
 if(path==='/__lab/dual-authority/start') {
  if(req.method!=='POST'||dualRoom||dualStarting)throw Error('Room unavailable');
  dualStarting=true;
  dualCounts.server=dualCounts.shared=0;
  let room;
  try {
   room=await AuthorityServer.open(dualScene(),{fixedHz:60,snapshotHz:60,
    registerScripts:scripts=>{
     scripts.register(dualAssets.server,class {onUpdate(){dualCounts.server++;}});
     scripts.register(dualAssets.shared,class {onUpdate(){dualCounts.shared++;}});
    }
   });
  } finally {dualStarting=false;}
  try {
   detachDual=attachAuthorityWebSocket(server,room,{path:'/__lab/dual-authority/socket',origin:`http://127.0.0.1:${port}`});
   dualRoom=room;
   room.start(error=>{console.error('Dual-authority audit:',error);closeDual();});
  } catch(error){room.close();throw error;}
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({path:'/__lab/dual-authority/socket'}));return;
 }
 if(path==='/__lab/dual-authority/status') {
  if(req.method!=='GET'||!dualRoom)throw Error('Room unavailable');
  const players=dualRoom.players.map(peer=>({guid:peer.playerActantGuid,x:peer.position[0],ack:peer.lastProcessedSequenceId}));
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({players,tick:dualRoom.serverTick,scriptTicks:{...dualCounts}}));return;
 }
 if(path==='/__lab/dual-authority/stop') {
  if(req.method!=='POST')throw Error('Forbidden');
  const gpuTrackedBytes=dualRoom?.engine?.renderer?.resources?.bytes??0;
  closeDual();
  res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify({socketsClosed:true,workersClosed:true,gpuTrackedBytes}));return;
 }
 throw Error('Forbidden');
}

const server=createServer(async(req,res)=>{
 try{
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host))throw Error('Forbidden');
  const url=new URL(req.url,`http://127.0.0.1:${port}`),path=decodeURIComponent(url.pathname);
  // Play runs on localhost, a different browser origin from the editor.
  // Authored scripts cannot invoke the privileged project-write endpoint.
  if(path==='/__editor/project'&&req.headers.host!==`127.0.0.1:${port}`)throw Error('Forbidden');
  if(privateScriptRequest(activeDualSession,path)&&['GET','HEAD'].includes(req.method)){res.writeHead(403);res.end('Forbidden');return;}
  if(path.startsWith('/api/dual-authority/')||path==='/api/export/split'){await projectDualRequest(req,res,path);return;}
  if(path.startsWith('/__lab/dual-authority/')){await dualRequest(req,res,path);return;}
  if(path==='/favicon.ico'&&['GET','HEAD'].includes(req.method)){res.writeHead(204,{'Cache-Control':'public, max-age=86400'});res.end();return;}
  if(path==='/__editor/project'){await editorRequest(req,res,projects);return;}
  if(path.startsWith('/__play/')){await projects.servePlay(req,res,url);return;}
  if(req.headers.host===`localhost:${port}`&&!['/editor/public/play.html','/editor/public/play.js','/build/xacteryx-engine.min.js'].includes(path))throw Error('Play origin cannot access editor resources');
  if(path==='/__editor/media'){await projects.serveAsset(req,res,url);return;}
  if(!['GET','HEAD'].includes(req.method))throw Error('Read only');
  if(path==='/__engine/version'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({version}));return;}
  if(path==='/'||path==='/editor/'||path==='/editor'){res.writeHead(302,{Location:editorPath});res.end();return;}
  if(path==='/src/core/game-ui.css'){
   await serveFile(req,res,resolve(root,'src/core/game-ui.css'),{...headers,'Content-Type':types['.css'],'Cache-Control':'no-store'});
   return;
  }
  // Serve only the exact viewport regression GLB from the external fixture pack.
  // No arbitrary filesystem paths or project assets are exposed.
  if(path==='/editor/public/audits/assets/lod-sample.glb'){
   const local=resolve(root,'editor/public/audits/assets/lod-sample.glb');
   const external=resolve(productFixtureDirectory(root),'editor/public/audits/assets/lod-sample.glb');
   const selected=(await stat(local).catch(()=>null))?.isFile()?local:external;
   const canonical=await realpath(selected);
   const boundary=selected===local?resolve(root,'editor/public/audits/assets'):resolve(productFixtureDirectory(root),'editor/public/audits/assets');
   if(!canonical.startsWith(await realpath(boundary)+sep))throw Error('Forbidden');
   await serveFile(req,res,canonical,{...headers,'Content-Type':types['.glb'],'Cache-Control':'no-store'});
   return;
  }
  if(path.startsWith('/src/'))throw Error('Source modules are not served to the browser');
  if(path.startsWith('/projects/')&&!path.startsWith('/projects/demo/'))throw Error('Forbidden');
  if(path.startsWith('/build/')&&!['/build/editor.html','/build/xacteryx-engine.min.js'].includes(path))throw Error('Forbidden');
  if(!/^\/(src|editor\/public|game|projects|lab|vendor|examples|build)\//.test(path)||path.includes('\\')||path.split('/').some(s=>s==='..'||s.startsWith('.')&&s!=='.xacteryx-textures'))throw Error('Forbidden');
  let file=resolve(root,'.'+path);if(!file.startsWith(root+sep))throw Error('Forbidden');
  if((await stat(file)).isDirectory())file=resolve(file,'index.html');
  const canonical=await realpath(file),area=path.startsWith('/editor/public/')?'editor/public':path.split('/')[1];
  if(!canonical.startsWith(resolve(root,area)+sep))throw Error('Forbidden');
  if(path==='/build/editor.html'){
   // Hash only the single inline module in the exact HTML response, retaining
   // the existing CSP (no unsafe-inline scripts or blob workers).
   const bytes=await readFile(canonical),html=bytes.toString('utf8'),scripts=[...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
   if(scripts.length!==1)throw Error('Invalid built editor');
   const hash=createHash('sha256').update(scripts[0][1]).digest('base64');
   res.writeHead(200,{...headers,'Content-Security-Policy':headers['Content-Security-Policy'].replace("script-src 'self';",`script-src 'self' 'sha256-${hash}';`),'Content-Type':types['.html'],'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Length':bytes.length});res.end(req.method==='HEAD'?undefined:bytes);return;
  }
  await serveFile(req,res,canonical,{...headers,'Content-Type':types[extname(canonical)]??'application/octet-stream'});
 }catch(error){if(!res.headersSent)res.writeHead(404);res.end('Not found');}
});
server.listen(port,'127.0.0.1',()=>{const address=`http://127.0.0.1:${port}${editorPath}`;console.log(`Xacteryx Engine ${version}: ${address}`);if(process.argv.includes('--open')&&process.platform==='win32'){const browser=spawn('rundll32.exe',['url.dll,FileProtocolHandler',address],{detached:true,stdio:'ignore',windowsHide:true});browser.on('error',error=>console.error(error.message));browser.unref();}});

for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{closeDual();stopProjectDual();server.close(()=>process.exit(0));server.closeAllConnections();});
