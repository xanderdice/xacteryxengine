import { assetIdValid } from '../assets/asset-input.js';
const empty = Object.freeze([]);
export const scriptAuthorities = Object.freeze(['shared', 'client', 'server']);

function checkAuthority(authority) {
    if (!scriptAuthorities.includes(authority)) throw Error('Invalid script authority');
}

// Legacy single-asset documents remain readable. New authored bindings carry
// independent parameters and enable flags without serializing executable classes.
export function scriptBindings(component){
    if(!component)return [];
    if(component.bindings!==undefined)return validateScriptBindings(component.bindings);
    return component.asset?[{asset:component.asset,enabled:true,attributes:{}}]:[];
}
export function validateScriptBindings(value){
    if(!Array.isArray(value)||value.length>64)throw Error('Invalid script bindings');
    return value.map(binding=>{
        if(!binding||Object.getPrototypeOf(binding)!==Object.prototype||Object.keys(binding).some(k=>!['asset','enabled','attributes','authority'].includes(k))||!assetIdValid(binding.asset)||typeof binding.enabled!=='boolean')throw Error('Invalid script binding');
        if (Object.hasOwn(binding, 'authority')) checkAuthority(binding.authority);
        const attrs=binding.attributes??{};
        if(!attrs||Object.getPrototypeOf(attrs)!==Object.prototype||Object.keys(attrs).length>64)throw Error('Invalid script attributes');
        const entries=Object.entries(attrs);
        for(const [key,v] of entries)if(!/^[A-Za-z_$][\w$]{0,63}$/.test(key)||['__proto__','constructor','prototype'].includes(key)||!(typeof v==='boolean'||typeof v==='string'&&v.length<=4096||typeof v==='number'&&Number.isFinite(v)))throw Error('Invalid script attribute: '+key);
        // Preserve omission on legacy round trips. The effective default is shared.
        const result = {asset: binding.asset, enabled: binding.enabled, attributes: Object.fromEntries(entries)};
        if (Object.hasOwn(binding, 'authority')) result.authority = binding.authority;
        return result;
    });
}
const attributeTypes = new Set(['number', 'boolean', 'string', 'actant']);
const attributeName = /^[A-Za-z_$][\w$]{0,63}$/;

export function parseScriptAttributesSchema(Type) {
    if (typeof Type !== 'function') throw Error('Expected registered script class');
    const source = Type.attributes ?? {};
    if (!source || Object.getPrototypeOf(source) !== Object.prototype || Object.keys(source).length > 64)
        throw Error('Invalid declarative script attributes');
    const schema = Object.create(null);
    for (const [name, descriptor] of Object.entries(source)) {
        if (!attributeName.test(name) || ['constructor', 'prototype', '__proto__'].includes(name) ||
            !descriptor || Object.getPrototypeOf(descriptor) !== Object.prototype ||
            !attributeTypes.has(descriptor.type)) throw Error('Invalid script attribute schema: ' + name);
        const allowed = descriptor.type === 'number' ? ['type', 'default', 'min', 'max', 'step'] : ['type', 'default'];
        if (Object.keys(descriptor).some(key => !allowed.includes(key))) throw Error('Invalid attribute descriptor: ' + name);
        const fallback = descriptor.type === 'number' ? 0 : descriptor.type === 'boolean' ? false : '';
        const item = { ...descriptor, default: descriptor.default ?? fallback };
        if (item.type === 'number') {
            if (['min', 'max', 'step'].some(key => item[key] !== undefined && (!Number.isFinite(item[key]) || key === 'step' && item[key] <= 0)) ||
                item.min !== undefined && item.max !== undefined && item.min > item.max) throw Error('Invalid numeric attribute bounds: ' + name);
        }
        validateScriptAttributeValue(item, item.default, name);
        schema[name] = Object.freeze(item);
    }
    return Object.freeze(schema);
}

export function validateScriptAttributeValue(descriptor, value, name = 'attribute') {
    if (descriptor.type === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value) ||
            descriptor.min !== undefined && value < descriptor.min ||
            descriptor.max !== undefined && value > descriptor.max) throw Error('Invalid number: ' + name);
    } else if (descriptor.type === 'boolean') {
        if (typeof value !== 'boolean') throw Error('Invalid boolean: ' + name);
    } else if (typeof value !== 'string' || value.length > (descriptor.type === 'actant' ? 128 : 4096)) {
        throw Error('Invalid string: ' + name);
    }
    return value;
}

