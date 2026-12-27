const MIB = 1048576;
export function formatViewportMemory(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    return bytes < MIB ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / MIB).toFixed(2)} MiB`;
}
export function formatViewportStats(frameTimeMs, meshDraws, totalDraws, triangles, gpuBytes, heap) {
    const count = value => Number.isSafeInteger(value) && value >= 0 ? String(value) : '—';
    return {
        fps: frameTimeMs > 0 ? (1000 / frameTimeMs).toFixed(1) : '—',
        draws: `${count(meshDraws)}/${count(totalDraws)}`,
        triangles: count(triangles),
        vram: formatViewportMemory(gpuBytes),
        heap: heap && Number.isFinite(heap.usedJSHeapSize) && Number.isFinite(heap.totalJSHeapSize)
            ? `${formatViewportMemory(heap.usedJSHeapSize)}/${formatViewportMemory(heap.totalJSHeapSize)}` : 'N/D'
    };
}
