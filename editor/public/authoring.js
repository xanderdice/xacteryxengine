import {validateEditorViewport} from './scene-metadata.js';
import {engineAPI} from './engine-api.js';
const {sceneSettings,sceneLimits,createSceneComponent,normalizeSceneComponentDefaults,prefabDocument,migrateEffectComponents,sceneComponentSchemas,compose,multiply,parentLocalDelta}=engineAPI;

export const transformKeys=Object.freeze(['position','rotation','scale']);
export const cursorPosition=document=>document.metadata?.editorCursor??[0,0,0];
export const viewportCursorId=id=>id+'-cursor';
// Cursor coordinates are authored relative to the scene root. Nonvisual
// parents and the cursor need not have a Main-thread graphical projection.
export function cursorSpawnPosition(document,parent){
    const {entities,root}=document,cursor=cursorPosition(document),chain=[];
    for(let id=parent;id!==root;){
        const node=entities[id];if(!node||chain.length>=sceneLimits.maxDepth)throw Error('Padre no disponible');
        chain.push(node);id=node.parent;
    }
    if(!entities[root])throw Error('Raíz no disponible');
    if(!chain.length)return [...cursor];
    let matrix=null;
    for(let i=chain.length-1;i>=0;i--){
        const node=chain[i],local=node.matrix??compose(node.position,node.rotation,node.scale);
        matrix=matrix?multiply(matrix,local):local;
    }
    const local=parentLocalDelta(matrix,cursor.map((v,i)=>v-matrix[12+i]));
    if(!local||!local.every(Number.isFinite))throw Error('No se puede colocar en un padre con transformación singular');return local;
}
// Read the private camera through the same Worker inspection API as other Actants.
export async function readViewportPose(game,id){
    const {actant}=await game.inspectActant(id);
    return validateEditorViewport({position:actant.transform.position,rotation:actant.transform.rotation});
}
export const viewportDefaults=Object.freeze({position:Object.freeze([4,3,-6]),rotation:Object.freeze([.25,-.45,0])});
export function nodeDocument(name,parent,components={},transform={},id=crypto.randomUUID()){
    if(transform.matrix)return {resource_id:id,name,enabled:true,parent,children:[],matrix:transform.matrix,components};
    return {resource_id:id,name,enabled:true,parent,children:[],position:[0,0,0],rotation:[0,0,0],scale:[1,1,1],...transform,components};
}
export function insertNode(document,node){
    if(Object.keys(document.entities).length>=sceneLimits.maxActants)throw Error('Límite de Actantes');
    return appendNode(document,node);
}
function appendNode(document,node){
    if(Object.hasOwn(document.entities,node.resource_id)||!document.entities[node.parent])throw Error('Identidad o padre inválido');
    document.entities[node.resource_id]=node;document.entities[node.parent].children.push(node.resource_id);return node.resource_id;
}
export function newDocument(name='Main'){
    const root=nodeDocument(name,null),document={version:2,coordinates:'LH-Y-up-Z-forward',origin:[0,0,0],root:root.resource_id,entities:{[root.resource_id]:root},metadata:{},settings:sceneSettings()};
    insertNode(document, nodeDocument('Floor', document.root, {
        render: {...createSceneComponent('render'), color:[.35,.42,.5,1]},
        collider: createSceneComponent('collider')
    }, {position:[0,-.5,3], scale:[8,1,8]}));
    insertNode(document, nodeDocument('Camera', document.root, {
        camera: createSceneComponent('camera'),
        cameraController: {...createSceneComponent('cameraController'), mode:'wasdFly'}
    }, {position:[0,1.7,-2]}));
    insertNode(document, nodeDocument('Sun', document.root, {
        light: {...createSceneComponent('light'), type:'directional', intensity:3, color:[1,.95,.85], castShadows:true}
    }, {rotation:[1.1,-.75,0]}));
    return document;
}
export function firstSceneCamera(document) {
    // Match the scene loader's breadth-first order, skipping disabled branches.
    const pending = [document.root];
    for (let index = 0; index < pending.length; index++) {
        const node = document.entities[pending[index]];
        if (!node || node.enabled === false) continue;
        const camera = node.components.camera;
        if (camera && camera.enabled !== false) return camera;
        if (pending.length + node.children.length > sceneLimits.maxActants) throw Error('Jerarquía inválida');
        for (const child of node.children) pending.push(child);
    }
    return null;
}

