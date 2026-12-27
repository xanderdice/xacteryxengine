// Project-scoped authority loading. This module never exposes private source to HTTP.
import {randomUUID} from 'node:crypto';
import {readFile, realpath} from 'node:fs/promises';
import {resolve, isAbsolute, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {collectAuthorityAssets, sanitizeSceneForClient} from '../src/core/scene-authority.js';
import {scriptDocuments} from '../src/core/scene-references.js';
import {scriptBindings, registerModuleScripts} from '../src/core/scripts.js';
import {AuthorityServer} from '../src/net/authority-server.js';
import {attachAuthorityWebSocket} from '../src/net/ws-server.js';

export function authoritySummary(scene) {
 const {clientScriptAssets,serverScriptAssets}=collectAuthorityAssets(scene);
 const shared=new Set(),client=new Set();
 for(const component of scriptDocuments(scene))for(const binding of scriptBindings(component)){
  if(binding.authority==='server')continue;
  (binding.authority==='client'?client:shared).add(binding.asset);
 }
 return {client:client.size,shared:shared.size,server:serverScriptAssets.length,clientScriptAssets,serverScriptAssets};
}
// Shared asset boundary for project sessions and split publication.
// Reject traversal and links before either side can read or publish a source.
export async function resolveProjectAsset(project, path, root = null) {
    if (typeof path !== 'string' || path.includes('\\') ||
        path.split('/').some(part => !part || part === '.' || part === '..') ||
        isAbsolute(path)) throw Error('Unsafe asset path: ' + path);
    const sourceRoot = root ?? await realpath(project.assets);
    const file = resolve(project.assets, path);
    if (!file.startsWith(sourceRoot + sep)) throw Error('Asset escapes project');
    const canonical = await realpath(file);
    if (!canonical.startsWith(sourceRoot + sep)) throw Error('Asset symlink escapes project');
    return canonical;
}
export async function projectScriptFiles(project,scene) {
 const summary=authoritySummary(scene),files=new Map();
 const root=await realpath(project.assets);
 for(const id of new Set([...summary.clientScriptAssets,...summary.serverScriptAssets])){
  const path=project.registry.get(id);
  if(typeof path!=='string'||!path.endsWith('.js'))throw Error('Missing project script: '+id);
  const canonical=await resolveProjectAsset(project,path,root);
  files.set(id,{path,file:canonical});
 }
 return {summary,files};
}
export async function openProjectDualSession(http,project,scene,{origin,wsPath='/api/dual-authority/socket'}={}) {
 if(!origin)throw Error('Explicit same-origin required');
 const {summary,files}=await projectScriptFiles(project,scene);
 const {document:clientScene}=sanitizeSceneForClient(scene);
 const entries=[...new Set([...summary.serverScriptAssets,...summary.clientScriptAssets.filter(id=>!isClientOnly(scene,id))])]
  .map(id=>[id,pathToFileURL(files.get(id).file)]);
 const room=await AuthorityServer.open(scene,{registerScripts:registry=>registerModuleScripts(registry,entries)});
 let detach;
 try{
  detach=attachAuthorityWebSocket(http,room,{path:wsPath,origin});
  room.start(error=>{console.error('Project authority:',error);detach?.();room.close();});
 }catch(error){room.close();throw error;}
 const sessionId=randomUUID();
 return {sessionId,wsPath,room,clientScene,summary,files,stop(){detach?.();detach=null;room.close();}};
}
// Only the local editor session can invoke these commands. No RPC is exposed
// to connected clients; the engine endpoint validates script types and ranges.
export function inspectDualScript(session, guid) {
 if (!session || !/^[0-9a-f-]{36}$/i.test(guid)) throw Error('Invalid authority inspection');
 return session.room.inspectCommand({type:'inspect',guid});
}
export function editDualScript(session, {guid,asset,key,value}) {
 if (!session || !/^[0-9a-f-]{36}$/i.test(guid) || typeof asset!=='string' ||
     typeof key!=='string') throw Error('Invalid authority script edit');
 return session.room.inspectCommand({type:'setScriptAttribute',guid,asset,key,value});
}
export function isClientOnly(scene,id){
 for(const component of scriptDocuments(scene))for(const binding of scriptBindings(component))
  if(binding.asset===id&&binding.authority!=='client')return false;
 return true;
}
export function privateScriptRequest(session,pathname) {
 if(!session)return false;
 let decoded;
 try{decoded=decodeURIComponent(pathname);}catch{return true;}
 for(const id of session.summary.serverScriptAssets){
  const path=session.files.get(id).path;
  if(decoded==='/__play/assets/'+path||decoded.endsWith('/assets/'+path)||decoded==='/'+path||decoded.endsWith('/'+path))return true;
 }
 return false;
}
