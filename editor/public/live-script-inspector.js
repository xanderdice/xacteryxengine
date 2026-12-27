import {t} from './i18n.js';

// Presentation is retained between samples. Only a change of selected script
// structure recreates controls; focus and typed drafts survive ordinary polls.
export class LiveScriptInspector {
    constructor(host, commit, schema, actants) {
        this.host = host;
        this.commit = commit;
        this.schema = schema;
        this.actants = actants;
        this.signature = '';
        this.values = new Map();
    }
    dispose() { this.host.remove(); this.values.clear(); }
    update(inspection) {
        const scripts = inspection?.actant?.scripts ?? [];
        const signature = JSON.stringify(scripts.map(script => [script.asset, Object.keys(script.attributes), Object.keys(script.state)]));
        if (signature !== this.signature) {
            this.signature = signature;
            this.host.replaceChildren();
            this.values.clear();
            const heading = document.createElement('p');
            heading.textContent = t('Valores en vivo (no se guardan al detener)');
            this.host.append(heading);
            for (const script of scripts) this.buildScript(script);
        }
        for (const script of scripts) {
            for (const [key, value] of Object.entries(script.attributes)) {
                const input = this.values.get(`${script.asset}:attribute:${key}`);
                if (!input || document.activeElement === input) continue;
                const next = String(value);
                if (input.type === 'checkbox') input.checked = !!value;
                else if (input.value !== next) input.value = next;
            }
            for (const [key, value] of Object.entries(script.state)) {
                const node = this.values.get(`${script.asset}:state:${key}`);
                if (!node) continue;
                const next = Array.isArray(value) ? JSON.stringify(value) : String(value);
                if (node.textContent !== next) node.textContent = next;
            }
        }
    }
    buildScript(script) {
        const section = document.createElement('section');
        section.className = 'component';
        const heading = document.createElement('h3');
        heading.className = 'component-heading';
        heading.textContent = script.className || script.asset;
        section.append(heading);
        const body = document.createElement('div');
        body.className = 'component-body';
        section.append(body);
        const schema = this.schema(script.asset) ?? {};
        for (const [key, value] of Object.entries(script.attributes)) {
            const descriptor = schema[key] ?? {type:typeof value};
            const row = document.createElement('label');
            const label = document.createElement('span');
            label.textContent = key;
            let input;
            if (descriptor.type === 'actant') {
                input = document.createElement('select');
                for (const [guid, name] of [['', '(Ninguno)'], ...this.actants()]) {
                    const option = document.createElement('option');
                    option.value = guid;
                    option.textContent = name;
                    input.append(option);
                }
            } else {
                input = document.createElement('input');
                input.type = descriptor.type === 'number' ? 'number' : descriptor.type === 'boolean' ? 'checkbox' : 'text';
                if (input.type === 'number') {
                    input.step = descriptor.step ?? 'any';
                    if (descriptor.min !== undefined) input.min = descriptor.min;
                    if (descriptor.max !== undefined) input.max = descriptor.max;
                }
            }
            input.disabled = !script.enabled;
            input.onchange = async () => {
                if (input.type === 'number' && (!input.validity.valid || !Number.isFinite(input.valueAsNumber))) return;
                const next = input.type === 'checkbox' ? input.checked : input.type === 'number' ? input.valueAsNumber : input.value;
                input.disabled = true;
                try { await this.commit(script.asset, key, next); }
                catch (error) { console.error('Live script attribute:', error); }
                finally { input.disabled = !script.enabled; }
            };
            row.append(label, input);
            body.append(row);
            this.values.set(`${script.asset}:attribute:${key}`, input);
        }
        const title = document.createElement('h4');
        title.textContent = t('Estado de ejecución (solo lectura)');
        body.append(title);
        if (!Object.keys(script.state).length) {
            const empty = document.createElement('p');
            empty.textContent = t('Sin variables internas');
            body.append(empty);
        }
        for (const key of Object.keys(script.state)) {
            const row = document.createElement('div');
            const label = document.createElement('span');
            label.textContent = `${key}: `;
            const value = document.createElement('span');
            row.append(label, value);
            body.append(row);
            this.values.set(`${script.asset}:state:${key}`, value);
        }
        this.host.append(section);
    }
}