// Authoring uses a detached scene recipe, never a second simulated World.
// The private viewport camera is an ordinary camera configured through the same API.
export function viewportDocument(document,view,id,preferences={},previewCamera=false){
    const copy=structuredClone(document),root=copy.entities[copy.root];
    if(previewCamera){for(const node of Object.values(copy.entities))if(node.components.cameraController)node.components.cameraController.enabled=false;}
    if(!root||Object.hasOwn(copy.entities,id))throw Error('Identidad de cámara de edición inválida');
    // The first enabled camera is selected by the shared scene loader. The
    // editor's camera has precedence, without modifying authored camera fields.
    const helper=nodeDocument('Viewport',copy.root,{camera:{enabled:!previewCamera,near:.1,far:10000,fov:60},cameraController:{enabled:!previewCamera,mode:'wasdFly',speed:preferences.speed??6,sensitivity:.003*(preferences.sensitivity??1),collision:false}}, {position:[...view.position],rotation:[...view.rotation]},id);
    const wrapper=nodeDocument('Viewport scene',null,{}, {},id+'-root');
    if(Object.hasOwn(copy.entities,wrapper.resource_id))throw Error('Identidad de escena de edición inválida');
    helper.parent=wrapper.resource_id;root.parent=wrapper.resource_id;
    wrapper.children=[id,copy.root];copy.root=wrapper.resource_id;
    const cursorId=viewportCursorId(id);if(Object.hasOwn(copy.entities,cursorId))throw Error('Identidad de cursor de edición inválida');
    const cursor=nodeDocument('Cursor',root.resource_id,{}, {position:[...cursorPosition(document)]},cursorId);root.children.unshift(cursorId);
    copy.entities[cursorId]=cursor;copy.entities[id]=helper;copy.entities[wrapper.resource_id]=wrapper;return copy;
}
export function removeBranch(document,id){
    if(id===document.root||!document.entities[id])throw Error('No se puede eliminar la raíz');
    const node=document.entities[id];document.entities[node.parent].children=document.entities[node.parent].children.filter(key=>key!==id);
    const stack=[id];while(stack.length){const next=stack.pop();stack.push(...document.entities[next].children);delete document.entities[next];}
}
export function reparent(document,id,parent){
    if(id===document.root||!document.entities[id]||!document.entities[parent])throw Error('Jerarquía inválida');
    for(let p=parent;p!==null;p=document.entities[p].parent)if(p===id)throw Error('No se puede crear una jerarquía circular');
    const node=document.entities[id];if(node.parent===parent)return;
    document.entities[node.parent].children=document.entities[node.parent].children.filter(key=>key!==id);node.parent=parent;document.entities[parent].children.push(id);
}
// Insert an identity group before the first selected sibling, keeping local
// transforms (and therefore world transforms) and sibling order unchanged.
export function groupSiblings(document,ids){
    const unique=new Set(ids),parent=document.entities[ids[0]]?.parent;
    if(unique.size<2||!parent||!document.entities[parent]||[...unique].some(id=>document.entities[id]?.parent!==parent))throw Error('Seleccioná Actantes hermanos');
    const children=document.entities[parent].children,ordered=children.filter(id=>unique.has(id)),index=children.indexOf(ordered[0]);
    if(ordered.length!==unique.size)throw Error('Jerarquía inválida');
    const group=insertNode(document,nodeDocument('Group',parent));
    document.entities[parent].children=children.filter(id=>!unique.has(id)&&id!==group);document.entities[parent].children.splice(index,0,group);
    document.entities[group].children=ordered;for(const id of ordered)document.entities[id].parent=group;return group;
}
export function duplicateBranch(document,id){
    if(id===document.root||!document.entities[id])throw Error('No se puede duplicar la raíz');
    const original=document.entities[id],ids=new Map(),queue=[id];for(const key of queue){ids.set(key,crypto.randomUUID());queue.push(...document.entities[key].children);}
    if(Object.keys(document.entities).length+queue.length>sceneLimits.maxActants)throw Error('Límite de Actantes');
    for(const key of queue){const next=structuredClone(document.entities[key]);next.resource_id=ids.get(key);next.parent=ids.get(next.parent)??next.parent;next.children=next.children.map(c=>ids.get(c));if(key===id)next.name+=' copy';const controller=next.components.cameraController;if(ids.has(controller?.target))controller.target=ids.get(controller.target);document.entities[next.resource_id]=next;}
    document.entities[original.parent].children.push(ids.get(id));return ids.get(id);
}

