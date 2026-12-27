---
name: blood-engine-web-sim
description: Build or port any web game's CPU simulation layer into Blood 0.0.22 (engine_blood) WASM without redesigning the game. Use for .blood modules, zero-copy FFI buffers, terrain/spatial cores, deterministic tests, or Blood toolchain quirks.
---

# Blood Engine Web Sim

Move a web game's CPU simulation into Blood/WASM (`engine_blood`, Blood 0.0.22) while keeping the game identical in genre, scale, camera, controls, visuals, and UI. Blood runs the headless simulation; the browser renderer stays untouched. Pair with `webgpu-web-game-design` for rendering.

## 1. Parity Spec Before Code

Write `PARITY.md` in the project root before editing any file. Record:

- **Genre and camera:** exact genre, camera mode (first-person, third-person, orbit, side-scroll) and zoom/FOV numbers.
- **World bounds and units:** `WORLD_HALF`, `MAP_CLAMP`, heightmap extent, cell size, meters vs pixels, gravity, tick rate.
- **Entities:** every entity, enemy, projectile, pickup, vehicle, and building type with spawn counts and caps.
- **Controls:** keys, mouse buttons, pointer lock, touch, gamepad, input mapping.
- **HUD and UI:** every panel, bar, counter, minimap, inventory slot, menu, and audio cue.

Then obey these rules:

- Replace **only the tick loop**. Keep geometry, materials, animations, shaders, and UI in the host layer.
- Never shrink or clamp maps to make simulation cheaper.
- Never switch genre or camera (no turning a shooter into an RTS or a top-down grid).
- Never drop meshes, shaders, HUD panels, or audio because Blood cannot render them.
- Once logic moves to Blood, delete the JS/TS duplicate. Never run two sources of truth.
- Mirror Blood outputs back into the client's existing state shape so renderer and UI keep working.

## 2. Two-Tier `engine_blood` Architecture

Declare `namespace engine_blood;` at the top of every core and game file.

### Tier 1: Reusable core

- **`sim.blood`**: fixed 60 Hz accumulator driven by the `SimClockPolicy` algebraic capability. Runtime uses `provide { SimClockPolicy.Fixed60 }` (max 4 substeps); tests use `provide { SimClockPolicy.DeterministicTest }` (max 1 substep). The 60 Hz tick is the simulation rate only: the renderer runs at display refresh (165 Hz or higher) and interpolates between ticks. Also owns camera matrix math (`mat4_perspective_wgpu`, `frustum_from_vp_wgpu`), distance LOD selection, FX/audio rings, and the input replay recorder.
- **`spatial.blood`**: entity storage with `@derive(Copy, std.SoA)` and `MAX_ENTITIES = 12288`; two-level sector AABB (`SectorId` arena) plus uniform grid broadphase (64x64 cells, 32 m cells); `linear struct` teardown receipts (`CollapseReceipt`) for guaranteed teardown.
- **`terrain.blood` (optional)**: include only if the game actually uses a heightfield, ground deformation, or terrain raycasts. It is not required for flat maps, platformers, bullet heavens, or arena games. When used, it provides a chunked heightmap covering 2048 m x 2048 m (`[-1024, +1024]`) at 2 m cells (`1025 x 1025`, 32x32 = 1024 chunks of 64 m), bilinear sampling, central-difference normals, swept `raycast_segment` (no tunneling), runtime `deform_crater`, and a dirty-chunk list.

### Tier 2: Game module

Split into `package.blood` (FFI symbols and exports), `lib.blood` (shared helpers), `<game>.blood` (rules, AI, weapons, vehicles, hitboxes, projectiles, optional navigation, event ring with `EV_EFFECT`, `EV_AWARD`, `EV_SAY`, `EV_FEED`), and `<game>_tests.blood`. Include BFS flow-field navigation only if the source game has pathfinding AI; a bullet heaven, arena shooter, or platformer can omit it entirely.

Keep `package.blood` symbols aligned with exports: `init`, `configure`, `new_match`, `step`, `height_at`, `load_*`, `build_*`, `set_*`, `get_*`, `clear_*`, `engine_*`, `nav_*`.

Upload static world data once from the host world module through a staging buffer: `load_map`, `load_walls`, and only the optional loaders the game uses (`load_ladders` for laddered maps). If the game has navigation, run `build_navigation` and validate with `nav_reachable`; otherwise skip both. The goal is one shared world between renderer and physics, nothing more.

## 3. Zero-Copy FFI Buffer Contract

Allocate every exported `Vec` once inside `SimCore.new()` with `Vec.filled(...)`. Never `push`, resize, or reallocate afterwards: WASM linear-memory growth invalidates JS typed-array views. Export stable pointers and wrap them as `Float32Array` / `Uint32Array` views once.

Also preallocate enough initial WASM linear-memory pages to hold every fixed buffer plus headroom, so the module never grows memory at runtime and no view is detached. On boot assert zero host imports with `WebAssembly.Module.imports(mod).length === 0`. Cache `const cachedBuffer = memory.buffer` when creating views and guard each use with `if (memory.buffer !== cachedBuffer) throw new Error("detached WASM view")` in dev and test builds; fail loudly instead of reading stale typed arrays.

