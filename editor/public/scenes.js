import {engineAPI} from './engine-api.js';
const {isPrefabAsset,prefabDocument,audioDocuments,referencedAssets,renderDocuments,sceneCount,scriptDocuments,runtimeSettingsSchema,runtimeFieldValue,ENVIRONMENT_FACES,isEnvironmentFaceAsset,isEnvironmentVideoAsset,textureMime,sceneSettingsSchema,normalizeSceneComponentDefaults}=engineAPI;
export {isPrefabAsset,prefabDocument,audioDocuments,referencedAssets,renderDocuments,sceneCount,scriptDocuments};
import { SCENE_LIMIT } from './projects.js';
export function snapshotJSON(document){
    const json=JSON.stringify(normalizeSceneComponentDefaults(document));
    // UTF-8 uses at most three bytes per UTF-16 code unit, including surrogates.
    // Only ambiguous sizes require allocating a Blob to measure exact bytes.
    if(json.length>SCENE_LIMIT||(json.length>Math.floor(SCENE_LIMIT/3)&&new Blob([json]).size>SCENE_LIMIT))throw Error('Escena supera 8 MiB');
    return json;
}

import {t} from './i18n.js';
import {componentSection,labelControl,selectControl,colorControl,axisControl} from './fields.js';
import {properties,formatBytes} from './panel-tools.js';
const sectionIcons=Object.freeze({environment:'sphere',background:'image',lighting:'sun',atmosphere:'weather',fog:'fog',weather:'weather',wind:'wind',physics:'box',rendering:'camera',lightmapping:'light',globalIllumination:'sun',shadows:'sun',volumetricLighting:'light',ao:'sphere',bloom:'light',streak:'light',flare:'sun',vignette:'frame',autoExposure:'eye',grading:'settings',lut:'image',aa:'grid',sharpen:'frame'});
// The catalogue owns image dimensions. The public engine predicates own the
// supported file types, including video formats and individual cube faces.
function environmentType(path) {
    if (!path) return null;
    if (isEnvironmentVideoAsset(path)) return 'video';
    if (isEnvironmentFaceAsset(path) || path.toLowerCase().endsWith('.env.json')) return 'hdr';
    return null;
}

export function environmentAssetEligible(item, {lighting = false, video = false, cubeFace = false} = {}) {
    const type = environmentType(item?.path);
    if (type === 'video') return video && !lighting && !cubeFace;
    if (type !== 'hdr' || video) return false;
    if (!isEnvironmentFaceAsset(item.path)) return !cubeFace;
    if (!textureMime(item.path)) return true; // Radiance HDR
    return cubeFace ? item.cubeFace === true : item.panorama === true;
}

export function backgroundAssetSelection(background, asset, assetPath) {
    if (!asset) return {...background, type: 'procedural', asset: ''};
    const type = environmentType(assetPath);
    if (!type) throw Error(t('Recurso de fondo incompatible.'));
    return {...background, type, asset};
}

// A missing asset is a pending choice in this form, never an invalid scene.
export function backgroundModeChange(background, type, assetPath) {
    if (type === 'procedural' || type === 'solid') return {...background, type, asset: ''};
    const current = assetPath ? environmentType(assetPath) : background.type;
    if (!background.asset || current !== type) return null;
    return {...background, type};
}

export function backgroundFieldVisible(type, key) {
    if (key === 'color') return type === 'solid';
    if (key === 'asset') return type === 'hdr' || type === 'video';
    if (key === 'intensity') return type !== 'solid';
    if (key === 'videoLoop' || key === 'videoFrameRate') return type === 'video';
    return key === 'type';
}

const backgroundLabels = {solid: 'Sólido', procedural: 'Procedural', hdr: 'Imagen / Panorama', video: 'Video'};
const lightingLabels = {background: 'Compartir fondo', asset: 'Imagen IBL independiente', procedural: 'Cielo procedural'};