// A single detached TRS gesture, not a second World or a renderable Actant.
// The mirror supplies the parent matrix; the Worker owns committed values.
export function gestureTarget(node,mirror){
    if(!node||!mirror||node.matrix||!node.position||!node.rotation||!node.scale)return null;
    const local=new Float32Array(16),matrix=new Float32Array(16),t={};
    for(const key of transformKeys)t[key]=[...node[key]];
    t.update=()=>{compose(t.position,t.rotation,t.scale,local);return mirror.parent?multiply(mirror.parent.transform.update(),local,matrix):local;};
    for(const key of transformKeys)t['set'+key[0].toUpperCase()+key.slice(1)]=(...v)=>{t[key]=v;return t;};
    return {transform:t,get parent(){return mirror.parent;},get active(){return mirror.active;},get destroyed(){return mirror.destroyed;}};
}

// Portable subtree: reuse the v1 prefab format. Local camera targets become
// indexes; external references retain their persistent GUIDs.
export function branchPrefab(document,id){
    if(id===document.root||!document.entities[id])throw Error('Prefab requiere un Actante no raíz');
    const queue=[[id,-1]],indices=new Map(),nodes=[];
    for(let i=0;i<queue.length;i++){
        const [key,parent]=queue[i],node=document.entities[key];indices.set(key,i);
        const transform=node.matrix?{matrix:node.matrix}:Object.fromEntries(transformKeys.map(k=>[k,node[k]]));
        nodes.push(structuredClone({parent,name:node.name,enabled:node.enabled,transform,components:Object.entries(node.components).map(([type,data])=>({type,data})),...(node.glbNode!==undefined?{glbNode:node.glbNode}:{}),...(node.tags?{tags:node.tags}:{})}));
        for(const child of node.children)queue.push([child,i]);
    }
    for(const node of nodes)for(const {type,data} of node.components)if(type==='cameraController'&&indices.has(data.target))data.target=indices.get(data.target);
    return prefabDocument({version:1,coordinates:document.coordinates,origin:[...document.origin],nodes});
}
export function insertPrefab(document,recipe,parent){
    const {nodes}=prefabDocument(recipe);
    if(!document.entities[parent])throw Error('Padre de prefab inválido');
    if(Object.keys(document.entities).length+nodes.length>sceneLimits.maxActants)throw Error('Límite de Actantes');
    const ids=nodes.map(()=>crypto.randomUUID()),staged=[];
    for(const [i,node] of nodes.entries()){
        if(!node||!Number.isInteger(node.parent)||(i===0?node.parent!==-1:node.parent<0||node.parent>=i)||typeof node.name!=='string'||typeof node.enabled!=='boolean'||!Array.isArray(node.components)||!node.transform)throw Error('Nodo de prefab inválido');
        const components={};for(const {type,data} of node.components){if(!Object.hasOwn(sceneComponentSchemas,type)||Object.hasOwn(components,type)||!data||typeof data!=='object')throw Error('Componente de prefab inválido');components[type]=structuredClone(data);}
        const controller=components.cameraController;if(typeof controller?.target==='number'){if(!Number.isInteger(controller.target)||!ids[controller.target])throw Error('Referencia de prefab inválida');controller.target=ids[controller.target];}
        const transform=structuredClone(node.transform);
        if(Object.keys(transform).some(k=>!['matrix',...transformKeys].includes(k)))throw Error('Transform de prefab inválido');
        const entry={resource_id:ids[i],name:node.name,enabled:node.enabled,parent:i===0?parent:ids[node.parent],children:[],...transform,components,...(node.glbNode!==undefined?{glbNode:node.glbNode}:{}),...(node.tags?{tags:structuredClone(node.tags)}:{})};
        staged.push(entry);if(i)staged[node.parent].children.push(ids[i]);
    }
    // Full component/asset validation remains in the common scene loader.
    for(const node of staged)document.entities[node.resource_id]=node;
    document.entities[parent].children.push(ids[0]);return ids[0];
}

// Editor-only sibling ordering; the authored child array remains the single source.
export function reorderSibling(document,id,offset){
    const node=document.entities[id],parent=document.entities[node?.parent];if(!parent||![-1,1].includes(offset))throw Error('Orden de jerarquía inválido');
    const i=parent.children.indexOf(id),j=i+offset;if(i<0||j<0||j>=parent.children.length)return false;
    [parent.children[i],parent.children[j]]=[parent.children[j],parent.children[i]];return true;
}
export function branchMarked(document,id,marks){for(let key=id;key!=null;key=document.entities[key]?.parent??null)if(marks.has(key))return true;return false;}

