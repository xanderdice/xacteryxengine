// Visual authoring only. The engine owns graph validation and execution.
export const graphTemplate = () => ({
    parameters:{speed:{type:'float',value:0}},
    layers:[{name:'Base Layer',weight:1,blendMode:'overwrite',mask:[],defaultState:'Idle',
        states:{Idle:{clip:'Idle',speed:1,loop:true,events:[]}},transitions:[],anyStateTransitions:[],
        _editor:{nodes:{'Any State':{x:45,y:75},Idle:{x:320,y:75}}}}]
});
export function renameGraphState(layer,oldName,newName){
    if(!newName||newName==='Any State'||(oldName!==newName&&Object.hasOwn(layer.states,newName)))throw Error('Invalid state name');
    if(oldName===newName)return;
    layer.states=Object.fromEntries(Object.entries(layer.states).map(([name,state])=>[name===oldName?newName:name,state]));
    if(layer.defaultState===oldName)layer.defaultState=newName;
    for(const transition of [...layer.transitions,...layer.anyStateTransitions]){
        if(transition.from===oldName)transition.from=newName;
        if(transition.to===oldName)transition.to=newName;
    }
    const nodes=layer._editor?.nodes;if(nodes&&Object.hasOwn(nodes,oldName)){nodes[newName]=nodes[oldName];delete nodes[oldName];}
}
export function autoLayout(layer){
    const nodes=layer._editor??={nodes:{}};nodes.nodes={'Any State':{x:35,y:65}};
    Object.keys(layer.states).forEach((name,index)=>{nodes.nodes[name]={x:310+(index%3)*245,y:65+Math.floor(index/3)*150};});
}
export function changeGraphStateMode(state,mode){
    if(mode==='clip'){delete state.blendTree;state.clip??='Idle';return;}
    if(mode!=='1d'&&mode!=='2d')throw Error('Invalid blend tree mode');
    delete state.clip;delete state.asset;
    state.blendTree=mode==='1d'
        ?{type:'1d',param:'speed',children:[{clip:'Idle',threshold:0},{clip:'Walk',threshold:1}]}
        :{type:'2d',paramX:'speed',paramY:'direction',children:[{clip:'Idle',x:0,y:0},{clip:'Walk',x:1,y:0},{clip:'Run',x:0,y:1},{clip:'Run',x:1,y:1}]};
}
const element=(tag,className='',text='')=>{const node=document.createElement(tag);if(className)node.className=className;if(text)node.textContent=text;return node;};
const input=(parent,label,value,onChange,type='text')=>{
    const row=element('label','age-field');row.append(element('span','',label));
    const control=element('input');control.type=type;control.value=value??'';
    control.onchange=()=>onChange(type==='number'?Number(control.value):control.value);
    row.append(control);parent.append(row);return control;
};
const select=(parent,label,value,options,onChange)=>{
    const row=element('label','age-field');row.append(element('span','',label));const control=element('select');
    for(const option of options){const node=element('option','',option);node.value=option;control.append(node);}
    control.value=value;control.onchange=()=>onChange(control.value);row.append(control);parent.append(row);
};
const button=(parent,label,action)=>{const node=element('button','',label);node.type='button';node.onclick=action;parent.append(node);return node;};
const svgNode=(tag,attributes)=>{const node=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [key,value] of Object.entries(attributes))node.setAttribute(key,String(value));return node;};
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
export class AnimGraphEditor {
    constructor({read,save,validate,host,onClose}){
        this.read=read;this.save=save;this.validate=validate;this.host=host;this.onClose=onClose;
        this.document=null;this.asset=null;this.layerIndex=0;this.selected=null;this.dirty=false;
        this.scale=1;this.offset={x:0,y:0};
        document.addEventListener('keydown',event=>{
            if(this.host.hidden||!this.document)return;
            if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){
                event.preventDefault();event.stopPropagation();void this.persist();
            }
        });
    }
    async open(asset){
        if(this.document&&this.dirty&&!confirm('Descartar cambios del Animator Graph?'))return false;
        const document=JSON.parse(await this.read(asset));this.validate(document);
        this.asset=asset;this.document=document;this.layerIndex=0;this.selected=null;
        this.dirty=false;this.scale=1;this.offset={x:0,y:0};this.connecting=null;
        this.render();return true;
    }
    canClose(){return !this.dirty||confirm('Descartar cambios del Animator Graph?');}
    close(){if(!this.canClose())return false;this.document=null;this.asset=null;this.host.replaceChildren();return true;}
    changed(){this.dirty=true;this.render();}
    async persist(){
        try{this.validate(this.document);await this.save(this.asset,JSON.stringify(this.document,null,2)+'\n');this.dirty=false;this.render();}
        catch(error){alert('No se pudo guardar Animator Graph: '+error.message);}
    }
    get layer(){return this.document.layers[this.layerIndex];}
    fit(){
        const positions=Object.values(this.layer._editor?.nodes??{});
        if(!positions.length){this.offset={x:40,y:40};this.scale=1;this.render();return;}
        const viewport=this.host.querySelector('.age-viewport');
        const width=viewport?.clientWidth||800,height=viewport?.clientHeight||500;
        const minX=Math.min(...positions.map(p=>p.x)),maxX=Math.max(...positions.map(p=>p.x+160));
        const minY=Math.min(...positions.map(p=>p.y)),maxY=Math.max(...positions.map(p=>p.y+64));
        this.scale=clamp(Math.min((width-90)/(maxX-minX),(height-90)/(maxY-minY)),.25,2);
        this.offset={x:(width-(minX+maxX)*this.scale)/2,y:(height-(minY+maxY)*this.scale)/2};
        this.render();
    }
    render(){
        if(!this.document)return;
        const host=this.host;host.replaceChildren();
        const header=element('header','age-header');
        header.append(element('strong','',`Animator · ${this.asset?.path??this.asset?.id??''}${this.dirty?' ● Sin guardar':''}`));
        button(header,'Guardar (Ctrl+S)',()=>void this.persist());
        button(header,'Auto-ordenar',()=>{autoLayout(this.layer);this.changed();this.fit();});
        button(header,'Centrar vista (Fit)',()=>this.fit());
        button(header,'Cerrar / Volver a Escena',()=>this.onClose?.());host.append(header);
        const columns=element('div','age-columns');host.append(columns);
        const left=element('aside','age-side'),center=element('section','age-canvas'),right=element('aside','age-side');
        columns.append(left,center,right);
        this.renderLeft(left);this.renderCanvas(center);this.renderRight(right);
    }
    renderLeft(host){
        host.append(element('h3','','Parámetros'));
        for(const [name,parameter] of Object.entries(this.document.parameters)){
            const group=element('div','age-entry');host.append(group);
            input(group,'Nombre',name,value=>{if(!value||Object.hasOwn(this.document.parameters,value))return;delete this.document.parameters[name];this.document.parameters[value]=parameter;
                for(const layer of this.document.layers){for(const transition of [...layer.transitions,...layer.anyStateTransitions])for(const condition of transition.conditions??[])if(condition.param===name)condition.param=value;
                    for(const state of Object.values(layer.states)){const tree=state.blendTree;if(tree){for(const key of ['param','paramX','paramY'])if(tree[key]===name)tree[key]=value;}}}this.changed();});
            select(group,'Tipo',parameter.type,['float','int','bool','trigger'],value=>{parameter.type=value;parameter.value=value==='bool'||value==='trigger'?false:0;this.changed();});
            if(parameter.type==='bool'||parameter.type==='trigger')select(group,'Inicial',String(!!parameter.value),['false','true'],value=>{parameter.value=value==='true';this.changed();});
            else input(group,'Inicial',parameter.value,value=>{parameter.value=parameter.type==='int'?Math.trunc(value):value;this.changed();},'number');
            button(group,'Eliminar',()=>{delete this.document.parameters[name];this.changed();});
        }
        button(host,'+ Parámetro',()=>{let index=1;while(this.document.parameters['parameter'+index])index++;this.document.parameters['parameter'+index]={type:'float',value:0};this.changed();});
        host.append(element('h3','','Capas'));
        this.document.layers.forEach((layer,index)=>button(host,(index===this.layerIndex?'● ':'')+layer.name,()=>{this.layerIndex=index;this.selected=null;this.render();}));
        button(host,'+ Capa',()=>{this.document.layers.push({name:'Layer '+this.document.layers.length,weight:1,blendMode:'overwrite',mask:[],defaultState:'Idle',states:{Idle:{clip:'Idle'}},transitions:[],anyStateTransitions:[],_editor:{nodes:{}}});this.layerIndex=this.document.layers.length-1;this.changed();});
        const layer=this.layer;host.append(element('h4','','Configuración de capa'));
        input(host,'Nombre',layer.name,value=>{layer.name=value;this.changed();});
        input(host,'Peso',layer.weight,value=>{layer.weight=value;this.changed();},'number');
        select(host,'Mezcla',layer.blendMode,['overwrite','additive'],value=>{layer.blendMode=value;this.changed();});
        input(host,'Máscara (huesos separados por coma)',layer.mask.join(', '),value=>{layer.mask=value.split(',').map(x=>x.trim()).filter(Boolean);this.changed();});
        if(this.document.layers.length>1)button(host,'Eliminar capa',()=>{this.document.layers.splice(this.layerIndex,1);this.layerIndex=0;this.selected=null;this.changed();});
    }
    renderCanvas(host){
        const tools=element('div','age-tools');host.append(tools);
        button(tools,'+ Estado',()=>{let i=1;while(this.layer.states['State'+i])i++;this.layer.states['State'+i]={clip:'Idle',speed:1,loop:true,events:[]};this.selected={type:'state',name:'State'+i};this.changed();});
        button(tools,'Conectar',()=>{this.connecting=this.selected?.type==='state'?this.selected.name:'Any State';this.render();});
        button(tools,'Auto-ordenar',()=>{autoLayout(this.layer);this.changed();});
        button(tools,'−',()=>{this.scale=clamp(this.scale/1.2,.25,3);this.render();});
        button(tools,'+',()=>{this.scale=clamp(this.scale*1.2,.25,3);this.render();});
        if(this.connecting)tools.append(element('span','','Seleccioná el nodo destino · Esc cancela'));
        const viewport=element('div','age-viewport');host.append(viewport);
        const svg=svgNode('svg',{class:'age-svg',width:'100%',height:'100%',tabindex:0});viewport.append(svg);
        const defs=svgNode('defs',{}),marker=svgNode('marker',{id:'age-arrow',markerWidth:10,markerHeight:10,refX:9,refY:3,orient:'auto',markerUnits:'strokeWidth'});
        marker.append(svgNode('path',{d:'M0 0 L9 3 L0 6 Z',fill:'currentColor'}));defs.append(marker);svg.append(defs);
        const background=svgNode('rect',{class:'age-background',width:'100%',height:'100%',fill:'transparent'});svg.append(background);
        const world=svgNode('g',{transform:`translate(${this.offset.x} ${this.offset.y}) scale(${this.scale})`});svg.append(world);
        const layer=this.layer;layer._editor??={nodes:{}};layer._editor.nodes??={};
        const positions=layer._editor.nodes;
        const names=['Any State',...Object.keys(layer.states)];names.forEach((name,index)=>{positions[name]??={x:45+(index%3)*255,y:75+Math.floor(index/3)*145};});
        const edges=[...layer.transitions.map((transition,index)=>({transition,index,type:'transition'})),...layer.anyStateTransitions.map((transition,index)=>({transition,index,type:'any'}))];
        edges.forEach(({transition,index,type})=>{
            const from=positions[type==='any'?'Any State':transition.from],to=positions[transition.to];if(!from||!to)return;
            const line=svgNode('path',{d:`M ${from.x+160} ${from.y+32} L ${to.x} ${to.y+32}`,class:'age-edge'+(this.selected?.type===type&&this.selected.index===index?' selected':''),'marker-end':'url(#age-arrow)'});
            line.addEventListener('click',event=>{event.stopPropagation();this.selected={type,index};this.render();});world.append(line);
        });
        names.forEach(name=>{
            const pos=positions[name],state=layer.states[name],node=svgNode('g',{class:'age-node'+(layer.defaultState===name?' default':'')+(this.selected?.name===name?' selected':'')+(name==='Any State'?' any':''),transform:`translate(${pos.x} ${pos.y})`});
            node.append(svgNode('rect',{width:160,height:64,rx:9}));
            const label=svgNode('text',{x:12,y:25});label.textContent=name;node.append(label);
            const sub=svgNode('text',{x:12,y:45,class:'age-node-sub'});sub.textContent=name==='Any State'?'Global':state?.blendTree?'Blend Tree '+state.blendTree.type.toUpperCase():'Clip';node.append(sub);
            node.append(svgNode('circle',{cx:160,cy:32,r:6,class:'age-port'}));
            node.addEventListener('pointerdown',event=>{
                event.stopPropagation();if(this.connecting){if(name!=='Any State'&&name!==this.connecting){const transition={to:name,duration:.2,hasExitTime:false,exitTime:1,interruptionSource:'none',priority:0,conditions:[]};
                    if(this.connecting==='Any State')layer.anyStateTransitions.push(transition);else layer.transitions.push({...transition,from:this.connecting});this.connecting=null;this.changed();}return;}
                this.selected=name==='Any State'?{type:'any-node'}:{type:'state',name};
                const start={x:event.clientX,y:event.clientY,px:pos.x,py:pos.y};node.setPointerCapture(event.pointerId);
                node.onpointermove=move=>{if(!node.hasPointerCapture(move.pointerId))return;pos.x=start.px+(move.clientX-start.x)/this.scale;pos.y=start.py+(move.clientY-start.y)/this.scale;node.setAttribute('transform',`translate(${pos.x} ${pos.y})`);};
                node.onpointerup=()=>{node.onpointermove=null;this.changed();};
            });
            node.addEventListener('click',event=>{event.stopPropagation();if(!this.connecting){this.selected=name==='Any State'?{type:'any-node'}:{type:'state',name};this.render();}});
            world.append(node);
        });
        svg.onkeydown=event=>{if(event.key==='Escape'){this.connecting=null;this.render();}};
        svg.onpointerdown=event=>{if(event.target!==svg&&!event.target.closest('.age-background'))return;const start={x:event.clientX,y:event.clientY,ox:this.offset.x,oy:this.offset.y};svg.setPointerCapture(event.pointerId);
            svg.onpointermove=move=>{this.offset.x=start.ox+move.clientX-start.x;this.offset.y=start.oy+move.clientY-start.y;world.setAttribute('transform',`translate(${this.offset.x} ${this.offset.y}) scale(${this.scale})`);};
            svg.onpointerup=()=>{svg.onpointermove=null;};};
        svg.onwheel=event=>{event.preventDefault();const rect=svg.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;const next=clamp(this.scale*(event.deltaY>0?.9:1.1),.25,3);this.offset.x=x-(x-this.offset.x)*next/this.scale;this.offset.y=y-(y-this.offset.y)*next/this.scale;this.scale=next;world.setAttribute('transform',`translate(${this.offset.x} ${this.offset.y}) scale(${this.scale})`);};
    }
    renderRight(host){
        const layer=this.layer,selection=this.selected;host.append(element('h3','','Inspector'));
        if(!selection){host.append(element('p','','Seleccioná un estado o una transición.'));return;}
        if(selection.type==='any-node'){host.append(element('p','','Any State: usá Conectar para crear una transición global.'));button(host,'Conectar desde Any State',()=>{this.connecting='Any State';this.render();});return;}
        if(selection.type==='state'){
            const name=selection.name,state=layer.states[name];if(!state)return;
            input(host,'Nombre',name,value=>{renameGraphState(layer,name,value);this.selected.name=value;this.changed();});
            button(host,'Estado inicial',()=>{layer.defaultState=name;this.changed();});
            input(host,'Velocidad',state.speed??1,value=>{state.speed=value;this.changed();},'number');
            select(host,'Loop',String(state.loop!==false),['true','false'],value=>{state.loop=value==='true';this.changed();});
            select(host,'Modo',state.blendTree?.type??'clip',['clip','1d','2d'],value=>{changeGraphStateMode(state,value);this.changed();});
            if(!state.blendTree){input(host,'Clip embebido',state.clip??'',value=>{state.clip=value;this.changed();});input(host,'Asset externo',state.asset??'',value=>{state.asset=value;this.changed();});}
            else{
                const tree=state.blendTree;
                for(const key of tree.type==='1d'?['param']:['paramX','paramY'])select(host,key,tree[key],Object.keys(this.document.parameters),value=>{tree[key]=value;this.changed();});
                host.append(element('h4','','Hijos'));
                tree.children.forEach((child,index)=>{const group=element('div','age-entry');host.append(group);
                    input(group,'Clip',child.clip??'',value=>{child.clip=value;this.changed();});input(group,'Asset',child.asset??'',value=>{child.asset=value;this.changed();});
                    for(const key of tree.type==='1d'?['threshold']:['x','y'])input(group,key,child[key]??0,value=>{child[key]=value;this.changed();},'number');
                    button(group,'Eliminar hijo',()=>{if(tree.children.length>2){tree.children.splice(index,1);this.changed();}});
                });
                button(host,'+ Hijo',()=>{tree.children.push(tree.type==='1d'?{clip:'Idle',threshold:tree.children.length}:{clip:'Idle',x:0,y:0});this.changed();});
            }
            host.append(element('h4','','Eventos'));state.events??=[];
            state.events.forEach((event,index)=>{const group=element('div','age-entry');host.append(group);
                input(group,'Tiempo (s)',event.time,value=>{event.time=value;this.changed();},'number');input(group,'Nombre',event.name,value=>{event.name=value;this.changed();});
                input(group,'Valor JSON',JSON.stringify(event.value??null),value=>{try{event.value=JSON.parse(value);this.changed();}catch{alert('JSON inválido');}});
                button(group,'Eliminar evento',()=>{state.events.splice(index,1);this.changed();});
            });
            button(host,'+ Evento',()=>{state.events.push({time:0,name:'Event',value:null});this.changed();});
            button(host,'Conectar desde este estado',()=>{this.connecting=name;this.render();});
            if(Object.keys(layer.states).length>1)button(host,'Eliminar estado',()=>{delete layer.states[name];layer.transitions=layer.transitions.filter(t=>t.from!==name&&t.to!==name);layer.anyStateTransitions=layer.anyStateTransitions.filter(t=>t.to!==name);delete layer._editor.nodes[name];if(layer.defaultState===name)layer.defaultState=Object.keys(layer.states)[0];this.selected=null;this.changed();});
            return;
        }
        const transitions=selection.type==='any'?layer.anyStateTransitions:layer.transitions,transition=transitions[selection.index];if(!transition)return;
        host.append(element('h4','',`${transition.from??'Any State'} → ${transition.to}`));
        select(host,'Destino',transition.to,Object.keys(layer.states),value=>{transition.to=value;this.changed();});
        input(host,'Duración',transition.duration??0,value=>{transition.duration=value;this.changed();},'number');
        select(host,'hasExitTime',String(!!transition.hasExitTime),['true','false'],value=>{transition.hasExitTime=value==='true';this.changed();});
        input(host,'exitTime',transition.exitTime??1,value=>{transition.exitTime=value;this.changed();},'number');
        select(host,'interruptionSource',transition.interruptionSource??'none',['none','current','next','both'],value=>{transition.interruptionSource=value;this.changed();});
        input(host,'priority',transition.priority??0,value=>{transition.priority=value;this.changed();},'number');
        host.append(element('h4','','Condiciones'));transition.conditions??=[];
        transition.conditions.forEach((condition,index)=>{const group=element('div','age-entry');host.append(group);
            select(group,'Parámetro',condition.param,Object.keys(this.document.parameters),value=>{condition.param=value;this.changed();});
            select(group,'Operador',condition.op,['==','!=','>','<','>=','<='],value=>{condition.op=value;this.changed();});
            input(group,'Valor JSON',JSON.stringify(condition.value??0),value=>{try{condition.value=JSON.parse(value);this.changed();}catch{alert('JSON inválido');}});
            button(group,'Eliminar',()=>{transition.conditions.splice(index,1);this.changed();});
        });
        button(host,'+ Condición',()=>{transition.conditions.push({param:Object.keys(this.document.parameters)[0]??'',op:'>',value:0});this.changed();});
        button(host,'Eliminar transición',()=>{transitions.splice(selection.index,1);this.selected=null;this.changed();});
    }
}

