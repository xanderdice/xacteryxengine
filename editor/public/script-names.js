// Script filenames and inspector labels share one naming policy.
export function scriptFilename(name) {
    return name.replace(/(?:\.js)+$/i, '') + '.js';
}

export function scriptClassName(filename) {
    const base = filename.replace(/(?:\.js)+$/i, '');
    const words = base.replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .split(/[^A-Za-z0-9$]+/).filter(Boolean);
    const name = words.map(word => word[0].toUpperCase() + word.slice(1)).join('');
    return /^[A-Za-z_$]/.test(name) ? name : 'Script' + name;
}

export function scriptExportedClass(source) {
    const named = /\bexport\s+default\s+class\s+(?!extends\b)([A-Za-z_$][\w$]*)\b/.exec(source);
    const other = /\bclass\s+(?!extends\b)([A-Za-z_$][\w$]*)\b/.exec(source);
    return named?.[1] ?? other?.[1] ?? null;
}

export function scriptInspectorLabel(filename, className) {
    const name = filename?.split('/').pop() || 'Script';
    return className ? `${name} (${className})` : name;
}
