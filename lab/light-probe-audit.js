import {openProjectGame} from '../build/xacteryx-engine.min.js';
import {insertNode,nodeDocument} from '../editor/public/authoring.js';
import {proceduralSource} from './procedural-source.js';

// A physical WebGPU test, not a mock: capture six HDR faces, install the
// resulting local probe and verify the accounting after the engine is disposed.
export async function auditLightProbes(){
    const canvas=document.createElement('canvas');
    canvas.width=320;canvas.height=180;
    canvas.style.cssText='width:320px;height:180px;display:block';
    document.body.append(canvas);
    let game;
    const row={scope:'Physical WebGPU: six-face HDR bake, four both-mode probes, moving-camera CPU/GPU timing and exact tracked-GPU cleanup'};
    try{
        const source=proceduralSource(),doc=await source.readScene();
        const root=doc.entities[doc.root];
        delete doc.entities.cube;
        root.children=root.children.filter(id=>id!=='cube');
        doc.entities.camera.position=[0,3,-9];
        Object.assign(doc.entities.camera.components.camera,{target:[0,0,3],near:.1,far:40});
        const mesh=(name,position,scale,color)=>insertNode(doc,nodeDocument(name,doc.root,{
            render:{enabled:true,mesh:'box',material:'matte',color,castShadows:false,receiveShadows:true,lod:false,impostor:false}
        },{position,scale}));
        mesh('Floor',[0,-.6,3],[10,.2,10],[.65,.65,.65,1]);
        mesh('Red wall',[-2,1,4],[.2,3,4],[1,.04,.04,1]);
        mesh('Neutral cube',[0,.2,3],[1,1,1],[.8,.8,.8,1]);
        const id=insertNode(doc,nodeDocument('Physical Light Probe',doc.root,{
            lightProbe:{enabled:true,mode:'both',halfExtent:[5,5,5],blendDistance:1,resolution:32,captureSky:true,reflectionAsset:'',bakeData:''}
        },{position:[0,1,3]}));
        const probeIds=[id];
        for(const [index,x] of [-3,3,6].entries()){
            probeIds.push(insertNode(doc,nodeDocument(`Physical Light Probe ${index+2}`,doc.root,{
                lightProbe:{enabled:true,mode:'both',halfExtent:[5,5,5],blendDistance:1,resolution:32,captureSky:true,reflectionAsset:'',bakeData:''}
            },{position:[x,1,3]})));
        }
        doc.settings.environment.lighting.mode='ambient';
        game=await openProjectGame(canvas,null,{source:{...source,manifest:{...source.manifest,settings:{fps:60,resolution:[320,180],adaptiveQuality:false}},readScene:async()=>structuredClone(doc)},systems:{scripts:false,physics:false,audio:false}});
        const engine=game.engine,renderer=engine.renderer;
        renderer.environment.processPreset='balanced';
        const actant=engine.world.guids.get(id);
        if(!actant)throw Error('Light Probe missing in runtime World');
        const camera=engine.world.guids.get('camera');
        renderer.render(camera);
        const baseline=engine.memoryReport().gpuTrackedBytes;
        row.beforeBytes=baseline;
        const baked=await engine.bakeLightProbe(actant);
        row.afterBytes=engine.memoryReport().gpuTrackedBytes;
        row.deltaBytes=row.afterBytes-baseline;
        row.bakeLength=baked.length;
        const data=JSON.parse(baked);
        row.shValid=Array.isArray(data.sh)&&data.sh.length===36&&data.sh.every(Number.isFinite);
        row.reflectionValid=data.reflection?.size===32&&data.reflection.levels?.length===6&&data.reflection.levels.every((faces,mip)=>faces.length===6&&faces.every(face=>typeof face==='string'&&atob(face).length===(32>>mip)**2*8));
        for(const probeId of probeIds){
            engine.world.guids.get(probeId).getComponent('lightProbe').bakeData=baked;
        }
        renderer.render(camera);
        // Measure real WebGPU submissions along a continuous camera path, not simulated frames.
        renderer.profiler.interval=1;
        const frames=90,cpu=[],gpu=[],fence=[];
        const queue=engine.device.queue;
        const started=performance.now();
        for(let frame=0;frame<frames;frame++){
            const phase=frame/(frames-1)*Math.PI*2;
            camera.transform.setPosition(Math.sin(phase)*4,3,-9+Math.cos(phase)*2);
            const begin=performance.now();
            renderer.render(camera);
            cpu.push(renderer.stats.cpuSubmitMs);
            await queue.onSubmittedWorkDone();
            fence.push(performance.now()-begin);
            await renderer.profiler.completion;
            const sample=renderer.profiler.sample;
            if(sample?.frame===renderer.renderSerial&&Number.isFinite(sample.gpuMs))gpu.push(sample.gpuMs);
        }
        const elapsed=performance.now()-started;
        const mean=values=>values.length?values.reduce((a,b)=>a+b,0)/values.length:null;
        row.movingCamera={frames,probes:probeIds.length,mode:'both',fps:frames*1000/elapsed,
            cpuSubmitMeanMs:mean(cpu),gpuTimestampMeanMs:mean(gpu),gpuTimestampSamples:gpu.length,
            queueFenceMeanMs:mean(fence),gpuTimingSupported:renderer.profiler.supported};
        camera.transform.setPosition(0,3,-9);
        renderer.render(camera);
        row.probes=engine.inspectEnvironmentProbes();
        row.passed=typeof baked==='string'&&baked.length>0&&row.shValid&&row.reflectionValid&&row.deltaBytes===0&&row.probes.configured===4&&row.probes.diffuse===4&&row.probes.reflections===4&&row.movingCamera.frames===90;
    }catch(error){row.error=String(error?.stack??error);row.passed=false;}
    finally{
        try{if(game){await game.dispose();row.releasedBytes=game.engine.memoryReport().gpuTrackedBytes;row.passed=row.passed&&row.releasedBytes===0;}}catch(error){row.releaseError=String(error);row.passed=false;}
        canvas.remove();
    }
    return row;
}
