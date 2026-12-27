// Headless gate: node verify.mjs dist/engine.wasm [p99 budget in ms]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createEngine, INST, EVENT } from "./host.mjs";

const bytes = await readFile(process.argv[2] ?? "dist/engine.wasm");
const budgetMs = Number(process.argv[3] ?? 2);
assert(WebAssembly.validate(bytes), "invalid wasm");
const cfg = { hz: 60, maxSubsteps: 4, seed: 1234, half: 1024, cell: 32, cap: 12288 };
const FIRE = 1;

async function run(ticks, renderHz) {
  const e = await createEngine(bytes, cfg);
  e.exports.engine_spawn_drifters(e.handle, 12000);
  let hash = 0x811c9dc5, done = 0, events = 0, frames = 0, idle = 0;
  while (done < ticks) {
    // Script inputs by tick, not by frame, so every render rate sees the same game.
    e.axes(Math.fround(Math.sin(done * 0.05)), 1, 0, 0);
    if (done % 30 === 0 && e.lastFire !== done) { e.down(FIRE); e.up(FIRE); e.lastFire = done; }
    const steps = e.frame(1 / renderHz);
    frames++; done += steps; events += e.stats[2];
    if (!steps) { idle++; assert.equal(e.stats[2], 0, "events repeated on a frame with no tick"); continue; }
    const words = new Uint32Array(e.buffer, e.inst.byteOffset, e.stats[1] * INST);
    for (let i = 0; i < words.length; i += 7) hash = Math.imul(hash ^ words[i], 0x01000193);
  }
  const out = { hash: hash >>> 0, events, kills: e.stats[5], live: e.stats[7], frames, idle };
  assert.equal(e.stats[6], 0, "events dropped");
  e.free();
  return out;
}

// Determinism: same seed and script, twice.
const [a, b] = [await run(1200, 60), await run(1200, 60)];
assert.deepEqual(a, b, "not deterministic");
// A faster display must not change the result, lose taps or repeat events.
const fast = await run(1200, 165);
assert(fast.idle > 0);
assert.equal(fast.hash, a.hash, "165 Hz run diverged from 60 Hz run");
assert.equal(fast.events, fast.kills, "each kill should publish exactly one event");
assert.equal(fast.kills, a.kills);

// Rows hold prev and curr for the same entity, even as others die.
{
  const e = await createEngine(bytes, { ...cfg, half: 128, cell: 16 }); // small arena, so shots land
  e.exports.engine_spawn_drifters(e.handle, 500);
  const last = new Map();
  for (let t = 0; t < 300; t++) {
    e.down(FIRE); e.up(FIRE); e.frame(1 / 60);
    const now = new Map();
    for (let i = 0; i < e.stats[1]; i++) {
      const r = i * INST, id = e.inst[r + 18];
      if (last.has(id)) assert.equal(e.inst[r + 8], last.get(id), "prev belongs to another entity");
      now.set(id, e.inst[r]);
    }
    last.clear(); for (const [k, v] of now) last.set(k, v);
  }
  assert(e.stats[5] > 0, "nothing was hit, so this check proved nothing");
  e.free();
}

// Speed.
const e = await createEngine(bytes, cfg);
e.exports.engine_spawn_drifters(e.handle, 12000);
const ms = [];
for (let i = 0; i < 2200; i++) {
  const t = performance.now(); e.frame(1 / 60); if (i >= 200) ms.push(performance.now() - t);
}
ms.sort((p, q) => p - q);
const p50 = ms[ms.length >> 1], p99 = ms[Math.floor(ms.length * 0.99)];
console.log(JSON.stringify({ bytes: bytes.length, kills: a.kills, events: fast.events, idleFrames165: fast.idle, p50: +p50.toFixed(3), p99: +p99.toFixed(3) }));
assert(p99 < budgetMs, `p99 ${p99.toFixed(3)} ms is over the ${budgetMs} ms budget`);
console.log("ok: verify");