// Text validation is detached. Prefab validation uses a minimal ordinary scene,
// never the authoring World; the engine's actual loader resolves all resources.
export function textValidationDocument(kind,source){
    const document = migrateEffectComponents(JSON.parse(source));
    if (kind === 'scene') {
        if (document?.version !== 2 || document.coordinates !== 'LH-Y-up-Z-forward' || !document.entities?.[document.root]) {
            throw Error('Se requiere una escena v2 válida');
        }
        return normalizeSceneComponentDefaults(document);
    }
    if(kind!=='prefab')throw Error('Documento no admitido');const root=nodeDocument('Validation',null),candidate={version:2,coordinates:'LH-Y-up-Z-forward',origin:[0,0,0],root:root.resource_id,entities:{[root.resource_id]:root},metadata:{},settings:sceneSettings()};insertPrefab(candidate,document,candidate.root);return candidate;
}
export async function validateTextSession(game,candidate,previous,stage){
    let failure;try{stage(candidate);await game.load('authoring.json');}catch(e){failure=e;}
    try{stage(previous);await game.load('authoring.json');}catch(recovery){throw new AggregateError(failure?[failure,recovery]:[recovery],'No se pudo restaurar la sesión original');}
    if(failure)throw failure;
}

// A capture can describe a room around the observer. Use its robust local
// bounds and the full parent transform. The inferred viewpoint is optional.
export function splatInteriorPose(bounds,m){
    if(!bounds||!m)throw Error('Splat no disponible en el visor');
    const {low,high}=bounds,mid=low.map((v,i)=>(v+high[i])*.5);
    const center=mid.map((_,i)=>m[12+i]+m[i]*mid[0]+m[4+i]*mid[1]+m[8+i]*mid[2]);
    const offset=axis=>center.map((_,i)=>m[4*axis+i]*(high[axis]-low[axis])*.25);
    const x=offset(0),z=offset(2),horizontal=v=>Math.hypot(v[0],v[2]);
    const delta=horizontal(x)>=horizontal(z)?x:z;
    if(!(horizontal(delta)>1e-6))throw Error('El splat no tiene extensión horizontal');
    const position=center.map((v,i)=>v+delta[i]);
    const {pitch,yaw}=engineAPI.viewAngles(position,center);
    return validateEditorViewport({position,rotation:[pitch,yaw,0]});
}

export function flipSplatZ([x,y,z]){
    return [x,y,z+(z>0?-Math.PI:Math.PI)];
}

// The engine imports GLB matrices in LH coordinates. Convert to editable TRS
// only when an exact TRS representation exists; never silently lose shear.
export function editableGLBTransform(matrix){
    if(!Array.isArray(matrix)||matrix.length!==16||!matrix.every(Number.isFinite))throw Error('Invalid GLB node matrix');
    const position=matrix.slice(12,15);
    const scale=[Math.hypot(matrix[0],matrix[1],matrix[2]),Math.hypot(matrix[4],matrix[5],matrix[6]),Math.hypot(matrix[8],matrix[9],matrix[10])];
    if(scale.some(value=>value<1e-9))throw Error('GLB node has a singular transform');
    const determinant=matrix[0]*(matrix[5]*matrix[10]-matrix[6]*matrix[9])-matrix[4]*(matrix[1]*matrix[10]-matrix[2]*matrix[9])+matrix[8]*(matrix[1]*matrix[6]-matrix[2]*matrix[5]);
    if(determinant<0)scale[0]=-scale[0];
    const sine=Math.max(-1,Math.min(1,-matrix[2]/scale[0]));
    const y=Math.asin(sine);
    const rotation=Math.abs(Math.cos(y))>1e-6
        ?[Math.atan2(matrix[6]/scale[1],matrix[10]/scale[2]),y,Math.atan2(matrix[1]/scale[0],matrix[0]/scale[0])]
        :[0,y,Math.atan2(-matrix[4]/scale[1],matrix[5]/scale[1])];
    // JSON writes negative zero as zero. Keep the imported angles stable across saves.
    for (let axis = 0; axis < 3; axis++) {
        if (rotation[axis] === 0) rotation[axis] = 0;
    }
    const reconstructed = compose(position, rotation, scale);
    if(matrix.some((value,index)=>Math.abs(value-reconstructed[index])>1e-4*Math.max(1,Math.abs(value))))return {matrix:matrix.slice()};
    return {position,rotation,scale};
}

function primitiveRender(primitive) {
    return {...createSceneComponent('render'),mesh:primitive.handle,material:primitive.material,
        mobility:primitive.skinned?'dynamic':'static',lod:true,impostor:!primitive.skinned};
}