// Lightweight authoring guard. The engine remains the authoritative compiler.
export function validateGraphDocument(graph){
    if(!graph||typeof graph!=='object'||Array.isArray(graph)||!graph.parameters||!Array.isArray(graph.layers)||!graph.layers.length)throw Error('Invalid Animator Graph');
    for(const parameter of Object.values(graph.parameters))if(!['float','int','bool','trigger'].includes(parameter?.type))throw Error('Invalid graph parameter');
    for(const layer of graph.layers){
        if(!layer.states||!Object.hasOwn(layer.states,layer.defaultState))throw Error('Invalid graph default state');
        for(const state of Object.values(layer.states)){
            if(state.blendTree){const tree=state.blendTree;if(!['1d','2d'].includes(tree.type)||!Array.isArray(tree.children)||tree.children.length<2)throw Error('Invalid blend tree');}
            else if(typeof(state.asset??state.clip)!=='string')throw Error('Missing animation clip');
            for(const event of state.events??[])if(!Number.isFinite(event.time)||typeof event.name!=='string')throw Error('Invalid animation event');
        }
        for(const transition of [...(layer.transitions??[]),...(layer.anyStateTransitions??[])]){
            if(!Object.hasOwn(layer.states,transition.to))throw Error('Invalid transition destination');
            for(const condition of transition.conditions??[])if(!Object.hasOwn(graph.parameters,condition.param)||!['==','!=','>','<','>=','<='].includes(condition.op))throw Error('Invalid transition condition');
        }
    }
    return graph;
}
