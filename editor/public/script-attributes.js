// Static metadata reader. It never evaluates project JavaScript.
// Only literal object descriptors are accepted; dynamic declarations are ignored.
export function extractDeclaredScriptAttributes(sourceCode) {
    if (typeof sourceCode !== 'string') throw Error('Expected script source');
    const tokens = [];
    const pattern = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|[^\s]/gy;
    let position = 0;
    while (position < sourceCode.length) {
        pattern.lastIndex = position;
        const match = pattern.exec(sourceCode);
        if (!match) return {};
        position = pattern.lastIndex;
        if (!/^\s|^\/\//.test(match[0]) && !match[0].startsWith('/*')) tokens.push(match[0]);
    }
    const literal = token => {
        if (token === 'true') return true;
        if (token === 'false') return false;
        if (/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return Number(token);
        if (token?.startsWith('"')) return JSON.parse(token);
        if (token?.startsWith("'")) return token.slice(1,-1).replace(/\\(['\\])/g,'$1');
        throw Error('Nonliteral script attribute');
    };
    let index = tokens.findIndex((token, i) => token === 'static' && tokens[i+1] === 'attributes' && tokens[i+2] === '=' && tokens[i+3] === '{');
    if (index < 0) return {};
    index += 4;
    const schema = {};
    try {
        while (tokens[index] !== '}') {
            const name = literalKey(tokens[index++]);
            if (!/^[A-Za-z_$][\w$]{0,63}$/.test(name) || ['__proto__','constructor','prototype'].includes(name)) throw Error('Invalid name');
            if (tokens[index++] !== ':' || tokens[index++] !== '{') throw Error('Invalid descriptor');
            const descriptor = {};
            while (tokens[index] !== '}') {
                const key = literalKey(tokens[index++]);
                if (!['type','default','min','max','step'].includes(key) || tokens[index++] !== ':') throw Error('Invalid descriptor key');
                const sign = tokens[index] === '-' ? tokens[index++] : '';
                descriptor[key] = literal(sign + tokens[index++]);
                if (tokens[index] === ',') index++;
                else if (tokens[index] !== '}') throw Error('Invalid descriptor separator');
            }
            index++;
            if (!['number','boolean','string','actant'].includes(descriptor.type)) throw Error('Invalid type');
            if (descriptor.type !== 'number' && ['min','max','step'].some(key => key in descriptor)) throw Error('Invalid bounds');
            const fallback = descriptor.type === 'number' ? 0 : descriptor.type === 'boolean' ? false : '';
            descriptor.default ??= fallback;
            if (typeof descriptor.default !== (descriptor.type === 'actant' ? 'string' : descriptor.type)) throw Error('Invalid default');
            if (descriptor.type === 'number' && (!Number.isFinite(descriptor.default) || ['min','max','step'].some(key => descriptor[key] !== undefined && (!Number.isFinite(descriptor[key]) || key === 'step' && descriptor[key] <= 0)) || descriptor.min !== undefined && descriptor.max !== undefined && descriptor.min > descriptor.max || descriptor.min !== undefined && descriptor.default < descriptor.min || descriptor.max !== undefined && descriptor.default > descriptor.max)) throw Error('Invalid numeric descriptor');
            schema[name] = descriptor;
            if (tokens[index] === ',') index++;
            else if (tokens[index] !== '}') throw Error('Invalid attribute separator');
        }
        return schema;
    } catch { return {}; }
}
function literalKey(token) {
    if (/^[A-Za-z_$][\w$]*$/.test(token ?? '')) return token;
    if (token?.startsWith('"')) return JSON.parse(token);
    if (token?.startsWith("'")) return token.slice(1,-1);
    throw Error('Invalid literal key');
}
