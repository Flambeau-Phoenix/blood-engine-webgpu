---
name: blood-webgpu-game-port
description: Convert an existing web game in place to a Blood 0.0.22 (engine_blood) WASM simulation with a Three.js WebGPURenderer, without changing gameplay, visuals, UI, maps, or controls. Use when asked to upgrade or port a current game to Blood and WebGPU.
---

# Blood + WebGPU Game Port

Convert an existing browser game to run its CPU simulation in Blood/WASM and render through Three.js `WebGPURenderer`, with zero visible change to the player. The game's genre, camera, world scale, entity counts, controls, visuals, UI, and audio stay identical. This skill is the migration playbook; load `../blood-engine-web-sim/SKILL.md` and `../webgpu-web-game-design/SKILL.md` for implementation rules.

## Definition of Done

The conversion is done only when all of these hold:

- One tick loop exists, and it runs in Blood. No duplicate simulation logic remains in JS/TS.
- The browser renders through `three/webgpu` `WebGPURenderer`, with the `?webgl` fallback working.
- The player sees the same game: same maps, camera, controls, HUD panels, audio cues, and timings.
- Parity tests compare the Blood tick against golden recordings of the original tick and pass.
- `blood check`, `blood test`, WASM build validation, and headless browser smoke tests pass.
- Frame pacing improves or holds at display refresh (165 Hz target, never capped at 60 Hz), with no shader hitch on the first camera sweep.

## Migration Principles

- **Convert, do not redesign.** If a change would alter what the player sees, feels, or does, put it back and fix the port instead.
- **Migrate one subsystem per commit.** Each commit must leave the game playable and parity tests green. Mid-port, every piece of state has exactly one owner: once Blood owns a subsystem, the remaining JS reads its output and never writes it.
- **Keep the original tick as an oracle.** Copy the pre-port tick function into `sandbox/reference/` (never imported by the build) and use it to record golden files: seed, scripted inputs, and per-tick state. Commit the recordings with the tests, because the reference copy is deleted at sign-off and the tests must still run.
- **Check that the tick is the problem.** Profile the original first. If its tick is under about 1 ms, tell the user that Blood will not raise their frame rate much; the renderer is where the time goes.
- **Optimize only after parity.** WebGPU batching, instancing, and compute are allowed only where output matches the original within the documented tolerance.
- **Snapshot the baseline first.** Before editing, record build size, FPS on a scripted camera path, entity counts, and screenshots of every screen.

## Step 1: Audit

Read the codebase and fill in `PARITY.md` (template below). Locate and list file paths for:

- The frame loop and fixed-step tick (where simulation advances).
- Game state: player, entities, projectiles, pickups, AI, spawns, scoring, timers, RNG.
- World data: map layout, walls, colliders, ladders or nav data, terrain heightmap and any deformation.
- Renderer setup: `WebGLRenderer` vs `WebGPURenderer`, materials, shaders, shadows, post FX, instancing, pixel ratio.
- HUD, menus, tooltips, minimaps, and audio code.
- Input handling: pointer lock, key bindings, touch, gamepad.
- Persistence: `localStorage` keys and save shape.

Flag every place simulation and rendering are mixed in one function, since those are the split points.

## Step 2: Write `PARITY.md`

Save at the project root and keep it updated through the port:

```markdown
# Parity Spec
- Genre and camera: <genre>, <camera mode>, FOV <deg>, zoom <range>
- Tick: <hz as measured in the source>, fixed | per-frame | variable dt, max substeps <n>, gravity <value>
- Numbers: state in f64 (strict parity) | f32, RNG <algorithm and call order>
- World: WORLD_HALF <n>, MAP_CLAMP <n>, units <m|px>, heightmap <extent/cell/chunks>
- Entities: <type: max count> ...
- Projectiles/FX: <type: max count> ...
- Controls: <key/button map, pointer lock behavior>
- HUD: <panel list, positions, values shown>
- Audio: <cue list, toggles>
- Persistence keys: <keys and schema>
- Baseline: build <kb>, scripted camera FPS <n>, screenshot paths <...>
```

Add a "Must not change" list with concrete numbers from the audit so no later step can drift.

## Step 3: Split Simulation from Rendering

