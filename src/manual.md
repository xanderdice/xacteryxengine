# Xactora Engine — Programming Manual

**API reference for 0.10.163** · [Visibility and world grid](../docs/OCCLUSION.md) · [README](../README.md) · [Architecture](../docs/ARCHITECTURE.md) · [Editor](../docs/EDITOR.md) · [Asset formats](../docs/ASSETS.md) · [Performance](../docs/PERFORMANCE.md)

This manual is written for JavaScript developers integrating Xactora into games, interactive websites and tools, with or without the visual editor. It documents the current application entry, runtime lifecycle, scene and material contracts, resource handling, graphics configuration and public exports. The field tables and member inventory at the end were regenerated from the current source rather than copied from historical line numbers. Scene `metadata` is an optional plain object opaque to the runtime; authoring applications own their metadata contracts and migration. The source validators remain authoritative; an exported implementation detail is not necessarily a supported high-level application operation.

## 1. Installation and deployment

Use a WebGPU-capable browser in a secure context (localhost or HTTPS). Node.js 20+ is required only for local tooling. The core does not require installing npm packages. From the repository root:

```sh
npm run build
npm start
```

Open `http://127.0.0.1:8918/editor/`. On Windows, `START.bat` starts the local server and opens the editor; `START.bat` ensures the compiled engine and editor are current. On other supported hosts run `npm run build` then `npm start`.

The canonical source entry is `src/index.js`. The generated ES module is `build/xactora-engine.min.js`. It also carries Worker entry points. Do not load it as a classic script. Preserve same-origin Worker URLs and correct JavaScript MIME types. Production games can be served as static files; the local editor project service is not a public web server. Do not expose it to the internet. Some optional Worker facilities depend on browser capabilities and cross-origin isolation (COOP/COEP); the local server supplies the headers. Do not disable security policies to bypass errors. A secure context alone does not guarantee GPU support.

The source ZIP excludes generated builds, screenshots and user projects. There is currently no public npm installation contract. The project license must be selected by its owner before public redistribution or use rights can be asserted.

## 2. Runtime lifecycle

Prefer `openProjectGame(canvas, manifestURL, options)`. It validates a v2 package, initializes the engine, opens the authoritative scene and resolves asset ownership. The returned object is a game session, not a second engine.

```js
import { openProjectGame } from './src/index.js';

const game = await openProjectGame(document.querySelector('canvas'),
    new URL('./game.json', import.meta.url), {
        allowProjectScripts: true // Trust only code you control.
    });
try {
    await game.play();
    await game.waitForPresentation();
    console.log(game.presentation());
    await game.pause();
    await game.step();
} finally {
    await game.dispose();
}
```

For long-lived applications, keep the session until the user closes the game. Start audio in response to a user gesture when required by the browser (`game.engine.audio.unlock()`). Do not concurrently call load, edit, pause and disposal operations. Await transitions. After disposal, create a new session rather than reusing a closed engine.

| Session API | Contract |
| --- | --- |
| `engine`, `manifest`, `running` | Owned engine, validated manifest, current run state. |
| `play()`, `pause()`, `step()` | Resume, pause or advance a paused authoritative session. |
| `load(name)` | Switch to a scene listed by the package, with managed resources. |
| `presentation()` | Snapshot of output/internal sizes, camera, scene render state and submission counters. |
| `waitForPresentation({after=0, timeoutMs=15000, signal})` | Wait for a newer submission and its queue completion; not a display FPS measurement. |
| `inspectorTargets`, `inspectActant(guid)` | Read admitted authoritative targets and their current state. |
| `editActant(guid, patch)`, `editActants(entries)` | While paused, validate supported TRS/enabled edits as a batch. Not a general topology/component mutation API. |
| `playAudio(actant)` | Play an admitted audio target while the scene is running. |
| `imageURL(id, signal)` | Resolve a HUD image; release the returned handle when no longer used. |
| `dispose()` | Await release of the session, Worker and owned resources. |

Options include `allowProjectScripts` (default false), `systems` (`scripts`, `physics`, `animation`, `camera`, `audio`), `source`, `createEngine` and `onError`. Systems default to enabled. A custom source requires scripts disabled; trust packaged scripts explicitly, since a Worker is not a security sandbox for arbitrary code. Use the standard loader rather than manually building a parallel simulation. See [API](../docs/API.md).

## 3. Your first procedural scene

