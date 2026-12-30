// Play owns its engine, Worker session and event listeners independently of Editor.
import {openProjectGame} from '../../build/xacteryx-engine.min.js';

// Browser-only movement input. No per-frame objects, and no engine/editor dependency.
function createDualControls(target = window) {
    const pressed = new Uint8Array(4);
    const intent = {moveX:0,moveZ:0,buttons:0,yaw:0,pitch:0};
    function key(event) {
        let index = -1;
        switch(event.code) {
            case 'KeyA': case 'ArrowLeft': index=0; break;
            case 'KeyD': case 'ArrowRight': index=1; break;
            case 'KeyW': case 'ArrowUp': index=2; break;
            case 'KeyS': case 'ArrowDown': index=3; break;
            case 'Space': intent.buttons=event.type==='keydown'?1:0; event.preventDefault(); return;
            default: return;
        }
        pressed[index]=event.type==='keydown'?1:0;
        event.preventDefault();
    }
    function blur(){pressed.fill(0);intent.buttons=0;}
    target.addEventListener('keydown',key);
    target.addEventListener('keyup',key);
    target.addEventListener('blur',blur);
    return {
        read(){intent.moveX=pressed[1]-pressed[0];intent.moveZ=pressed[2]-pressed[3];return intent;},
        dispose(){target.removeEventListener('keydown',key);target.removeEventListener('keyup',key);target.removeEventListener('blur',blur);blur();}
    };
}

// Shared presentation for Play and physical audit; updated only on a timer.
function renderDualTelemetry(element, session, protectedScripts, clients = 0) {
    const rtt = Number.isFinite(session.rttMs) ? session.rttMs.toFixed(1) : '—';
    const error = Number.isFinite(session.lastReconciliationError) ? session.lastReconciliationError.toFixed(4) : '—';
    const value = `Dual-Authority · Cliente · Tick ${session.serverTick} · Clientes ${clients} · RTT ${rtt} ms · Reconciliación ${error} m · Server protegidos ${protectedScripts}`;
    if(element.textContent!==value)element.textContent=value;
    return Number.isFinite(session.rttMs) && Number.isFinite(session.lastReconciliationError);
}

const canvas=document.getElementById('game');
const overlay=document.getElementById('error');
const params=new URLSearchParams(location.search);
const editorOrigin = `${location.protocol}//127.0.0.1:${location.port}`;
async function onEditorMessage(event){
    if(disposed)return;
    const request=event.data;
    if(event.origin!==editorOrigin||event.source!==window.opener||!request||
       request.channel!=='xacteryx-play-inspection'||params.has('dual')||
       request.session!==params.get('project'))return;
    try{
        if(!game)throw Error('Play not ready');
        const inspection=request.type==='inspect' ? await game.inspectActant(request.guid) :
            request.type==='edit' ? await game.setScriptAttribute(request.guid,request.asset,request.key,request.value) : null;
        if(disposed)return;
        window.opener?.postMessage({channel:'xacteryx-play-inspection',id:request.id,session:request.session,inspection},editorOrigin);
    }catch(error){
        if(disposed)return;
        window.opener?.postMessage({channel:'xacteryx-play-inspection',id:request.id,session:request.session,error:error.message},editorOrigin);
    }
}
window.addEventListener('message',onEditorMessage);
let game=null;
let disposed=false;
let disposePromise=null;
let dualEngine=null,dualNetwork=null,dualFrame=0,dualLast=0,dualTelemetryTimer=null,dualMetrics=null,dualControls=null;
const dualHud=document.getElementById('dualHud');