function environmentPicker(parent, catalogue, selected, {lighting, video, pending}, select) {
    const doc = parent.ownerDocument;
    const empty = pending ? 'Elegí un recurso' : 'Volver a cielo procedural';
    const input = selectControl(doc, [[ '', t(empty) ]], '');
    if (selected) {
        const option = doc.createElement('option');
        option.value = selected;
        option.textContent = selected;
        input.append(option);
        input.value = selected;
    }
    input.disabled = true;
    const caption = lighting ? 'Imagen IBL independiente' : video ? 'Video panorámico' : 'Imagen panorámica';
    labelControl(parent, caption, input);
    const note = doc.createElement('p');
    note.className = 'readonly';
    note.setAttribute('role', 'status');
    note.textContent = t('Cargando') + '…';
    parent.append(note);

    const report = message => {
        note.hidden = false;
        note.textContent = message;
    };
    void catalogue().then(items => {
        if (!input.isConnected) return;
        const choices = new Map();
        const options = [['', t(empty)]];
        let unavailable = selected;
        for (const item of items) {
            if (item.id === selected) unavailable = item.path;
            if (!environmentAssetEligible(item, {lighting, video})) continue;
            choices.set(item.id, item);
            options.push([item.id, item.path]);
        }
        const missing = selected && !choices.has(selected);
        if (missing) options.push([selected, unavailable]);
        input.replaceChildren(...selectControl(doc, options).children);
        // Moving options between native selects can reset the selected index.
        input.value = selected;
        input.disabled = pending && !choices.size;
        note.hidden = true;
        if (missing) report(t('El recurso guardado ya no está disponible o es incompatible.'));
        else if (!choices.size) report(t(video ? 'Importá un video MP4 o WebM.' : 'Importá una imagen opaca 2:1, un HDR o un cubemap compatible.'));
        else if (pending) report(t('Elegí un recurso para aplicar el cambio.'));
        input.onchange = () => {
            if (!input.isConnected) return;
            if (!input.value && !pending && input.selectedIndex !== -1) return select(null);
            const item = choices.get(input.value);
            if (!item) {
                input.value = selected;
                report(t('Recurso de fondo incompatible.'));
                return;
            }
            return select(item);
        };
    }).catch(error => {
        if (input.isConnected) report(String(error.message ?? error));
    });
}

function backgroundStatus(parent, info) {
    const label = parent.ownerDocument.createElement('p');
    label.className = 'readonly';
    const kind = info.projection === 'cube' ? 'Cubemap ×6' : info.range ?? 'HDR';
    let status = t('Cargando') + '…';
    if (info.status === 'native') {
        status = t('Resolución original');
        if (info.format === 'bc6h-rgb-ufloat') status += ' · BC6H';
    } else if (info.status === 'independent-sky-unavailable' || info.status === 'reload-failed') {
        status = t('Fondo no disponible') + ' · ' + (info.error ?? info.reason ?? info.status);
    } else if (info.status !== 'loading' && info.status !== 'not-required') {
        status = t('Fondo reducido') + ' · ' + info.status;
    }
    label.textContent = `${kind} ${info.width} × ${info.height} · ${status}`;
    parent.append(label);
}