function resolvedAttributes(schema, overrides) {
    if (!overrides || Object.getPrototypeOf(overrides) !== Object.prototype) throw Error('Invalid script overrides');
    const result = {};
    for (const [key, descriptor] of Object.entries(schema))
        result[key] = validateScriptAttributeValue(descriptor, Object.hasOwn(overrides, key) ? overrides[key] : descriptor.default, key);
    for (const key of Object.keys(overrides)) if (!Object.hasOwn(schema, key)) {
        // Legacy authored attributes remain supported for scripts without a schema.
        if (Object.keys(schema).length) throw Error('Undeclared script attribute: ' + key);
        result[key] = overrides[key];
    }
    return result;
}

// Bind once at scene preparation. Gameplay scripts use actant.animator;
// the graph remains authoritative in the simulation context.
const graphScriptListeners = new WeakMap();
export function bindAnimatorGraphScripts(world) {
    for (const component of world.components.get('animator') ?? empty) {
        const graph = component._animGraph;
        if (!graph || component._scriptGraph === graph) continue;
        let listeners = graphScriptListeners.get(graph);
        if (!listeners) {
            listeners = [];
            graphScriptListeners.set(graph, listeners);
            const update = graph.update.bind(graph);
            graph.update = (dt, pose) => update(dt, pose, (name, value) => {
                for (let i = 0; i < listeners.length; i++) listeners[i](name, value);
            });
        }
        for (const name of ['setFloat', 'setInteger', 'setBool', 'setTrigger', 'play',
            'setLayerWeight', 'blendLayerWeight', 'getStateInfo']) {
            Object.defineProperty(component, name, {value: graph[name].bind(graph), configurable: true});
        }
        Object.defineProperty(component, 'onEvent', {configurable: true, value(callback) {
            if (typeof callback !== 'function') throw Error('Expected animator event callback');
            listeners.push(callback);
            return () => {const index = listeners.indexOf(callback); if (index >= 0) listeners.splice(index, 1);};
        }});
        if (!Object.hasOwn(component.actant, 'animator'))
            Object.defineProperty(component.actant, 'animator', {configurable: true,
                get() {return this.getComponent('animator') ?? null;}});
        component._scriptGraph = graph;
    }
}

