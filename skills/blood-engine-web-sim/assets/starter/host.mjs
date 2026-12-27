// Browser/Node host for the Blood engine. Owns the I/O buffers, the views and the input latch.
export const IN = 8, INST = 20, EVENT = 8, STATS = 8;

export async function createEngine(bytes, { hz, maxSubsteps, seed, half, cell, cap, maxEvents = 256 }) {
  const module = await WebAssembly.compile(bytes);
  if (WebAssembly.Module.imports(module).length) throw new Error("engine must have zero host imports");
  const x = (await WebAssembly.instantiate(module, {})).exports;
  x.__wasm_call_ctors?.(); // once, before any other export

  // 1. Allocate everything first: allocation can grow memory, which detaches existing views.
  const handle = x.engine_new(hz, maxSubsteps, seed >>> 0, half, cell, cap);
  const alloc = (n) => {
    const p = x.blood_alloc(n * 4, 16) >>> 0;
    if (!p) throw new Error("engine out of memory");
    return p;
  };
  const len = { input: IN, inst: cap * INST, events: maxEvents * EVENT, stats: STATS };
  const ptr = {};
  for (const k in len) ptr[k] = alloc(len[k]);

  // 2. Only now create views, once.
  let buffer, input, inst, events, stats, statsF;
  const bind = () => {
    buffer = x.memory.buffer;
    input = new Float32Array(buffer, ptr.input, len.input);
    inst = new Float32Array(buffer, ptr.inst, len.inst);
    events = new Float32Array(buffer, ptr.events, len.events);
    stats = new Uint32Array(buffer, ptr.stats, len.stats);
    statsF = new Float32Array(buffer, ptr.stats, len.stats);
  };
  bind();
  for (const v of [input, inst, events, stats]) v.fill(0);

  let held = 0, pressed = 0; // bits 0..23 only: an f32 holds integers exactly up to 2^24
  return {
    exports: x, handle,
    get inst() { return inst; },
    get events() { return events; },
    get stats() { return stats; },
    get alpha() { return statsF[3]; },
    get buffer() { return buffer; },
    down(bit) { if (!(held & bit)) pressed |= bit; held |= bit; },
    up(bit) { held &= ~bit; },
    axes(moveX, moveZ, yaw = 0, pitch = 0) {
      input[0] = moveX; input[1] = moveZ; input[2] = yaw; input[3] = pitch;
    },
    /** Call once per render frame. Returns ticks run, which is often 0 above the tick rate. */
    frame(dtSeconds) {
      if (x.memory.buffer !== buffer) throw new Error("WASM memory grew after init: size it up front");
      input[4] = held; input[5] = pressed;
      const steps = x.engine_frame(handle, dtSeconds, ptr.input, len.input, ptr.inst, len.inst,
        ptr.events, len.events, ptr.stats, len.stats) >>> 0;
      if (steps) pressed = 0; // keep a tap until a tick has actually seen it
      return steps;
    },
    free() {
      x.engine_free(handle);
      for (const k in len) x.blood_free(ptr[k], len[k] * 4);
    },
  };
}
