import {createBlendTree} from './blend-tree.js';
import {createBlendTree2D, blendSpaceWeights} from './blend-space.js';
import {createPoseBuffer, resetPoseInto, samplePoseInto, blendPosesInto, addPosesInto,
    createHierarchicalBoneMask, composePoseInto} from './pose.js';

const compiledCache = new WeakMap();
const types = new Set(['float', 'int', 'bool', 'trigger']);
const operators = new Set(['==', '!=', '>', '<', '>=', '<=']);

export function parseAnimGraph(json) {
    const data = typeof json === 'string' ? JSON.parse(json) : json;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid animation graph');
    return data;
}

function compileState(name, source) {
    if (!source || typeof source !== 'object') throw Error('Invalid graph state');
    const tree = source.blendTree;
    let motion = null;
    if (tree) {
        if (!Array.isArray(tree.children) || tree.children.length < 2) throw Error('Invalid blend tree children');
        const points = tree.children.map((child, index) => {
            if (typeof (child.asset ?? child.clip) !== 'string') throw Error('Invalid blend child clip');
            return Object.freeze({clip: index, asset: child.asset ?? '', name: child.clip ?? '',
                speed: child.speed ?? 1, value: child.threshold, x: child.x, y: child.y});
        });
        motion = tree.type === '1d'
            ? createBlendTree({parameter: tree.param, points: points.map(p => ({clip: p.clip, value: p.value}))})
            : tree.type === '2d'
                ? createBlendTree2D({parameters: [tree.paramX, tree.paramY], points: points.map(p => ({clip: p.clip, x: p.x, y: p.y}))})
                : null;
        if (!motion) throw Error('Invalid blend tree type');
        return Object.freeze({name, speed: source.speed ?? 1, loop: source.loop !== false,
            motion, points: Object.freeze(points), events: compileEvents(source.events)});
    }
    if (typeof (source.asset ?? source.clip) !== 'string') throw Error('State needs a clip');
    return Object.freeze({name, speed: source.speed ?? 1, loop: source.loop !== false,
        asset: source.asset ?? '', clip: source.clip ?? '', events: compileEvents(source.events)});
}
function compileEvents(events = []) {
    if (!Array.isArray(events)) throw Error('Invalid animation events');
    return Object.freeze(events.map(e => {
        if (!Number.isFinite(e?.time) || e.time < 0 || typeof e.name !== 'string') throw Error('Invalid animation event');
        return Object.freeze({time: e.time, name: e.name, value: e.value});
    }).sort((a, b) => a.time - b.time));
}
function compileTransition(t, states) {
    if (!states.has(t?.to) || (t.from != null && !states.has(t.from)) ||
        !Number.isFinite(t.duration ?? 0) || (t.duration ?? 0) < 0) throw Error('Invalid graph transition');
    const conditions = (t.conditions ?? []).map(c => {
        if (typeof c.param !== 'string' || !operators.has(c.op)) throw Error('Invalid transition condition');
        return Object.freeze({...c});
    });
    return Object.freeze({from: t.from ?? null, to: t.to, duration: t.duration ?? 0,
        hasExitTime: !!t.hasExitTime, exitTime: t.exitTime ?? 1,
        interruptionSource: t.interruptionSource ?? 'none', priority: t.priority ?? 0,
        conditions: Object.freeze(conditions)});
}
export function compileAnimGraph(input) {
    const data = parseAnimGraph(input);
    if (compiledCache.has(data)) return compiledCache.get(data);
    const parameters = Object.create(null);
    for (const [name, spec] of Object.entries(data.parameters ?? {})) {
        if (!types.has(spec?.type)) throw Error(`Invalid parameter: ${name}`);
        parameters[name] = Object.freeze({type: spec.type, value: spec.value ?? (spec.type === 'bool' || spec.type === 'trigger' ? false : 0)});
    }
    if (!Array.isArray(data.layers) || !data.layers.length) throw Error('Graph needs layers');
    const layers = data.layers.map(layer => {
        const states = new Map();
        const entries = Array.isArray(layer.states) ? layer.states.map(s => [s.name, s]) : Object.entries(layer.states ?? {});
        for (const [name, state] of entries) {
            if (typeof name !== 'string' || !name || states.has(name)) throw Error('Invalid state name');
            states.set(name, compileState(name, state));
        }
        if (!states.has(layer.defaultState)) throw Error('Unknown default state');
        const transitions = (layer.transitions ?? []).map(t => compileTransition(t, states));
        const any = (layer.anyStateTransitions ?? []).map(t => compileTransition({...t, from: null}, states));
        for (const t of [...transitions, ...any]) for (const c of t.conditions)
            if (!Object.hasOwn(parameters, c.param)) throw Error(`Unknown parameter: ${c.param}`);
        transitions.sort((a,b) => b.priority-a.priority);
        any.sort((a,b) => b.priority-a.priority);
        return Object.freeze({name: layer.name ?? '', weight: layer.weight ?? 1,
            blendMode: layer.blendMode ?? 'overwrite', mask: Object.freeze([...(layer.mask ?? [])]),
            states, transitions: Object.freeze(transitions), any: Object.freeze(any), defaultState: layer.defaultState});
    });
    const compiled = Object.freeze({parameters: Object.freeze(parameters), layers: Object.freeze(layers)});
    compiledCache.set(data, compiled);
    return compiled;
}

