---
name: webgpu-web-game-design
description: Design, architect, and render crisp 165 Hz+ Three.js WebGPU (three/webgpu) web games with WebGL2 fallback, smooth frame pacing, instanced batching, and solid camera/input/HUD UX. Use for WebGPURenderer setup, frame pacing, or web game polish. Pairs with blood-engine-web-sim.
---

# WebGPU Web Game Design

Build browser games on Three.js `WebGPURenderer` (`three/webgpu`) that hold the display's refresh rate (165 Hz on a 165 Hz display), start without shader hitches, and feel finished. Works standalone or with `blood-engine-web-sim` supplying the CPU simulation.

## 1. Renderer Stack and Fallback

- Alias only the bare specifier in the bundler config so `three/tsl` and `three/addons` still resolve: `resolve: { alias: [{ find: /^three$/, replacement: "three/webgpu" }] }` (Vite).
- Create one `WebGPURenderer` and `await renderer.init()` before building the scene graph. It falls back to WebGL2 automatically when WebGPU is unavailable.
- Support `?webgl` in the URL to force the WebGL2 path and test both backends: `new WebGPURenderer({ forceWebGL: new URLSearchParams(location.search).has("webgl") })`. The URL flag does nothing unless you pass `forceWebGL`.
- Keep simulation decoupled from rendering. The renderer reads state, interpolated transforms, and flat typed-array buffers, and passes in an input frame. Never read DOM or camera state inside simulation.
- Drive the loop with `renderer.setAnimationLoop`. Render at the display's refresh rate, targeting 165 Hz on a 165 Hz monitor, and never cap rendering at 60 Hz. Run simulation on a fixed-step accumulator decoupled from render rate; render frames interpolate between simulation ticks. Use 60 Hz for a new game; for an existing game keep its own tick rate.
- **Expect render frames with no tick.** At 165 Hz over a 60 Hz simulation, most frames run none. Play one-shot sounds and effects only for events published this frame, and hold a key or button tap until a tick has consumed it.

## 2. Frame Pacing and Zero-Hitch Startup

- **High-refresh pacing:** budget for 165 Hz (about 6.06 ms per frame), not 60 Hz (16.6 ms). Avoid frame-rate caps, `setTimeout(16)` loops, or skipping renders to match the simulation tick. Let the display refresh drive `setAnimationLoop` and keep per-frame render work well under 6 ms. Test on a high-refresh display or Chromium with display refresh overridden when available.
- **Pre-compile before frame 1:** call `renderer.compileAsync(scene, camera)` (or compile every material variant) during the loading screen so the first camera sweep does not stall on shader compilation.
- **Warm every material variant:** spawn, show for zero frames, or precompile each shader used by FX, decals, terrain, and UI overlays.
- **Interpolate:** keep `prev` and `curr` transforms per simulated entity; render at `lerp(prev, curr, accumulator / dt)`, and `slerp` rotations. Take both transforms from the same row or match them by entity id, never by row number, because rows shift when an entity dies. Snap when teleporting or respawning.
- **Camera look at render rate:** apply mouse look directly in the host each render frame. Interpolate only the followed position. Look that waits for a 60 Hz tick feels laggy at 165 Hz.
- **Dirty updates only:** when terrain deforms (craters, digs), update only the changed chunks flagged by the simulation. Never rebuild the whole terrain mesh.
- **Cap dirty uploads:** rebuild at most 4 terrain chunks per frame from the dirty list and carry the remainder to the next frame. When a chunk changes, recompute normals along its neighbor edges too, so lighting and geometry stay seamless across chunk borders.
- **Upload once:** copy flat buffers into `InstancedMesh` / `InstancedBufferAttribute` arrays with `needsUpdate = true` only when counts or values change. Reuse arrays; do not allocate per frame.
- Pool all transient objects (tracers, particles, muzzle flashes, damage numbers, audio voices) with fixed capacity and an active count.
- Cap `renderer.setPixelRatio(Math.min(devicePixelRatio, 2))` and expose a quality toggle for shadows, post FX, and particle counts.

## 3. WebGPU Performance Patterns by Genre

- **Instanced batching:** one `InstancedMesh` per `mesh_id`. With `blood-engine-web-sim`, each `inst` row is 20 x f32 (current and previous position, scale, and rotation, then mesh id, team, entity id). A row is not a matrix: each render frame, blend previous and current by `alpha`, compose a matrix with reused scratch objects, and write it to the batch for that `mesh_id`, then set `count`. For very large counts, upload the rows once per tick as a storage buffer and blend in a TSL vertex node. Preallocate the documented maximum.
- **Pooled FX:** start pooled effects from the simulation's `events` rows, reading only the first `event_count` rows of this frame. The pool then animates them at render rate in a single line/quad batch; never allocate.
- **Dense particles / bullet heavens:** use WebGPU compute via TSL for thousands of independent particles. Keep readback to the CPU zero or rare (scores, events), and cap counts on the WebGL2 fallback. Minimal pattern:

```js
import { Fn, instancedArray, instanceIndex, uniform, vec3 } from "three/tsl";

const count = 100000;
const positions = instancedArray(count, "vec3");
const velocities = instancedArray(count, "vec3");
const dt = uniform(0);
const accel = vec3(0, -9.81, 0);

const update = Fn(() => {
  const v = velocities.element(instanceIndex);
  v.addAssign(accel.mul(dt)); // gravity changes velocity, velocity changes position
  positions.element(instanceIndex).addAssign(v.mul(dt));
})().compute(count);

// per frame: dt.value = frameDt; renderer.compute(update);
```

