import {openProjectGame} from '../build/xacteryx-engine.min.js';
import {insertNode, nodeDocument} from '../editor/public/authoring.js';
import {proceduralSource} from './procedural-source.js';

// Real GPU depth and HDR readbacks, isolated from the operator's open project.
// Each comparison disables only one shadow caster light; the other two stay on.
function half(value) {
    const sign=value&0x8000?-1:1, exponent=(value>>10)&31, mantissa=value&1023;
    return sign*(exponent===0?mantissa*2**-24:exponent===31?Infinity:(1+mantissa/1024)*2**(exponent-15));
}

// Match the renderer's column-major view-projection convention. The anchors
// describe expected floor shadows, not maxima selected from the whole frame.
function projectPoint(vp,position,width,height) {
    const [x,y,z]=position;
    const clip=[0,1,2,3].map(i=>vp[i]*x+vp[4+i]*y+vp[8+i]*z+vp[12+i]);
    if(clip[3]<=1e-6||clip[2]<0||clip[2]>clip[3])return null;
    return {x:(clip[0]/clip[3]+1)*width/2,y:(1-clip[1]/clip[3])*height/2};
}

function meanLuminance(pixels,width,height,x,y,radius=1) {
    const cx=Math.round(x),cy=Math.round(y);
    if(cx-radius<0||cy-radius<0||cx+radius>=width||cy+radius>=height)return null;
    let total=0;
    for(let py=cy-radius;py<=cy+radius;py++)for(let px=cx-radius;px<=cx+radius;px++) {
        const offset=(py*width+px)*4;
        total+=.2126*half(pixels[offset])+.7152*half(pixels[offset+1])+.0722*half(pixels[offset+2]);
    }
    return total/((2*radius+1)**2);
}

function sampleShadowRegion(shadowed,without,width,height,anchor,control) {
    // Search only a small, fixed neighborhood around the expected world-space
    // shadow. A 3x3 mean avoids single-pixel extrema and HDR edge noise.
    let best=null;
    for(let dy=-10;dy<=10;dy+=2)for(let dx=-10;dx<=10;dx+=2) {
        const x=anchor.x+dx,y=anchor.y+dy;
        const dark=meanLuminance(shadowed,width,height,x,y);
        const lit=meanLuminance(without,width,height,x,y);
        if(dark===null||lit===null)continue;
        const contrast=lit-dark;
        if(!best||contrast>best.contrast)best={x:Math.round(x),y:Math.round(y),shadowLuminance:dark,withoutShadowLuminance:lit,contrast};
    }
    const controlShadow=meanLuminance(shadowed,width,height,control.x,control.y);
    const controlWithout=meanLuminance(without,width,height,control.x,control.y);
    return {
        anchor,control,controlLuminance:controlShadow,
        controlContrast:controlShadow===null||controlWithout===null?null:controlWithout-controlShadow,
        ...best,passed:!!best&&best.contrast>.05
    };
}

