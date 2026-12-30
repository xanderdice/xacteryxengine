import {__xacteryxModule} from '../build/xacteryx-engine.min.js';
import {openProjectGame} from '../build/xacteryx-engine.min.js';
const {prepareEnvironmentImages,releaseEnvironmentSky}=__xacteryxModule('src/renderer/environment.js');

// The browser creates the fixture in memory. No project assets or GLB files are required.
export async function auditBackgroundPanorama(){
    const canvas=document.createElement('canvas');
    canvas.width=320;canvas.height=180;document.body.append(canvas);
    let game,prepared;
    const result={scope:'Physical WebGPU: 2:1 raster panorama, independent background without IBL, HDR pixel readback'};
    try{
        const manifest=await (await fetch(new URL('./runtime-package/game.json',import.meta.url))).json();
        const publication={manifest,baseURL:new URL('./runtime-package/assets/',import.meta.url)};
        game=await openProjectGame(canvas,null,{publication,systems:{scripts:false,physics:false,audio:false}});
        const renderer=game.engine.renderer,env=renderer.environment;
        const image=document.createElement('canvas');image.width=64;image.height=32;
        const ctx=image.getContext('2d');ctx.fillStyle='#00ff00';ctx.fillRect(0,0,64,32);
        const blob=await new Promise(resolve=>image.toBlob(resolve,'image/png'));
        if(!blob)throw Error('Could not encode panorama fixture');
        const bytes=new Uint8Array(await blob.arrayBuffer());
        prepared=await prepareEnvironmentImages(()=>bytes,32,{renderer,includeSky:true,includeIBL:false});
        env.setSources(prepared,null);env.background=true;env.backgroundOnly=true;env.enabled=false;env.backgroundIntensity=1;
        const before=game.presentation().submitted;
        await game.step();await game.waitForPresentation({after:before});
        const hdr=await renderer.readHDR({x:12,y:12,width:1,height:1});
        result.background=prepared.background;
        result.skyVisible=env.skyVisible;result.skyDrawable=env.skyDrawable;
        result.pixel=Array.from(hdr.subarray(0,4));
        result.passed=prepared.background.status==='native'&&result.skyVisible&&result.skyDrawable&&hdr[1]>12000&&hdr[0]<8000&&hdr[2]<8000;
    }catch(error){result.passed=false;result.error=String(error.message??error);result.stack=error.stack??null;}
    finally{
        try{if(game){game.engine.renderer.environment.setSources(null,null);await game.dispose();result.released=game.engine.renderer.resources.bytes===0;}}
        catch(error){result.cleanup=String(error.message??error);result.released=false;}
        canvas.remove();
    }
    result.passed=!!result.passed&&result.released===true;
    return result;
}