- **Draw-call budgets by genre:** stay under these targets; batch or instance anything above them.

| Genre | Target draw calls | Notes |
| --- | --- | --- |
| Bullet heaven / twin-stick | 20 to 40 | 1 to 3 instanced batches for enemies and bullets, 1 particle compute pass |
| Side-scroll platformer | 30 to 80 | Tiled background batches, instanced props, one FX batch |
| First-person shooter | 150 to 300 | Opaque level chunks, instanced props, one transparent FX batch |
| 3D survival / crafting | 100 to 250 | Instanced resources, chunked terrain, pooled build ghosts |
| WebGL2 fallback | 100 or fewer | Drop particle count and post FX first |

- **LOD:** pick mesh LOD by squared distance with hysteresis to avoid popping. Hide sub-pixel instances.
- **Frustum culling:** derive the frustum from the live camera each frame (aspect, FOV, near, far updated on resize and zoom). Cull on the CPU over SoA arrays before filling instance buffers; do not enable per-instance culling that WebGPU cannot batch.
- **Shadows and lights:** one shadow-casting directional or spot light unless the genre demands more. Tighten shadow camera bounds to the play area.
- **Materials:** share materials; vary via instance color or UV offsets. Avoid per-object material clones.

## 4. Camera and Input Lifecycle

- **Pointer Lock:** request on explicit user gesture (click "Play" or canvas click). Suppress `contextmenu` on the canvas. Auto-unlock on Pause, menus, modals, and `visibilitychange`. Re-lock only on a new gesture.
- **Sensitivity and inversion:** expose mouse sensitivity and optional invert-Y in settings, persisted.
- **Camera modes:** keep the game's designed camera (first-person, third-person, orbit, side-scroll). Provide zoom headroom and smooth follow with interpolation, never hard snaps except on respawn.
- **Resize:** update camera aspect, renderer size, and any screen-space FX on `resize` and `orientationchange`; use `ResizeObserver` on the canvas container.
- **Input abstraction:** map keyboard, mouse, touch, and gamepad to one action set. Keep raw device handling in the host layer; pass an input frame to simulation.

## 5. HUD and UX Standards

- **Vitals and progression:** keep each HUD element uncluttered, with big readable numbers, no overlapping panels, and no scrollbars. Split vitals, XP/level, and resource or objective counters cleanly across separate corners when the game is dense (for example survival or crafting games); cramming everything into one corner block is not required.
- **Inventory and build displays:** square slots at fixed aspect ratio, never truncate icons or counts. Show name, stats, and description on hover or focus tooltip. Show hotkeys on the slot.
- **Objectives and feedback:** persistent objective line, transient banners for wave/round events, damage and hit markers, clear win/lose screens with instant restart.
- **Minimap:** directional player arrow, fog-of-war or explored mask, objective markers. Rotate or fix north consistently per genre.
- **Audio:** separate master, music, and SFX toggles persisted in settings. Never start or stop voices with abrupt gain jumps: ramp gain with `linearRampToValueAtTime` over about 50 ms. On mute, call `audioCtx.suspend()` (and `resume()` on unmute) instead of leaving nodes running. On every one-shot voice, call `osc.stop()` and `disconnect()` in `onended`. No hanging hum, no duplicated music loops.
- **Restart and reset:** reset simulation state, timers, pools, listeners, and audio in one `resetGame()` path. Register listeners with `AbortController` (`addEventListener(type, fn, { signal })`), call `controller.abort()` on reset, and create a new controller for the next session. Never leak `setInterval`, `requestAnimationFrame`, or event listeners across restarts. Run a 10x restart leak check: restart 10 times and assert listener, timer, and audio-voice counts stay flat.
- **Persistence:** store settings and progression in `localStorage` under one versioned key with safe JSON parsing and schema defaults.
- **Accessibility:** remappable or at least listed controls, colorblind-safe team colors, pause on window blur.

## 6. Safe Headless Verification

- Run browser checks strictly headless (`headless: true`). Capture console errors and `pageerror`; fail on any WebGPU validation error.
- Smoke test both backends: default (WebGPU when available) and `?webgl`.
- Mock Pointer Lock in automation: stub `requestPointerLock` and move deltas directly, and never rely on real cursor capture. Reusable Playwright init script:

```js
await page.addInitScript(() => {
  let locked = false;
  Object.defineProperty(document, "pointerLockElement", {
    get: () => (locked ? document.body : null),
  });
  Element.prototype.requestPointerLock = function () {
    locked = true;
    document.dispatchEvent(new Event("pointerlockchange"));
    return Promise.resolve();
  };
  document.exitPointerLock = () => {
    locked = false;
    document.dispatchEvent(new Event("pointerlockchange"));
  };
});
```
- Never launch headed browsers, pyautogui, Win32 `SendInput`, or desktop GUI automation. Never steal the user's OS cursor.
- Measure frame time over a scripted camera sweep and assert no long frames after startup.
- Finish with a short manual playtest checklist for the user: controls, camera, HUD readability, audio toggles, resize, pause/resume, restart, persistence.

## Anti-Patterns

- Creating `WebGLRenderer` directly or letting the WebGPU alias slip to a second Three.js copy.
- First visible frame compiling shaders during camera movement.
- Per-frame `new Float32Array`, `new Vector3`, or object churn in the render loop.
- Reading GPU buffers back to CPU every frame.
- Rebuilding terrain or all instances when one chunk or one entity changed.
- Pointer Lock that traps the cursor on pause or menu screens.
- Audio nodes left running after mute or restart.
- Reporting a headless test pass without checking console and WebGPU validation errors.
