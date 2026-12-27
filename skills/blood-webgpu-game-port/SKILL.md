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
- Parity tests compare the original tick against the Blood tick for a scripted run and pass.
- `blood check`, `blood test`, WASM build validation, and headless browser smoke tests pass.
- Frame pacing improves or holds at display refresh (165 Hz target, never capped at 60 Hz), with no shader hitch on the first camera sweep.

## Migration Principles

- **Convert, do not redesign.** If a change would alter what the player sees, feels, or does, put it back and fix the port instead.
- **Migrate one subsystem per commit.** Each commit must leave the game playable and parity tests green.
- **Keep the original tick as an oracle.** Copy the pre-port tick function into `sandbox/reference/` (never imported by the build) and drive it in Node parity tests only. Delete the copy when parity is signed off.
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
- Tick: <hz>, accumulator max substeps <n>, gravity <value>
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

1. Add the Blood layout: `package.blood`, `lib.blood`, `<game>.blood`, `<game>_tests.blood`, and the Tier-1 modules the game needs (`sim.blood` and `spatial.blood` always; `terrain.blood` only if the game has a heightfield or ground deformation) as described in `../blood-engine-web-sim/SKILL.md`.
2. Set up the WSL Ubuntu 24.04 toolchain scripts (`build.sh speed`, `build.sh size`) using Blood 0.0.22, Clang 18.1.3, `wasm-ld` 18.1.3, and Binaryen 108 with explicit `wasm-opt` flags and a `WebAssembly.validate()` gate.
3. Create `SimCore.new()` with all FFI buffers preallocated once via `Vec.filled`: `input_buf` (8 x f32), `instance_buf` (10 x f32, max 16384), `tracer_buf` (8 x f32, max 2048), `audio_buf` (4 x f32, max 64), `camera_buf` (26 x f32), `stats_buf` (12 x u32). Size each to the parity spec's max counts.
4. Export the raw slice pointer through an internal `extern service SelfSlicePtr` resolved by `@export("engine_raw_slice_ptr")`, with the singleton boxed via `std.hot.box_new<Engine>(move eng)` and latched with `std.sync.latch_process_seed(handle)`.

## Step 5: Port the Tick in Subsystem Order

Port and verify one row per commit. After each row, run the Node parity test for that subsystem.

| Order | Source subsystem | Blood landing spot |
| --- | --- | --- |
| 1 | Input frame ingest and camera state | Tier-2 `step` writes from `input_buf`, camera export to `camera_buf` |
| 2 | Player movement, look, camera math | Tier-2 rules plus `sim.blood` frustum helpers |
| 3 | Map and walls (plus ladders and nav only if used) | Staging upload via `load_map` and `load_walls`; add `load_ladders`, `build_navigation`, and `nav_reachable` only when the game has ladders or pathfinding |
| 4 | Terrain heightmap and deformation (optional) | `terrain.blood` (`height_at`, `raycast_segment`, `deform_crater`, dirty chunks); skip entirely for flat or arena maps |
| 5 | Entity storage, queries, collision | `spatial.blood` SoA storage, sector AABB and grid broadphase |
| 6 | Weapons, projectiles, hitboxes | Tier-2 rules writing `tracer_buf` and event ring |
| 7 | AI and spawns (flow-field navigation only if used) | Tier-2 systems using validated nav when present; omit flow fields for games without pathfinding AI |
| 8 | Scoring, timers, win/lose, RNG | Tier-2 state exported through `stats_buf` |
| 9 | FX and audio event emission | Tier-2 event ring (`EV_EFFECT`, `EV_AWARD`, `EV_SAY`, `EV_FEED`) drained into `tracer_buf` and `audio_buf` |

Rules while porting:

- Use explicit literal suffixes, typed array repeats, heap `Vec.filled` for large buffers, tight scopes for `let vw = soa.view_of_mut()`, and `match move r` for linear `Option` values.
- Keep runtime steps under `provide { SimClockPolicy.Fixed60 }` and test steps under `provide { SimClockPolicy.DeterministicTest }`.
- Do not reallocate exported buffers. Reset transient state via `terrain.restore_base()`, `clear_fx()`, recorder reset, and arena clears.
- Mirror Blood outputs into the existing client state shape so the HUD and renderer code paths stay unchanged.

## Step 6: Wire the WASM Module into the Game

