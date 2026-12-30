import {renderDualTelemetry} from '../editor/public/dual-telemetry.js';
import {NetworkSession} from '../build/xacteryx-engine.min.js';

const SERVER_ASSET = 'asset-00000000-0000-4000-8000-000000000101';
const SHARED_ASSET = 'asset-00000000-0000-4000-8000-000000000102';
const CLIENT_ASSET = 'asset-00000000-0000-4000-8000-000000000103';
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));

async function endpoint(path,method='GET') {
    const response = await fetch(path,{method,cache:'no-store'});
    if (!response.ok) throw Error(`Dual-authority endpoint ${path}: ${response.status}`);
    return response.status === 204 ? null : response.json();
}

function client(url,errors) {
    let ready;
    const runs={shared:0,client:0};
    const opened = new Promise((resolve,reject)=>{ready={resolve,reject};});
    const session = new NetworkSession({
        registerScripts:registry=>{
            registry.register(SHARED_ASSET,class {onUpdate(){runs.shared++;}});
            registry.register(CLIENT_ASSET,class {onUpdate(){runs.client++;}});
        },
        onError:error=>{errors.push(String(error.message??error));ready.reject(error);},
        onReady:()=>ready.resolve()
    });
    const receive=session.receive.bind(session);
    let deltas=0,full=0;
    session.receive=(bytes,length)=>{
        const accepted=receive(bytes,length);
        if(accepted&&bytes[3]===2){if(session.snapshot.encoding===1)deltas++;else full++;}
        return accepted;
    };
    session.connect(url);
    return {session,opened,runs,get deltas(){return deltas;},get full(){return full;}};
}

// A physical browser-to-Node run. The local editor hosts a fixed server-only
// fixture; no project file, private script URL or arbitrary JS is admitted.
export async function auditDualAuthority() {
    const row={scope:'Two real browser WebSockets to an authoritative Node simulation; private script, static World collision, jitter, delta replication and topology retirement',passed:false};
    const clients=[],errors=[];
    let started=false;
    try {
        const start=await endpoint('/__lab/dual-authority/start','POST');started=true;
        const url=`${location.protocol==='https:'?'wss':'ws'}://${location.host}${start.path}`;
        const a=client(url,errors),b=client(url,errors);
        clients.push(a,b);
        await Promise.race([Promise.all([a.opened,b.opened]),wait(8000).then(()=>{throw Error('Client handshake timeout');})]);
        row.connected=2;
        row.privateScene=!JSON.stringify(a.session.scene).includes(SERVER_ASSET)&&!JSON.stringify(b.session.scene).includes(SERVER_ASSET);
        const secret=await fetch('/src/net/private-authority.js',{cache:'no-store'});
        const privateAsset=await fetch(`/assets/${SERVER_ASSET}.js`,{cache:'no-store'});
        row.privateHttp=secret.status===404&&privateAsset.status===404;
        row.clientScript=!!a.session.scripts.types.get(CLIENT_ASSET);
        row.sharedScript=!!a.session.scripts.types.get(SHARED_ASSET);
        row.serverScriptAbsent=!a.session.scripts.types.has(SERVER_ASSET);
        // Jitter between input submissions: the server advances independently
        // at 60 Hz, and the client predicts before the next server ACK.
        for(let i=0;i<35;i++) {
            a.session.step({moveX:1});
            await wait(19+(i%5)*7);
        }
        await wait(180);
        const status=await endpoint('/__lab/dual-authority/status');
        const owner=status.players.find(p=>p.guid===a.session.localPlayerGuid);
        const remote=b.session.renderer.world.guids.get(a.session.localPlayerGuid);
        row.serverScriptExecuted=status.scriptTicks.server>0&&status.scriptTicks.shared>0;
        row.clientScriptExecuted=a.runs.shared>0&&a.runs.client>0;
        row.serverX=owner?.x;
        row.predictedX=a.session.prediction.position[0];
        row.remoteX=remote?.transform.updateSimulation()[12];
        row.reconciliationError=Math.abs(row.predictedX-row.serverX);
        row.replicationError=Math.abs(row.remoteX-row.serverX);
        row.wallBlocked=row.serverX>=.5&&row.serverX<=.91;
        row.reconciled=row.reconciliationError<.05;
        row.replicated=row.replicationError<.05&&b.deltas>0;
        row.deltaPackets={clientA:a.deltas,clientB:b.deltas};
        row.rttMs=a.session.rttMs;
        row.rttMeasured=Number.isFinite(row.rttMs)&&row.rttMs>=0;
        // Use the same DOM HUD presenter as Play; verify rendered numerical fields.
        const hud=document.createElement('output');
        document.body.append(hud);
        try {
            renderDualTelemetry(hud,a.session,1,2);
            row.hudTelemetryVisible=row.rttMeasured&&Number.isFinite(a.session.lastReconciliationError)&&
                hud.textContent.includes(`Tick ${a.session.serverTick}`)&&
                hud.textContent.includes(`RTT ${a.session.rttMs.toFixed(1)} ms`)&&
                hud.textContent.includes(`Reconciliación ${a.session.lastReconciliationError.toFixed(4)} m`);
        } finally {hud.remove();}
        const split=await endpoint('/__lab/dual-authority/split-verify','POST');
        Object.assign(row,split);
        const removed=b.session.localPlayerGuid;
        b.session.close();
        await wait(150);
        row.topologyRetired=!a.session.renderer.world.guids.has(removed)&&a.session.layout.players.length===1;
        row.errors=errors;
        row.passed=row.connected===2&&row.privateScene&&row.privateHttp&&row.clientScript&&row.sharedScript&&row.serverScriptAbsent&&row.serverScriptExecuted&&row.clientScriptExecuted&&row.wallBlocked&&row.reconciled&&row.replicated&&row.topologyRetired&&row.rttMeasured&&row.hudTelemetryVisible&&row.splitBuildBootVerified&&!errors.length;
    }catch(error){row.error=String(error.message??error);row.passed=false;}
    finally {
        for(const {session} of clients)session.close();
        if(started)try{Object.assign(row,await endpoint('/__lab/dual-authority/stop','POST'));}catch(error){row.cleanupError=String(error.message??error);row.passed=false;}
    }
    row.passed=row.passed&&row.socketsClosed===true&&row.workersClosed===true&&row.gpuTrackedBytes===0;
    return row;
}