function fail(error){
    console.error('Xacteryx Play:',error);
    overlay.hidden=false;
    overlay.textContent=error?.stack??String(error);
}
function resize(){
    (dualEngine??game?.engine)?.renderer.resize();
}
function click(){
    if(document.pointerLockElement!==canvas)void canvas.requestPointerLock?.().catch(fail);
}
function close(){
    void dispose().catch(fail);
}
async function dispose(){
    if(disposePromise)return disposePromise;
    disposed=true;
    window.removeEventListener('message',onEditorMessage);
    window.removeEventListener('resize',resize);
    canvas.removeEventListener('click',click);
    window.removeEventListener('pagehide',close);
    window.removeEventListener('beforeunload',close);
    window.removeEventListener('error',windowError);
    window.removeEventListener('unhandledrejection',unhandledRejection);
    return disposePromise=(async()=>{
        cancelAnimationFrame(dualFrame);clearInterval(dualTelemetryTimer);dualMetrics?.close();dualMetrics=null;
        dualControls?.dispose();dualControls=null;
        dualNetwork?.close();dualNetwork=null;
        if(dualEngine){const engine=dualEngine;dualEngine=null;await engine.dispose();}
        // The engine is owned by openProjectGame until it resolves. If the tab
        // closes during startup, main() releases it as soon as it becomes available.
        if(game){
            const active=game;
            game=null;
            await active.dispose(); // closes WorkerSceneSession and GPU resources
        }
        if(document.pointerLockElement===canvas)document.exitPointerLock?.();
        canvas.remove();
    })();
}
function windowError(event){fail(event.error??event.message);}
function unhandledRejection(event){fail(event.reason);}
async function mainDual(){
    const sessionId=params.get('session');
    if(!sessionId||!/^[0-9a-f-]{36}$/i.test(sessionId))throw Error('Invalid Dual-Authority session');
    const response=await fetch('/api/dual-authority/client?session='+encodeURIComponent(sessionId),{cache:'no-store'});
    const info=await response.json();
    if(!response.ok||!info.ok)throw Error(info.error??'Dual-Authority session unavailable');
    if(!navigator.gpu)throw Error('WebGPU is not available in this browser');
    const {xacteryxengine,NetworkSession}=await import('../../build/xacteryx-engine.min.js');
    const engine=await xacteryxengine.create(canvas,{quality:'performance'});
    dualEngine=engine;
    if(disposed)return;
    // Load only client/shared modules before the first welcome. Never request server-only IDs.
    const classes=new Map();
    for(const id of info.clientScriptAssets??[]){
        const module=await import('/api/dual-authority/script/'+encodeURIComponent(id));
        if(typeof module.default!=='function')throw Error('Invalid client script '+id);
        classes.set(id,module.default);
    }
    const network=new NetworkSession({renderer:engine.renderer,onError:fail,registerScripts:registry=>{
        for(const [id,Type] of classes)registry.register(id,Type);
    }});
    dualNetwork=network;
    dualControls=createDualControls(window);
    const endpoint=new URL(info.wsPath,location.href);
    endpoint.protocol=location.protocol==='https:'?'wss:':'ws:';
    network.connect(endpoint.href);
    dualHud.hidden=false;
    if(typeof BroadcastChannel==='function')dualMetrics=new BroadcastChannel('xacteryx-dual-metrics');
    const hudText=dualHud.querySelector('span');
    dualTelemetryTimer=setInterval(()=>{
        if(disposed||!dualNetwork)return;
        renderDualTelemetry(hudText,network,info.authoritySummary.server,network.layout?.players?.length??0);
        dualMetrics?.postMessage({sessionId,tick:network.serverTick,clients:network.layout?.players?.length??0,rttMs:network.rttMs,reconciliationError:network.lastReconciliationError});
    },250);
    function frame(now){
        if(disposed)return;
        if(network.ready){
            network.update(now,dualControls.read());
            const camera=network.camera;
            if(camera)engine.renderer.render(camera);
        }
        dualFrame=requestAnimationFrame(frame);
    }
    dualFrame=requestAnimationFrame(frame);
    window.addEventListener('resize',resize);
    canvas.addEventListener('click',click);
    canvas.focus({preventScroll:true});
}
async function main(){
    if(params.get('dual')==='1')return mainDual();
    const project=params.get('project'),scene=params.get('scene');
    if(!project||!/^[0-9a-f-]{36}$/.test(project)||!scene||!/^[^/\\]+\.json$/i.test(scene))throw Error('Invalid Play URL');
    if(!navigator.gpu)throw Error('WebGPU is not available in this browser');
    const lodBase=`/__play/${project}/lod/`;
    const lodProvider={
        read:async({id,meshIndex,identity,signal})=>{
            const response=await fetch(lodBase+`read/${id}/${meshIndex}/${identity.profile}`,{signal,cache:'no-store'});
            if(response.status===404)return null;
            if(!response.ok)throw Error('Play LOD cache HTTP '+response.status);
            return new Uint8Array(await response.arrayBuffer());
        },
        write:async({id,meshIndex,identity,bytes,signal})=>{
            const response=await fetch(lodBase+`write/${id}/${meshIndex}/${identity.profile}`,{
                method:'POST',headers:{'Content-Type':'application/octet-stream'},body:bytes,signal});
            if(!response.ok)throw Error('Play LOD cache write HTTP '+response.status);
        }
    };
    const opened=await openProjectGame(canvas,`/__play/${project}/game.json`,{allowProjectScripts:true,lodProvider,onError:fail});
    game=opened;
    if(disposed){await opened.dispose();game=null;return;}
    window.addEventListener('resize',resize);
    canvas.addEventListener('click',click);
    resize();
    await opened.play();
    await opened.waitForPresentation();
    if(!disposed)canvas.focus({preventScroll:true});
}
window.addEventListener('error',windowError);
window.addEventListener('unhandledrejection',unhandledRejection);
window.addEventListener('pagehide',close);
window.addEventListener('beforeunload',close);
main().catch(async error=>{
    try{await dispose();}catch(cleanup){error=new AggregateError([error,cleanup],'Play startup and cleanup failed');}
    fail(error);
});