export async function auditMultipleShadows() {
    const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
    canvas.style.cssText='width:320px;height:180px;display:block';document.body.append(canvas);
    let game;
    const row={scope:'Physical WebGPU: initial 14-view depth build, subsequent static-cache reuse and three projected floor-shadow HDR regions'};
    try {
        const source=proceduralSource(),doc=await source.readScene();
        const root=doc.entities[doc.root];
        delete doc.entities.cube;
        root.children=root.children.filter(id=>id!=='cube');
        doc.entities.camera.position=[0,8,-9];
        Object.assign(doc.entities.camera.components.camera,{target:[0,0,6],near:.1,far:60});
        delete doc.entities.sun;
        root.children=root.children.filter(id=>id!=='sun');
        const box=(name,position,scale,castShadows)=>insertNode(doc,nodeDocument(name,doc.root,{
            render:{enabled:true,mesh:'box',material:'matte',color:[.85,.85,.85,1],castShadows,receiveShadows:true,lod:false,impostor:false}
        },{position,scale}));
        box('Floor',[0,-.65,6],[16,.2,16],false);
        box('Caster left',[-3,.3,4],[1,1.8,1],true);
        box('Caster center',[-2,.3,11.5],[1,1.8,1],true);
        box('Caster right',[3,.3,9],[1,1.8,1],true);
        const lights=[
            ['Directional',[0,9,0],{type:'directional',direction:[.65,-1,.35],intensity:1.5,shadowCascades:2}],
            ['Point left',[-4,5,4],{type:'point',range:19,intensity:26}],
            ['Point right',[4,5,9],{type:'point',range:19,intensity:26}]
        ];
        const lightIds=lights.map(([name,position,options])=>insertNode(doc,nodeDocument(name,doc.root,{
            light:{enabled:true,mobility:'static',bakeMode:'auto',castShadows:true,color:[1,1,1],...options}
        },{position})));
        Object.assign(doc.settings.shadows,{enabled:true,processPreset:'balanced',cache:true});
        Object.assign(doc.settings.environment.lighting,{mode:'ambient',intensity:.12});
        game=await openProjectGame(canvas,null,{source:{...source,manifest:{...source.manifest,settings:{fps:60,resolution:[320,180],adaptiveQuality:false}},readScene:async()=>structuredClone(doc)},systems:{scripts:false,physics:false,audio:false}});
        const renderer=game.engine.renderer;
        renderer.occlusion.enabled=false;
        const camera=game.engine.world.guids.get('camera');
        if(!camera)throw Error('Physical shadow camera missing');
        const render=async()=>{renderer.render(camera);return renderer.readHDR();};
        // openProjectGame may already have presented a frame. Explicitly force
        // the first measured pass to populate all depth maps, then restore
        // caching and render the identical scene a second time.
        const previousCache=renderer.shadows.cache;
        let combined;
        try {
            renderer.shadows.cache=false;
            renderer.render(camera);
            row.initialShadowViews=renderer.stats.shadowViews;
            row.initialShadowDroppedLights=renderer.stats.shadowDroppedLights;
            row.initialShadowDrawCalls=renderer.stats.shadowDrawCalls;
        } finally {renderer.shadows.cache=previousCache;}
        combined=await render();
        row.cachedShadowViews=renderer.stats.shadowViews;
        row.cachedShadowDrawCalls=renderer.stats.shadowDrawCalls;
        row.cachedShadowCachedViews=renderer.stats.shadowCachedViews;
        row.cachedShadowDroppedLights=renderer.stats.shadowDroppedLights;
        row.quality={maxViews:renderer.shadows.maxViews,processPreset:'balanced'};
        // Project expected shadow locations onto the floor. Each point light
        // primarily shadows the nearby caster; the directional light shadows
        // the center caster. All three light sources remain active in every
        // differential capture except the single light being inspected.
        const targets=[
            {name:'directional',shadow:[-.85,-.54,12.12],control:[-2.65,-.54,12.12]},
            {name:'pointLeft',shadow:[-2.82,-.54,4],control:[-1.25,-.54,4]},
            {name:'pointRight',shadow:[2.82,-.54,9],control:[1.25,-.54,9]}
        ];
        row.regions=[];
        for(let i=0;i<lightIds.length;i++) {
            const id=lightIds[i],target=targets[i];
            const component=game.engine.world.guids.get(id)?.getComponent('light');
            if(!component)throw Error(`Shadow light missing: ${id}`);
            const anchor=projectPoint(renderer.vp,target.shadow,renderer.width,renderer.height);
            const control=projectPoint(renderer.vp,target.control,renderer.width,renderer.height);
            if(!anchor||!control)throw Error(`Shadow region outside camera: ${target.name}`);
            component.castShadows=false;
            let without;
            try {without=await render();}
            finally {component.castShadows=true;}
            row.regions.push({light:target.name,id,worldShadow:target.shadow,...sampleShadowRegion(combined,without,renderer.width,renderer.height,anchor,control)});
        }
        // Check known, projected shadow positions rather than the unrelated
        // brightest pixels of the entire image.
        row.distinct=row.regions.every((a,i)=>row.regions.every((b,j)=>
            i===j||Math.hypot(a.anchor.x-b.anchor.x,a.anchor.y-b.anchor.y)>=20));
        // Separate 13-view regression for authored manual quality and light toggles.
        // Preserve the existing 14-view HDR comparison above.
        const shadowManager=renderer.shadows;
        const previousQuality={...shadowManager.qualitySettings};
        const sun=game.engine.world.guids.get(lightIds[0]).getComponent('light');
        const previousCascades=sun.shadowCascades;
        const toggles=[];
        try {
            sun.shadowCascades=1;
            shadowManager.configureQuality({...previousQuality,enabled:true,processPreset:'manual',maxViews:16,maxCascades:1,resolution:1024,cache:true});
            const capture=async()=>{
                await render();
                return {views:renderer.stats.shadowViews,dropped:renderer.stats.shadowDroppedLights,
                    cached:renderer.stats.shadowCachedViews,drawCalls:renderer.stats.shadowDrawCalls,
                    mapBytes:renderer.stats.shadowMapBytes};
            };
            const initial=await capture();
            const steady=await capture();
            for(const id of lightIds){
                const light=game.engine.world.guids.get(id).getComponent('light');
                light.castShadows=false;
                const off=await capture();
                light.castShadows=true;
                const on=await capture();
                toggles.push({id,off,on});
            }
            const final=await capture();
            row.thirteenViews={initial,steady,toggles,final,
                passed:initial.views===13&&initial.dropped===0&&
                    steady.views===13&&steady.cached===13&&steady.drawCalls===0&&
                    initial.mapBytes===13*1024*1024*2&&
                    toggles.every((t,i)=>t.off.views===(i===0?12:7)&&t.off.dropped===0&&
                        t.on.views===13&&t.on.dropped===0&&t.on.mapBytes===initial.mapBytes)&&
                    final.views===13&&final.cached===13&&final.drawCalls===0&&final.mapBytes===initial.mapBytes};
        } finally {
            sun.shadowCascades=previousCascades;
            shadowManager.configureQuality(previousQuality);
            for(const id of lightIds)game.engine.world.guids.get(id).getComponent('light').castShadows=true;
        }
        row.passed=row.initialShadowViews===14&&row.initialShadowDroppedLights===0&&row.initialShadowDrawCalls>0&&
            row.cachedShadowViews===14&&row.cachedShadowDroppedLights===0&&row.cachedShadowDrawCalls===0&&
            row.cachedShadowCachedViews===14&&row.quality.maxViews===16&&
            row.regions.length===3&&row.regions.every(region=>region.passed)&&row.distinct&&row.thirteenViews.passed;
    } catch(error){row.passed=false;row.error=String(error.stack??error);}
    finally {
        try{await game?.dispose();row.gpuTrackedBytes=game?.engine.renderer.resources.bytes??null;row.released=row.gpuTrackedBytes===0;}
        catch(error){row.released=false;row.cleanupError=String(error.stack??error);}
        canvas.remove();
    }
    row.passed=!!row.passed&&row.released;
    return row;
}
