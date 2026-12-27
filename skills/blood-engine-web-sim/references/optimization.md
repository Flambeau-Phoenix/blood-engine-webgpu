# Blood Optimization Guide (0.0.22, WASM)

Optimize after parity passes, one change at a time. Keep a change only if the p50 or p99 from `verify.mjs` improves over at least 3 interleaved runs **and** the state hash is unchanged.

## What the platform gives you

- **One thread.** `PoolTasks`, `par_for_chunks_mut` and friends compile on wasm32 but run inline. Do not port a job system expecting speed. To free the main thread, run the whole engine in a Web Worker.
- **SIMD128 is on by default**, so LLVM already vectorizes simple loops. `BLOOD_CPU=-mno-simd128` turns it off.
- **ThinLTO is always on** for release WASM. `--lto full` is refused.
- **Overflow and bounds checks stay on** in release builds.

## Measured on the starter

12,000 moving entities, `--opt 3`, Node 24, one desktop PC. Treat these as directions, not promises.

| Change | Result | Lesson |
| --- | --- | --- |
| Skip `sin_cos` when yaw is 0 | about 20% faster tick | Remove work before tuning instructions |
| Hand SIMD on the **branchy** drift loop | about 10% faster tick | `if` in a loop blocks auto-vectorizing; `select` fixes that |
| Hand SIMD on a **plain** `p += v * dt` loop | 25% or more slower | LLVM already did it better |
| `@overflow(wrap)` on four hot loops | about 5% slower | Checks were not the bottleneck; keep them |
| `size` build instead of `speed` | about 55% slower, 23% smaller | Ship `speed` unless download size matters more |

## Order of work

1. **Find the hot loop.** Run `blood bench` on a `bench_*` function (the starter has `bench_frame`), then `blood profile ENTRY --lines` on a native entry. Native numbers find hotspots; only WASM numbers in Node or a browser decide.
2. **Do less.** Skip inactive or sleeping rows, spread distant AI over several ticks, use the grid instead of all-pairs checks, and do not pack when no tick ran.
3. **Fix data layout.** Use `@derive(Copy, std.SoA)`. Split hot columns (position, velocity) from cold ones (names, loot tables). Bind `view_of_mut()` once per loop, not per element.
4. **Stop allocating.** Reuse `Vec`s with `.clear()`. Prove it with a budget on a test wrapper, as `frame_without_alloc` does in the starter. Budgets stop inlining, so never put one on the hot function itself.
5. **Avoid hidden clones.** `Vec.get` and `Map.get` clone. Use `v[i]`, `get_view`, `view_of()[a..b]`.
6. **Remove branches, then try SIMD.** See below.
7. **Hints last.** `@inline` on tiny helpers, `@cold` on rare paths, never both on one function.

`@overflow(wrap)` is required for hashes and RNGs that rely on wrapping. It is a correctness choice there, not a speed trick.

## SIMD pattern that compiled and won

Comparisons are plain operators and give a mask. Two columns of one SoA view cannot both be passed as `mut` to a helper (`aliased_call_arguments`), so keep the loop in one function:

```blood
fn drift_x(mut w: World, half: f32, dt: f32) {
    let e = w.ents.view_of_mut()
    let d = std.simd.f32x4.splat(dt)
    let h = std.simd.f32x4.splat(half)
    let n: u64 = e.x.len()
    let i: u64 = 0u64
    while i + 4u64 <= n {
        let v = std.simd.f32x4.load_slice(e.vx, i)
        let p = std.simd.f32x4.add(std.simd.f32x4.load_slice(e.x, i), std.simd.f32x4.mul(v, d))
        let out = std.simd.f32x4.abs(p) > h
        std.simd.f32x4.store_slice(std.simd.f32x4.select(out, std.simd.f32x4.neg(v), v), mut e.vx, i)
        std.simd.f32x4.store_slice(std.simd.f32x4.clamp(p, -half, half), mut e.x, i)
        i = i + 4u64
    }
}
```

Round capacity up to a multiple of 4, or finish the tail with a scalar loop. Zero the velocity of inactive rows when they are removed, or they keep moving. Avoid `fma` in parity-critical code: it rounds differently from `a * b + c`.

## Crossing the JS boundary

- Call `engine_frame` once per render frame. Never call per entity.
- Write into the caller's fixed buffers and read them through views. Never build strings or JSON per frame.
- `u64` values arrive in JS as `BigInt`. Use them for handles only. Use `>>> 0` on `u32` results.

## When Blood will not help

If the frame is limited by draw calls, shaders or DOM work, a faster tick changes nothing. Profile the original game first. If its tick takes under about 1 ms, say so before porting for speed.
