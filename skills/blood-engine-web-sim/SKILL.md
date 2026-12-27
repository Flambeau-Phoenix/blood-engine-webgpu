---
name: blood-engine-web-sim
description: Build or port any web game's CPU simulation into Blood 0.0.22 (engine_blood) WASM without redesigning the game. Use for .blood modules, WASM buffers and memory, spatial cores, deterministic tests, Blood performance tuning, or toolchain quirks.
---

# Blood Engine Web Sim

Move a web game's CPU simulation into Blood/WASM (`engine_blood`, Blood 0.0.22) while keeping genre, scale, camera, controls, visuals, and UI identical. Blood runs the headless simulation; the browser keeps rendering. Pair with `../webgpu-web-game-design/SKILL.md` for rendering.

**Start from `assets/starter/`.** Copy it into the game project instead of writing the core from scratch. It compiles, passes its tests, and already follows every rule in sections 2 to 4:

| File | Contents |
| --- | --- |
| `sim.blood` | Fixed-step clock with any tick rate, JS-compatible `mulberry32` RNG |
| `spatial.blood` | SoA entity slots with stable ids, uniform grid, nearest-enemy query |
| `game.blood` | Frame, event and packing code, plus placeholder rules to replace |
| `exports.blood` | The four WASM exports |
| `engine_tests.blood` | Tests, a no-allocation check, and `bench_frame` |
| `host.mjs` | JS loader: memory, views, input latch |
| `verify.mjs`, `build.sh` | Headless gate and `speed` / `size` builds |

For speed work, read `references/optimization.md`.

## 1. Parity Spec Before Code

Write `PARITY.md` in the project root before editing any file. Record:

- **Genre and camera:** exact genre, camera mode, zoom and FOV numbers.
- **World:** bounds, units (meters or pixels), gravity, **tick rate and how the source steps time** (fixed, per frame, or variable `dt`).
- **Entities:** every entity, projectile, pickup, vehicle, and building type with spawn counts and caps.
- **Controls, HUD, audio:** every input, panel, counter, menu, and cue.

Then obey these rules:

- Replace **only the tick loop**. Keep geometry, materials, animations, shaders, and UI in the host layer.
- Never shrink maps, switch genre or camera, or drop meshes, HUD panels, or audio to make the port easier.
- Once a subsystem moves to Blood, delete its JS duplicate. Never run two sources of truth.
- Mirror Blood outputs into the client's existing state shape so the renderer and UI keep working.

## 2. Time, Input, and Events

The display usually runs faster than the simulation, so **many render frames run zero ticks**. Every rule here follows from that.

- **Tick rate comes from `PARITY.md`.** Pass the source game's rate and substep cap to `engine_new`. Use 60 Hz only when the source uses 60 Hz, or for a new game. If the source steps with variable `dt`, pick a fixed rate, record it, and compare the feel with the original.
- **Publish events once.** Reset the event count at the start of every frame, even when no tick runs. Otherwise a 165 Hz display replays each 60 Hz sound two or three times.
- **Keep events from every substep.** When one frame runs several ticks, append them all. Count drops when the buffer is full; never grow it.
- **Latch taps.** The host ORs new presses into `pressed` and clears it only after a frame that ran at least one tick. Blood applies `pressed` on the first substep only. Held buttons go in a separate field.
- **Camera look runs at render rate** in the host, so aiming stays smooth. Pass yaw and pitch in as input; do not wait for the tick to turn the camera.

## 3. Memory and Buffer Contract

JS owns the engine handle and all I/O buffers. Boot in exactly this order:

1. Instantiate and assert `WebAssembly.Module.imports(mod).length === 0`.
2. Call `__wasm_call_ctors()` once, if exported.
3. Call `engine_new(...)`. It allocates every internal `Vec` at full capacity and returns a handle (`BigInt`).
4. Allocate the I/O buffers with `blood_alloc(bytes, 16) >>> 0`. A result of 0 means out of memory.
5. **Only then** create the typed-array views.

A fresh module has only about 1 MB of memory, and allocating past that grows it and detaches every existing view. Blood refuses `--initial-memory` in `ld_flags`, so allocating before creating views is the way to size memory. After boot nothing may allocate: check `memory.buffer` every frame and throw if it changed.

| Buffer | Row | Notes |
| --- | --- | --- |
| `input` | 8 x f32: `move_x, move_z, yaw, pitch, held, pressed, 0, 0` | Button masks use bits 0..23 only |
| `inst` | 20 x f32: `pos[3], scale`, `rot[4]`, `prev_pos[3], prev_scale`, `prev_rot[4]`, `mesh_id, team, entity_id, 0` | Valid until the next tick; five vec4s, ready for GPU use |
| `events` | 8 x f32: `kind, entity_id, x, y, z, a, b, tick` | Valid for one frame |
| `stats` | 8 x u32: `steps, inst_count, event_count, alpha (f32 bits), tick, kills, dropped, live` | Written every frame |