export function renderSceneSettings(form,info,settings,change,listHDR,backgroundInfo,cubeAuthoring,visibility,lodDebug){
    const doc=form.ownerDocument;form.replaceChildren();
    if(info)properties(form,'Archivo de escena',{Nombre:info.name,Tamaño:formatBytes(info.bytes),Modificado:info.modified,Actantes:info.count});
    // Share the catalogue only for the lifetime of this Inspector.
    let catalogueRequest;
    const catalogue = () => catalogueRequest ??= Promise.resolve().then(listHDR);
    function section(parent, schema, data, path, pendingMode = null) {
        const sectionPath = path.join('.');
        const isLighting = sectionPath === 'environment.lighting';
        const isBackground = sectionPath === 'environment.background';
        const isAtmosphere = sectionPath === 'environment.atmosphere';
        const mode = pendingMode ?? (isLighting ? data.source : data.type);

        function selectMode(requested) {
            if (!parent.isConnected) return;
            const current = isLighting ? data.source : data.type;
            if (requested === current) {
                parent.replaceChildren();
                section(parent, schema, data, path);
                return;
            }
            const patch = isBackground ? backgroundModeChange(data, requested)
                : requested === 'asset' ? null : {...data, source: requested, asset: ''};
            parent.replaceChildren();
            if (!patch) {
                section(parent, schema, data, path, requested);
                return;
            }
            section(parent, schema, patch, path);
            return change(path, patch);
        }

        for(const [key,d] of Object.entries(schema)){
            if (d.hidden) continue;
            const next=[...path,key],value=data[key];
            if(!Object.hasOwn(d,'value')){
                const body=componentSection(parent,key,true),heading=body.previousElementSibling,icon=doc.createElement('span');
                icon.dataset.icon=sectionIcons[key]??'settings';
                icon.setAttribute('aria-hidden','true');
                heading.prepend(icon);
                section(body,d,value,next);
                if(next.join('.')==='rendering.geometryLOD'&&lodDebug){
                    const toggle=doc.createElement('input');
                    toggle.type='checkbox';
                    toggle.checked=lodDebug.enabled;
                    toggle.onchange=()=>lodDebug.set(toggle.checked);
                    labelControl(body,'Debug LOD (solo editor)',toggle);
                    const legend=doc.createElement('p');
                    legend.className='readonly';
                    legend.textContent='LOD0 verde · LOD1 azul · LOD2 naranja · LOD3 violeta · Impostor rojo. Vista de diagnóstico: desactiva temporalmente el posprocesado del viewport. No se guarda en la escena ni se exporta.';
                    body.append(legend);
                }
                continue;
            }
            if(sectionPath==='occlusion'&&key==='bake')continue;
            if (isBackground && !backgroundFieldVisible(mode, key)) continue;
            if (isLighting) {
                if (data.mode !== 'ibl' && !['mode', 'color', 'intensity'].includes(key)) continue;
                if (key === 'asset' && mode !== 'asset') continue;
                if (key === 'videoUpdateHz' && (mode !== 'background' || settings.environment.background.type !== 'video')) continue;
            }
            if(d.manualPreset&&data[d.manualPreset]!=='manual')continue;
            if(isAtmosphere&&key!=='enabled'&&(!data.enabled||(['sunElevation','sunAzimuth'].includes(key)&&data.sunSource!=='manual')||(key==='hazeDensity'&&!data.hazeEnabled)))continue;
            let input;
            const commit = v => change(next, v);
            if (d.assetKind === 'environmentHDR') {
                const pending = pendingMode !== null;
                const options = {lighting: isLighting, video: mode === 'video', pending};
                environmentPicker(parent, catalogue, pending ? '' : value, options, item => {
                    const asset = item?.id ?? '';
                    const patch = isLighting
                        ? {...data, source: asset ? 'asset' : 'procedural', asset}
                        : backgroundAssetSelection(data, asset, item?.path);
                    return change(path, patch);
                });
                if (isBackground && !pending && backgroundInfo) backgroundStatus(parent, backgroundInfo);
                continue;
            } else if (d.options) {
                const labels = isBackground && key === 'type' ? backgroundLabels
                    : isLighting && key === 'source' ? lightingLabels : null;
                const options = d.options.map(v => [v, labels ? t(labels[v]) : v]);
                input = selectControl(doc, options, labels ? mode : value);
                input.onchange = labels ? () => selectMode(input.value)
                    : () => commit(typeof value === 'number' ? Number(input.value) : input.value);
            }else if(Array.isArray(value)){
                input=doc.createElement('div');input.className='vector';input.style.gridTemplateColumns=`repeat(${value.length},minmax(0,1fr))`;
                const fields=value.map((v,i)=>{
                    const f=doc.createElement('input');
                    f.type='number';
                    f.step='any';
                    f.min=d.min;
                    f.max=d.max;
                    f.value=v;
                    axisControl(input,f,key,(d.valueType==='linearColor'?'RGBA':'XYZW')[i]??String(i+1));
                    return f;
                });
                for(const f of fields)f.onchange=()=>{if(fields.every(e=>e.value!==''&&e.validity.valid))commit(fields.map(e=>e.valueAsNumber));};
                if(d.valueType==='linearColor'){const combined=doc.createElement('div');combined.className='color-vector';combined.append(colorControl(doc,key,value,commit),input);input=combined;}
            }else{
                input=doc.createElement('input');
                if(typeof value==='boolean'){
                    input.type='checkbox';
                    input.checked=value;
                    input.onchange=()=>commit(input.checked);
                }else{
                    input.type='number';
                    input.step=d.integer?'1':'any';
                    input.min=d.min;
                    input.max=d.max;
                    input.value=value;
                    input.onchange = () => {
                        if (input.value !== '' && input.validity.valid) return commit(input.valueAsNumber);
                        if (isBackground) input.value = value;
                    };
                }
            }
            if (isBackground && pendingMode !== null && key !== 'type') {
                input.disabled = true;
            }
            if (Array.isArray(value)) {
                const row = doc.createElement('div');
                const name = doc.createElement('span');
                row.className = 'property-row vector-property';
                name.className = 'property-label';
                name.textContent = isBackground ? t('Color') : key;
                row.append(name, input);
                parent.append(row);
            } else {
                let caption = key;
                if (isBackground && key === 'type') caption = 'Tipo';
                if (isBackground && key === 'intensity') caption = 'Intensidad';
                if (isAtmosphere && key === 'hazeEnabled') caption = 'Bruma';
                if (key === 'videoLoop') caption = 'Repetir';
                if (key === 'videoFrameRate') caption = 'FPS del fondo (0 = original)';
                if (key === 'videoUpdateHz') caption = 'Frecuencia IBL (Hz, 0 = auto)';
                labelControl(parent, caption, input);
            }
            if(sectionPath==='rendering.geometryLOD'&&key==='processPreset'){
                const explanation=doc.createElement('p');
                explanation.className='readonly';
                explanation.textContent=t('processPreset en global hereda la calidad del proyecto. Auto se adapta al hardware. Realistic usa el perfil Quality. Manual habilita los umbrales en píxeles.');
                parent.append(explanation);
            }
            if(sectionPath==='rendering.geometryLOD'&&key==='mode'){
                const explanation=doc.createElement('p');
                explanation.className='readonly';
                explanation.textContent=t('Auto genera LOD cuando se necesitan; baked-only utiliza solo niveles precalculados; off desactiva LOD e impostores en esta escena.');
                parent.append(explanation);
            }
            if (sectionPath === 'environment.weather' && key === 'weatherPreset') {
                const info = doc.createElement('p');
                info.className = 'readonly';
                info.textContent = t('weatherPreset elige el clima. processPreset ajusta la cantidad de partículas y el detalle de las nubes.');
                parent.append(info);
            }
            if(isAtmosphere&&key==='enabled'){
                const info=doc.createElement('p');
                info.className='readonly';
                info.textContent=t('Atmósfera: cielo, IBL procedural y haze. directional sigue la primera luz direccional activa; manual conserva un sol independiente. Sin luz activa se usa el sol manual guardado. Los presets visuales no cambian el presupuesto de procesamiento.');
                parent.append(info);
                const {background,lighting}=settings.environment;
                const proceduralIBL=lighting.mode==='ibl'&&(lighting.source==='procedural'||(lighting.source==='background'&&!background.asset));
                const status=doc.createElement('p');
                status.className='readonly';
                status.textContent=t(background.type==='procedural'||proceduralIBL?'La atmósfera puede afectar al cielo procedural o al IBL seleccionados en background y lighting.':'La bruma afecta la geometría y el fondo visible. La imagen IBL independiente se conserva.');
                parent.append(status);
            }
            if(isAtmosphere&&key==='hazeEnabled'){
                const info=doc.createElement('p');
                info.className='readonly';
                info.textContent=t('Haze y weather comparten la capa atmosférica cercana. La niebla de distancia se configura por separado en fog.');
                parent.append(info);
            }
            if(path.join('.')==='rendering.aa'&&key==='mode'){
                const info=doc.createElement('p');
                info.className='readonly';
                info.textContent=t('Temporal (TAA): activá enabled y usá la vista de cámara sin gizmos. Si hay contenido dinámico incompatible, el motor usa AA espacial. Con resolución interna reducida, reconstruye a la resolución de salida si hay presupuesto; si no, utiliza historial interno y escalado espacial.');
                parent.append(info);
            }
        }
        if (isLighting && data.mode === 'ibl' && cubeAuthoring) {
            const toggle=doc.createElement('button');toggle.type='button';toggle.dataset.icon='image';toggle.textContent=t('Crear cubemap…');parent.append(toggle);
            const panel=doc.createElement('div');panel.hidden=true;parent.append(panel);
            const name=doc.createElement('input');name.type='text';name.value='Cubemap';labelControl(panel,t('Nombre'),name);
            const faces={},save=doc.createElement('button');save.type='button';save.textContent=t('Crear y aplicar cubemap');save.disabled=true;
            for(const face of ENVIRONMENT_FACES){const pick=doc.createElement('button');pick.type='button';pick.textContent=t('Elegir imagen…');labelControl(panel,face,pick);
                pick.onclick=()=>cubeAuthoring.choose((id,path)=>{
                    if(!pick.isConnected)return;
                    faces[face]=id;
                    pick.textContent=path;
                    pick.title=path;
                    save.disabled=ENVIRONMENT_FACES.some(key=>!faces[key]);
                },faces[face]);}
            panel.append(save);toggle.onclick=()=>{panel.hidden=!panel.hidden;};
            save.onclick=async()=>{
                if(save.disabled)return;
                save.disabled=true;
                try{
                    const item=await cubeAuthoring.create(name.value,faces);
                    if (item && panel.isConnected) await change(path, {...data, source: 'asset', asset: item.id});
                }finally{if(panel.isConnected)save.disabled=false;}
            };
        }
    }
    const {environment,rendering,physics,lightmapping,globalIllumination,shadows,volumetricLighting}=sceneSettingsSchema;
    const group=(title,parent=form)=>{
        const body=componentSection(parent,title,true),icon=doc.createElement('span');
        icon.dataset.icon=sectionIcons[title]??'settings';
        icon.setAttribute('aria-hidden','true');
        body.previousElementSibling.prepend(icon);
        return body;
    };
    const {background,lighting,atmosphere,...environmentFields}=environment;
    // Background is a standalone visual layer, not a rendering or IBL control.
    section(group('background'), background, settings.environment.background, ['environment', 'background']);
    const render = group('rendering');
    section(render,rendering,settings.rendering,['rendering']);
    const occlusion=group('Occlusion Culling',render);
    section(occlusion,sceneSettingsSchema.occlusion,settings.occlusion,['occlusion']);
    if(visibility)visibilityTools(occlusion,visibility,settings.occlusion);
    const world=group('World');
    section(world,sceneSettingsSchema.world,settings.world,['world']);
    const hint=doc.createElement('p');hint.className='readonly';
    hint.textContent=t('worldChunkSize en 0 hereda el proyecto. Streaming necesita una fuente de contenido. El origen flotante se aplica al jugar. originThreshold se mide en unidades de escena. El editor conserva las coordenadas originales.');
    world.append(hint);
    const env=group('environment');
    section(env, {lighting, atmosphere}, settings.environment, ['environment']);
    for(const [key,schema] of Object.entries({shadows,globalIllumination,volumetricLighting,lightmapping}))if(schema)section(group(key,env),schema,settings[key],[key]);
    section(env,environmentFields,settings.environment,['environment']);
    section(group('physics'),physics,settings.physics,['physics']);
}