| Buffer | Layout | Max |
| --- | --- | --- |
| `input_buf` | 8 x f32: `move_x, move_z, look_yaw, look_pitch, fire_primary, fire_secondary, toggle_vehicle, buttons` (bitmask bits 0..23) | 1 |
| `instance_buf` | 10 x f32: `pos_x, pos_y, pos_z, scale, rot_x, rot_y, rot_z, rot_w, mesh_id, team_color` | 16384 |
| `tracer_buf` | 8 x f32: `sx, sy, sz, ex, ey, ez, alpha, fx_type` | 2048 |
| `audio_buf` | 4 x f32: `sound_id, x, y, z` | 64 per frame |
| `camera_buf` | 26 x f32: `camPos[3], yaw, pitch, targetPos[3], speed, camMode, vp[16]` | 1 |
| `stats_buf` | 12 x u32 | 1 |

Reset transient state without reallocating: `terrain.restore_base()`, `clear_fx()`, reset the recorder, clear spatial arenas.

## 4. Blood 0.0.22 Compiler and WASM Rules

- **Toolchain:** run Blood 0.0.22 (`~/.blood/bin/blood`), Clang 18.1.3, `wasm-ld` 18.1.3, and Binaryen 108 `wasm-opt` inside WSL Ubuntu 24.04. Trust `blood guide` and `blood map --sig` from the installed compiler over newer upstream docs.
- **Contracts:** no `std.f32.abs` (`@intrinsic("f32_abs")`) in `requires` / `ensures`. Use pure arithmetic inequalities, e.g. `ensures { r => r.len_sq() >= 0.998f32 && r.len_sq() <= 1.002f32 }`.
- **Singleton and raw pointers:** box the engine once with `std.hot.box_new<Engine>(move eng)` and latch it with `std.sync.latch_process_seed(handle)` (keep bit 0 set to `1`). Expose buffer addresses through an internal `extern service SelfSlicePtr` resolved by `@export("engine_raw_slice_ptr")` in the same package. Target 0 WASM host imports.
- **SoA borrowing:** bind `let vw = soa.view_of_mut()` in tight local scopes. A live view borrows the parent (`live_view` on `.len()` or other mut helpers); writing through a call result (`soa.view_of_mut().active[i] = 0u8`) triggers `invalid_place`.
- **Linear types:** consume `Option<LinearType>` with `match move r { .Some(tok) => tok.consume(), .None => ... }`. Never test `if r is .None` (`linear_not_consumed`).
- **Literals and arrays:** suffix every numeric literal (`0.0f32`, `1u32`, `0u64`, `0u8`). Use typed repeats (`[0.0f32; N]`, never `[0.0; N]`). Put large buffers on the heap with `Vec.filled` instead of stack arrays to avoid native test stack overflows.
- **Linking:** Blood 0.0.22 emits linear memory automatically for `--target wasm32-unknown-unknown --emit cdylib`. Never add `--export-memory` to `Ffi.common.ld_flags`; it breaks native `blood test`.
- **Binaryen 108:** never pass `--all-features` (produces invalid modules on LLVM 18 output). Pass explicit flags: `--enable-simd --enable-bulk-memory --enable-sign-ext --enable-mutable-globals --enable-nontrapping-float-to-int --enable-multivalue`. Gate build output on `WebAssembly.validate()`.

## 5. Build and Test

- Provide `./build.sh speed` (optimized) and `./build.sh size` (`-Oz`) running `blood check`, `blood test`, and WASM build validation in sequence.
- Write `*_tests.blood` cases as `test "<module>: <behavior>" { ... }` with `provide { SimClockPolicy.DeterministicTest }`. Cover world bounds (`WORLD_HALF`, `MAP_CLAMP`), spawn coordinates, terrain height accuracy, swept raycasts, wall collision, `nav_reachable`, projectile hits, ammo/reload, and replay readback.
- Write a Node benchmark (`<game>-sim.mjs`) that loads the WASM directly, steps fixed ticks, and asserts parity numbers (entity counts, positions, kills, scores) against the original game. Assert `WebAssembly.Module.imports(mod).length === 0`, and check `memory.buffer` is still the cached buffer after the run.
- Prove determinism with a seeded PRNG owned by simulation state: run 1,000+ ticks twice from the same seed and scripted inputs, fold a running state checksum over `stats_buf` and entity positions each tick, and assert both runs match exactly.
- Gate performance in the same benchmark: measure average throughput (ticks per second) and p99 tick time against a documented budget, and fail the run when either regresses.
- Stay headless: Node scripts and `headless: true` browsers only. Never run headed browsers, pyautogui, Win32 `SendInput`, or any GUI automation, and never trigger live Pointer Lock from tests.

## Anti-Patterns

- Editing the tick loop before `PARITY.md` exists.
- Reallocating a buffer to grow capacity instead of sizing to the documented max.
- Reimplementing movement, collision, or scoring in JS "temporarily".
- Shrinking the map, changing camera distance, or dropping HUD panels to fit the simulation.
- Adding `--export-memory` or `--all-features` to silence a build error.
- Fixing a contract error by branching inside `requires` instead of rewriting the inequality.