Refactor in the original language first, with no behavior change:

1. Move all state mutation into a pure `tick(dt, inputFrame, state)` path. Rendering only reads `state`.
2. Replace direct DOM/event reads inside the tick with an explicit input frame struct.
3. Replace direct audio and particle spawning with event queues (FX events, audio events) drained by the host layer.
4. Seed all RNG inside state and remove wall-clock time reads from the tick.
5. Verify the refactored game still matches the baseline screenshots and scripted run.

This refactor defines the exact boundary the Blood module replaces.

## Step 4: Create the `engine_blood` Workspace

1. Copy `../blood-engine-web-sim/assets/starter/` into the game project and run `./build.sh speed` in WSL. It must pass untouched before you change anything.
2. Set the tick rate, substep cap, world size, cell size, and capacity from `PARITY.md` in the `createEngine` options.
3. For strict parity, change simulation columns in `spatial.blood` to f64 and convert to f32 only in `pack`.
4. Replace the starter's `mulberry32` with the source game's RNG if it uses another one.
5. Add modules (terrain, navigation, vehicles) only for features the source game has.
6. Keep the buffer contract from `../blood-engine-web-sim/SKILL.md`: `input`, `inst`, `events`, `stats`, sized to the parity spec's maximums.

## Step 5: Port the Tick in Subsystem Order

Port and verify one row per commit. After each row, run the Node parity test for that subsystem.

| Order | Source subsystem | Blood landing spot |
| --- | --- | --- |
| 1 | Input frame | `Engine.tick` reads `input`; the host latches taps (`host.mjs`) |
| 2 | Player movement | `Engine.tick`; mouse look and the camera stay in the host at render rate, with yaw and pitch passed in |
| 3 | Map and walls (plus ladders and nav only if used) | New exports that upload static data once at boot, before views are created; add ladders and a navigation reachability test only when the game has them |
| 4 | Terrain heightmap and deformation (optional) | A new `terrain.blood` with height lookup, swept raycasts, craters, and a dirty-chunk list; skip entirely for flat or arena maps |
| 5 | Entity storage, queries, collision | `spatial.blood` slots and grid |
| 6 | Weapons, projectiles, hitboxes | `game.blood` rules; shots and hits go out as `events` rows |
| 7 | AI and spawns (flow-field navigation only if used) | `game.blood`; omit flow fields for games without pathfinding AI |
| 8 | Scoring, timers, win/lose, RNG | Engine state exported through `stats` |
| 9 | FX and audio event emission | `Engine.emit` with one event kind per cue |

Rules while porting:

- Follow the compiler rules in section 5 of `../blood-engine-web-sim/SKILL.md`.
- Do not allocate after boot. Reset by clearing state in place, or free the engine and create a new one with new views.
- Keep the source game's update order inside a tick. Moving collision before movement changes results.
- Mirror Blood outputs into the existing client state shape so the HUD and renderer code paths stay unchanged.

## Step 6: Wire the WASM Module into the Game

1. Load the engine once at boot through `host.mjs`. It allocates everything first and creates views last, because growing WASM memory detaches views. Read the views directly; never slice or copy them per frame.
2. Each render frame: call `engine.frame(dt)`, then play the first `stats[2]` rows of `events`, then draw `inst` blended by `engine.alpha`. Many frames run no tick; they publish no events, and `inst` still holds the last tick.
3. Delete the JS tick implementation from the build path. The original stays only in `sandbox/reference/` for parity tests.
4. Keep all UI, menus, audio playback, and persistence in JS. They consume exported state and events.

## Step 7: Switch to `WebGPURenderer`

Apply `../webgpu-web-game-design/SKILL.md` without changing the look:

