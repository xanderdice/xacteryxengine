import {__xacteryxModule} from '../build/xacteryx-engine.min.js';
import {openProjectGame} from '../build/xacteryx-engine.min.js';
import {proceduralSource} from './procedural-source.js';
const {loadGLB,parseGLB}=__xacteryxModule('src/assets/glb.js');
const {LOD_COLORS,transitionDepth}=__xacteryxModule('src/renderer/lod-policy.js');
const {worldBounds}=__xacteryxModule('src/core/math.js');

// Compare corresponding render resources, not the number of primitives in a GLB.
export function sharedRenderMeshIdentity(renderMeshes){
    const reference=renderMeshes[0];
    return !!reference?.length&&renderMeshes.every(meshes=>
        meshes.length===reference.length&&meshes.every((mesh,index)=>mesh===reference[index]));
}

// Optional operator-supplied GLB; no model data is retained or sent to the server.
// This is a native GPU test, not the isolated one-object probe in viewport-audit.
export async function auditExternalGLB(file){
    if(!file)return {tested:false,passed:true,status:'not-selected',scope:'Optional external GLB; no physical GLB assertion made'};
    const result={tested:true,passed:false,file:file.name,bytes:file.size,
        scope:'Real uploaded GLB, three simultaneous native WebGPU instances, depth swaps and fragment debug colors'};
    if(!file.name.toLowerCase().endsWith('.glb')||!file.size||file.size>64*1048576){
        result.error='Seleccione un GLB válido de hasta 64 MiB';return result;
    }
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
    canvas.style.cssText='width:640px;height:360px;display:block';document.body.append(canvas);
    let game,model,camera,other=[],probes=[],renderer,previous;
    try{
        const bytes=await file.arrayBuffer();
        const parsed=parseGLB(bytes);
        result.structure={meshes:parsed.json.meshes?.length??0,nodes:parsed.json.nodes?.length??0};
        game=await openProjectGame(canvas,null,{source:proceduralSource(),systems:{scripts:false,physics:false,audio:false}});
        renderer=game.engine.renderer;
        model=await loadGLB(game.engine,bytes,{autoLOD:true,autoImpostor:false,streaming:false,maxInputBytes:64*1048576});
        other=[model.instantiate({name:'GLB LOD B'}),model.instantiate({name:'GLB LOD C'})];
        const imported=[model,...other];
        let instances=imported;
        // Resolve the actual render resource, not the model's public mesh list:
        // the list may be empty while async uploads/streaming are being published.
        const renderMeshes=imported.map(instance=>{
            const found=[];
            const queue=[instance.root];
            for(let i=0;i<queue.length;i++){
                const actant=queue[i];
                const mesh=actant.getComponent('render')?.mesh;
                if(mesh)found.push(mesh);
                queue.push(...actant.children);
            }
            return found;
        });
        result.streaming=imported.map(instance=>instance.streaming);
        result.meshSharing={publicMeshCounts:imported.map(instance=>instance.meshes.length),
            renderMeshCounts:renderMeshes.map(meshes=>meshes.length),
            identical:sharedRenderMeshIdentity(renderMeshes)};
        result.sharedMesh=result.meshSharing.identical;
        if(!result.sharedMesh)throw Error('No se pudo verificar una malla de render compartida: '+JSON.stringify(result.meshSharing));
        await Promise.all(imported.map(instance=>instance.lodReady));
        // A GLB can contain dozens of distinct primitives. Verify sharing for
        // every primitive, then use one actual imported primitive for the LOD
        // pixel probe; other primitives must not contaminate its measurements.
        const candidate=renderMeshes[0].filter(mesh=>(mesh.lod?.meshes.length??1)>=3)
            .sort((a,b)=>(b.boundsRadius??b.radius??0)-(a.boundsRadius??a.radius??0))[0];
        if(!candidate)throw Error('El GLB no contiene una malla con LOD0, LOD1 y LOD2');
        const mesh=candidate;
        if(!mesh.bounds?.low||!mesh.bounds?.high)throw Error('La primitiva LOD no tiene bounds locales válidos');
        if(renderMeshes[0].length>1){
            const sourceRender=[...game.engine.world.query('render')].find(component=>component.mesh===mesh);
            if(!sourceRender)throw Error('La malla compartida no tiene material de render');
            for(const instance of imported)instance.root.setEnabled(false);
            for(let i=0;i<3;i++){
                const root=game.engine.createActant('External GLB LOD probe '+i);
                const {actant,...config}=sourceRender;
                root.addComponent('render',{...config,mesh});
                probes.push({root,destroy(){root.destroy();}});
            }
            instances=probes;
            result.lodProbe={mode:'shared-primitive',importedPrimitives:renderMeshes[0].length};
        }else result.lodProbe={mode:'original-instances',importedPrimitives:1};
        result.lod={levels:mesh.lod?.meshes.length??1,error:mesh.lodError??null,diagnostic:mesh.lodDiagnostic??null};
        if(result.lod.levels<3)throw Error('El GLB no generó LOD0, LOD1 y LOD2: '+(mesh.lodError??mesh.lodDiagnostic??'sin niveles suficientes'));
        previous={enabled:renderer.lod.enabled,debug:renderer.lod.debug,mode:renderer.lod.mode,
            processPreset:renderer.lod.processPreset,thresholds:[...renderer.lod.manualThresholds],impostor:renderer.lod.manualImpostor,
            errorPixels:renderer.lod.manualErrorPixels,occlusion:renderer.occlusion.enabled,impostors:renderer.impostors.enabled};
        renderer.setCanvasResolution(640,360);
        // setCanvasResolution only schedules the new size. Apply it before
        // computing LOD distances; otherwise the first capture uses stale
        // dimensions and the GPU renders at the newly resized dimensions.
        renderer.resize();
        renderer.lod.enabled=true;renderer.lod.debug=true;renderer.occlusion.enabled=false;renderer.impostors.enabled=false;
        renderer.lod.configure({mode:'manual',thresholds:[160,80,30]});
        camera=game.engine.createActant('External GLB LOD camera');
        const focusY=10000;
        camera.transform.setPosition(0,focusY,0);
        const cameraComponent=camera.addComponent('camera',{target:[0,focusY,-1],fov:60,near:.1,far:100000});
        const decode=value=>{
            const sign=value&0x8000?-1:1,exponent=(value>>10)&31,mantissa=value&1023;
            return sign*(exponent===0?mantissa*2**-24:exponent===31?Infinity:(1+mantissa/1024)*2**(exponent-15));
        };
        const positions=[-0.65,0,0.65],sizes=[210,115,45];
        // The imported primitive can be far from the GLB root origin. Derive
        // its actual bounds in each Actant's world space before positioning it.
        const boundsOf=actant=>{
            const bounds=worldBounds(mesh.bounds,actant.transform.update());
            const center=bounds.low.map((low,axis)=>(low+bounds.high[axis])*.5);
            const radius=(mesh.boundsRadius??mesh.radius)*Math.max(
                Math.hypot(...actant.transform.update().slice(0,3)),
                Math.hypot(...actant.transform.update().slice(4,7)),
                Math.hypot(...actant.transform.update().slice(8,11)));
            if(!Number.isFinite(radius)||radius<=0)throw Error('Radio mundial de la primitiva LOD inválido');
            return {center,radius,bounds};
        };
        const place=(instance,target)=>{
            const actant=instance.root;
            if(!actant.active)throw Error('El Actant de la primitiva aislada está deshabilitado');
            const current=boundsOf(actant).center;
            const position=actant.transform.position;
            actant.transform.setPosition(position[0]+target[0]-current[0],
                position[1]+target[1]-current[1],position[2]+target[2]-current[2]);
            return boundsOf(actant);
        };
        const radius=boundsOf(instances[0].root).radius;
        result.policy={thresholds:renderer.lod.effectiveThresholds(mesh.lod),radius,viewport:[renderer.width,renderer.height]};
        const snapshot=()=>instances.map((instance,index)=>{
            const {center,radius:worldRadius}=boundsOf(instance.root);
            const distance=Math.hypot(center[0],center[1]-focusY,center[2]);
            const diameter=worldRadius*renderer.height/Math.tan(Math.PI/6)/Math.max(.0001,distance-worldRadius);
            const thresholds=renderer.lod.effectiveThresholds(mesh.lod);
            let predictedLOD=0;
            for(const threshold of thresholds)if(diameter<threshold)predictedLOD++;
            return {instance:index,rootPosition:Array.from(instance.root.transform.position),worldCenter:center,
                boundsRadius:worldRadius,distance,diameterPixels:diameter,thresholds,predictedLOD};
        });
        const updateCameraRange=()=>{
            const farthest=Math.max(...instances.map(instance=>{
                const {center,radius:worldRadius}=boundsOf(instance.root);
                return Math.hypot(center[0],center[1]-focusY,center[2])+worldRadius;
            }));
            cameraComponent.far=Math.max(1000,farthest*1.25);
            cameraComponent.near=Math.max(.01,Math.min(.1,radius*.001));
        };
        const capture=async order=>{
            for(let i=0;i<3;i++){
                // LOD uses radial distance to the bounds centre, not camera Z.
                // Preserve that distance while separating the three silhouettes.
                const distance=transitionDepth(radius,renderer.height,60,sizes[order[i]]);
                const lateral=positions[i]*Math.tan(Math.PI/6)*renderer.width/renderer.height;
                const depth=distance/Math.hypot(1,lateral);
                // The camera looks along -Z, so screen-right is world -X.
                place(instances[i],[-lateral*depth,focusY,-depth]);
            }
            updateCameraRange();
            const before=snapshot();
            const geometry=await renderer.captureGeometryNow(camera);
            const after=snapshot();
            const samples=[];
            for(let i=0;i<3;i++){
                const cx=Math.round(renderer.width*(1+positions[i])/2);
                const x=Math.max(0,cx-48),y=0,width=96,height=renderer.height;
                const raw=await renderer.readHDR({x,y,width,height});
                const counts=new Array(LOD_COLORS.length).fill(0);
                for(let k=0;k<raw.length;k+=4){
                    const color=[decode(raw[k]),decode(raw[k+1]),decode(raw[k+2])];
                    for(let level=0;level<LOD_COLORS.length;level++)if(LOD_COLORS[level].slice(0,3).every((v,j)=>Math.abs(color[j]-v)<.04))counts[level]++;
                }
                samples.push({instance:i,expectedLevel:order[i],colorPixels:counts,passed:counts[order[i]]>0&&counts.reduce((n,v)=>n+v,0)===counts[order[i]]});
            }
            return {order,before,after,geometry:{triangles:geometry.submittedTriangles,lodInstances:geometry.lodInstances},samples,
                passed:samples.every(s=>s.passed)&&geometry.lodInstances[0]===1&&geometry.lodInstances[1]===1&&geometry.lodInstances[2]===1};
        };
        result.first=await capture([0,1,2]);
        result.swapped=await capture([2,0,1]);
        // Repeat the failing order after another completed GPU presentation.
        // Keep both results: a retry must never conceal an initial failure.
        if(!result.first.passed)result.firstRetry=await capture([0,1,2]);
        // Isolate each instance after the simultaneous captures. This separates
        // wrong GPU LOD selection from overlapping objects or a bad pixel ROI.
        result.isolated=[];
        for(let i=0;i<3;i++){
            for(let j=0;j<3;j++){
                const depth=transitionDepth(radius,renderer.height,60,sizes[j]);
                place(instances[j],[0,j===i?focusY:focusY+Math.max(radius*8,10000),-depth]);
            }
            updateCameraRange();
            const geometry=await renderer.captureGeometryNow(camera);
            const raw=await renderer.readHDR({x:192,y:0,width:256,height:renderer.height});
            const counts=new Array(LOD_COLORS.length).fill(0);
            for(let k=0;k<raw.length;k+=4){
                const color=[decode(raw[k]),decode(raw[k+1]),decode(raw[k+2])];
                for(let level=0;level<LOD_COLORS.length;level++){
                    if(LOD_COLORS[level].slice(0,3).every((value,channel)=>Math.abs(color[channel]-value)<.04))counts[level]++;
                }
            }
            result.isolated.push({instance:i,expectedLevel:i,lodInstances:geometry.lodInstances,
                colorPixels:counts,passed:geometry.lodInstances[i]===1&&counts[i]>0});
        }
        result.passed=result.first.passed&&result.swapped.passed&&result.isolated.every(sample=>sample.passed);
    }catch(error){result.error=String(error.message??error);}
    finally{
        if(renderer&&previous){
            renderer.lod.enabled=previous.enabled;renderer.lod.debug=previous.debug;
            renderer.lod.configure({mode:previous.mode,processPreset:previous.processPreset,thresholds:previous.thresholds,
                impostor:previous.impostor,errorPixels:previous.errorPixels});
            renderer.occlusion.enabled=previous.occlusion;renderer.impostors.enabled=previous.impostors;
        }
        camera?.destroy();for(const probe of probes)probe.destroy();for(const instance of other)instance.destroy();model?.destroy();
        try{await game?.dispose();result.released=!!game&&game.engine.renderer.resources.bytes===0;}
        catch(error){result.cleanup=String(error.message??error);result.released=false;}
        result.passed=result.passed&&result.released;canvas.remove();
    }
    return result;
}