// Packaged modules are imported only in the selected simulation context.
export async function registerModuleScripts(registry, entries){
    for(const [id,url] of entries){
        try{const {default:Type}=await import(url.href);registry.register(id,Type,url.href);}
        catch(error){throw Error('Script '+url.href+' · import: '+String(error?.message??error),{cause:error});}
    }
}
// Only constructed on an error; the successful simulation path keeps its cadence.
function scriptFailure(entry,actant,callback,error){
    const file=entry.file??entry.asset??entry.type?.name??'anonymous script';
    return Error(`Script ${file} · Actante ${actant.name} (${actant.guid}) · ${callback}: ${String(error?.message??error)}`,{cause:error});
}
// Scripts are explicit component entries; only script components are visited.
export class Script {
    constructor({ engine, actant, attributes }) {
        this.engine = engine;
        this.actant = actant;
        this.attributes = attributes;
    }
}
export class ScriptSystem {
    constructor(engine, {runtimeRole = engine.runtimeRole ?? 'standalone'} = {}) {
        if (!['standalone', 'client', 'server'].includes(runtimeRole)) throw Error('Invalid script runtime role');
        this.runtimeRole = runtimeRole;
        this.engine = engine;
        this.records = new Map();
        this.types = new Map();
        this.sources = new Map();
        this.disposed = false;
        this.byActant = new Map();
        engine.world.scriptSystem = this;
    }
    allows(authority = 'shared') {
        checkAuthority(authority);
        return this.runtimeRole === 'standalone' || authority === 'shared' || authority === this.runtimeRole;
    }
    register(asset, Type, file = null) {
        if (this.disposed || !assetIdValid(asset) || typeof Type !== 'function') throw Error('Invalid script registration');
        if (this.types.has(asset)) throw Error('Script asset already registered');
        parseScriptAttributesSchema(Type);
        this.types.set(asset, Type);
        if(file!==null)this.sources.set(asset,file);
    }
    unregister(asset) { this.sources.delete(asset);return this.types.delete(asset); }
    clearRegistrations() { this.sources.clear();this.types.clear(); }
    // Explicit preparation before simulation. Never load project source in the ECS.
    prepare(root, {validateOnly=false}={}) {
        if (this.disposed || root.destroyed || root.world !== this.engine.world) throw Error('Invalid script root');
        const plan = [];
        for (const c of this.engine.world.components.get('script') || empty) {
            const bindings=scriptBindings(c);if(!bindings.length)continue;
            let e=c.actant;while(e && e!==root)e=e.parent;
            if (!e) continue;
            if (c.scripts?.length) throw Error('Script already prepared');
            for(const binding of bindings){
                if (!this.allows(binding.authority)) continue;
                const Type=this.types.get(binding.asset);
                if(!Type)throw Error('Script no registrado: '+binding.asset);
                plan.push([c.actant,Type,binding]);
            }
        }
        if (!validateOnly) for (const [actant,Type,binding] of plan) {
            const entry=this.add(actant,Type,binding.attributes,binding.enabled,binding.authority);
            entry.asset=binding.asset;entry.file=this.sources.get(binding.asset);
        }
        return plan.length;
    }
    add(actant, Type, attributes = {}, enabled = true, authority = 'shared') {
        if (!this.allows(authority)) return null;
        if (this.disposed || actant.destroyed || actant.world !== this.engine.world)
            throw Error('Invalid script actant');
        if (typeof Type !== 'function') throw Error('Expected script class');
        const component = actant.getComponent('script') || actant.addComponent('script', { scripts: [] });
        const entry = { type: Type, attributes, enabled, authority };
        actant.updateComponent('script', { scripts: [...(component.scripts || []), entry] });
        return entry;
    }
    remove(actant, entry) {
        const component = actant.getComponent('script');
        if (!component?.scripts?.includes(entry)) return false;
        actant.updateComponent('script', { scripts: component.scripts.filter(s => s !== entry) });
        return true;
    }
    attached(r) {
        return !r.actant.destroyed && r.actant.getComponent('script') === r.component && r.component.scripts?.includes(r.entry);
    }
    active(r) {
        return this.attached(r) && this.allows(r.entry.authority) && r.actant.active && r.component.enabled && r.entry.enabled !== false;
    }
    deactivate(r) {
        if (!r.active) return;
        r.active = false;
        r.elapsed = r.phase = 0;
        try { r.instance.onDisable?.(); } catch(error) { throw scriptFailure(r.entry,r.actant,'onDisable',error); }
    }
    destroy(r) {
        this.records.delete(r.entry);
        const records = this.byActant.get(r.actant);
        if (records) {
            const index = records.indexOf(r);
            if (index !== -1) records.splice(index, 1);
            if (!records.length) this.byActant.delete(r.actant);
        }
        let disabledError;
        try { this.deactivate(r); } catch(error){disabledError=error;}
        try { r.instance.onDestroy?.(); } catch(error){
            const failure=scriptFailure(r.entry,r.actant,'onDestroy',error);
            if(disabledError)throw new AggregateError([disabledError,failure],disabledError.message+'\n'+failure.message);
            throw failure;
        }
        if(disabledError)throw disabledError;
    }
    releaseDetached() {
        for (const r of this.records.values()) if (!this.attached(r)) this.destroy(r);
    }
    sync() {
        this.releaseDetached();
        for (const c of this.engine.world.components.get('script') || empty) {
            for (const entry of c.scripts || empty) {
                if (!this.allows(entry.authority)) continue;
                const existing = this.records.get(entry);
                if (existing) {
                    if (existing.component !== c) throw Error('Script entries cannot be shared between entities');
                    continue;
                }
                if (!c.enabled || !c.actant.active || entry.enabled === false) continue;
                if (typeof entry.type !== 'function') throw Error('Expected script class in script component');
                let instance;
                try {
                    const schema = parseScriptAttributesSchema(entry.type);
                    const attributes = resolvedAttributes(schema, entry.attributes || {});
                    instance = new entry.type({ engine: this.engine, actant: c.actant, attributes });
                }
                catch(error){throw scriptFailure(entry,c.actant,'constructor',error);}
                const updates = typeof instance.onUpdate === 'function';
                if(['initialize','fixedUpdate','update','postUpdate','destroy'].some(name=>typeof instance[name]==='function'))throw Error('Legacy script callbacks unsupported; use onInitialize, onUpdate and onDestroy');
                const hz = entry.type.updateHz??(updates?this.engine.scriptHz:undefined);
                if (hz !== undefined && (!updates || !Number.isFinite(hz) || hz <= 0 || hz > 1 / this.engine.clock.step + 1e-9)) throw Error('Invalid unified script updateHz');
                const record = { entry, component: c, actant: c.actant, instance, updates, interval: hz === undefined ? 0 : 1/hz, elapsed: 0, phase: 0, dt: 0, initialized: false, active: false };
                Object.defineProperty(instance, 'dt', { get: () => record.dt, enumerable: false });
                this.records.set(entry, record);
                let records = this.byActant.get(c.actant);
                if (!records) { records = []; this.byActant.set(c.actant, records); }
                records.push(record);
            }
        }
    }
    matches(record, identifier) {
        if (identifier === undefined) return true;
        const entry = record.entry;
        if (identifier === entry.type || identifier === entry.asset || identifier === entry.type.name) return true;
        if (typeof identifier !== 'string') return false;
        const file = entry.file?.split(/[\\/]/).pop();
        return file === identifier || file?.replace(/\.js$/i, '') === identifier;
    }
    getScript(actant, identifier) {
        if (actant.destroyed) return null;
        for (const record of this.byActant.get(actant) || empty)
            if (this.active(record) && this.matches(record, identifier)) return record.instance;
        return null;
    }
    getScripts(actant, identifier) {
        const result = [];
        if (actant.destroyed) return result;
        for (const record of this.byActant.get(actant) || empty)
            if (this.active(record) && this.matches(record, identifier)) result.push(record.instance);
        return result;
    }
    setAttribute(actant, asset, key, value) {
        if (typeof key !== 'string' || !attributeName.test(key)) throw Error('Invalid script attribute key');
        for (const record of this.byActant.get(actant) || empty) {
            if (!this.active(record) || record.entry.asset !== asset) continue;
            const schema = parseScriptAttributesSchema(record.entry.type);
            if (!Object.hasOwn(schema, key)) throw Error('Undeclared script attribute: ' + key);
            validateScriptAttributeValue(schema[key], value, key);
            record.instance.attributes[key] = value;
            record.instance.onAttributeChanged?.(key, value);
            return true;
        }
        throw Error('Active script not found');
    }
    resolveActant(guid) { return this.engine.world.guids.get(guid) ?? null; }
    step(dt) {
        if (this.disposed) return;
        if(!Number.isFinite(dt)||dt<=0)throw Error('Invalid script simulation step');
        this.sync();
        for (const r of this.records.values()) {
            if (!this.active(r)) { this.deactivate(r); continue; }
            if (!r.initialized) {
                r.initialized = true;
                try { r.instance.onInitialize?.(); } catch(error){throw scriptFailure(r.entry,r.actant,'onInitialize',error);}
            }
            if (!this.active(r)) { this.deactivate(r); continue; }
            if (!r.active) {
                r.active = true;
                try { r.instance.onEnable?.(); } catch(error){throw scriptFailure(r.entry,r.actant,'onEnable',error);}
            }
            if (this.active(r)) {
                if (r.updates) {
                    r.elapsed += dt;
                    r.phase += dt;
                    if (r.phase + 1e-9 >= r.interval) {
                        r.dt = r.elapsed;
                        r.elapsed = 0;
                        r.phase = r.interval ? Math.max(0, r.phase - r.interval) : 0;
                        const world=this.engine.world,previous=world.scriptDelta;
                        world.scriptDelta=r.dt;
                        try { r.instance.onUpdate(); }
                        catch(error){throw scriptFailure(r.entry,r.actant,'onUpdate',error);}
                        finally { world.scriptDelta=previous; }
                    }
                }
            }
            if (!this.active(r)) this.deactivate(r);
        }
        this.releaseDetached();
    }
    clear({detach=false}={}) {
        const errors = [];
        for (const r of this.records.values()) {
            try { this.destroy(r); } catch (err) { errors.push(err); }
        }
        // Stop discards all runtime entries, including those reparented outside the checkpoint.
        if (detach) for (const c of this.engine.world.components.get('script') || empty) {
            if (c.scripts?.length) c.actant.updateComponent('script',{scripts:[]});
        }
        if (errors.length) throw new AggregateError(errors, 'Script disposal failed: '+errors.map(error=>error.message).join('\n'));
    }
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        try { this.clear(); } finally { this.clearRegistrations(); this.byActant.clear(); if (this.engine.world.scriptSystem === this) this.engine.world.scriptSystem = null; }
    }
}