export function insertGLBHierarchy(document,hierarchy,parent,name,position){
    if(!Array.isArray(hierarchy?.nodes)||!Array.isArray(hierarchy.primitives))throw Error('Expected GLB hierarchy');
    const animated=hierarchy.animated||hierarchy.animations?.length||hierarchy.skins?.length||
        hierarchy.primitives.some(p=>p.skinned);
    const byMesh=new Map();
    const key=node=>[node.skin??null,node.mesh].join(':');
    for(const primitive of hierarchy.primitives){
        const id=key(primitive),group=byMesh.get(id)??[];
        group.push(primitive);
        byMesh.set(id,group);
    }
    const node=hierarchy.nodes[0];
    if(!animated&&hierarchy.nodes.length===1&&byMesh.get(key(node))?.length===1){
        const [primitive]=byMesh.get(key(node));
        const local=multiply(compose(position,[0,0,0],[1,1,1]),node.matrix);
        const transform=editableGLBTransform(Array.from(local));
        const render=primitiveRender(primitive);
        const actor = nodeDocument(name, parent, {render}, transform);
        actor.glbNode = node.index;
        return insertNode(document, actor);
    }
    // Count once for the complete import. Recounting the scene for every joint is quadratic.
    let count=Object.keys(document.entities).length + 1;
    for(const source of hierarchy.nodes){
        const length=byMesh.get(key(source))?.length??0;
        count+=1+(length>1?length:0);
    }
    if(count>sceneLimits.maxActants)throw Error('GLB exceeds Actant limit');
    const root = nodeDocument(name,parent,{},{position});
    if (animated) {
        root.components.animator={...createSceneComponent('animator'),asset:hierarchy.source};
    }
    appendNode(document, root);
    const ids=new Map();
    for(const source of hierarchy.nodes){
        const owner=source.parent===-1?root.resource_id:ids.get(source.parent);
        if(!owner)throw Error('Invalid GLB node order');
        const node=nodeDocument(source.name,owner,{},editableGLBTransform(source.matrix));
        node.glbNode = source.index;
        appendNode(document,node);
        ids.set(source.index,node.resource_id);
        const primitives=byMesh.get(key(source))??[];
        for(const primitive of primitives){
            const render=primitiveRender(primitive);
            if(primitives.length===1)node.components.render=render;
            else appendNode(document,nodeDocument(`Primitive ${primitive.primitive}`,node.resource_id,{render}));
        }
    }
    return root.resource_id;
}


// Mesh references use the engine's canonical flat resource handles, not
// GLB descriptor filenames or an editor-only geometry namespace.
export function meshReferenceChoices(models, scene) {
    const choices = [
        {id: 'box', path: 'Box'},
        {id: 'sphere', path: 'Sphere'},
        {id: 'capsule', path: 'Capsule'}
    ];
    const known = new Set(choices.map(choice => choice.id));
    for (const {path, hierarchy} of models) {
        const names = new Map();
        for (const node of hierarchy.nodes) {
            if (node.mesh !== null && !names.has(node.mesh)) names.set(node.mesh, node.name);
        }
        for (const primitive of hierarchy.primitives) {
            if (known.has(primitive.handle)) continue;
            known.add(primitive.handle);
            choices.push({
                id: primitive.handle,
                path: `${path} / ${names.get(primitive.mesh) ?? 'Mesh ' + primitive.mesh} / Primitive ${primitive.primitive}`,
                assetId: hierarchy.source,
                skinned: !!primitive.skinned,
                hasMorphs: !!primitive.hasMorphs,
                nodeIndex: primitive.node
            });
        }
    }
    for (const node of Object.values(scene.entities)) {
        const id = node.components.render?.mesh;
        if (id && !known.has(id)) {
            known.add(id);
            choices.push({id, path: id});
        }
    }
    return choices;
}

// A picked skinned/morph primitive needs its owning GLB animator. Keep the
// mesh edit and the required animator in one authored scene transaction.
export function assignMeshReference(document, ids, choice) {
    for (const id of ids) {
        const node = document.entities[id];
        if (!node?.components.render) throw Error('Componente render inexistente');
        node.components.render.mesh = choice.id;
        if (!choice.skinned && !choice.hasMorphs) continue;

        let compatible = false;
        for (let ancestor = node; ancestor; ancestor = document.entities[ancestor.parent]) {
            if (ancestor.components.animator?.asset === choice.assetId) {
                compatible = true;
                break;
            }
        }
        if (!compatible) {
            node.components.animator = {
                ...createSceneComponent('animator'),
                asset: choice.assetId,
                clip: 0
            };
        }
        if (node.glbNode === undefined && Number.isInteger(choice.nodeIndex)) {
            node.glbNode = choice.nodeIndex;
        }
        if (choice.skinned) {
            node.components.render.mobility = 'dynamic';
        }
    }
}
