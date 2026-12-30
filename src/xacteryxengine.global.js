// Optional classic-script entry point. Native ES modules remain the source of truth.
// Wait for xacteryxengineReady before using the constructor or module exports.
globalThis.xacteryxengineReady ??= import('./engine.js').then(api => {
    globalThis.xacteryxengine = api.xacteryxengine;
    return api;
});
