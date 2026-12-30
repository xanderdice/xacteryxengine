import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {graphTemplate,renameGraphState,autoLayout,changeGraphStateMode,validateGraphDocument} from '../editor/public/anim-graph-editor.js';
import {parseAnimGraph,compileAnimGraph} from '../src/animation/anim-graph.js';
import {sceneComponentSchemas,createSceneComponent,validateSceneComponent} from '../src/core/scene.js';

test('Animator Graph template compiles and preserves editor metadata',()=>{
    const graph=graphTemplate();assert.equal(graph.layers[0].defaultState,'Idle');
    const parsed=parseAnimGraph(JSON.stringify(graph));assert.equal(compileAnimGraph(parsed).layers.length,1);
    assert.deepEqual(parsed.layers[0]._editor.nodes.Idle,{x:320,y:75});
    validateGraphDocument(parsed);
});
test('visual graph edits: layers, parameters, state rename, blend trees, events and transitions',()=>{
    const graph=graphTemplate(),layer=graph.layers[0];
    graph.parameters.direction={type:'float',value:0};
    layer.states.Walk={clip:'Walk',events:[{time:.25,name:'footstep',value:'left'}]};
    layer.transitions.push({from:'Idle',to:'Walk',duration:.2,hasExitTime:false,priority:1,conditions:[{param:'speed',op:'>',value:.5}]});
    renameGraphState(layer,'Walk','Locomotion');
    assert.equal(layer.transitions[0].to,'Locomotion');
    changeGraphStateMode(layer.states.Locomotion,'1d');
    assert.equal(layer.states.Locomotion.blendTree.type,'1d');
    compileAnimGraph(graph);
    changeGraphStateMode(layer.states.Locomotion,'2d');
    assert.equal(layer.states.Locomotion.blendTree.children.length,4);
    compileAnimGraph(graph);
    autoLayout(layer);
    assert.ok(layer._editor.nodes.Locomotion.x>0);
    const roundtrip=JSON.parse(JSON.stringify(graph));
    assert.deepEqual(roundtrip.layers[0]._editor,layer._editor);
    assert.equal(compileAnimGraph(roundtrip).layers[0].states.get('Locomotion').events[0].name,'footstep');
    graph.layers.push({name:'Upper',weight:.5,blendMode:'additive',mask:['UpperBody'],defaultState:'Idle',states:{Idle:{clip:'Idle'}},transitions:[],anyStateTransitions:[]});
    assert.equal(compileAnimGraph(JSON.parse(JSON.stringify(graph))).layers.length,2);
});
test('animator Inspector schema exposes graph and retains default',()=>{
    assert.equal(sceneComponentSchemas.animator.graph,'asset');
    const component=createSceneComponent('animator');
    assert.equal(component.graph,'');
    assert.equal(validateSceneComponent('animator',{...component,graph:'controller.animgraph.json'}).graph,'controller.animgraph.json');
    const inspector=readFileSync(new URL('../editor/public/inspector.js',import.meta.url),'utf8');
    assert.match(inspector,/key==='graph'\?'animgraph'/);
    assert.match(inspector,/Editar Graph/);
});
test('Animator workspace is central, not modal, and native lab runs its Worker audit',()=>{
    const html=readFileSync(new URL('../editor/public/index.html',import.meta.url),'utf8');
    const main=readFileSync(new URL('../editor/public/main.js',import.meta.url),'utf8');
    const editor=readFileSync(new URL('../editor/public/anim-graph-editor.js',import.meta.url),'utf8');
    const lab=readFileSync(new URL('../lab/main.js',import.meta.url),'utf8');
    assert.match(html,/id="animgrapheditor"[^>]*hidden inert/);
    assert.match(html,/id="workspaceAnimator"/);
    assert.match(html,/href="styles\.css"/);
    assert.match(main,/async function showAnimator\(/);
    assert.match(main,/async function leaveAnimator\(/);
    assert.doesNotMatch(editor,/showModal\(/);
    assert.match(editor,/Centrar vista \(Fit\)/);
    assert.match(lab,/\['animGraph',auditAnimGraph\]/);
});