The native laboratory includes a complete valid recipe, [`proceduralSource()`](../lab/procedural-source.js). The [README quick start](../README.md#first-scene-without-the-editor) provides HTML and an external module that can be served by the local server. This is the smallest supported path without an authored project:

```js
import { openProjectGame } from '../src/index.js';
import { proceduralSource } from './procedural-source.js';

const game = await openProjectGame(document.querySelector('canvas'), null, {
    source: proceduralSource(),
    systems: { scripts: false, physics: false, audio: false }
});
await game.play();
```

These paths assume a module under `lab/`. The source provider supplies a v2 manifest, `readScene` and `readAsset`; this recipe uses built-in `box`, `sphere` and `matte` handles. For real assets use the exported package so identities, metadata, resource dependencies and disposal are managed together.

A scene v2 document has `version: 2`, `coordinates: 'LH-Y-up-Z-forward'`, `origin`, `root`, `entities` and `settings`. Each entity record uses `resource_id`, `name`, `enabled`, `parent`, `children`, `position`, `rotation`, `scale` and `components`; optional tags, GLB node indices and imported matrices are validated by the scene codec. The root is a persistent GUID/key and parent-child references must agree. The authored schema limits depth and record count (see `sceneLimits`); synthetic virtual-list sizes are not ECS capacity claims. Coordinates are left-handed: +X right, +Y up, +Z forward. Local rotation angles are radians; use consistent world units (normally metres). Light/camera field units are defined by their respective implementations. Use `sceneSettings()` to obtain validated defaults, and `validateSceneComponent`/`validateSceneComponents` for component validation. Never reuse a destroyed runtime identity.

## 4. Architecture and timing

Each engine instance has one authoritative simulation Clock in its Worker. Scripts, physics, animation and enabled camera systems advance there; the main thread owns input, visual projection, GPU resources and bounded asynchronous rendering. Presentation uses `requestAnimationFrame`. Configurable FPS is a ceiling, not a guarantee. A slow GPU alone should not slow gameplay, and old presentations can be skipped. CPU saturation, browser suspension or device loss can still prevent real-time progression. No secondary local gameplay World or editor-only renderer should be added.

Use `game.presentation()` and `engine.framePipelineReport()` to distinguish submissions, completions, in-flight work, skips and simulation debt. `engine.setFPS(fps)` sets the presentation ceiling (zero means no engine-specific limit); the package sets `physicsHz` and `scriptHz`. `engine.setTimeScale(scale)` must be called before opening the Worker scene. Keep transitions serialized and handle reported errors. Do not set time scale or start an independent timer to compensate for missed rendering deadlines.

## 5. Scripts and Actants

Create a JavaScript asset, attach its Script component and configure its binding attributes. The trusted exported package resolves the module name `xactora`.

```js
import { Script } from 'xactora';

export default class Spin extends Script {
    onInitialize() {
        this.speed = this.attributes.speed ?? 1;
    }
    onUpdate() {
        this.actant.transform.rotateAt(0, this.speed, 0);
    }
}
```

| Callback / context | Meaning |
| --- | --- |
| `onInitialize()` | Initialize script instance. |
| `onEnable()` / `onDisable()` | Active-state transitions. |
| `onUpdate()` | Script tick; no positional delta argument. |
| `onDestroy()` | Lifecycle cleanup. |
| `this.actant` | Owned logical Actant. |
| `this.engine` | Worker-side gameplay API. |
| `this.attributes` | Declared script binding attributes. |
| `this.dt` | Simulation delta for the callback, not display-frame duration. |

`Transform.setPosition`, `setRotation`, `setScale` assign local TRS; `moveAt`, `rotateAt`, `scaleAt` take per-second rates and apply the active simulation delta internally. Do not pass `this.dt` as a rate. `Actant.active` includes ancestor activation while `enabled` is the local setting. Use `setEnabled`, component APIs and hierarchy methods to preserve revision and lifecycle behavior. The main rendering projection is not the place to implement gameplay. For dynamic bodies and characters use the physics API under Worker authority rather than overwriting transforms. `Physics` supports character movement and jump, ray/sphere queries, and applicable impulse/torque operations; collider/body constraints are validated. Angular motion has shape restrictions. Lower-level joint and mesh-cooking utilities are not all exposed as authored inspector components.

For paused authoring, use the admitted targets instead of mutating the main projection:

```js
await game.pause();
const target = game.inspectorTargets.find(a => a.name === 'Cube');
if (target) {
    const after = game.presentation().submitted;
    await game.editActant(target.guid, { position: [0, 1, 3] });
    await game.waitForPresentation({ after });
}
await game.play();
```

### Network authority

Each Script binding accepts `authority`. The Inspector exposes Shared, Client and Server. Omitting the field preserves the original document and means `shared` at execution. A standalone ScriptSystem runs all three. A client runs client and shared bindings. A server runs server and shared bindings. Set `runtimeRole` on the runtime or in the second argument to `new ScriptSystem(engine, {runtimeRole})`. The filter runs before registration lookup. Only register trusted classes for the selected role.

`sanitizeSceneForClient(scene)` returns `{document, clientScriptAssets, serverScriptAssets}`. The source stays intact. Server-only bindings, their serialized attributes, empty Script components and matching script assets are removed from the copy. `collectAuthorityAssets(scene)` also accepts an array of scene and prefab documents. An asset cannot be both private and downloadable in a single selection. Keep secrets out of names, metadata, visible components and client attributes.

Play and the project build use the client copy. In a split project, client script dependencies must be statically imported and registered. Private script IDs appear in the trusted project build result under `authority`, outside the downloadable game. Inspect the same split for a deployment with `node --experimental-vm-modules tools/build.js --authority Main.json Enemy.prefab.json`. This command prints the private inventory when a split exists. The ordinary engine build remains unchanged.

#### Headless host

Use an application-owned HTTP(S) server. Keep server source, dependencies and the original scene outside its static file root. This example uses the default player motor and a game-provided admission check.

```js
import {AuthorityServer} from './src/net/authority-server.js';
import {attachAuthorityWebSocket} from './src/net/ws-server.js';

export async function startRoom(http, scene, registerScripts, origin, authorize) {
    const room = await AuthorityServer.open(scene, {
        fixedHz: 60, snapshotHz: 20, registerScripts,
        playerRender: {enabled: true, mesh: 'box', material: 'matte', mobility: 'dynamic'}
    });
    const detach = attachAuthorityWebSocket(http, room, {path: '/play', origin, authorize});
    room.start();
    return () => {
        detach();
        room.close();
    };
}
```

Use a v2 scene with active identity root and fixed world origin. Supply animationAssets from the scene projection for animated rigs. Each pose belongs to an Actant GUID. The room runs the same headless simulation endpoint and Clock as a local Worker. For deterministic hosts call `room.step()` once per fixed tick instead of starting the timer. Connections receive fresh player GUIDs. Each peer has a SimulationInput, an eight-command queue and an independent delta base. A tick consumes at most one command. Excessive bursts collapse to the latest intent. Missing input means neutral axes, with gravity still active. The server never accepts client transforms, simulation duration or speed.

Default movement uses world X/Z, speed 4 m/s, normalized diagonals, jump on button bit 0 and ground at Y=0. Use the same deterministic `movement(position, velocity, input, dt, speed)` function on both peers for custom movement. Use `constrain(peer, dt, engine)` on the server to resolve game-specific collision and movement rules in `peer.position` and `peer.velocity`. The built-in player motor does not automatically sweep scene colliders. Use TLS and a synchronous `authorize(request)` check for deployed games. Origin filtering alone cannot authenticate a player.

#### Browser client

```js
import {NetworkSession} from './build/xactora-engine.min.js';

export function joinRoom(renderer, assets, input, url, registerScripts) {
    return new NetworkSession({renderer, assets, input, registerScripts}).connect(url);
}
```

Prepare renderer-owned resources in the assets Map before connecting, including the player mesh and material. Register client and shared classes synchronously from trusted modules. The session never imports code from a packet. Use a dedicated presentation world. Call `session.update(now)` with monotonic milliseconds before submitting the render frame. The network session supplies mirrors to the renderer. The application owns camera selection and drawing. A static export does not start a server or connect automatically. Use `session.close()` to retire the mirrors, release scripts and close the socket.

For a deterministic transport, provide `send(bytes, length)`, forward the valid prefix synchronously to `receive(bytes, length)`, and use `session.step({moveX, moveZ, buttons, yaw, pitch})` at the negotiated cadence. Return false on backpressure. Buffers are borrowed until send returns. Use `session.localPlayerGuid` for the local mirror. Client prediction defaults to 128 pending inputs and a 0.02 m tolerance. Unacknowledged slots are replayed with the same fixed step after a correction. Visual offsets decay independently of simulation. Configure `prediction: {movement, tolerance, capacity}` as needed. Remote translations interpolate between the last two accepted snapshots. On topology changes the interpolation history is reset.

The little-endian wire format uses a 16-byte common header, a 25-byte input body, and a 13-byte snapshot prefix before the full or delta payload. The payload preserves the endpoint's matrix and pose layout and appends three velocity floats per player in roster order. Control frames carry UTF-8 scene and topology descriptors only on admission or structural changes. Snapshots use binary data exclusively. Missing delta bases require a full snapshot. The host forces periodic keyframes and limits snapshot traffic per client to a token budget of 512 KiB/s by default, with capacity for one complete snapshot. Maximum snapshot size is 2 MiB. Handshake and topology messages are limited to 8 MiB each. WebSocket delivery creates platform-owned messages and a byte view at the browser boundary.

## 6. Engine-level integration and resources

For Gaussian captures, call `const room = await engine.loadSOG(url)`. Assign `{...room.component}` to a scene node's `components.gaussianSplat` and register `assets.set(room.id, room)` before opening the scene. Call `room.destroy()` after the last consuming scene closes. See [the complete example](../docs/GAUSSIAN_SPLAT.md#loading-from-javascript).

`Engine` and `xactoraengine` refer to the same class. `await Engine.create(canvas, options)` initializes WebGPU. `await engine.openScene(scene, options)` establishes a Worker session with the required asset map; it is a lower-level alternative to `openProjectGame`. `start`, `pause`, `closeScene` and `dispose` operate on this authority. Do not open another session before the previous one closes, or admit active local Actants alongside it. `engine.loadGLB(input, options)` prepares an inactive recipe; it does not spawn independent active gameplay objects. `applySceneGraphics(before, after)` supports validated graphics-only edits in a paused authoring session; it is not a physics/script editing route.

### GLB scene bindings

Static, skinned and morph geometry uses `components.render`. A mesh handle has the form `<glbId>:mesh:<index>`. The root `components.animator.asset` points to the GLB. Set `clip` to the zero-based source clip index. Child Actants carry their original `glbNode` index for joint and receiver binding. Authored children can be attached to bones. Scenes and prefabs reject unknown node fields. Reimport closed instances with the previous editor before upgrading.

The Worker receives logical handles, skeletons, clips and morph tracks. World matrices, skin palettes and morph weights are keyed by Actant GUID and published in transferable buffers. The renderer owns the mesh outputs and their retirement.

### Static GLB lightmaps

`settings.lightmapping.bakedLightmaps` maps each registered WGLM package to its source GLB. For example,

```json
{
  "settings": {
    "lightmapping": {
      "bakingLights": "autobake",
      "bakedLightmaps": {
        "asset-00000000-0000-4000-8000-000000000001": "asset-00000000-0000-4000-8000-000000000002"
      }
    }
  }
}
```

The map defaults to an empty object. Both IDs must be valid and distinct. Only one package can be active for a GLB in a scene. Play and export verify the GLB SHA-256 against the package. Rebuild the package after changing the GLB. Receivers require rigid, static geometry, with no animator on the branch and no dynamic render mobility. The package supplies the atlas and rectangle per source node and primitive. Moving a receiver away from its baked placement invalidates its chart.

GLB 2.0 imports support validated asset identities, partial range loading when the source can be safely sought, full-response fallback, derived mesh/material metadata, compatible compressed textures and asynchronous resource preparation. Preserve source asset identity and references; `.mat` is authoritative for material values. Prefab instances need fresh identities. A `game.json` package contains selected scenes, registry, settings and required script/asset declarations. Preserve all generated files and paths when hosting; use proper Range responses and stable strong ETags for partial loading. Do not keep recoverable binary data permanently in JS heap merely to avoid I/O, nor read files per frame.

`engine.memoryReport()` distinguishes heap hints, CPU source/scratch categories and GPU-accounted bytes. `gpuTrackedBytes` is not the process's physical VRAM, and the browser heap is not total RAM. Categories may overlap: do not sum them indiscriminately. GPU resources are retired safely after queued use; always dispose the owning session. Optional effects use shared budget admission and can fall back safely.

## 7. Rendering, lighting and quality

Use the scene schema for visual settings and project runtime settings for presentation. The editor uses the same schemas; do not invent a second configuration store.

| System | Configuration and limitations |
| --- | --- |
| PBR | Metallic-roughness and supported specular-glossiness materials, normal/ORM/AO/emissive/specular maps, unlit and alpha modes. Not every glTF extension is supported. |
| Environment | `environment.background` and `environment.lighting` may use distinct sources. HDR/LDR panoramas, six-face cubemaps, and compatible videos; independent IBL requires a static asset. The Editor filters PNG/JPG/WebP panoramas to 2:1 by reading image dimensions; six-face cubemap raster images must be square. Choosing a background image from solid mode switches to image mode and retains its asset ID. |
| Atmosphere | `environment.atmosphere`: `sunSource` selects the first active directional light or independent manual angles. `visualPreset` controls artistic optical values; `processPreset` controls bake cost and cadence. `hazeEnabled` shares the fog/volume medium. See the atmosphere guide below. |
| Lighting | Directional/point/spot, clustered local lights, lightmap/probe infrastructure, screen-space indirect light (`globalIllumination`) and `volumetricLighting`. Authored `lightProbe` volumes are supported in scene documents and in the Editor; `setEnvironmentProbes` remains available for lower-level integrations. |
| Shadows | Scene `shadows` and per-light shadow properties, cascades, PCF/PCSS choices and mobility/caching. |
| Post | `rendering` contains tone mapping, exposure, AO, bloom, streak, flare, vignette, auto-exposure, grading, LUT, AA and sharpen. Use manual preset to edit fields marked manual. |
| AO | Horizon or SSAO; compact RG16Float stores AO and depth, not unused channels. |
| Temporal AA | `rendering.aa.enabled: true`, `mode: 'temporal'`. Camera-only reprojection and output-grid reconstruction when admitted. Stationary reduced-resolution frames accumulate footprint-weighted raster samples; moving frames retain the existing reconstruction. Incompatible dynamic/transparent content and editor helpers can cause spatial fallback. Budget pressure can use internal-grid history instead; that is TAA plus spatial scaling, not output-grid temporal reconstruction. |
| Geometry | Instancing, frustum/Hi-Z, LOD, impostors, spatial streaming and optional command bundles. Bundle admission is an experimental low-level renderer control; the default remains disabled. |

`engine.setQuality(profile)` accepts `auto`, `performance`, `balanced`, `realistic`, `manual`. Subsystem presets may inherit `global`. `applyPresentationQuality(engine, settings)` applies the shared package presentation contract. `resolution` sets the output size or null for automatic sizing; `resolutionScale` is the internal dimension multiplier, not the fraction of pixels. `0.70710678` uses about half the pixels, `0.5` about a quarter. `minResolutionScale` sets the adaptation floor. The editor and packaged game use the same project presentation settings, without a separate viewport quality ceiling. Project presentation edits update the active viewport without reloading the scene. Automatic output size follows each canvas; adaptive decisions are evaluated independently in each session. `adaptResolution`, `adaptShadows`, `adaptLOD`, `adaptPost` opt in/out of specific adaptive changes; authored values are preserved and manual effect presets are respected. Profiles do not guarantee a particular FPS on a device.

### Processing and content presets

Every scalable group defaults to `processPreset: 'global'`. The project owns `quality`. An explicit budget applies to its group within the shared resource limits. Where offered, `auto` uses device hints and `manual` exposes the controls marked by the schema. Each post effect has its own object, including `rendering.ao` and `rendering.bloom`. The runtime method `postprocessing.setProcessPreset(name, effect)` accepts an optional effect name.

```js
const settings = sceneSettings({
    environment: {
        atmosphere: {enabled:true, visualPreset:'cinematic', processPreset:'performance'},
        weather: {enabled:true, weatherPreset:'rain', processPreset:'manual', rainCount:600},
        wind: {enabled:true, processPreset:'global'}
    },
    rendering: {
        ao: {enabled:true, mode:'horizon', processPreset:'balanced'},
        bloom: {enabled:true, processPreset:'manual', intensity:0.2},
        geometryLOD: {processPreset:'global'}
    }
});
```

The scene codec rejects superseded keys. Update existing documents and scripts before opening them in 0.10.133. Missing fields use schema defaults. In `fogPreset`, the selected budget seeds density and start distance. Explicit optical values remain in effect when project quality changes. Distance fog stays independent of the weather and haze layer.

### Geometry LOD quality

`rendering.geometryLOD.processPreset` defaults to `global` and inherits the project
`quality` setting (`performance`, `balanced`, `realistic`, `auto`, or `manual`).
`realistic` selects the `quality` mesh profile. The cache retains its three mesh profiles.
The renderer uses projected pixels, not fixed world distances: performance targets
5.5 px error and 80 px impostor activation, balanced 3/64 px, and realistic
1.5/48 px. Automatic quality can cap LOD on sustained GPU/CPU pressure; on
large-memory devices its top level may use the realistic LOD tier. This does not
change the simplifier's disk artifact identity or the GPU selection shader.

Select `processPreset: 'manual'` to expose `errorPixels` (0.5–16) and `impostorPixels`
(2–256) in the scene inspector. These apply to automatic rigid mesh LODs.
`renderer.lod.setDistances()` remains available for assets requiring explicit
world-distance transitions. Skin/morph animation cadence continues to follow the
project's existing animation quality presets and adaptive pressure policy.
The new viewport laboratory samples real GPU triangle savings at different
projected sizes; a physical browser run is required to validate that audit.

## 8. Diagnostics and troubleshooting

Use the existing native lab (`/lab/`) for all physical checks in one report. Development defaults to 15 seconds per sustained fixture; Certification preserves 300 seconds of presentation and 60 seconds of physics. Both run all gates. Keep the tab visible. Inspect `engine.audit()`, `memoryReport()`, `framePipelineReport()`, and the editor's on-demand Performance Diagnostics. Its graphics section distinguishes temporal history dimensions, temporal active/fallback state, tracked history bytes, visibility dispatch/cached counts, bundle use/rebuild and effective adaptive caps. Counters are sampled, not physical device utilization; optional timestamps may be unresolved. The compact viewport overlay remains a metrics-only view.

| Symptom | Check |
| --- | --- |
| No rendering | WebGPU support, secure context, active camera, console and device errors. |
| Module/Worker fails | Same-origin URLs, JS MIME type, HTTP(S), CSP and complete exported files. Never disable security. |
| TAA not active | Scene AA mode, actual camera view without helpers, dynamic content, adaptive caps and GPU budget; inspect fallback. |
| Atmosphere not visible | Procedural background and/or procedural IBL source; a static HDR/video source remains authoritative when selected. |
| Low FPS | Compare CPU, Worker, GPU and queue timings; lower internal scale or eligible effects and measure again. |
| Asset import rejected | Valid GLB/texture format, supported features, stable identity, project paths, declared references and available budget. |
| Stale build | Re-run `npm run build`; generated output does not update automatically after every source edit. |
| Device lost | Save/recover authored project data where possible, dispose and reload. Do not reuse a lost device. |

Current physical checkpoint (0.10.31): 17/17 native blocks and 995/995 product tests. This validates the tested scenarios, not arbitrary projects, mobile devices or competitive superiority. Per-object motion vectors, material-aware SSR, additional contact shadows, virtual geometry, full historical continuity certification and matched competitor measurements remain open. See [Roadmap](../docs/ROADMAP.md).

## 9. Declarative field reference

The following tables are generated from the current exported schemas. JSON values are written literally, including camelCase field names. A vector length describes the number of numeric elements. `enabled` is mandatory for serialized components; other component fields can be optional. Semantic constraints, ranges in component validators, required references and inter-field invariants are not fully represented by a type table. For example, a camera's near/far interval, scene fog interval, physics/controller compatibility and material workflow constraints are validated separately. Scene defaults are copied by `sceneSettings()`; package defaults may depend on other fields (see `runtimeFieldValue`). Color values are linear where indicated by schema or material contract. Do not edit generated table values as if they were configuration defaults.

### Component fields

#### `npc`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |

#### `camera`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `followPlayer` | boolean | — |
| `followOffset` | 3 | — |
| `target` | 3 | — |
| `near` | number | — |
| `far` | number | — |
| `fov` | number | — |

#### `cameraController`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `mode` | string | `["fixed","freeFly","wasdFly","thirdPerson","firstPerson","orbit","topDown","lookAt"]` |
| `target` | actant | — |
| `speed` | number | — |
| `sensitivity` | number | — |
| `distance` | number | — |
| `height` | number | — |
| `lookHeight` | number | — |
| `collision` | boolean | — |
| `collisionRadius` | number | — |

#### `light`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `type` | string | `["directional","point","spot"]` |
| `color` | 3 | — |
| `direction` | 3 | — |
| `intensity` | number | — |
| `range` | number | — |
| `innerAngle` | number | — |
| `outerAngle` | number | — |
| `bakeMode` | string | `["auto","static","mixed","dynamic"]` |
| `mobility` | string | `["static","dynamic"]` |
| `castShadows` | boolean | — |
| `shadowCascades` | number | — |
| `shadowDistance` | number | — |
| `shadowCasterDistance` | number | — |
| `shadowSplitLambda` | number | — |
| `shadowBias` | number | — |
| `shadowNormalBias` | number | — |
| `shadowSoftness` | number | — |
| `shadowStrength` | number | — |
| `shadowNear` | number | — |
| `volumetric` | boolean | — |
| `volumetricIntensity` | number | — |
| `shadowFilter` | string | `["pcf","pcss"]` |
| `shadowAngularRadius` | number | — |
| `shadowMaxPenumbra` | number | — |

#### `render`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `mesh` | asset | — |
| `material` | asset | — |
| `color` | 4 | — |
| `castShadows` | boolean | — |
| `receiveShadows` | boolean | — |
| `lod` | boolean | — |
| `impostor` | boolean | — |
| `occluder` | boolean | Unset allows automatic selection of rigid opaque boxes and eligible GLB meshes. True explicitly selects eligible opaque geometry. False opts out. |
| `occlusionCull` | boolean | False exempts this mesh from Hi-Z rejection. |
| `mobility` | string | `["static","dynamic"]` |

#### `gaussianSplat`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `asset` | string | — |
| `sourceAxes` | string | `["3dgs","native"]` |
| `processPreset` | string | `["global","performance","balanced","realistic"]` |
| `lod` | boolean | — |
| `relighting` | boolean | — |
| `castShadows` | boolean | — |
| `receiveShadows` | boolean | — |
| `windResponse` | number | — |

#### `volumeEffect`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `effectPreset` | string | `["fire","smoke","fireball","explosion","plasma","steam","portal","vortex","energyShield","electricOrb","blackSmoke","torch","campfire"]` |
| `size` | 3 | — |
| `color` | 4 | — |
| `density` | number | — |
| `speed` | number | — |
| `seed` | number | — |
| `processPreset` | string | `["global","performance","balanced","realistic"]` |

#### `particleSystem`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `effectPreset` | string | `["fire","torch","campfire","fireball","smoke","blackSmoke","steam","dust","mist","embers","sparks","fireflies","magicAura","energyOrb","fountain"]` |
| `processPreset` | string | `["global","performance","balanced","realistic"]` |
| `count` | number | — |
| `lifetime` | number | — |
| `size` | number | — |
| `seed` | number | — |
| `velocity` | 3 | — |
| `spread` | 3 | — |
| `acceleration` | 3 | — |
| `windResponse` | number | — |
| `color` | 4 | — |

#### `collider`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `type` | string | `["box","sphere","obb"]` |
| `radius` | number | — |
| `halfExtents` | 3 | — |
| `trigger` | boolean | — |
| `layer` | number | — |
| `mask` | number | — |

#### `rigidbody`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `type` | string | `["static","dynamic"]` |
| `mass` | number | — |
| `gravityScale` | number | — |
| `restitution` | number | — |
| `friction` | number | — |
| `allowSleep` | boolean | — |
| `angular` | boolean | — |
| `angularDamping` | number | — |

#### `character`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `playerInput` | boolean | — |
| `cameraRelative` | boolean | — |
| `radius` | number | — |
| `height` | number | — |
| `skin` | number | — |
| `stepHeight` | number | — |
| `slopeLimit` | number | — |
| `groundSnap` | number | — |
| `gravityScale` | number | — |
| `speed` | number | — |
| `jumpSpeed` | number | — |
| `layer` | number | — |
| `mask` | number | — |

#### `script`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `asset` | string | — |
| `bindings` | scriptBindings | — |

#### `audioListener`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `target` | 3 | — |

#### `audioSource`

| Field | Type or vector length | Declared choices |
| --- | --- | --- |
| `enabled` | boolean | — |
| `clip` | string | — |
| `bus` | string | `["master","music","sfx","voice"]` |
| `volume` | number | — |
| `loop` | boolean | — |
| `spatial` | boolean | — |
| `refDistance` | number | — |
| `maxDistance` | number | — |
| `rolloff` | number | — |

### Scene settings

#### `environment`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
The Editor's Background Inspector is mode-specific: Solid exposes color; Procedural exposes the existing atmosphere visual presets; Image exposes a compatible environment asset; Video exposes a video asset and playback controls. Procedural presets reuse `environment.atmosphere.visualPreset` and enable the existing atmosphere shader when selected. Cubemap authoring remains available in the independent IBL section. Changing to Solid or Procedural clears the unused background asset reference. The Background image path remains a 2:1 equirectangular panorama; IBL is configured independently under Lighting.

| `environment.background.type` | `"solid"` | `["solid","procedural","hdr","video"]` | — |
| `environment.background.color` | `[0.035,0.055,0.09,1]` | 0 to 64 | linearColor |
| `environment.background.asset` | `""` | environmentHDR | — |
| `environment.background.intensity` | `1` | 0 to 64 | — |
| `environment.background.videoLoop` | `true` | — | — |
| `environment.background.videoFrameRate` | `0` | 0 to 60 (integer) | — |
| `environment.lighting.mode` | `"ambient"` | `["none","ambient","ibl"]` | — |
| `environment.lighting.source` | `"background"` | `["background","asset","procedural"]` | — |
| `environment.lighting.asset` | `""` | environmentHDR | — |
| `environment.lighting.videoUpdateHz` | `0` | 0 to 60 (integer) | — |
| `environment.lighting.color` | `[0.12,0.14,0.19]` | 0 to 64 | linearColor |
| `environment.lighting.intensity` | `1` | 0 to 64 | — |
| `environment.lighting.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `environment.lighting.cubeSize` | `64` | `[32,64,128]` | Requires `processPreset = manual` |
| `environment.atmosphere.enabled` | `false` | — | — |
| `environment.atmosphere.sunSource` | `"directional"` | `["directional","manual"]` | — |
| `environment.atmosphere.cycleEnabled` | `false` | — | — |
| `environment.atmosphere.timeOfDay` | `12` | 0 to 24 | — |
| `environment.atmosphere.dayDurationSeconds` | `600` | 0 to 864000 | — |
| `environment.atmosphere.sunElevation` | `35` | 5 to 90 | Manual sun, degrees |
| `environment.atmosphere.sunAzimuth` | `0` | -180 to 180 | Manual sun, degrees |
| `environment.atmosphere.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `environment.atmosphere.updateHz` | `1` | 0.1 to 4 | Requires `processPreset = manual` |
| `environment.atmosphere.bakeSamples` | `64` | `[16,32,64]` | Requires `processPreset = manual` |
| `environment.atmosphere.visualPreset` | `"normal"` | `["normal","cinematic","manual"]` | Appearance |
| `environment.atmosphere.hazeEnabled` | `true` | — | — |
| `environment.atmosphere.turbidity` | `2` | 1 to 8 | Requires `visualPreset = manual` |
| `environment.atmosphere.groundAlbedo` | `0.2` | 0 to 1 | Requires `visualPreset = manual` |
| `environment.atmosphere.rayleigh` | `1` | 0 to 4 | Requires `visualPreset = manual` |
| `environment.atmosphere.mie` | `1` | 0 to 4 | Requires `visualPreset = manual` |
| `environment.atmosphere.anisotropy` | `0.76` | -0.9 to 0.9 | Requires `visualPreset = manual` |
| `environment.atmosphere.hazeDensity` | `0.002` | 0 to 2 | Requires `visualPreset = manual` |
| `environment.fog.enabled` | `false` | — | — |
| `environment.fog.mode` | `"global"` | `["global","distance","dense"]` | — |
| `environment.fog.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `environment.fog.color` | `[0.38,0.46,0.53]` | 0 to 64 | linearColor |
| `environment.fog.density` | `0.004` | 0 to 10 | — |
| `environment.fog.start` | `0.65` | 0 to 0.98 | — |
| `environment.fog.end` | `0.97` | 0.001 to 1 | — |
| `environment.fog.intensity` | `1` | 0 to 1 | — |
| `environment.weather.enabled` | `false` | — | — |
| `environment.weather.weatherPreset` | `"clear"` | `["clear","clouds","wet","puddles","overcast","rain","snow","mist"]` | Appearance |
| `environment.weather.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `environment.weather.rainCount` | `2400` | 0 to 8192 (integer) | Requires `processPreset = manual` |
| `environment.weather.snowCount` | `1200` | 0 to 8192 (integer) | Requires `processPreset = manual` |
| `environment.weather.cloudOctaves` | `2` | 1 to 3 (integer) | Requires `processPreset = manual` |
| `environment.wind.enabled` | `false` | — | — |
| `environment.wind.velocity` | `[0,0,0]` | -100 to 100 | — |
| `environment.wind.gust` | `0` | 0 to 1 | — |
| `environment.wind.period` | `8` | 0.1 to 3600 | — |
| `environment.wind.turbulence` | `0` | 0 to 100 | — |
| `environment.wind.wavelength` | `32` | 0.1 to 1000000 | — |
| `environment.wind.processPreset` | `"global"` | `["global","performance","balanced","realistic"]` | Processing budget |
| `environment.wind.weatherInfluence` | `0.5` | 0 to 1 | — |

#### `world`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `world.worldChunkSize` | `0` | 0 to 65536 (integer) | — |
| `world.floatingOrigin` | `false` | — | — |
| `world.originThreshold` | `4096` | 16 to 16777216 (integer) | — |
| `world.subdivision` | `"auto"` | `["auto","fixed","off"]` | — |
| `world.maxSubdivisionDepth` | `4` | 0 to 8 (integer) | — |
| `world.streaming` | `"auto"` | `["auto","disabled","enabled"]` | — |

#### `occlusion`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `occlusion.enabled` | `true` | — | — |
| `occlusion.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `occlusion.mode` | `"hybrid"` | `["realtime","baked","hybrid"]` | — |
| `occlusion.automaticOccluders` | `true` | — | — |
| `occlusion.cache` | `true` | — | — |
| `occlusion.adaptive` | `true` | — | — |
| `occlusion.adaptiveBudget` | `true` | — | — |
| `occlusion.runtimeCache` | `true` | — | — |
| `occlusion.persistentCache` | `true` | — | — |
| `occlusion.cacheBudgetKiB` | `512` | 16 to 8192 (integer) | — |
| `occlusion.maxOccluders` | `64` | 1 to 1024 (integer) | Requires `processPreset = manual` |
| `occlusion.minCoverage` | `0.04` | 0 to 1 | Requires `processPreset = manual` |
| `occlusion.maxDistance` | `500` | 1 to 1000000 | Requires `processPreset = manual` |
| `occlusion.depthBias` | `0.0002` | 0 to 0.01 | Requires `processPreset = manual` |
| `occlusion.depthReduction` | `2` | `[2,4,8]` | Requires `processPreset = manual` |
| `occlusion.bake` | `""` | — | Generated visibility data |

#### `physics`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `physics.gravity` | `[0,-9.81,0]` | -1000000 to 1000000 | — |

#### `rendering`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `rendering.tonemap` | `"neutral"` | `["none","neutral","aces","reinhard","agx"]` | — |
| `rendering.exposure` | `1` | 0.001 to 100 | — |
| `rendering.ao.enabled` | `false` | — | — |
| `rendering.ao.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.ao.mode` | `"horizon"` | `["horizon","ssao"]` | — |
| `rendering.ao.quality` | `"low"` | `["low","medium","high"]` | Requires `processPreset = manual` |
| `rendering.ao.radius` | `0.8` | 0.01 to 10 | Requires `processPreset = manual` |
| `rendering.ao.strength` | `0.5` | 0 to 4 | Requires `processPreset = manual` |
| `rendering.bloom.enabled` | `false` | — | — |
| `rendering.bloom.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.bloom.quality` | `"low"` | `["low","high"]` | Requires `processPreset = manual` |
| `rendering.bloom.intensity` | `0.1` | 0 to 4 | Requires `processPreset = manual` |
| `rendering.bloom.threshold` | `1` | 0 to 64 | Requires `processPreset = manual` |
| `rendering.bloom.radius` | `1` | 0.01 to 10 | Requires `processPreset = manual` |
| `rendering.bloom.mode` | `"physical"` | `["classic","physical"]` | Requires `processPreset = manual` |
| `rendering.streak.enabled` | `false` | — | — |
| `rendering.streak.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.streak.quality` | `"low"` | `["low","high"]` | Requires `processPreset = manual` |
| `rendering.streak.length` | `4` | 1 to 5 (integer) | Requires `processPreset = manual` |
| `rendering.streak.threshold` | `1.5` | 0.01 to 100 | Requires `processPreset = manual` |
| `rendering.streak.intensity` | `0.1` | 0 to 2 | Requires `processPreset = manual` |
| `rendering.flare.enabled` | `false` | — | — |
| `rendering.flare.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.flare.hdr` | `true` | — | Requires `processPreset = manual` |
| `rendering.flare.intensity` | `0.45` | 0 to 5 | Requires `processPreset = manual` |
| `rendering.vignette.enabled` | `false` | — | — |
| `rendering.vignette.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.vignette.intensity` | `0.12` | 0 to 1 | Requires `processPreset = manual` |
| `rendering.autoExposure.enabled` | `false` | — | — |
| `rendering.autoExposure.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.autoExposure.key` | `0.18` | 0.02 to 0.8 | Requires `processPreset = manual` |
| `rendering.autoExposure.min` | `0.5` | 0.01 to 32 | Requires `processPreset = manual` |
| `rendering.autoExposure.max` | `2` | 0.01 to 64 | Requires `processPreset = manual` |
| `rendering.autoExposure.speedUp` | `1.2` | 0.05 to 20 | Requires `processPreset = manual` |
| `rendering.autoExposure.speedDown` | `2.5` | 0.05 to 20 | Requires `processPreset = manual` |
| `rendering.autoExposure.compensation` | `0` | -4 to 4 | Requires `processPreset = manual` |
| `rendering.grading.enabled` | `false` | — | — |
| `rendering.grading.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.grading.contrast` | `1` | 0.5 to 2 | Requires `processPreset = manual` |
| `rendering.grading.saturation` | `1` | 0 to 2 | Requires `processPreset = manual` |
| `rendering.grading.intensity` | `1` | 0 to 1 | Requires `processPreset = manual` |
| `rendering.lut.enabled` | `false` | — | — |
| `rendering.lut.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.lut.look` | `"natural"` | `["natural","cinematic","warm","cool","tealOrange","vintage","noir"]` | — |
| `rendering.lut.intensity` | `0.65` | 0 to 1 | — |
| `rendering.lut.resolution` | `17` | `[17,33]` | Requires `processPreset = manual` |
| `rendering.aa.enabled` | `false` | — | — |
| `rendering.aa.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.aa.mode` | `"spatial"` | `["spatial","temporal"]` | — |
| `rendering.aa.quality` | `"low"` | `["low","high"]` | Requires `processPreset = manual` |
| `rendering.aa.intensity` | `0.8` | 0 to 1 | Requires `processPreset = manual` |
| `rendering.sharpen.enabled` | `false` | — | — |
| `rendering.sharpen.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `rendering.sharpen.intensity` | `0.25` | 0 to 1 | Requires `processPreset = manual` |
| `rendering.geometryLOD.mode` | `"auto"` | `["auto","baked-only","off"]` | — |
| `rendering.geometryLOD.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global","quality"]` | Processing budget |
| `rendering.geometryLOD.errorPixels` | `3` | 0.5 to 16 | Requires `processPreset = manual` |
| `rendering.geometryLOD.impostorPixels` | `24` | 2 to 256 | Requires `processPreset = manual` |
| `rendering.geometryLOD.impostors` | `true` | — | — |

#### `shadows`

Shadow depth uses separate layers of a shared 2D-array texture (not a single overwritten atlas tile). The `performance` profile permits 2 layers, `balanced` 16, and `realistic` 24; manual settings can select 1–24. Two point lights and a two-cascade directional light require 14 layers. A light defaults to `mobility: "static"`; `mobility: "dynamic"` prevents automatic static baking and forces shadow-depth refresh each frame. Static lights reuse shadow views only while the light projection and relevant caster state remain unchanged. Each point light reserves all six faces or is omitted entirely when the budget is exhausted. The renderer reduces shadow resolution when necessary to respect its tracked GPU resource budget. Increasing the layer count raises worst-case VRAM usage and shadow rendering work; low-end devices should retain `performance` or choose a smaller manual budget.


| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `shadows.enabled` | `true` | — | — |
| `shadows.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `shadows.resolution` | `1024` | `[128,256,512,1024,2048,4096]` | Requires `processPreset = manual` |
| `shadows.maxCascades` | `2` | 1 to 3 (integer) | Requires `processPreset = manual` |
| `shadows.maxViews` | `16` | 1 to 24 (integer) | Requires `processPreset = manual`; each point light requires six views, each spot one and each directional cascade one. |
| `shadows.filter` | `"light"` | `["light","pcf","pcss"]` | Requires `processPreset = manual` |
| `shadows.cache` | `true` | — | — |
| `shadows.coarseCulling` | `true` | — | — |

#### `globalIllumination`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `globalIllumination.enabled` | `false` | — | — |
| `globalIllumination.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `globalIllumination.samples` | `8` | 4 to 16 (integer) | Requires `processPreset = manual` |
| `globalIllumination.resolutionDivisor` | `4` | `[2,4]` | Requires `processPreset = manual` |
| `globalIllumination.radius` | `1.5` | 0.05 to 10 | — |
| `globalIllumination.intensity` | `1` | 0 to 4 | — |
| `globalIllumination.debug` | `false` | — | — |

#### `volumetricLighting`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `volumetricLighting.enabled` | `false` | — | — |
| `volumetricLighting.processPreset` | `"global"` | `["performance","balanced","realistic","auto","manual","global"]` | Processing budget |
| `volumetricLighting.steps` | `16` | 4 to 32 (integer) | Requires `processPreset = manual` |
| `volumetricLighting.resolutionDivisor` | `4` | `[2,4]` | Requires `processPreset = manual` |
| `volumetricLighting.maxLocalLights` | `2` | 0 to 4 (integer) | Requires `processPreset = manual` |
| `volumetricLighting.density` | `0.02` | 0 to 2 | — |
| `volumetricLighting.intensity` | `1` | 0 to 16 | — |
| `volumetricLighting.anisotropy` | `0.6` | -0.9 to 0.9 | — |
| `volumetricLighting.maxDistance` | `100` | 0.1 to 1000 | — |

#### `lightmapping`

| Path | Default | Choices / range | Notes |
| --- | --- | --- | --- |
| `lightmapping.bakingLights` | `"autobake"` | `["off","autobake"]` | — |

### Package runtime settings

The group names below are editor categories; package settings are flat. Resolution is null or a positive integer pair up to 4096 per dimension. The FPS ceiling accepts finite non-negative values. `scriptHz` inherits `physicsHz` if omitted, adaptive enablement defaults to auto profile, and the minimum scale is bounded by the authored scale. `touch` defaults to true; deferred prefab loading is optional.

#### runtime

| Field | Schema default | Choices / range | Notes |
| --- | --- | --- | --- |
| `fps` | `60` | 0 to Infinity | — |
| `physicsHz` | `60` | 15 to 120 (integer) | — |
| `scriptHz` | `60` | 15 to 120 (integer) | — |

#### quality

| Field | Schema default | Choices / range | Notes |
| --- | --- | --- | --- |
| `quality` | `"auto"` | `["performance","balanced","realistic","auto","manual"]` | — |
| `resolution` | `null` | — | — |
| `resolutionScale` | `1` | 0.25 to 1 | — |
| `minResolutionScale` | `0.55` | 0.25 to 1 | — |
| `adaptiveQuality` | `true` | — | — |
| `adaptResolution` | `true` | — | — |
| `adaptShadows` | `true` | — | — |
| `adaptLOD` | `true` | — | — |
| `adaptPost` | `true` | — | — |

### Material document (.mat)

Version 1, with optional identity/provenance and a `maps` object of registered asset references. Required fields, defaults and supported choices follow the material codec; some fields depend on workflow. The validator is authoritative.

| Field | Type / length | Default | Maximum | Choices | Required |
| --- | --- | --- | --- | --- | --- |
| `baseColor` | 4 | `[1,1,1,1]` | 1 | — | Yes |
| `roughness` | number | `0.65` | 1 | — | Yes |
| `metallic` | number | `0` | 1 | — | Yes |
| `workflow` | string | `"metallicRoughness"` | — | `["metallicRoughness","specularGlossiness"]` | No |
| `specularFactor` | number | `1` | 1 | — | No |
| `specularColor` | 3 | `[1,1,1]` | 65504 | — | No |
| `normalScale` | number | `1` | 65504 | — | No |
| `aoStrength` | number | `1` | 1 | — | No |
| `emissiveColor` | 3 | `[0,0,0]` | 65504 | — | No |
| `unlit` | boolean | `false` | — | — | No |
| `alphaMode` | string | `"opaque"` | — | `["opaque","mask","blend"]` | No |
| `alphaCutoff` | number | `0.5` | 1 | — | No |

Texture map slots: `texture`, `normalMap`, `ormMap`, `aoMap`, `emissiveMap`, `specularMap`, `specularColorMap`.

## 10. Application entry point inventory

The following tables list application APIs exported from [`src/index.js`](index.js). The source links point to the current implementation modules. Signatures are derived from the runtime exports and are not a promise that arbitrary low-level calls are safe during an active scene. Start with the session API in section 2. The source validators and lifecycle contracts are authoritative.

| Export | Kind | Source |
| --- | --- | --- |
| `ASSET_LIMIT` | number | [assets/asset-input.js](assets/asset-input.js) |
| `Actant` | Class | [core/world.js](core/world.js) |
| `AnimationController` | Class | [animation/state-machine.js](animation/state-machine.js) |
| `AnimationSystem` | Class | [animation/animator.js](animation/animator.js) |
| `AudioClipCommands` | Class | [audio/audio.js](audio/audio.js) |
| `BlendTreeController` | Class | [animation/blend-tree.js](animation/blend-tree.js) |
| `Clock` | Class | [core/clock.js](core/clock.js) |
| `CollisionFlags` | Data / schema | [physics/character.js](physics/character.js) |
| `CooperativeWork` | Class | [core/cooperative-work.js](core/cooperative-work.js) |
| `ENVIRONMENT_FACES` | Array | [assets/environment-document.js](assets/environment-document.js) |
| `Engine` | Class | [engine.js](engine.js) |
| `Gizmos` | Class | [renderer/gizmos.js](renderer/gizmos.js) |
| `Input` | Class | [core/input.js](core/input.js) |
| `LEGACY_ASSET_LIMIT` | number | [assets/asset-input.js](assets/asset-input.js) |
| `MorphState` | Class | [animation/morph.js](animation/morph.js) |
| `Physics` | Class | [physics/physics.js](physics/physics.js) |
| `SceneManager` | Class | [core/scene-manager.js](core/scene-manager.js) |
| `Script` | Class | [core/scripts.js](core/scripts.js) |
| `SimulationInput` | Class | [core/input.js](core/input.js) |
| `SimulationWorker` | Class | [core/simulation-worker.js](core/simulation-worker.js) |
| `StaticAssetStreaming` | Class | [streaming/static-assets.js](streaming/static-assets.js) |
| `Transform` | Class | [core/world.js](core/world.js) |
| `VisualStreaming` | Class | [streaming/visual.js](streaming/visual.js) |
| `World` | Class | [core/world.js](core/world.js) |
| `adaptiveTargetFPS(fps)` | Function | [renderer/adaptive-quality.js](renderer/adaptive-quality.js) |
| `animationPresets` | Data / schema | [animation/animator.js](animation/animator.js) |
| `applyPresentationQuality(engine,input,{refreshProfile=true}={})` | Function | [assets/project-settings.js](assets/project-settings.js) |
| `applySceneSettings(engine,input={},assets=new Map())` | Function | [core/scene-settings.js](core/scene-settings.js) |
| `assetBytes(file)` | Function | [assets/project-resources.js](assets/project-resources.js) |
| `assetIdValid(id)` | Function | [assets/asset-input.js](assets/asset-input.js) |
| `audioDocuments(document)` | Function | [core/scene-references.js](core/scene-references.js) |
| `bakeCube(sample,size=32,samples=64)` | Function | [renderer/environment.js](renderer/environment.js) |
| `boxGeometry()` | Function | [renderer/geometry.js](renderer/geometry.js) |
| `cameraControllerDefaults` | Data / schema | [core/camera.js](core/camera.js) |
| `cameraViewTarget(camera,m=camera.transform.update(),simulation=false)` | Function | [core/camera.js](core/camera.js) |
| `capsuleGeometry(radius=.35,height=1.8,segments=16,hemisphereRings=6)` | Function | [renderer/geometry.js](renderer/geometry.js) |
| `captureSceneComponent(type,data,assets)` | Function | [core/scene.js](core/scene.js) |
| `compose(p, r, s, out = new Float32Array(16))` | Function | [core/math.js](core/math.js) |
| `cookCompound(parts)` | Function | [physics/compound.js](physics/compound.js) |
| `cookConvex(positions,indices)` | Function | [physics/convex.js](physics/convex.js) |
| `cookTriangleMesh(positions,indices,{maxTriangles=65536}={})` | Function | [physics/triangle-mesh.js](physics/triangle-mesh.js) |
| `cookTriangleMeshAsync(positions,indices,{signal,maxTriangles=65536,workerFactory=()=>new Worker(new URL('./mesh-cook-worker.js',import.meta.url),{type:'module'})}={})` | Function | [physics/mesh-cook-async.js](physics/mesh-cook-async.js) |
| `createAnimationClip(skeleton,{name='Clip',duration,tracks=[]}={})` | Function | [animation/pose.js](animation/pose.js) |
| `createAnimationGraph({initial,parameters={},states,transitions=[]}={})` | Function | [animation/state-machine.js](animation/state-machine.js) |
| `createAuthoredMaterial(renderer,document,textures={})` | Function | [assets/material-document.js](assets/material-document.js) |
| `createBlendTree({parameter='speed',points}={})` | Function | [animation/blend-tree.js](animation/blend-tree.js) |
| `createBlendTree2D({parameters=['moveX','moveY'],points}={})` | Function | [animation/blend-space.js](animation/blend-space.js) |
| `createMorphTrack(times,values,width,interpolation='LINEAR')` | Function | [animation/morph.js](animation/morph.js) |
| `createSkeleton(joints,{inverseBindMatrices}={})` | Function | [animation/pose.js](animation/pose.js) |
| `createWorkerScenePresentation(renderer,scene,{assets=new Map(),remoteInput=false,interpolatePhysics=false,morph=false,interpolatePoses=false,remoteAudio=false,prefabs=[],deferredPrefabs=[]}={})` | Function | [core/scene.js](core/scene.js) |
| `cubeSampler(size,faces)` | Function | [renderer/environment.js](renderer/environment.js) |
| `defaultFollowOffset` | Array | [core/camera.js](core/camera.js) |
| `diffuseSH(sample,count=2048)` | Function | [renderer/environment.js](renderer/environment.js) |
| `environmentCubeDocument(value)` | Function | [assets/environment-document.js](assets/environment-document.js) |
| `flyAxes(yaw,pitch)` | Function | [core/camera.js](core/camera.js) |
| `flyDelta(yaw,pitch,{forward=0,right=0,up=0},distance)` | Function | [core/camera.js](core/camera.js) |
| `fogPreset(mode='global',processPreset='global',policy)` | Function | [renderer/fog.js](renderer/fog.js) |
| `gameHUD(value=[])` | Function | [core/game-ui.js](core/game-ui.js) |
| `getAnimationTracks(clip)` | Function | [animation/pose.js](animation/pose.js) |
| `getSkeletonDefinition(skeleton)` | Function | [animation/pose.js](animation/pose.js) |
| `hudActions` | Array | [core/game-ui.js](core/game-ui.js) |
| `hudAnchors` | Array | [core/game-ui.js](core/game-ui.js) |
| `hudImage(read,id,signal)` | Function | [assets/project-resources.js](assets/project-resources.js) |
| `hudTypes` | Array | [core/game-ui.js](core/game-ui.js) |
| `instantiateScene(engine, scene, { assets = new Map(), parent = engine.root, maxActants=MAX_ACTANTS, replaceRoot=null, runtimePrefab=false } = {})` | Function | [core/scene.js](core/scene.js) |
| `isAudioAsset(path)` | Function | [audio/audio.js](audio/audio.js) |
| `isEnvironmentFaceAsset(path)` | Function | [assets/environment-document.js](assets/environment-document.js) |
| `isEnvironmentVideoAsset(path)` | Function | [assets/environment-document.js](assets/environment-document.js) |
| `isMaterialAsset(path)` | Function | [assets/material-document.js](assets/material-document.js) |
| `isPrefabAsset(name)` | Function | [core/scene.js](core/scene.js) |
| `loadGLBAnimationClips(input,{skinIndex,strict=false,maxInputBytes=64*1048576,signal}={})` | Function | [assets/glb-data.js](assets/glb-data.js) |
| `materialDocument(value,{includeProvenance=true}={})` | Function | [assets/material-document.js](assets/material-document.js) |
| `materialFieldMax(field,document)` | Function | [assets/material-document.js](assets/material-document.js) |
| `materialFieldSchema` | Data / schema | [assets/material-document.js](assets/material-document.js) |
| `materialSnapshot(document)` | Function | [assets/material-document.js](assets/material-document.js) |
| `materialTextureSlots` | Data / schema | [assets/material-document.js](assets/material-document.js) |
| `mergeMaterialDocument(previous,value,options)` | Function | [assets/material-document.js](assets/material-document.js) |
| `mountGameHUD(container,widgets,{onAction=()=>{},resolveImage,onError=console.error,interactive=true}={})` | Function | [core/game-ui.js](core/game-ui.js) |
| `multiply(a, b, out = new Float32Array(16), aOffset = 0, bOffset = 0, outOffset = 0, columns = 4)` | Function | [core/math.js](core/math.js) |
| `newMaterialDocument()` | Function | [assets/material-document.js](assets/material-document.js) |
| `openProjectGame(canvas,manifestURL,{createEngine=xactoraengine.create,allowProjectScripts=false,systems:systemOptions,source=null,onError=console.error}={})` | Function | [assets/project-game.js](assets/project-game.js) |
| `packMorph(vertexCount,targets,options)` | Function | [renderer/morph.js](renderer/morph.js) |
| `parentLocalDelta(parent,v)` | Function | [core/math.js](core/math.js) |
| `physicsComponentError(rb,character,collider)` | Function | [physics/physics.js](physics/physics.js) |
| `prefabDocument(document)` | Function | [core/scene.js](core/scene.js) |
| `rasterDimensions(bytes,mime)` | Function | [assets/glb.js](assets/glb.js) |
| `readTextureBytes(stream,scratch,length)` | Function | [assets/texture-transfer.js](assets/texture-transfer.js) |
| `referencedAssets(document,{includeAudio=true,includeScripts=true,includeBakeSources=true}={})` | Function | [core/scene-references.js](core/scene-references.js) |
| `renderDocuments(document)` | Function | [core/scene-references.js](core/scene-references.js) |
| `retargetAnimationClip(sourceClip,targetSkeleton,options={})` | Function | [animation/retarget.js](animation/retarget.js) |
| `runtimeFieldValid(key,value)` | Function | [assets/project-settings.js](assets/project-settings.js) |
| `runtimeFieldValue(settings,key)` | Function | [assets/project-settings.js](assets/project-settings.js) |
| `runtimeSettingsSchema` | Data / schema | [assets/project-settings.js](assets/project-settings.js) |
| `sameMaterialMaps(a={},b={})` | Function | [assets/material-document.js](assets/material-document.js) |
| `samplePose(skeleton,clip=null,time=0,{loop=true,jointPlan=null,blend=null,retainLocalTRS=false}={})` | Function | [animation/pose.js](animation/pose.js) |
| `sceneActantCount(root,exclude=null)` | Function | [core/scene.js](core/scene.js) |
| `sceneComponentOptions` | Data / schema | [core/scene.js](core/scene.js) |
| `sceneComponentSchemas` | Data / schema | [core/scene.js](core/scene.js) |
| `sceneCount(doc)` | Function | [core/scene-references.js](core/scene-references.js) |
| `sceneLimits` | Data / schema | [core/scene.js](core/scene.js) |
| `sceneNodeDocument(world,nodes)` | Function | [core/scene.js](core/scene.js) |
| `sceneSettings(input={})` | Function | [core/scene-settings.js](core/scene-settings.js) |
| `sceneSettingsSchema` | Data / schema | [core/scene-settings.js](core/scene-settings.js) |
| `scriptBindings(component)` | Function | [core/scripts.js](core/scripts.js) |
| `scriptDocuments(document)` | Function | [core/scene-references.js](core/scene-references.js) |
| `serializeScene(root, { assets = new Map(), format = 'nodes', exclude = null } = {})` | Function | [core/scene.js](core/scene.js) |
| `sphereGeometry(segments = 24, rings = 16)` | Function | [renderer/geometry.js](renderer/geometry.js) |
| `textureMime(path)` | Function | [assets/material-document.js](assets/material-document.js) |
| `toLinear(x)` | Function | [gpu/textures.js](gpu/textures.js) |
| `toSRGB(x)` | Function | [gpu/textures.js](gpu/textures.js) |
| `touchLayout(value=defaultTouchLayout)` | Function | [core/input.js](core/input.js) |
| `validateSceneComponent(type,data,context)` | Function | [core/scene.js](core/scene.js) |
| `validateSceneComponents(type,documents,{assets=new Map(),renderer}={})` | Function | [core/scene.js](core/scene.js) |
| `validateSceneSettingsAssets(settings,assets,paths=null)` | Function | [core/scene-settings.js](core/scene-settings.js) |
| `validateScriptBindings(value)` | Function | [core/scripts.js](core/scripts.js) |
| `vec3(x = 0, y = 0, z = 0)` | Function | [core/math.js](core/math.js) |
| `viewAngles(position,target)` | Function | [core/camera.js](core/camera.js) |
| `worldBounds(b,m)` | Function | [core/math.js](core/math.js) |
| `xactoraengine` | Class | [engine.js](engine.js) |

### Class member reference

The following are current own prototype and static members of exported classes (excluding underscore-prefixed and private names). Instance properties are described in the lifecycle sections and source. Signatures show accepted parameter names and defaults, not complete validation. Internal lifecycle methods remain subject to ownership rules. `Engine` and `xactoraengine` are aliases.

#### `Actant` — [source](core/world.js)

| Member | Kind |
| --- | --- |
| `tags` | Accessor (read) |
| `findByTag(...groups)` | Method |
| `active` | Accessor (read) |
| `setEnabled(v)` | Method |
| `addChild(child, before = null)` | Method |
| `addComponent(type, data = {})` | Method |
| `getComponent(type)` | Method |
| `updateComponent(type, patch)` | Method |
| `setComponentEnabled(type, enabled)` | Method |
| `removeComponent(type)` | Method |
| `onDestroy(callback)` | Method |
| `destroy()` | Method |

#### `AnimationController` — [source](animation/state-machine.js)

| Member | Kind |
| --- | --- |
| `set(name,value)` | Method |
| `get(name)` | Method |
| `trigger(name)` | Method |
| `resetTrigger(name)` | Method |
| `setTrigger(name,value)` | Method |
| `update(dt)` | Method |
| `report()` | Method |

#### `AnimationSystem` — [source](animation/animator.js)

| Member | Kind |
| --- | --- |
| `addController(root,controller)` | Method |
| `removeController(root,controller)` | Method |
| `fullPose(s)` | Method |
| `getRenderPose(actant)` | Method |
| `getPose(actant)` | Method |
| `getPlaybackTime(actant)` | Method |
| `getSampleTime(actant)` | Method |
| `getBlendSample(actant)` | Method |
| `isDeferred(actant)` | Method |
| `resolvePending(s,c)` | Method |
| `evaluate(s,c,plan,time,poseTime,key,frame)` | Method |
| `update(dt,camera=null,{deferRenderPoses=false,simulationHz=0}={})` | Method |
| `addAsset(frame,asset)` | Method |
| `prepareSample(s,c,resolvePose=false)` | Method |
| `sampleState(s,c,frame,alreadyDeferred=false,resolvePose=false)` | Method |

#### `AudioClipCommands` — [source](audio/audio.js)

| Member | Kind |
| --- | --- |
| `hasPending` | Accessor (read) |
| `enqueue(command, actant = null)` | Method |
| `playClip(actant)` | Method |
| `stopClip(actant)` | Method |
| `setClipBusVolume(bus, volume)` | Method |
| `invalidate(actant)` | Method |
| `drain()` | Method |

#### `BlendTreeController` — [source](animation/blend-tree.js)

| Member | Kind |
| --- | --- |
| `set(name,value)` | Method |
| `get(name)` | Method |
| `update(dt)` | Method |
| `report()` | Method |

#### `Clock` — [source](core/clock.js)

| Member | Kind |
| --- | --- |
| `reset()` | Method |
| `rebase()` | Method |
| `setFPS(fps)` | Method |
| `setTimeScale(scale)` | Method |
| `publish(out,dt,real,fixed)` | Method |
| `report()` | Method |
| `tick(now,fixed,render,{canStep,canPresent,manualFrame=false,simulationPresentation=false,onTick}={})` | Method |
| `present(render,simulationPresentation=false)` | Method |

#### `CooperativeWork` — [source](core/cooperative-work.js)

| Member | Kind |
| --- | --- |
| `budgetMs` | Accessor (read) |
| `adjustInputBytes(delta)` | Method |
| `releaseInput()` | Method |
| `reserveDecoded(bytes)` | Method |
| `releaseDecoded(bytes=this.decodedReserved)` | Method |
| `abort(reason)` | Method |
| `check()` | Method |
| `run(stage,fn)` | Method |
| `wait(stage,fn,check=true)` | Method |
| `checkpoint(force=false,normalPriority=false)` | Method |
| `iterate(stage,iterator)` | Method |
| `observeFrame(dt)` | Method |
| `report()` | Method |

#### `Engine` — [source](engine.js)

| Member | Kind |
| --- | --- |
| `static create(canvas, options = {})` | Method |
| `init(canvas, options = {})` | Method |
| `input` | Accessor (read) |
| `bakeMethod` | Accessor (read/write) |
| `bakeQuality` | Accessor (read/write) |
| `setDirectBake(config)` | Method |
| `setEnvironmentProbes(probes,options)` | Method |
| `inspectEnvironmentProbes()` | Method |
| `inspectBakingLights()` | Method |
| `inspectBakeCoverage(options)` | Method |
| `captureBakeDependencies(options)` | Method |
| `validateBakeDependencies(snapshot)` | Method |
| `bakingLights` | Accessor (read/write) |
| `createActant(name)` | Method |
| `origin` | Accessor (read) |
| `toLocal(p)` | Method |
| `toGlobal(p)` | Method |
| `camera` | Accessor (read) |
| `running` | Accessor (read) |
| `sceneGeneration` | Accessor (read) |
| `applySceneGraphics(before,after)` | Method |
| `weather` | Accessor (read) |
| `wind` | Accessor (read) |
| `loadGLB(input,options={})` | Method |
| `loadSOG(input,options={})` | Prepare a bundled SOG for a Worker scene. |
| `loadSplat(input,options={})` | Prepare SOG, 3DGS PLY or XGS using the same [loader](../docs/GAUSSIAN_SPLAT.md#loading-from-javascript). |
| `setQuality(profile='auto')` | Method |
| `setFPS(fps)` | Method |
| `time` | Accessor (read) |
| `setTimeScale(scale)` | Method |
| `openScene(scene,options={})` | Method |
| `updateStreaming(camera=this.camera)` | Method |
| `start({singleFrame=false}={})` | Method |
| `pause()` | Method |
| `closeScene()` | Method |
| `setFrameQueueLimit(limit)` | Method |
| `canSubmitFrame()` | Method |
| `framePipelineReport()` | Method |
| `trackFrameSubmission()` | Method |
| `stop()` | Method |
| `memoryReport()` | Method |
| `audit()` | Method |
| `dispose()` | Method |

#### `Gizmos` — [source](renderer/gizmos.js)

The engine exposes immediate GPU overlay drawing only (`vertex`, `line`, `worldLine`, `screenCircle`, `encode`, `dispose`). Selection, picking, handles, snapping and TRS gestures belong exclusively to `editor/public/editor-gizmos.js`.

| Member | Kind |
| --- | --- |
| `static create(renderer)` | Method |
| `vertex(p,color,depth)` | Method |
| `line(a,b,color,width=1,depth=false)` | Method |
| `worldLine(a,b,color,width=1,depth=false)` | Method |
| `screenCircle(p,r,color,width=1,n=20)` | Method |
| `encode(encoder,output)` | Method |
| `dispose()` | Method |

#### `Input` — [source](core/input.js)

| Member | Kind |
| --- | --- |
| `isDown(code)` | Method |
| `getPointer(id)` | Method |
| `getGamepad(index = 0)` | Method |
| `focused()` | Method |
| `pointerLocked()` | Method |
| `requestPointerLock()` | Method |
| `exitPointerLock()` | Method |
| `mouseButtons()` | Method |
| `setTouchControls(enabled=true,layout=defaultTouchLayout)` | Method |
| `touchMovement()` | Method |
| `touchNavigationActive()` | Method |
| `readCameraControls()` | Method |
| `readCharacterControls()` | Method |
| `captureSimulationControls()` | Method |
| `clear()` | Method |
| `dispose()` | Method |

#### `MorphState` — [source](animation/morph.js)

| Member | Kind |
| --- | --- |
| `setWeights(values)` | Method |
| `reset()` | Method |
| `bindExternal()` | Method |
| `validateExternalWeights(weights,frame,sample=0)` | Method |
| `publishExternalWeights(weights,frame,sample=0)` | Method |
| `sampleNested(clip,time,blend,out,depth)` | Method |
| `sample(clip,time,blend=null)` | Method |

#### `Physics` — [source](physics/physics.js)

| Member | Kind |
| --- | --- |
| `supportsMotion(actant)` | Method |
| `supportsMotionParent(parent)` | Method |
| `validateGameplay(root)` | Method |
| `releaseDestroyed()` | Method |
| `refreshIndex()` | Method |
| `candidates(p,h,d,reuse=false)` | Method |
| `accepts(c,other)` | Method |
| `castCharacter(c,cfg,p,d)` | Method |
| `characterOverlap(c,cfg,p)` | Method |
| `setCharacterMove(actant,x,z)` | Method |
| `jump(actant)` | Method |
| `wake(actant)` | Method |
| `preserveTriggers(actant)` | Method |
| `trackTriggers(c,p,h,precise=null,bodyShape=null)` | Method |
| `clearRayIndex()` | Method |
| `boundedRayCandidates(b)` | Method |
| `queryShapes(b=null,indexedRay=false)` | Method |
| `sphereCastAll(origin,radius,direction,options)` | Method |
| `sphereCast(origin,radius,direction,options)` | Method |
| `raycastAll(origin,direction,options)` | Method |
| `raycast(origin, direction, options)` | Method |
| `sweepBody(c,s,p,delta,out=null)` | Method |
| `trackBodyTriggers(c,s,p)` | Method |
| `correctDynamic(entry,delta)` | Method |
| `angularBody(actant)` | Method |
| `applyTorque(actant,torque)` | Method |
| `applyAngularImpulse(actant,impulse)` | Method |
| `applyImpulseAtPoint(actant,impulse,point)` | Method |
| `stepCharactersWithInput(chars,stream,dt,readPlayerInput,cameraRelativeMove)` | Method |
| `canAutoSleep(rb,c,entry,autoSupport)` | Method |
| `step(dt, readPlayerInput, cameraRelativeMove, presentation=null, frame=-1)` | Method |

#### `SceneManager` — [source](core/scene-manager.js)

| Member | Kind |
| --- | --- |
| `current` | Accessor (read) |
| `settings` | Accessor (read) |
| `settingsRevision` | Accessor (read) |
| `configureSettings(input)` | Method |
| `loaded` | Accessor (read) |
| `load(document,options={})` | Method |
| `setPrefabCatalog(entries,assets,{deferred=[],request=null}={})` | Method |
| `requestPrefab(id)` | Method |
| `registerPreparedPrefab(id,document,assets)` | Method |
| `rejectPreparedPrefab(id,error)` | Method |
| `cancelPreparedPrefab(id)` | Method |
| `resetDeferredPrefabs()` | Method |
| `instantiatePrefab(document,{parent=this.current}={})` | Method |
| `loadURL(url,options={})` | Method |
| `cancelLoad()` | Method |
| `unload(root=this.current)` | Method |
| `clear()` | Method |
| `dispose()` | Method |

#### `Script` — [source](core/scripts.js)

| Member | Kind |
| --- | --- |

#### `SimulationInput` — [source](core/input.js)

| Member | Kind |
| --- | --- |
| `clear()` | Method |
| `accept(sample)` | Method |
| `focused()` | Method |
| `pointerLocked()` | Method |
| `mouseButtons()` | Method |
| `touchNavigationActive()` | Method |
| `readCharacterControls()` | Method |
| `readCameraControls()` | Method |

#### `SimulationWorker` — [source](core/simulation-worker.js)

| Member | Kind |
| --- | --- |
| `static open(moduleURL,options={})` | Method |
| `static openScene(scene,{moduleURL,...options}={})` | Method |
| `request(type,data={},transfer=[])` | Method |
| `snapshot(buffer)` | Method |
| `sendInput(input)` | Method |
| `visualSnapshot(buffer,alpha)` | Method |
| `exchange(buffer,{input=null,visual=false,capture=true,delta=false,alpha}={})` | Method |
| `inspectActant(guid)` | Method |
| `editActant(guid,patch)` | Method |
| `editActants(entries)` | Method |
| `pause()` | Method |
| `resume()` | Method |
| `step()` | Method |
| `close()` | Method |
| `dispose(error=Error('Simulation worker disposed'))` | Method |

#### `StaticAssetStreaming` — [source](streaming/static-assets.js)

| Member | Kind |
| --- | --- |
| `cpuBudget()` | Method |
| `budget()` | Method |
| `prepare(geometry,options={},signal)` | Method |
| `prepareWhole(geometry,atlases)` | Method |
| `discard(asset)` | Method |
| `register(actant,asset,config)` | Method |
| `detach(page,s,retain=false)` | Method |
| `release(page)` | Method |
| `evictCached(required=Infinity)` | Method |
| `expireCache(now)` | Method |
| `unregister(s)` | Method |
| `attach(page,s)` | Method |
| `select(s,transform,eye,reach,snapshot,profile)` | Method |
| `replan(cap,eye,reach,now)` | Method |
| `syncAttachments(plans=this.plans)` | Method |
| `update(camera,{allowUpload=true,now=performance.now()}={})` | Method |
| `retryFailed()` | Method |
| `meshesFor(sources)` | Method |
| `report()` | Method |
| `close()` | Method |

#### `Transform` — [source](core/world.js)

| Member | Kind |
| --- | --- |
| `setLocalMatrix(matrix,offset)` | Method |
| `clearLocalMatrix()` | Method |
| `setPosition(x, y, z)` | Method |
| `setRotation(x, y, z)` | Method |
| `setScale(x, y = x, z = x)` | Method |
| `moveAt(x,y,z)` | Method |
| `rotateAt(x,y,z)` | Method |
| `scaleAt(x,y,z)` | Method |
| `notifyChange()` | Method |
| `markDirty(translationOnly=false)` | Method |
| `presenting` | Accessor (read) |
| `version` | Accessor (read) |
| `update()` | Method |
| `updateSimulation()` | Method |

#### `VisualStreaming` — [source](streaming/visual.js)

| Member | Kind |
| --- | --- |
| `configure({source,chunkSize=64,contains=()=>true,worker=null,bounds=null,heightfieldLOD=false}={})` | Method |
| `preparedBytes()` | Method |
| `waitForPreparation()` | Method |
| `budget()` | Method |
| `release(k)` | Method |
| `releaseLightmaps(pages)` | Method |
| `regionalMaterial(item,pages,geometryBytes)` | Method |
| `evictCached(required=Infinity)` | Method |
| `trimCache()` | Method |
| `expireCache(now)` | Method |
| `cancel(k)` | Method |
| `disable()` | Method |
| `retryFailed()` | Method |
| `syncOrigin()` | Method |
| `select(camera)` | Method |
| `distance(t)` | Method |
| `prioritize(camera,force=false)` | Method |
| `refresh(center,now)` | Method |
| `validate(data)` | Method |
| `terrainSource(items,p)` | Method |
| `terrainLevel(t)` | Method |
| `updateTerrainLOD(nearOnly=false)` | Method |
| `buildTerrainLevel(a,level)` | Method |
| `commit(p)` | Method |
| `start(t)` | Method |
| `update(camera,{allowUpload=true,now=performance.now()}={})` | Method |
| `report()` | Method |

#### `World` — [source](core/world.js)

| Member | Kind |
| --- | --- |
| `toLocal(p)` | Method |
| `toGlobal(p)` | Method |
| `rebaseOrigin(x,z)` | Method |
| `createActant(name = 'Actant', attach = true, identity = null)` | Method |
| `register(type, c)` | Method |
| `unregister(type, c)` | Method |
| `findByTag(...groups)` | Method |
| `query(type)` | Method |
| `touch()` | Method |

For implementation details, consult [Architecture](../docs/ARCHITECTURE.md) and the linked modules. Do not treat internal property assignments as a supported integration API.

## Linked daylight atmosphere

Choose a procedural background and procedural IBL, then enable the atmosphere. `sunSource = directional` follows the first active directional light and falls back to the authored angles when none is available. Enable `cycleEnabled` to advance `timeOfDay` with simulation time. A zero `dayDurationSeconds` holds the selected hour. The atmosphere budget limits sky and IBL rebakes to 0.5, 1 or 2 Hz with 16, 32 or 64 samples. The lighting budget controls IBL resolution.

`visualPreset` selects normal, cinematic or manual optical values. Haze and weather share the near atmospheric layer and the volumetric pass. Distance fog is applied last. Weather can contribute scattering while the authored volume is off. An independent HDR image or video keeps its selected source.

## Effects

`effectPreset` selects the style and its inherited parameters. Both components use `processPreset` independently. A local particle budget can tighten the screen footprint within the shared limit. A volume budget requests a sample count subject to admission.

`actant.addComponent('particleSystem', { effectPreset: 'fireball', processPreset: 'global' })` registers a logical visual component; use `actant.updateComponent('particleSystem', { count: 32 })`, `setComponentEnabled`, and `removeComponent` for changes. Authored JSON includes `enabled: true`. `vfxPresetNames`, `vfxDefaultPreset`, and `vfxSettings(options)` are exported from `src/index.js`. Settings resolve inherited `count`, `lifetime` (seconds), `size` (maximum half extent in world units), `seed`, `velocity`, `spread` (velocity variation), `acceleration`, `windResponse` and linear HDR `color` (RGBA). One looping emitter per Actant; use children to combine fire, smoke and embers. Emitter origin follows the Actant; ballistic velocity is world-space, not local rotation or scale. No gameplay collision or real heat, single-shot emission, soft particles or fluid simulation is implemented.

`actant.addComponent('volumeEffect', { effectPreset: 'fire', processPreset: 'global' })` creates an independent shader effect. Both components may coexist on one Actant. The 13 volume presets are `fire`, `smoke`, `fireball`, `explosion`, `plasma`, `steam`, `portal`, `vortex`, `energyShield`, `electricOrb`, `blackSmoke`, `torch`, and `campfire`. Optional overrides: `size` (XYZ local half extents, 0.01–1000 each), linear HDR `color` (RGBA, RGB 0–64, A 0–1), `density` and `speed` (0–16), integer `seed` (0–16777215), `processPreset` (`global`, `performance`, `balanced`, `realistic`). Presets inherit values until explicitly overridden. The explosion is a looping pulse, not a gameplay-triggered burst.

AVI integrates animated local density along the view ray inside an ellipsoid, using 2/4/6 samples and one billboard. It approximates absorption, emission and light response. For near-plane crossings, AVI uses a viewport quad and reconstructs view rays clipped to the near plane, rather than rejecting the bounding sphere. It retains the same record, instanced pipeline and sample budget. Depth testing is still approximate (center depth clamped to the clip range); correct intersections with opaque geometry remain pending. It has no soft depth intersection or six-way baked lighting. The renderer reserves the normal two-sample quality when possible, otherwise admits one-sample volumes before restoring samples. Continuity headroom scales with the largest visible footprint; the hard ceiling remains six screen equivalents or the nominal target, whichever is larger. Under overload, nearer candidates take priority before alpha composition is sorted back to front. Effects can still be omitted when the finite sample or memory budget is exhausted. `volumeTargetPixels` is the nominal budget and `volumeBudgetPixels` includes actual continuity work when required. Admitted AVI effects share a packed storage buffer (96 bytes per record, with bounded spare capacity after growth), one frame upload and one instanced draw per consecutive volume run. Alpha particle emitters may split the runs; no per-volume bind group is allocated. `volumeInstances` is the admitted count; `volumeDraws` is the actual run count. `volumeEffectBytes` counts current AVI GPU capacity, not postprocessing volume allocation or total VRAM; `volumeEffectCPUBytes` counts explicit packing scratch. Particles remain GPU-instanced per emitter. Scene/Worker limits remain 10,000 Actants. No physical speed or realism guarantee is implied.

The public entry exports `vfxPresetNames`, `vfxDefaultPreset`, `vfxSettings`, `volumePresetNames`, `volumeDefaultPreset`, `volumeProcessPresets` and `volumeEffectSettings`.

## Editor coordinate labels (0.10.39)

Vector inputs display explicit axis letters and a shared axis palette. Authored component and scene values, units and runtime API remain unchanged.

## gaussianSplat (0.10.47 experimental)

The editor creates Gaussian components with `sourceAxes: '3dgs'` to apply the local Z half-turn without rotating the Actant. Specify this field when creating components from code. Missing values behave like `'native'` for legacy scenes and already aligned captures.

Set `asset` to a registered PLY/XGS/SOG v1/v2/v3 asset ID. Optional fields: `processPreset` (`global`, `performance`, `balanced`, `realistic`), `lod` (true), `relighting` (false), `castShadows` (false), `receiveShadows` (true), `windResponse` (0, range 0–4). An empty asset is unassigned. Use `decodeGaussianPLY`, `encodeGaussianStream`, `openGaussianStream`, and `gaussianSplatSettings` for native asset processing. Runtime documents share assets by ID; see [limits and format](../docs/GAUSSIAN_SPLAT.md).

## Floating origin in Worker scenes

In the scene inspector under World, enable `floatingOrigin` and set `originThreshold` (4096 by default). For programmatic scenes, set both on `document.settings.world` before opening the scene. An explicit engine creation option `floatingOrigin: true` or `false` overrides the scene. The authoring viewport uses the false override. Play follows the scene.

Use world-space points for conversion, taking parent transforms into account. For example, in a Worker script, store a waypoint with `this.waypoint = this.engine.toGlobal(localWorldPoint)` and retrieve it later with `this.engine.toLocal(this.waypoint)`. The offset is available as `this.engine.origin`. Vectors and velocities require no conversion. See [world grid](../docs/OCCLUSION.md) for horizontal thresholds, physics groups and cache invalidation.

## Local Light Probes (0.10.163)

A Light Probe is a scene component independent of `light`. The Editor provides **Light Probe** in the creation menu, draws its influence box on selection and exposes **Hornear Light Probe** / **Limpiar bake** in the Inspector. The baked JSON is intentionally hidden from the ordinary field editor.

| `components.lightProbe` | Default | Contract |
|---|---|---|
| `mode` | `both` | `diffuse`, `reflection`, `both` |
| `mobility` | `static` | `static` (default, capture is reused until an authored change or explicit bake) or `dynamic` (allows authored updates; camera movement never triggers a bake) |
| `bakeMode` | `auto` | `auto` (Editor bakes after creation and committed transform/probe edits) or `manual` (explicit Inspector bake only). Legacy scenes without this field default to `auto`. |
| `halfExtent` | `[4,3,4]` | Positive local-axis half extents |
| `blendDistance` | `1` | Positive, no greater than the smallest half extent |
| `resolution` | `32` | `32` or `64`; reflection bake stores a 32-pixel cubemap |
| `captureSky` | `true` | Include sky in capture |
| `reflectionAsset` | `''` | Optional project environment asset ID |
| `bakeData` | `''` | Compact JSON under 256 KiB: 36-float `sh` and/or 32-pixel six-face binary16 base64 reflection mip chain |

At most four active probes are selected by distance to the active camera. Their influence volumes follow the Actant's world transform and scale. The `performance`/small-device path retains only diffuse SH (36 float32 words = 144 bytes per probe); reflection cubemaps are not uploaded for those profiles. Runtime probes without a bake use the current environment's diffuse SH where applicable.

Call `await engine.bakeLightProbe(actant)` to capture six 90-degree HDR views from the Actant's world position and receive a `bakeData` JSON string. Assign that string to the scene component through the authoritative scene editing API; the method itself does not mutate the saved document. The Editor automatically bakes `bakeMode: 'auto'` probes after creation, gizmo release or committed Inspector edits; `manual` probes use the explicit bake button. Neither mode schedules baking in the game frame loop or during pointer movement. The capture uses a temporary GPU target, suppresses gizmos and the probe being baked, and restores them afterward.

### Local Light Probes in ambient and IBL scenes (0.10.166)

An enabled, baked `lightProbe` contributes local spherical-harmonic diffuse lighting in both `ambient` and `ibl` environment lighting modes. In balanced and realistic profiles its 32×32 reflection mip chain can also be uploaded; the performance profile uses only 36 float SH coefficients (144 bytes). The global ambient color remains the fallback outside local probe volumes. Explicit `engine.setEnvironmentProbes(...)` probes remain active when there are no authored Light Probe components.

### Light Probe resource ownership (0.10.168)

Six-face probe captures use the renderer's tracked GPU Resources for their temporary output and release it even if capture fails. Captures without sky restore both `background` and `backgroundOnly`. Authored active probes retain ownership of scene synchronization after baking; explicit environment probes are restored when there are no active authored components. Disabling IBL and all local probes clears stale spherical-harmonic lighting coefficients. The performance preset remains diffuse SH only (144 bytes per probe), without local reflection cubemaps.

### Background panorama validation (0.10.172)

Selecting a panorama asset from Solid changes the authored background mode to HDR; video files select Video. The Unified Update Lab includes a native GPU panorama sky test that checks rendered HDR pixels with IBL disabled.