const resolutionChoices=['auto','360x640','640x360','720x1280','1280x720'];
// Shared runtime schema, same native controls as scene settings.
export function renderProjectRuntimeSettings(form,settings,change){
    const doc=form.ownerDocument;
    for(const [name,fields] of Object.entries(runtimeSettingsSchema)){
        const body=componentSection(form,name,true),icon=doc.createElement('span');
        icon.dataset.icon=name==='runtime'?'play':'settings';
        icon.setAttribute('aria-hidden','true');
        body.previousElementSibling.prepend(icon);
        for(const [key,d] of Object.entries(fields)){
            const nativeValue=runtimeFieldValue(settings,key),value=key==='resolution'?nativeValue?.join('x')??'auto':nativeValue;
            const choices=key==='resolution'?(resolutionChoices.includes(value)?resolutionChoices:[...resolutionChoices,value]):d.options;
            const input=choices?selectControl(doc,choices.map(v=>[String(v),String(v)]),String(value)):doc.createElement('input');
            if(!choices){
       input.type=typeof value==='boolean'?'checkbox':'number';
       if(input.type==='checkbox')input.checked=value;else{
           input.min=d.min;
           if(Number.isFinite(d.max))input.max=d.max;
           input.step=d.integer?'1':'any';
           input.value=value;
           input.required=true;
       }
            }
            input.dataset.projectSetting=key;labelControl(body,key,input);
            if(key==='runtimePolicy'){
                const info=doc.createElement('p');info.className='readonly';
                info.textContent=t('continuity conserva el tiempo ante retrasos breves. best-effort limita el trabajo y puede descartar tiempo. Se aplica al abrir el juego.');
                body.append(info);
            }
            if(key==='resolutionScale'){
                const presets=doc.createElement('datalist');presets.id='projectResolutionScalePresets';
                for(const [scale,label] of [[1,t('100% · nativa')],[.85,'85%'],[.75,'75%'],[Math.SQRT1_2,t('70,71% · mitad de píxeles')],[2/3,'66,67%'],[.5,t('50% · cuarto de píxeles')],[.25,'25%']]){
        const option=doc.createElement('option');
        option.value=scale;
        option.label=label;
        presets.append(option);
                }
                input.setAttribute('list',presets.id);body.append(presets);
                const info=doc.createElement('p');
                info.className='readonly';
                info.textContent=t('Escala interna del proyecto (0.25–1). 0.70710678 = mitad de píxeles; 0.5 = cuarto de píxeles. La salida no cambia. La calidad adaptativa puede reducirla más. El editor y el juego comparten esta configuración. El método depende del AA de escena y del presupuesto.');
                body.append(info);
            }
            input.onchange=()=>{
       if(!input.checkValidity())return;
       const v=key==='resolution'?(input.value==='auto'?null:input.value.split('x').map(Number)):typeof value==='boolean'?input.checked:typeof value==='number'?Number(input.value):input.value;
       change(key,v);
            };
        }
    }
}