1. Alias only the bare specifier with `{ find: /^three$/, replacement: "three/webgpu" }` in Vite so `three/tsl` and `three/addons` still resolve. Confirm only one Three.js copy exists in the bundle.
2. Replace `WebGLRenderer` construction with `WebGPURenderer`, `await renderer.init()`, and keep the `?webgl` fallback path by passing `forceWebGL`. Custom GLSL (`ShaderMaterial`, `onBeforeCompile`) does not run on `WebGPURenderer`: list every use in the audit and rewrite it in TSL to match the baseline screenshots.
3. Pre-compile all materials with `renderer.compileAsync(scene, camera)` during the loading screen. Include FX, decal, terrain, and overlay materials.
4. Convert repeated meshes to `InstancedMesh` batches fed from `inst`, one batch per `mesh_id`. Preserve original materials, scales, rotations, and colors.
5. Start pooled tracers and particles from `events`; keep original visuals, just pool them.
6. For dense particle or bullet-heaven workloads, move updates to WebGPU compute via TSL and cap counts on the WebGL2 fallback so output matches the original.
7. Update terrain only for dirty chunks from Blood, at most 4 chunks per frame, and recompute neighbor-edge normals so chunk seams do not appear. Keep LOD and culling thresholds identical to the original unless the change is visually neutral.
8. Interpolate on every render frame using the previous and current transforms stored in the same `inst` row. Never pair rows by index across ticks. Set previous equal to current on respawn or teleport.
9. Keep the camera in the host: apply look input every render frame, follow the interpolated player, and update aspect, FOV, near, far, and frustum on resize and zoom.
10. Leave HUD markup, CSS, tooltips, minimap, and audio wiring untouched. Only re-point them at the exported state.

## Step 8: Parity Verification

Create a Node script (for example `parity.mjs`) that replays the golden recordings through the WASM engine. Compare in two ways:

1. **Per tick (strict):** load the recorded state for tick N, run one tick, and compare with the recorded tick N+1. This needs a test-only state-loading export. RNG output, counters, ammo, timers, hits, and damage match exactly; positions match within a documented tolerance.
2. **Full run:** play 600 ticks from the same seed. With f64 state and matching math, expect the same kills and scores. If `sin`, `cos`, or `pow` differ from the browser in the last digits, runs can split after a while: record the first tick that differs, prove it is rounding with the per-tick test, and never just widen the tolerance.

Also assert terrain heights and craters, and that every spawn and objective is reachable, when the game has them. Run `verify.mjs` as well: it covers determinism over 1,200 ticks, matching results at 60 Hz and 165 Hz rendering, and repeated events.

Then run headless browser checks:

- Default path and `?webgl`, with console errors and WebGPU validation errors failing the run.
- Scripted camera sweep with frame-time budget and a startup hitch check.
- Pointer Lock mocked with the Playwright `page.addInitScript` stub from `../webgpu-web-game-design/SKILL.md`, never live. No headed browsers, pyautogui, Win32 `SendInput`, or desktop GUI automation.
- A 10x restart leak check using `AbortController` listener cleanup, asserting listener, timer, and audio-voice counts stay flat.
- Compare screenshots of every screen to the baseline and inspect differences.

Finish with a manual playtest checklist covering controls, camera, HUD, audio toggles, pause, restart, resize, and persistence.

## Step 9: Cleanup and Handoff

- Remove the reference tick copy from `sandbox/reference/` after sign-off, then rerun the parity tests from the golden recordings alone to prove they no longer need it.
- Now tune speed, following `../blood-engine-web-sim/references/optimization.md`.
- Remove dead JS simulation code, unused deps, and the old renderer import.
- Commit parity tests, `PARITY.md`, and both build scripts (`speed` and `size`).
- Report what changed, measured FPS and build size before and after, and what stayed byte-for-byte in the player experience.

## Hard Stop Conditions

Stop and fix the approach instead of proceeding if any of these appear:

- A map, camera, entity cap, or HUD panel needs to shrink to fit Blood or WebGPU.
- The same subsystem is simulated in both JS and Blood.
- WASM memory grows or a buffer is reallocated after boot.
- A sound or effect plays more often at a higher refresh rate.
- Parity test tolerance is widened to hide a behavior change.
- The WebGL2 fallback is broken, untested, or drops core features.
- A test run needs a headed browser, live Pointer Lock, or GUI automation to pass.

## Anti-Patterns

- Rewriting the game into a generic template or different genre while porting.
- Porting rendering into Blood or simulation into shaders.
- Copying typed arrays out of WASM memory every frame instead of reading views.
- Swapping the renderer and the simulation in one giant commit.
- Declaring success from a passing build without the reference parity run.