- **Previous and current transforms share a row.** Never interpolate by matching row numbers between ticks: rows shift when an entity dies. On spawn or teleport, set previous equal to current.
- Use `entity_id` (slot plus generation) for anything the host tracks per entity, such as name tags or attached sounds.
- Widen a row or add a buffer when a game needs it, for example tracers with start and end points. Give each new buffer a count that follows the same reset rules.

## 4. Precision and Parity

JS numbers are f64. f32 state drifts from the original, and one different hit changes everything after it.

- Use **f64 for simulation state** when the port must match the original, and convert to f32 only while packing. The starter stores f32, which suits new games; change its columns for strict ports.
- RNG, integer counters, timers in ticks, ammo, and inventory must match **exactly**. Port the source's own RNG and keep its call order.
- `sin`, `cos`, `atan2`, `exp`, and `pow` may differ from the browser in the last digits. Allow a small tolerance.
- Compare **one tick at a time from the same starting state**, rather than only at the end of a long run. This finds the real bug instead of accumulated drift.

## 5. Blood 0.0.22 Compiler and WASM Rules

- **Toolchain:** Blood 0.0.22 (`~/.blood/bin/blood`), Clang and `wasm-ld` 18.1.3, Binaryen 108, in WSL Ubuntu 24.04. Trust `blood guide <topic>` and `blood show NAME --sig` over online docs. `show` only works inside a package.
- **Syntax:** `let` is already mutable and `let mut` is refused. Parameters need `mut` or `move` in the signature and again at the call. Suffix numeric literals (`0.0f32`, `1u32`).
- **Exports:** list them in `ffi.symbols`. Slices cross as `(ptr, len)` with `len` in elements. Exports cannot use `fails`.
- **Engine handle:** create with `std.hot.box_new<Engine>(...)`. In `engine_frame`, use `box_take`, run, then `box_put`; the `with_box_mut` closure cannot write to borrowed slices (`block_expand`). Do not store the handle with `std.sync.latch_process_seed`: that is the runtime's shared random seed, and it changes the value to `x | 1`.
- **SoA views:** bind `let e = w.ents.view_of_mut()` in a tight scope. A live view blocks other use of its parent (`live_view`), and two of its columns cannot both be `mut` arguments of one call (`aliased_call_arguments`).
- **Contracts:** no `std.f32.abs` in `requires` / `ensures`. Use plain comparisons.
- **Linear values:** consume `Option<LinearType>` with `match move r { ... }`; `if r is .None` leaves it unconsumed.
- **Linking:** never add `--export-memory` to `ld_flags`. WASM exports memory anyway, and the flag breaks native `blood test`.
- **Binaryen 108:** pass the explicit feature flags in `build.sh`, not `--all-features`, which can emit features that browsers reject. Gate every build on `WebAssembly.validate()`.

## 6. Extending the Starter

- **Terrain, vehicles, ladders, navigation:** not included. Add a module only if the source game has the feature. Terrain needs swept raycasts (no tunneling) and a dirty-chunk list; navigation needs a reachability test for every spawn and objective.
- **Static world data:** upload once at boot through a staging buffer, before creating the views.
- **Reset:** clear state in place or free the engine and create a new one. After creating a new one, rebuild the views.
- Size capacity from `PARITY.md` maximums. The starter supports up to 65,536 slots.

## 7. Build and Test

- Run `./build.sh speed` or `./build.sh size`. Each runs `blood check`, `blood test`, the WASM build, and `verify.mjs`.
- `verify.mjs` checks determinism, identical results at 60 Hz and 165 Hz rendering, no repeated events, matching previous transforms, and a p99 tick budget. Extend it with the game's own rules and set the budget for the target device.
- Write `test "<module>: <behavior>" { ... }` cases for bounds, spawns, collisions, projectile hits, ammo and reload, and scoring.
- Make sure a check can fail: assert that something was hit, spawned, or skipped before trusting a pass.
- Stay headless: Node scripts and `headless: true` browsers only. Never automate the real cursor or trigger live Pointer Lock.

## Anti-Patterns

- Editing the tick loop before `PARITY.md` exists.
- Creating views before the last allocation, or growing a buffer at runtime.
- Playing audio from a buffer whose count was not reset this frame.
- Hard-coding 60 Hz for a game that ran at another rate.
- Loosening parity tolerance to hide a behavior change.
- Hand-writing SIMD or adding `@overflow(wrap)` without a before-and-after measurement.