1. Load the built WASM once at boot and assert zero host imports with `WebAssembly.Module.imports(mod).length === 0`. Create typed-array views over the exported buffer pointers once and cache `memory.buffer`. Guard every view use with a detached-view check (`memory.buffer !== cachedBuffer` throws), and preallocate enough initial WASM memory pages that memory never grows at runtime. Wrap the views; never slice or copy them per frame.
2. Each render frame at display refresh (165 Hz target): write the input frame into `input_buf`, advance the fixed 60 Hz accumulator, then read `instance_buf`, `tracer_buf`, `audio_buf`, `camera_buf`, and `stats_buf`. Never tie simulation steps to render frames or cap rendering at 60 Hz.
3. Delete the JS tick implementation from the build path. The original stays only in `sandbox/reference/` for parity tests.
4. Keep all UI, menus, audio playback, and persistence in JS. They consume exported state and events.

## Step 7: Switch to `WebGPURenderer`

Apply `../webgpu-web-game-design/SKILL.md` without changing the look:

1. Alias only the bare specifier with `{ find: /^three$/, replacement: "three/webgpu" }` in Vite so `three/tsl` and `three/addons` still resolve. Confirm only one Three.js copy exists in the bundle.
2. Replace `WebGLRenderer` construction with `WebGPURenderer`, `await renderer.init()`, and keep the `?webgl` fallback path.
3. Pre-compile all materials with `renderer.compileAsync(scene, camera)` during the loading screen. Include FX, decal, terrain, and overlay materials.
4. Convert repeated meshes to `InstancedMesh` batches fed from `instance_buf`, one batch per `mesh_id`. Preserve original materials, scales, rotations, and colors.
5. Feed pooled tracers and particles from `tracer_buf`; keep original visuals, just pool them.
6. For dense particle or bullet-heaven workloads, move updates to WebGPU compute via TSL and cap counts on the WebGL2 fallback so output matches the original.
7. Update terrain only for dirty chunks from Blood, at most 4 chunks per frame, and recompute neighbor-edge normals so chunk seams do not appear. Keep LOD and culling thresholds identical to the original unless the change is visually neutral.
8. Interpolate transforms between 60 Hz simulation substeps using `prev` and `curr` on every render frame at display refresh (165 Hz or higher); snap on respawn or teleport.
9. Keep camera aspect, FOV, near, far, and frustum matrices in sync every frame from `camera_buf` and resize events.
10. Leave HUD markup, CSS, tooltips, minimap, and audio wiring untouched. Only re-point them at the exported state.

## Step 8: Parity Verification

Create a Node script (for example `parity.mjs`) that runs the reference tick and the WASM tick with the same seeded PRNG and scripted inputs for 600 ticks (and again for 1,000+ ticks for the determinism checksum) and asserts:

- Entity counts and positions within a small documented tolerance.
- Projectile hits, damage, ammo, reload, kills, scores, and timer values exactly.
- Terrain heights and deformed crater results.
- `nav_reachable` for every spawn and objective.
- `stats_buf` and recorded replay readback.

Then run headless browser checks:

- Default path and `?webgl`, with console errors and WebGPU validation errors failing the run.
- Scripted camera sweep with frame-time budget and a startup hitch check.
- Pointer Lock mocked with the Playwright `page.addInitScript` stub from `../webgpu-web-game-design/SKILL.md`, never live. No headed browsers, pyautogui, Win32 `SendInput`, or desktop GUI automation.
- A 10x restart leak check using `AbortController` listener cleanup, asserting listener, timer, and audio-voice counts stay flat.
- Compare screenshots of every screen to the baseline and inspect differences.

Finish with a manual playtest checklist covering controls, camera, HUD, audio toggles, pause, restart, resize, and persistence.

## Step 9: Cleanup and Handoff

- Remove the reference tick copy from `sandbox/reference/` after sign-off.
- Remove dead JS simulation code, unused deps, and the old renderer import.
- Commit parity tests, `PARITY.md`, and both build scripts (`speed` and `size`).
- Report what changed, measured FPS and build size before and after, and what stayed byte-for-byte in the player experience.

## Hard Stop Conditions

Stop and fix the approach instead of proceeding if any of these appear:

- A map, camera, entity cap, or HUD panel needs to shrink to fit Blood or WebGPU.
- Simulation logic exists in both JS and Blood.
- FFI buffers get reallocated, pushed, or resized after init.
- Parity test tolerance is widened to hide a behavior change.
- The WebGL2 fallback is broken, untested, or drops core features.
- A test run needs a headed browser, live Pointer Lock, or GUI automation to pass.

## Anti-Patterns

- Rewriting the game into a generic template or different genre while porting.
- Porting rendering into Blood or simulation into shaders.
- Copying typed arrays out of WASM memory every frame instead of reading views.
- Swapping the renderer and the simulation in one giant commit.
- Declaring success from a passing build without the reference parity run.