// On-demand XZ inspection. The scene remains untouched and the diagram
// uses the same visibility snapshot that the runtime submits.
function visibilityTools(parent,actions,settings){
    const doc=parent.ownerDocument,info=doc.createElement('p'),chart=doc.createElement('canvas');
    info.className='readonly';chart.hidden=true;chart.width=chart.height=320;chart.style.width='100%';
    const button=(name,fn,disabled=false)=>{
        const el=doc.createElement('button');el.type='button';el.textContent=t(name);
        el.onclick=fn;el.disabled=disabled;parent.append(el);
    };
    const view=actions.snapshot();
    info.textContent=view?view.chunkSize+' m · '+t('Celda')+' '+view.size+' m · '+t('Precálculo')+' '+view.baked+' · '+t('Caché')+' '+view.cached:t('Sin celdas activas');
    button('Precalcular oclusión',()=>actions.bake((i,total)=>{info.textContent=t('Celdas recorridas')+' '+i+' / '+total;}),!settings.enabled||!view);
    button('Borrar precálculo',actions.clearBake,!settings.bake);
    button('Vaciar caché',actions.clearRuntime);
    function draw(showObjects){
        const v=actions.snapshot();if(!v)return;
        const [x,y,z]=v.cell,size=v.size,scale=320/Math.max(size*5,v.chunkSize*1.5);
        const px=n=>160+(n-x-size/2)*scale,pz=n=>160-(n-z-size/2)*scale;
        chart.hidden=false;
        const ctx=chart.getContext('2d');ctx.fillStyle='#101924';ctx.fillRect(0,0,320,320);
        for(const step of [size,v.chunkSize]){
            if(step*scale<3)continue;
            ctx.strokeStyle=step===size?'#314458':'#6484a6';
            const count=Math.ceil(160/(step*scale))+1;
            for(let i=-count;i<=count;i++){
                const u=px((Math.floor(x/step)+i)*step),w=pz((Math.floor(z/step)+i)*step);
                ctx.beginPath();ctx.moveTo(u,0);ctx.lineTo(u,320);ctx.moveTo(0,w);ctx.lineTo(320,w);ctx.stroke();
            }
        }
        ctx.fillStyle='#428bc9';ctx.fillRect(px(x),pz(z+size),size*scale,size*scale);
        if(showObjects)for(const item of v.objects){
            ctx.fillStyle=item.hidden?'#ff806c':item.source?'#ffcf65':'#8adfc4';
            ctx.fillRect(px(item.x)-2,pz(item.z)-2,4,4);
        }
        info.textContent='XZ · Y '+y+'…'+(y+size)+' m · '+(showObjects?t('Rojo oculto · Amarillo oclusor · Verde candidato'):t('Azul celda actual'));
    }
    button('Ver celdas',()=>draw(false),!view);
    button('Ver visibilidad',()=>draw(true),!view);
    parent.append(info,chart);
}
