// Split publication: client never receives private script sources or server modules.
import {mkdir,readFile,writeFile,copyFile,cp,rm,readdir,stat,realpath} from 'node:fs/promises';
import {resolve,join,dirname,relative,sep,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {sanitizeSceneForClient} from '../src/core/scene-authority.js';
import {referencedAssets} from '../src/core/scene-references.js';
import {projectScriptFiles, isClientOnly, resolveProjectAsset} from './dual-project.js';
const engineRoot=fileURLToPath(new URL('../',import.meta.url));
const headless=['core','physics','net','assets','animation','streaming','audio','gpu','renderer'];
async function inventory(dir){const result=[];async function visit(base){for(const entry of await readdir(base,{withFileTypes:true})){const path=join(base,entry.name);if(entry.isDirectory())await visit(path);else if(entry.isFile())result.push({path:relative(dir,path).replaceAll('\\','/'),bytes:(await stat(path)).size});}}await visit(dir);return result;}
function safeAssetPath(path){if(typeof path!=='string'||path.includes('\\')||path.split('/').some(p=>!p||p==='.'||p==='..')||isAbsolute(path))throw Error('Unsafe asset path: '+path);return path;}
export async function exportSplitBuild(project,{outputDir}={}){
 if(!outputDir||!isAbsolute(outputDir))throw Error('Absolute outputDir required');
 const scene=project.scene;
 if(scene?.version!==2)throw Error('Split export requires a v2 scene');
 const {summary,files}=await projectScriptFiles(project,scene);
 const {document:clientScene}=sanitizeSceneForClient(scene);
 const clientDir=join(outputDir,'client'),serverDir=join(outputDir,'server');
 // Prevent deleting project or source paths via a caller-controlled destination.
 const target=resolve(outputDir),source=await realpath(project.assets),engine=await realpath(engineRoot);
 for(const protectedPath of [source,engine].filter(Boolean)){
  const safe=resolve(protectedPath);
  if(target===safe||safe.startsWith(target+sep)||target.startsWith(safe+sep))throw Error('Output overlaps source');
 }
 await rm(outputDir,{recursive:true,force:true});
 await mkdir(join(clientDir,'assets'),{recursive:true});await mkdir(join(serverDir,'assets'),{recursive:true});
 const visual=new Set(referencedAssets(scene,{includeScripts:false}));
 const shared=new Set(summary.clientScriptAssets.filter(id=>!isClientOnly(scene,id)));
 const clientIds=new Set([...visual,...summary.clientScriptAssets]);
 const serverIds=new Set([...summary.serverScriptAssets,...shared]);
 for(const id of new Set([...clientIds,...serverIds])){
  const path=safeAssetPath(project.registry.get(id));
  const canonical=await resolveProjectAsset(project,path,source);
  for(const [selected,dir] of [[clientIds,clientDir],[serverIds,serverDir]])if(selected.has(id)){
   const dest=join(dir,'assets',path);await mkdir(dirname(dest),{recursive:true});await copyFile(canonical,dest);
   if(dir===serverDir&&/\.js$/i.test(path)){
    const sourceText=await readFile(dest,'utf8');
    const scriptModule=relative(dirname(dest),join(serverDir,'src/core/scripts.js')).replaceAll('\\','/');
    const specifier=scriptModule.startsWith('.')?scriptModule:'./'+scriptModule;
    await writeFile(dest,sourceText.replace(/([\"'])xacteryx\1/g,(_,quote)=>quote+specifier+quote));
   }
  }
 }
 await writeFile(join(clientDir,'scene.json'),JSON.stringify(clientScene));
 await writeFile(join(clientDir,'scripts.json'),JSON.stringify(Object.fromEntries([...summary.clientScriptAssets].map(id=>[id,project.registry.get(id)]))));
 await writeFile(join(serverDir,'scene.json'),JSON.stringify(scene));
 const bundle=join(engineRoot,'build','xacteryx-engine.min.js');
 if(!(await stat(bundle).catch(()=>null))?.isFile())throw Error('Run npm run build before split export');
 await copyFile(bundle,join(clientDir,'xacteryx-engine.min.js'));
 // Source module dependencies include the renderer's shared data types; no editor or lab.
 for(const dir of headless)await cp(join(engineRoot,'src',dir),join(serverDir,'src',dir),{recursive:true,filter:path=>!path.endsWith('.map')});
 await writeFile(join(serverDir,'package.json'),'{"type":"module","private":true}\n');
 await writeFile(join(serverDir,'scripts.json'),JSON.stringify([...serverIds].map(id=>[id,project.registry.get(id)])));
 await writeFile(join(serverDir,'server.js'),SERVER_ENTRY);
 await writeFile(join(clientDir,'index.html'),CLIENT_HTML);
 await writeFile(join(clientDir,'client.js'),CLIENT_ENTRY);
 await copyFile(join(engineRoot,'editor/public/dual-controls.js'),join(clientDir,'dual-controls.js'));
 await copyFile(join(engineRoot,'editor/public/dual-telemetry.js'),join(clientDir,'dual-telemetry.js'));
 for(const id of summary.serverScriptAssets){
  const privatePath=join(clientDir,'assets',safeAssetPath(files.get(id).path));
  if((await stat(privatePath).catch(()=>null))!==null)throw Error('Private script leaked to client: '+id);
 }
 const clientFiles=await inventory(clientDir),serverFiles=await inventory(serverDir);
 return {ok:true,clientDir,serverDir,clientFiles,serverFiles,scripts:{client:summary.client,shared:summary.shared,server:summary.server},clientBytes:clientFiles.reduce((s,x)=>s+x.bytes,0),serverBytes:serverFiles.reduce((s,x)=>s+x.bytes,0)};
}
const SERVER_ENTRY=`import {createServer} from 'node:http';
import {readFile,stat,realpath} from 'node:fs/promises';
import {resolve,join,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {AuthorityServer} from './src/net/authority-server.js';
import {attachAuthorityWebSocket} from './src/net/ws-server.js';
import {registerModuleScripts} from './src/core/scripts.js';
const root=fileURLToPath(new URL('.',import.meta.url));
const client=resolve(root,'../client');
const port=Number(process.env.PORT||8080);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT');
const scene=JSON.parse(await readFile(join(root,'scene.json'),'utf8'));
const entries=JSON.parse(await readFile(join(root,'scripts.json'),'utf8')).map(([id,path])=>[id,new URL('./assets/'+path,import.meta.url)]);
const room=await AuthorityServer.open(scene,{registerScripts:registry=>registerModuleScripts(registry,entries)});
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json','.css':'text/css','.png':'image/png','.webp':'image/webp','.glb':'model/gltf-binary'};
const http=createServer(async(req,res)=>{
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return;}
 try{
  const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(pathname.includes('\\\\')||pathname.split('/').some(x=>x==='..'||x.startsWith('.'))){res.writeHead(403);res.end();return;}
  const file=resolve(client,'.'+(pathname==='/'?'/index.html':pathname));
  if(!file.startsWith(client+sep)){res.writeHead(403);res.end();return;}
  const canonical=await realpath(file);
  if(!canonical.startsWith(client+sep)||(await stat(canonical)).isDirectory())throw Error('Not found');
  const data=await readFile(canonical);
  res.writeHead(200,{'Content-Type':mime[extname(canonical)]||'application/octet-stream','Content-Length':data.length,'X-Content-Type-Options':'nosniff','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin'});
  res.end(req.method==='HEAD'?undefined:data);
 }catch{res.writeHead(404);res.end('Not found');}
});
const allowed=new Set((process.env.ALLOWED_ORIGINS||'').split(',').map(x=>x.trim()).filter(Boolean));
const detach=attachAuthorityWebSocket(http,room,{path:'/ws',authorize:req=>{
 const host=req.headers.host;
 if(typeof host!=='string'||!host.match(/^[a-zA-Z0-9.:-]+$/))return false;
 return allowed.size?allowed.has(req.headers.origin):req.headers.origin==='http://'+host;
}});
room.start(error=>{console.error(error);shutdown();});
http.listen(port,'0.0.0.0',()=>console.log('Xacteryx authority on port '+port));
function shutdown(){detach();room.close();http.close();http.closeAllConnections();}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{shutdown();});
`;
const CLIENT_HTML=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Xacteryx Dual Authority</title><style>html,body,canvas{margin:0;width:100%;height:100%;overflow:hidden;background:#000}canvas{display:block}#hud{position:fixed;right:12px;top:12px;background:#141d26;color:white;padding:8px;font:12px monospace}</style></head><body><canvas id="game" tabindex="0"></canvas><output id="hud"></output><script type="importmap">{"imports":{"xacteryx":"./xacteryx-engine.min.js"}}</script><script type="module" src="./client.js"></script></body></html>`;
const CLIENT_ENTRY=`import {xacteryxengine,NetworkSession} from './xacteryx-engine.min.js';
import {createDualControls} from './dual-controls.js';
import {renderDualTelemetry} from './dual-telemetry.js';
const canvas=document.getElementById('game'),hud=document.getElementById('hud');
const url=new URL(location.href),endpoint=url.searchParams.get('server')||((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');
const engine=await xacteryxengine.create(canvas,{quality:'performance'});
const scene=await (await fetch('./scene.json')).json();
const classes=new Map();
const assets=await (await fetch('./scripts.json')).json();
for(const node of Object.values(scene.entities))for(const binding of node.components?.script?.bindings??[]){
 if(binding.enabled===false||classes.has(binding.asset))continue;
 const path=assets[binding.asset];if(!path)throw Error('Missing public script: '+binding.asset);
 const mod=await import('./assets/'+path);
 if(typeof mod.default!=='function')throw Error('Invalid script '+binding.asset);
 classes.set(binding.asset,mod.default);
}
const controls=createDualControls(window);
const session=new NetworkSession({renderer:engine.renderer,onError:error=>console.error('Dual authority:',error),registerScripts:registry=>{
 for(const [id,Type] of classes)registry.register(id,Type);
}});
let frameId=0,disposed=false;
function frame(now){
 if(disposed)return;
 if(session.ready){session.update(now,controls.read());if(session.camera)engine.renderer.render(session.camera);}
 frameId=requestAnimationFrame(frame);
}
function resize(){engine.renderer.resize();}
window.addEventListener('resize',resize);
const timer=setInterval(()=>{if(!disposed)renderDualTelemetry(hud,session,0,session.layout?.players?.length??0);},250);
async function close(){if(disposed)return;disposed=true;cancelAnimationFrame(frameId);clearInterval(timer);controls.dispose();window.removeEventListener('resize',resize);session.close();await engine.dispose();}
window.addEventListener('pagehide',close,{once:true});
session.connect(endpoint);
frameId=requestAnimationFrame(frame);
`;