function conditionMatches(condition, values) {
    const a = values[condition.param], b = condition.value;
    switch (condition.op) {
        case '==': return a === b;
        case '!=': return a !== b;
        case '>': return a > b;
        case '<': return a < b;
        case '>=': return a >= b;
        case '<=': return a <= b;
    }
    return false;
}
function dispatchEvents(state, start, end, duration, loop, onEvent) {
    if (!onEvent || !state.events.length || end <= start) return;
    for (const event of state.events) {
        if (event.time > duration) continue;
        if (!loop) {
            if (event.time > start && event.time <= end) onEvent(event.name, event.value);
        } else {
            const first = Math.floor((start - event.time) / duration) + 1;
            const last = Math.floor((end - event.time) / duration);
            for (let cycle = first; cycle <= last; cycle++) onEvent(event.name, event.value);
        }
    }
}
export function createAnimGraphInstance(graph, rig, clipResolver) {
    if (!graph?.layers || !rig?.jointCount || typeof clipResolver !== 'function') throw Error('Invalid graph instance');
    const values = Object.create(null);
    for (const [name, p] of Object.entries(graph.parameters)) values[name] = p.value;
    const reference = createPoseBuffer(rig);
    resetPoseInto(rig, reference);
    const scratch = createPoseBuffer(rig), fromPose = createPoseBuffer(rig), toPose = createPoseBuffer(rig);
    const layers = graph.layers.map(layer => {
        const motions = new Map();
        for (const [name, state] of layer.states) {
            if (state.motion) {
                const clips = state.points.map(point => {
                    const clip = clipResolver(point.name, point.asset, rig);
                    if (clip?.skeleton !== rig) throw Error(`Incompatible animation clip: ${point.name}`);
                    return clip;
                });
                const weights = new Float32Array(clips.length);
                if (state.motion.dimension === 2) {
                    const tree = state.motion;
                    for (const selected of blendSpaceWeights(tree, values[tree.parameters[0]], values[tree.parameters[1]]))
                        weights[selected.point.clip] = selected.weight;
                }
                motions.set(name, {clips, weights, duration: clips[0].duration});
            } else {
                const clip = clipResolver(state.clip, state.asset, rig);
                if (clip?.skeleton !== rig) throw Error(`Incompatible animation clip: ${state.clip}`);
                motions.set(name, {clip, duration: clip.duration});
            }
        }
        return {definition: layer, motions, current: layer.defaultState, time: 0,
            previous: null, previousTime: 0, fade: 0, fadeDuration: 0,
            weight: layer.weight, targetWeight: layer.weight, weightRate: 0,
            mask: layer.mask.length ? createHierarchicalBoneMask(rig, layer.mask) : null};
    });
    function evaluate(state, motion, time, out) {
        if (!state.motion) return samplePoseInto(motion.clip, time, out, state.loop);
        const weights = motion.weights;
        const tree = state.motion;
        if (tree.dimension !== 2) weights.fill(0);
        if (tree.dimension === 2) {
            // Updated when parameters change, never from the frame evaluator.
        } else {
            const points = tree.points, value = values[tree.parameter];
            if (value <= points[0].value) weights[points[0].clip] = 1;
            else if (value >= points[points.length-1].value) weights[points[points.length-1].clip] = 1;
            else for (let i=1;i<points.length;i++) if (value <= points[i].value) {
                const a=points[i-1], b=points[i], w=(value-a.value)/(b.value-a.value);
                weights[a.clip]=1-w; weights[b.clip]=w; break;
            }
        }
        let total = 0;
        for (let i=0;i<weights.length;i++) if (weights[i]>0) {
            samplePoseInto(motion.clips[i], time * motion.clips[i].duration / motion.duration, scratch, state.loop);
            if (total === 0) out.localTRS.set(scratch.localTRS);
            else blendPosesInto(out, scratch, weights[i]/(total+weights[i]), out);
            total += weights[i];
        }
        return out;
    }
    function enter(layer, name, duration) {
        if (!layer.definition.states.has(name)) throw Error(`Unknown animation state: ${name}`);
        if (duration > 0) {
            layer.previous = layer.current;
            layer.previousTime = layer.time;
            layer.fade = 0;
            layer.fadeDuration = duration;
        } else layer.previous = null;
        layer.current = name;
        layer.time = 0;
    }
    const api = {
        setFloat(name, value) {set(name, value, 'float');},
        setInteger(name, value) {set(name, value, 'int');},
        setBool(name, value) {set(name, value, 'bool');},
        setTrigger(name) {set(name, true, 'trigger');},
        getParameter(name) {if (!Object.hasOwn(values, name)) throw Error('Unknown parameter'); return values[name];},
        play(name, blendTime=0, layerIndex=0) {enter(getLayer(layerIndex), name, blendTime);},
        setLayerWeight(index, weight) {const l=getLayer(index); l.weight=l.targetWeight=weight; l.weightRate=0;},
        blendLayerWeight(index, target, duration) {const l=getLayer(index); if (!(duration>0)) return api.setLayerWeight(index,target); l.targetWeight=target; l.weightRate=(target-l.weight)/duration;},
        getStateInfo(index=0) {const l=getLayer(index); return {state:l.current, time:l.time, transitioning:l.previous!==null, weight:l.weight};},
        update(dt, outPose, onEvent) {
            if (!Number.isFinite(dt) || dt < 0 || outPose?.boneCount !== rig.jointCount) throw Error('Invalid graph update');
            resetPoseInto(rig, outPose);
            for (const layer of layers) {
                const definition = layer.definition;
                if (layer.weightRate) {
                    const next=layer.weight+layer.weightRate*dt;
                    if ((layer.weightRate>0 && next>=layer.targetWeight) || (layer.weightRate<0 && next<=layer.targetWeight)) {
                        layer.weight=layer.targetWeight; layer.weightRate=0;
                    } else layer.weight=next;
                }
                const state = definition.states.get(layer.current), motion=layer.motions.get(layer.current);
                const start=layer.time;
                layer.time += dt * state.speed;
                dispatchEvents(state,start,layer.time,motion.duration,state.loop,onEvent);
                let chosen=null;
                for (const t of definition.any) if (t.to!==layer.current && eligible(t,layer,state,motion,values)) {chosen=t;break;}
                for (const t of definition.transitions) if (t.from===layer.current && eligible(t,layer,state,motion,values) && (!chosen || t.priority>chosen.priority)) chosen=t;
                if (chosen) {
                    enter(layer,chosen.to,chosen.duration);
                    for (const c of chosen.conditions) if (graph.parameters[c.param].type==='trigger') values[c.param]=false;
                }
                const active=definition.states.get(layer.current);
                evaluate(active,layer.motions.get(layer.current),layer.time,toPose);
                if (layer.previous) {
                    const previous=definition.states.get(layer.previous);
                    layer.previousTime+=dt*previous.speed;
                    evaluate(previous,layer.motions.get(layer.previous),layer.previousTime,fromPose);
                    layer.fade+=dt;
                    blendPosesInto(fromPose,toPose,Math.min(1,layer.fade/layer.fadeDuration),toPose);
                    if (layer.fade>=layer.fadeDuration) layer.previous=null;
                }
                if (definition.blendMode==='additive') addPosesInto(outPose,toPose,reference,layer.weight,outPose,layer.mask);
                else blendPosesInto(outPose,toPose,layer.weight,outPose,layer.mask);
            }
            composePoseInto(rig,outPose);
            return outPose;
        }
    };
    function set(name,value,type) {
        if (graph.parameters[name]?.type!==type || (type==='int' && !Number.isInteger(value)) ||
            (type==='float' && !Number.isFinite(value)) || (type==='bool' && typeof value!=='boolean')) throw Error('Invalid graph parameter');
        values[name]=value;
        for (const layer of layers) for (const [stateName, motion] of layer.motions) {
            const tree = layer.definition.states.get(stateName).motion;
            if (tree?.dimension !== 2 || !tree.parameters.includes(name)) continue;
            motion.weights.fill(0);
            for (const selected of blendSpaceWeights(tree, values[tree.parameters[0]], values[tree.parameters[1]]))
                motion.weights[selected.point.clip] = selected.weight;
        }
    }
    function getLayer(index) {if (!Number.isInteger(index) || !layers[index]) throw Error('Invalid layer index'); return layers[index];}
    return api;
}
function eligible(t,layer,state,motion,values) {
    if (layer.previous && t.interruptionSource==='none') return false;
    if (t.hasExitTime && layer.time/motion.duration < t.exitTime) return false;
    for (const c of t.conditions) if (!conditionMatches(c,values)) return false;
    return true;
}
