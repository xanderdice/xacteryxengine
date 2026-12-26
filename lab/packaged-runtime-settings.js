// Shared native packaged-runtime fixture. Validated by sceneSettings in Node tests.
export const packagedRuntimeOpticalSettings = {
    environment: {
        background: {type: 'solid', color: [0, .45078578283822346, 1, 0]},
        lighting: {mode: 'ibl', source: 'procedural'}
    },
    rendering: {
        tonemap: 'neutral',
        bloom: {enabled: true},
        streak: {enabled: true},
        autoExposure: {enabled: true},
        grading: {enabled: true},
        lut: {enabled: true}
    },
    volumetricLighting: {enabled: true},
    shadows: {enabled: false}
};
