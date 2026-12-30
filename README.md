<p align="center">
  <img src="editor/public/xacteryxengine.webp" alt="Xacteryx Engine logo" width="300">
</p>

<h1 align="center">Xacteryx Engine</h1>
<p align="center"><strong>Native WebGPU. Authoritative simulation. An editor that stays out of the engine.</strong></p>
<p align="center">A JavaScript 3D engine and visual authoring environment for browser games, interactive experiences and GPU-intensive scenes.</p>
<p align="center">
  <a href="#get-started">Get started</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#hands-on-examples">Examples</a> ·
  <a href="src/manual.md">Programming manual</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

> **Release 0.10.196 · pre-1.0 · source distribution.** This is a documentation-focused update to 0.10.195. Xacteryx is under active development, not a claim of production certification. The source distribution has **no project-wide license grant**; see [Licensing](#licensing-and-contributing).

## At a glance

| | |
| --- | --- |
| **Rendering** | Native WebGPU / WGSL, PBR, image-based lighting, shadows, post-processing, instancing, visibility and LOD |
| **Simulation** | Authoritative Web Worker, global Clock, configurable script/physics/presentation rates |
| **Authoring** | Local visual editor, scene hierarchy, Inspector, assets, GLB import, Animator Graph and Play |
| **Gameplay** | JavaScript ES-module scripts, declarative Inspector attributes, physics, character controllers, audio and HUD |
| **Large worlds** | Cell-based visual streaming, occlusion policies, floating origin and resource budgets; subject to [limits](#scope-and-limitations) |
| **Delivery** | Built runtime bundle, separate Play tab, standalone static-game export, optional split client/server publication |
| **Tooling** | Node regression suite, syntax checks, local Unified Update Lab and performance diagnostics |
| **Dependencies** | No third-party npm packages required for the core build; Node.js 20+ for local tooling |

## Why Xacteryx is designed this way

**One engine, three contexts.** Editor viewport, Play and exported games consume the compiled engine rather than maintaining separate implementations of gameplay or rendering. `src/` has no dependency on `editor/` or `tools/`.

**Simulation is not a render callback.** A Worker owns the authoritative scene and global simulation Clock; the main thread owns WebGPU and presentation. Scripts, physics and rendering have distinct rates and lifetimes. This is a scheduling architecture, **not** a guarantee of fixed FPS under overload.

**Visibility before brute force.** Frustum rejection, Hi-Z depth, hybrid occlusion, geometry LOD, impostors, instancing and cell-based residency reduce unnecessary work where the scene and device permit. The renderer exposes counters so these policies can be inspected rather than assumed.

**Resources have owners.** Project loading, CPU/GPU working sets, streaming, Worker messages and disposal are explicit parts of the design. Low-end PCs and mobile hardware remain optimization targets; a fast development GPU is not a substitute for testing on target devices.

## Get started

### Requirements

- **Node.js 20+** for the editor, build and tests. No `npm install` is needed for the core repository.
- A **WebGPU-capable browser and GPU**. Serve content from `localhost` or HTTPS; `file://` is unsupported.
- Windows users can run `START.bat`. On other hosts, use the commands below. Browser/device support and optional isolation-dependent Worker features vary.

```bash
npm run build
npm start
```

Open **http://127.0.0.1:8918/editor/**. Create or open a project, add a cube, camera and light, save the scene, then choose **Play**. Import a `.glb` through the asset workflow to use your own geometry. The local editor server is a development service: **do not expose it publicly**.

The source archive deliberately does **not** contain `build/`; the build creates `build/xacteryx-engine.min.js` and `build/editor.html`. See [build and publication](docs/REBUILD.md).

## Capabilities

The following describes implemented subsystems present in the repository. A source feature is not automatically a guarantee of every editor workflow, device, file variant or physical-performance target.

| Area | Implemented capabilities | Details |
| --- | --- | --- |
| **Rendering** | Native WebGPU pipelines and WGSL, mesh instancing, indirect draw paths, PBR materials, textures, transparency and HDR/tone mapping | [Manual](src/manual.md#7-rendering-lighting-and-quality) |
| **Lighting & environment** | Directional/point lighting, shadow maps, ambient/IBL cubemaps, light probes, sky/atmosphere, linked day/night, weather, wind, layered fog and volumetric lighting | [Manual](src/manual.md#7-rendering-lighting-and-quality) |
| **Post-processing** | Temporal AA/reconstruction, AO, bloom, color grading/LUT and other configurable rendering groups | [Manual](src/manual.md#processing-and-content-presets) |
| **Visibility & scale** | Frustum and hierarchical-Z occlusion, hybrid visibility, occluder selection, static geometry LOD, impostors, cell partitioning/streaming and floating origin | [Visibility](docs/OCCLUSION.md) |
| **Asset pipeline** | GLB/glTF 2.0 binary import, material and texture extraction, animation/skin/morph descriptors, environment images, cubemaps and authored material documents | [Editor](docs/EDITOR.md#glb-import-hierarchy) |
| **Animation** | Skeletal animation, morph targets, clip blending, retargeting, blend trees and an Animator Graph with authored state transitions | [Manual](src/manual.md) · [Changelog](CHANGELOG.md) |
| **Physics** | Rigid bodies, collision shapes, character movement, casts, contacts, joints and asynchronous mesh cooking utilities | [Manual](src/manual.md#5-scripts-and-actants) |
| **Gameplay** | Actants and components, script lifecycle, declarative attributes, prefab/document workflows, input, audio and game HUD | [Manual](src/manual.md#5-scripts-and-actants) |
| **Networking** | Shared/client/server script authority, binary WebSocket session code, headless Node host and optional split client/server export | [Network authority](src/manual.md#network-authority) |
| **Captured scenes** | Experimental 3D Gaussian splatting with PLY, SOG and native XGS streaming tools | [Splatting and limitations](docs/GAUSSIAN_SPLAT.md) |
| **Editor** | Project browser, scene hierarchy, Inspector, asset previews, viewport tools, Animator Graph authoring, Play and game export | [Editor guide](docs/EDITOR.md) |
| **Diagnostics** | Frame/pipeline counters, resource budgets, native browser laboratory, Node tests and deterministic scale benchmarks | [Performance](docs/PERFORMANCE.md) |

### Scene and authoring model

An **Actant** is the engine's scene entity. Scenes are validated version-2 documents with persistent IDs, parent/child hierarchy, local transforms and typed components. The editor creates and saves those documents; the Worker executes the authoritative runtime scene. The coordinate convention is **left-handed, +Y up, +Z forward**. Rotation angles in the scene are in radians.

Selected component families include `render`, `camera`, `cameraController`, `light`, `animator`, `script`, `collider`, `rigidbody`, `character`, `particleSystem`, `volumeEffect`, `gaussianSplat`, `audioSource` and `audioListener`. For exact accepted fields and defaults, consult the [field reference](src/manual.md#9-declarative-field-reference) and the validators in `src/core/scene.js`; do not invent scene JSON properties.

## Hands-on examples

The examples below follow the current source entry points and script conventions. They are intentionally small; for real assets prefer the editor's exported project package.

### 1. Run a scene without the editor

Build the engine and start the local server. Create `lab/hello.html` and `lab/hello.js` next to the repository's existing `lab/procedural-source.js`.

**`lab/hello.html`**

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Xacteryx — First scene</title>
</head>
<body>
  <canvas id="game" width="960" height="540" tabindex="0"></canvas>
  <script type="module" src="./hello.js"></script>
</body>
</html>
```

**`lab/hello.js`**

```js
import { openProjectGame } from '../build/xacteryx-engine.min.js';
import { proceduralSource } from './procedural-source.js';

const canvas = document.querySelector('#game');
const game = await openProjectGame(canvas, null, {
    source: proceduralSource(),
    systems: { scripts: false, physics: false, audio: false }
});

await game.play();
await game.waitForPresentation();
console.log(game.presentation());

window.addEventListener('pagehide', () => {
    void game.dispose();
}, { once: true });
```

Visit **http://127.0.0.1:8918/lab/hello.html**. The provided recipe creates a cube, camera and directional light using built-in geometry. The compiled import is deliberate: the editor server denies browser access to `/src/`. The source-level entry `src/index.js` is for tooling and integrations that serve source modules separately.

### 2. Declare editable script attributes

Create a JavaScript script asset in your project, attach it through a **Script** component and select the script binding. The editor extracts literal `static attributes` metadata **without executing the source**; the runtime validates the same declared types.

```js
import { Script } from 'xacteryx';

export default class Spin extends Script {
    static attributes = {
        x: { type: 'number', default: 0, min: -360, max: 360, step: 1 },
        y: { type: 'number', default: 45, min: -360, max: 360, step: 1 },
        z: { type: 'number', default: 0, min: -360, max: 360, step: 1 },
        enabledSpin: { type: 'boolean', default: true }
    };

    onUpdate() {
        if (!this.attributes.enabledSpin) return;
        const degreesToRadians = Math.PI / 180;
        this.actant.transform.rotateAt(
            this.attributes.x * degreesToRadians,
            this.attributes.y * degreesToRadians,
            this.attributes.z * degreesToRadians
        );
    }
}
```

`rotateAt` receives **angular speed in radians per second** and applies the script's simulation delta internally; do **not** multiply by `this.dt` again. Supported attribute types are `number`, `boolean`, `string` and `actant` (an Actant identifier). Numeric descriptors accept `min`, `max` and `step`. For project scripts, `xacteryx` is resolved by the trusted packaging/runtime loader; it is **not** an npm dependency.

The script lifecycle exposes `onInitialize`, `onEnable`, `onUpdate`, `onDisable`, `onDestroy`, `this.actant`, `this.engine`, `this.attributes` and `this.dt`. Script bindings can be enabled independently and assigned shared/client/server authority. See [Script and Actant contracts](src/manual.md#5-scripts-and-actants).

### 3. Open and control a packaged game

When embedding an exported, trusted project with a valid v2 `game.json` manifest, use the package loader and release the session on shutdown:

```js
import { openProjectGame } from './xacteryx-engine.min.js';

const game = await openProjectGame(
    document.querySelector('#game'),
    new URL('./game.json', import.meta.url),
    { allowProjectScripts: true }
);

try {
    await game.play();
    await game.waitForPresentation();
    console.log(game.presentation());
    await game.pause();
    await game.step();
    await game.play();
} finally {
    await game.dispose();
}
```

This example shows the **API contract**, not the literal layout of an editor export: exported `index.html` embeds its validated manifest and should normally be used as generated. Enable `allowProjectScripts` **only for code you trust**. Consult [the integration API](docs/API.md) for scene switching, Inspector reads and paused edits.

### 4. Inspect scene component defaults in Node.js

The engine's source-level authoring utilities can be used by local tools without launching a browser:

```js
import { createSceneComponent, sceneSettings, sceneLimits } from './src/index.js';

const render = createSceneComponent('render');
const camera = createSceneComponent('camera');
const settings = sceneSettings();

console.log({ render, camera, settings, limits: sceneLimits });
```

Run the module from the repository root with Node.js 20+. The defaults come from engine schemas; an Inspector placeholder is not necessarily a serialized value. [Component defaults](docs/API.md#scene-component-defaults) explains normalization and inherited settings.

### 5. Export and serve a game

In the editor, choose **Archivo → Exportar juego**. The publication pipeline validates project scenes, asset references and scripts, then generates the project-local output:

```text
<project>/build/
  index.html
  xacteryx-engine.min.js
  run.bat
  assets/
    scenes/
    ...
```

On Windows, use the generated `run.bat` to serve the game locally. For deployment, host the generated HTML, engine module and asset tree together over HTTPS. Do not open the HTML via `file://`. The project exporter is distinct from `npm run build`, which builds the engine/editor itself. See [publication details](docs/REBUILD.md#export-a-game).

## Architecture

```text
                  AUTHORING / DELIVERY
     editor/public/ ──► local project service
           │                    │
           └── compiled engine ◄┘
                      │
       Play tab / exported game / web integration
                      │
             openProjectGame(...)
                      │
      ┌───────────────┴────────────────┐
      │                                │
  Web Worker                       Main thread
  authoritative Clock              WebGPU / WGSL
  scene + scripts                  GPU resources
  physics + animation              visibility + render
  fixed-step updates               presentation + input
      │                                │
      └──── validated async state ─────┘
```

- **Engine first:** no editor or tooling imports in `src/`; UI adapts to engine schemas and contracts.
- **Single simulation authority:** Worker owns gameplay state; editor state and rendered presentation are not second Worlds.
- **Lifecycle and ownership:** sessions and assets must be disposed; GPU retirement respects in-flight work.
- **Low-end discipline:** independent CPU/GPU budgets, bounded work, streaming and instrumentation. All numerical claims require device-specific evidence.

Read the [architecture](docs/ARCHITECTURE.md), [performance methodology](docs/PERFORMANCE.md), [world grid and occlusion](docs/OCCLUSION.md) and [API](docs/API.md) for technical detail.

## Verification and performance

```bash
npm run check   # JavaScript syntax validation
npm run build   # Generate the engine bundle and editor
npm test        # Node regression suite (requires appropriate test fixtures)
```

After starting the server, open **http://127.0.0.1:8918/lab/** for the native WebGPU laboratory. Node test results do not replace browser/GPU validation, and passing on one GPU does not certify another. The laboratory includes Development/Certification modes, GPU-oriented checks and a consolidated JSON report. See [performance](docs/PERFORMANCE.md) for what the counters measure and do not measure.

**Historical visibility example, not a 0.10.196 benchmark:** a documented 0.10.62 scene used 676 instances of a 1,536-triangle GLB mesh behind a 12-triangle wall. The main-pass count changed from **1,038,348** triangles with occlusion disabled to **12** with the wall fully hiding the meshes. These are submitted main-pass triangles, **not** a general FPS gain, shadow-pass count or a current-device certification. [Method and limits](docs/OCCLUSION.md).

### External GLB fixtures

Large regression GLBs are intentionally excluded from source archives. Some Node/product checks require specific external assets and will report missing fixtures rather than silently pass. Set `XACTORYX_TEST_ASSETS` to a directory mirroring their repository-relative paths:

```text
Xacteryx Test Assets/
  tests/fixtures/animated-robot.glb
  editor/public/audits/assets/lod-sample.glb
  editor/public/audits/assets/animated-robot.glb
  editor/public/audits/assets/material-emissive.glb
  editor/public/audits/assets/material-ao.glb
  editor/public/audits/assets/morph-robot.glb
```

On PowerShell:

```powershell
$env:XACTORYX_TEST_ASSETS = 'C:\Xacteryx Test Assets'
npm test
```

The Unified Update Lab also supports selecting a GLB manually for its browser-side LOD test. This does **not** provide that file to Node tests. Missing fixture details are recorded by the audit. See [build and verification](docs/REBUILD.md).

## Scope and limitations

| Area | Important qualification |
| --- | --- |
| **Maturity** | Pre-1.0 source project; individual subsystems and editor flows are evolving. |
| **Scene size** | Authored scene schema currently limits a scene to **10,000 Actants** and hierarchy depth to **64**; this is not a million-Actant gameplay contract. |
| **Streaming** | Visual cell/asset residency is implemented; unlimited-world gameplay paging and persistent cross-sector simulation are not implied. |
| **WebGPU** | Requires a compatible browser, adapter and secure context; performance varies with device and content. |
| **Gaussian splatting** | Experimental; format coverage, decoding, shadows, relighting and low-end certification have documented restrictions. |
| **Networking** | Authority and split export facilities exist; they are not a turnkey hosted multiplayer service. See the manual for trust and deployment requirements. |
| **Editor vs runtime** | A core API or feature may not have complete Inspector/toolbar parity. Consult the editor guide and changelog. |
| **Performance evidence** | Historical test results are not automatically transferable to this release, scene or hardware. |
| **License** | No project-wide permission for redistribution or commercial use is granted by this archive. |

## Project map

```text
src/            engine, Worker simulation, WebGPU renderer, physics, assets, animation
editor/         local project service and visual editor
lab/            native WebGPU validation and procedural reference scenes
tests/          automated Node regression tests
tools/          build, validation, export helpers and benchmarks
docs/           focused technical guides
vendor/         bundled third-party code (subject to its own terms)
AGENTS.md       owner-controlled engineering rules (read-only)
CHANGELOG.md    version history
```

### Documentation index

| Document | Purpose |
| --- | --- |
| [Programming manual](src/manual.md) | Runtime lifecycle, script APIs, field schemas, scene and material contracts |
| [Integration API](docs/API.md) | `openProjectGame`, public exports, component defaults |
| [Editor guide](docs/EDITOR.md) | Project browser, GLB import, authoring, viewport, Play |
| [Architecture](docs/ARCHITECTURE.md) | Thread ownership, boundaries, engine-first design |
| [Visibility and streaming](docs/OCCLUSION.md) | Occluders, Hi-Z, world cells, limits |
| [Performance](docs/PERFORMANCE.md) | Metrics, budgets, historical physical results |
| [Gaussian splatting](docs/GAUSSIAN_SPLAT.md) | Experimental formats and limitations |
| [Build and export](docs/REBUILD.md) | Launch, compilation, publication and testing |
| [Changelog](CHANGELOG.md) | Historical implementation details and version evolution |

## Licensing and contributing

**No project-wide license grant is included in this source distribution.** Source availability alone does not grant permission to redistribute, sublicense or commercially exploit the engine. Contact the maintainer to clarify usage rights. Bundled third-party components retain their respective terms.

Before proposing changes, read [AGENTS.md](AGENTS.md). It is **owned by the project operator and must never be modified by contributors**. Preserve engine/editor independence, native JavaScript and WebGPU, resource discipline, test integrity and readable code. When reporting a bug, provide the version, browser, OS, GPU, minimal reproduction, expected/actual behavior and relevant lab JSON without private project data.

---

<p align="center"><strong>Xacteryx Engine — build the world, measure the work, own the runtime.</strong></p>
