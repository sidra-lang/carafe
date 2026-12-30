// End-to-end WasmGC & Thin Web Host Smoke Test (`node tests/web_wasm_smoke.mjs`)
// Verifies:
//   1. `build/web/showcase.wasm` + `showcase.mjs` WasmGC instantiation, 0%-idle frames, tabs, timers & HMR.
//   2. `openSseStream` fetch raw UTF-8 chunk stream (split chunks, EOF, clean abort).
//   3. `CarafeWebGLRenderer`: multi-batch `OP_IMAGE`, `OP_LAYER_META` O(1) base VBO cache, triple-buffered
//      ring rotation, white-glyph tinting, `presentCompScroll` base/overlay isolation & culling,
//      dual-page 4K glyph atlas eviction + 1px transparent gutter, and ultra-long line chunking.
//   4. `mountCarafe`: `initialSnapshot` pre-init hydration, mirrored `<textarea>` CJK IME & continuous
//      iOS spacebar-trackpad drag, third-party IME Backspace dedup, thin touch/edge-swipe/wheel forwarding
//      + `carafe_host_present_scroll`, `Cmd/Ctrl+V` single-paste guard, and native file picker / drop batching.

import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { openSseStream, CarafeWebGLRenderer, mountCarafe } = await import(
  pathToFileURL(path.resolve("host/web/carafe.js")).href
);

function mkTarget() {
  const map = new Map();
  return {
    addEventListener(type, fn) { if (!map.has(type)) map.set(type, []); map.get(type).push(fn); },
    removeEventListener(type, fn) { const a = map.get(type); if (!a) return; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    dispatch(type, ev = {}) {
      const e = Object.assign({ type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} }, ev);
      for (const fn of (map.get(type) || []).slice()) fn(e);
      return e;
    },
  };
}

function makeMockGl(hooks = {}) {
  let activeUnit = 100, boundVao = null, scrollClip = [0, 0, 0, 0], scrollShift = [0, 0], layerXf = [0, 0, 1, 1];
  const boundByUnit = new Map();
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, STREAM_DRAW: 7, FLOAT: 8,
    TEXTURE_2D: 9, TEXTURE_MIN_FILTER: 10, TEXTURE_MAG_FILTER: 11,
    TEXTURE_WRAP_S: 12, TEXTURE_WRAP_T: 13, NEAREST: 14, LINEAR: 15, CLAMP_TO_EDGE: 16,
    RGBA: 17, UNSIGNED_BYTE: 18, MAX_TEXTURE_SIZE: 19, BLEND: 20, ONE: 21,
    ONE_MINUS_SRC_ALPHA: 22, COLOR_BUFFER_BIT: 23, TEXTURE0: 100, TEXTURE1: 101,
    TEXTURE2: 102, TRIANGLES: 24, TRIANGLE_STRIP: 5, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 25,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, createProgram: () => ({}), attachShader: () => {},
    linkProgram: () => {}, getProgramParameter: () => true,
    getUniformLocation: (_p, name) => name,
    createVertexArray: () => ({ id: Math.random() }),
    bindVertexArray: (vao) => { boundVao = vao; },
    createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: (loc, _s, _t, _n, _st, off) => { if (loc === 0 && hooks.onAttr0) hooks.onAttr0(off); },
    vertexAttribDivisor: () => {},
    createTexture: () => ({ id: Math.random() }),
    activeTexture: (u) => { activeUnit = u; if (hooks.onActiveTex) hooks.onActiveTex(u); },
    bindTexture: (_t, tex) => { boundByUnit.set(activeUnit, tex); },
    texParameteri: () => {}, pixelStorei: () => {},
    texImage2D: (_t, _l, _i, w, h, _b, _f, _ty, data) => { if (hooks.onTexImage) hooks.onTexImage(activeUnit, boundByUnit.get(activeUnit), w, h, data); },
    texSubImage2D: (_t, _l, x, y, w, h) => { if (hooks.onTexSubImage) hooks.onTexSubImage(activeUnit, x, y, w, h); },
    getParameter: () => 4096, useProgram: () => {}, uniform1i: () => {},
    uniform1f: (loc, val) => { if (hooks.onUniform1f) hooks.onUniform1f(loc, val); },
    uniform2f: (loc, x, y) => { if (loc === "u_scrollShift") { scrollShift = [x, y]; if (hooks.onScrollShift) hooks.onScrollShift(x, y); } },
    uniform4f: (loc, x, y, w, h) => { if (loc === "u_scrollClip") scrollClip = [x, y, w, h]; else if (loc === "u_layerXf") layerXf = [x, y, w, h]; },
    viewport: () => {}, enable: () => {}, blendFunc: () => {}, clearColor: () => {},
    clear: () => { if (hooks.onClear) hooks.onClear(); },
    drawArraysInstanced: (_m, _f, _v, count) => {
      if (hooks.onDraw) hooks.onDraw({ vao: boundVao, scrollClip: [...scrollClip], scrollShift: [...scrollShift], layerXf: [...layerXf], count, imgTex: boundByUnit.get(102) });
    },
    _state: () => ({ activeUnit, boundByUnit, boundVao }),
  };
  return gl;
}

function makeMockCanvas2d(ctxOps = [], onFont = null) {
  let _font = "";
  const ctx = {
    get font() { return _font; }, set font(v) { _font = v; ctxOps.push({ op: "font", v }); if (onFont) onFont(v); },
    fillStyle: "", textBaseline: "", measureText: (s) => ({ width: (s ? s.length : 0) * 8.13 }),
    setTransform: (a, b, c, d, e, f) => ctxOps.push({ op: "setTransform", a, b, c, d, e, f }),
    clearRect: (x, y, w, h) => ctxOps.push({ op: "clearRect", x, y, w, h }),
    save: () => ctxOps.push({ op: "save" }), beginPath: () => {}, rect: (x, y, w, h) => ctxOps.push({ op: "rect", x, y, w, h }),
    clip: () => ctxOps.push({ op: "clip" }), translate: () => {}, scale: () => {}, drawImage: (img, x, y, w, h) => ctxOps.push({ op: "drawImage", img, x, y, w, h }),
    fillText: (txt, x, y) => ctxOps.push({ op: "fillText", txt, x, y }), restore: () => ctxOps.push({ op: "restore" }),
  };
  return { width: 0, height: 0, style: { cssText: "" }, setAttribute: () => {}, getContext: () => ctx };
}

// ============================================================================
// 1. Real WasmGC Showcase End-to-End & Stateful HMR Round-Trip
// ============================================================================
const glueUrl = pathToFileURL(path.resolve("build/web/showcase.mjs")).href;
const glue = await import(glueUrl);

let presents = 0, lastOps = 0, lastOpCodes = [], lastStrs = [], timersStarted = [];
const env = {
  carafe_host_measure_text: (text, _fid, sizePx) => Math.fround((text ? text.length : 0) * sizePx * 0.58),
  carafe_host_present: (ops, opCount, _f32s, f32Count, _i32s, _i32Count, strs, strCount) => {
    presents += 1;
    lastOps = opCount;
    lastOpCodes = Array.from(ops).slice(0, opCount);
    assert(f32Count > 0, "expected non-empty float payload");
    lastStrs = Array.from(strs).slice(0, strCount);
  },
  carafe_host_present_scroll: () => 0, carafe_host_present_elastic_scroll: () => 0, carafe_host_set_cursor: () => {}, carafe_host_focus_ime: () => {}, carafe_host_blur_ime: () => {},
  carafe_host_http_send: () => {}, carafe_host_sse_open: () => {}, carafe_host_sse_close: () => {},
  carafe_host_timer_start: (id, ms, rep) => { timersStarted.push({ id, ms, rep }); }, carafe_host_timer_stop: () => {},
  carafe_host_clipboard_write: () => {}, carafe_host_clipboard_read: () => {}, carafe_host_open_url: () => {}, carafe_host_request_redraw: () => {},
  carafe_host_reduced_motion: () => 0, carafe_host_dark_mode: () => 0, carafe_host_native_input_edit_menu: () => 0, carafe_host_modifiers: () => 0, carafe_host_system_locale: () => "en-US", carafe_host_pick_files: () => {}, carafe_host_set_file_drop: () => {}, carafe_host_window_action: () => {}, carafe_host_set_window_appearance: () => {},
};

await glue.instantiate(null, { env });
glue.carafe_init(1040, 720);
assert.equal(glue.carafe_step_frame(1040, 720), true, "initial frame must render");
assert.equal(presents, 1);
assert(lastOps > 25 && lastOpCodes.includes(4) && lastStrs.includes("carafe"));
assert(timersStarted.length >= 1);
assert.equal(glue.carafe_step_frame(1040, 720), false, "idle frame must not re-render");
assert.equal(presents, 1);

const clickAt = (x, y) => {
  glue.carafe_pointer_move(x, y);
  glue.carafe_pointer_down(x, y);
  glue.carafe_pointer_up(x, y);
  assert.equal(glue.carafe_step_frame(1040, 720), true);
};
clickAt(155, 80);
assert(lastStrs.includes("Agent 对话与多行输入"));
glue.carafe_on_timer(timersStarted[0].id);
assert.equal(glue.carafe_step_frame(1040, 720), true);
assert(lastStrs.includes("tick 1s"));
clickAt(255, 80);
assert(lastStrs.includes("darkMode") && lastStrs.includes("Cobalt"));
clickAt(340, 80);
assert(lastStrs.includes("O(visible) 虚拟列表（2,000 行）"));

for (const name of [
  "carafe_touch_cancel", "carafe_scroll_info", "carafe_scroll_set_y",
  "carafe_touch_long_press", "carafe_touch_double_tap", "carafe_touch_is_scrolling",
  "carafe_touch_mode", "carafe_edge_auto_scroll", "carafe_set_touch_scrolling",
  "carafe_wheel_target", "carafe_anim_step_ms", "carafe_reset_anim_clock",
  "carafe_hmr_save", "carafe_hmr_restore", "carafe_hmr_dispose",
]) {
  assert.equal(typeof glue[name], "function", `expected Wasm export ${name}`);
}
assert.equal(glue.carafe_touch_mode(), 0);
assert.equal(glue.carafe_edge_auto_scroll(16.0), false);
assert.equal(glue.carafe_scroll_info(100), 0);
assert.equal(glue.carafe_anim_step_ms(), 0);
assert(glue.carafe_ime_info(8) >= 1);

const hmrSnap = glue.carafe_hmr_save();
const parsedSnap = JSON.parse(hmrSnap);
assert.equal(parsedSnap["showcase.tab"], "Virtual");
assert.equal(parsedSnap["showcase.ticks"], "1");
let stoppedTimers = 0;
env.carafe_host_timer_stop = () => { stoppedTimers += 1; };
glue.carafe_hmr_dispose();
assert(stoppedTimers >= 1);

await glue.instantiate(null, { env });
assert.equal(glue.carafe_hmr_restore(hmrSnap), true);
glue.carafe_init(1040, 720);
assert.equal(glue.carafe_step_frame(1040, 720), true);
assert(lastStrs.includes("O(visible) 虚拟列表（2,000 行）"));
clickAt(155, 80);
assert(lastStrs.includes("tick 1s"));

// ============================================================================
// 2. Fetch-Based Raw SSE Chunk Stream (Parsing lives in pure Sidra `carafe.sse`)
// ============================================================================
{
  const sseChunks = [], sseErrors = [], enc = new TextEncoder(); let sseAct = 0;
  const mockFetch = async (_url, init) => {
    assert.equal(init.headers.Accept, "text/event-stream");
    const chunks = [
      enc.encode(": ping\n\nevent: state\ndata: {\"ver"),
      enc.encode("sion\":42}\r\n\r\ndata: line1\ndata: line2\n\n"),
    ];
    let idx = 0;
    return {
      ok: true, status: 200,
      body: new ReadableStream({
        pull(c) { if (idx < chunks.length) c.enqueue(chunks[idx++]); else c.close(); },
      }),
    };
  };
  await new Promise((resolve) => {
    openSseStream("/api/events", {
      onActivity: () => { sseAct += 1; }, onChunk: (chunk) => sseChunks.push(chunk),
      onError: (err) => { sseErrors.push(err); resolve(); },
    }, mockFetch);
  });
  assert(sseAct >= 2);
  assert.equal(sseChunks.join(""), ": ping\n\nevent: state\ndata: {\"version\":42}\r\n\r\ndata: line1\ndata: line2\n\n");
  assert.deepEqual(sseErrors, ["sse closed"]);

  let abortErrors = 0;
  const s = openSseStream("/api/events", {
    onChunk: () => {},
    onError: () => { abortErrors += 1; },
  }, (_u, init) => new Promise((_r, rej) => {
    init.signal.addEventListener("abort", () => { const e = new Error("Aborted"); e.name = "AbortError"; rej(e); });
  }));
  s.close();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(abortErrors, 0);
}

// ============================================================================
// 3. CarafeWebGLRenderer: Multi-Batch OP_IMAGE, Dual-Layer VBO Cache, Atlas & Scroll
// ============================================================================
{
  const prevDoc = globalThis.document;
  const prevImage = globalThis.Image;
  const ctxOps = [], drawLog = [], boundOffsets = [], texClears = [], texSubUploads = [];
  let clearCalls = 0, curBgLum = -1, curTextGamma = -1, lastCtxFont = "";
  const mockGl = makeMockGl({
    onAttr0: (off) => boundOffsets.push(off),
    onClear: () => { clearCalls += 1; },
    onDraw: (d) => drawLog.push(d),
    onUniform1f: (loc, val) => { if (loc === "u_bgLum") curBgLum = val; if (loc === "u_textGamma") curTextGamma = val; },
    onTexImage: (unit, tex, w, h, data) => { if (w >= 2048 && data === null) texClears.push({ unit, tex, w, h }); },
    onTexSubImage: (unit, x, y, w, h) => texSubUploads.push({ unit, x, y, w, h }),
  });
  const appendedNodes = [];
  globalThis.document = {
    createElement: () => makeMockCanvas2d(ctxOps, (f) => { lastCtxFont = f; }),
    body: {
      appendChild: (el) => { el.parentNode = globalThis.document.body; appendedNodes.push(el); return el; },
      removeChild: (el) => { el.parentNode = null; return el; },
    },
  };

  try {
    const r = new CarafeWebGLRenderer({ width: 400, height: 600, getContext: () => mockGl }, null, {});
    assert.equal(texClears.length, 1, "startup allocates atlas page 0 once");
    const texA = { tag: "imgA" }, texB = { tag: "imgB" };
    r.imgCache.set("imgA", { tex: texA, texId: 101, width: 64, height: 64, loading: false });
    r.imgCache.set("imgB", { tex: texB, texId: 102, width: 64, height: 64, loading: false });

    const mkHdr0 = (bx, by, bw, bh, tx, ty, sc, op, scW, shX) => [bx, by, bw, bh, tx, ty, sc, op, 0, 0, 0, 0, 400, 600, 0, 60, scW, scW > 0 ? 500 : 0, shX, 80];
    const ops = [6, 1, 4, 1, 4], i32s = [0, 1, 4, 72, 2, 4, 0, 1], strs = ["imgA", "imgB"];
    const mkFrame = (scrollY, outerX) => [
      ...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      outerX, 10, 100, 20, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 50,
      10, 100 - scrollY, 48, 48, 0, 0, 1, 1, 4, 1, 0, 60, 400, 400,
      10, 160 - scrollY, 200, 30, 0.9, 0.9, 0.9, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 60, 400, 400,
      10, 220 - scrollY, 48, 48, 0, 0, 1, 1, 4, 1, 0, 60, 400, 400,
    ];
    r.present(ops, 5, mkFrame(0, 10), 92, i32s, 8, strs, 2, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.canCompScroll(), true);
    assert.equal(r.batches.length, 3, "outer header clip must isolate from scroll-content batches for real viewport culling");
    assert.equal(drawLog.length, 3);

    // Multi-batch presentCompScroll + consecutive non-skipped draws + physical-pixel snapping
    drawLog.length = 0; clearCalls = 0; boundOffsets.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 400, -40, 75, false), true);
    assert.equal(clearCalls, 1);
    assert.equal(drawLog.length, 3);
    assert.equal(boundOffsets[boundOffsets.length - 1], 3 * 22 * 4);
    assert.equal(r.presentCompScroll(0, 60, 400, 400, -17.3412, 75, false), true);
    assert.equal(clearCalls, 2, "consecutive presentCompScroll must always clear+draw");
    assert.equal(drawLog[3].scrollShift[0], -17.5, "DPR=2 physical-pixel snapping");

    // Unified OP_LAYER_DEF O(1) base VBO cache + triple-buffered ring rotation + white-glyph GPU tinting
    const layerOps = [6, 1, 2, 6, 1];
    const layerI32s = [0, 42, 2, 34, 3, 4, 0, 0, 500, 1, 1, 1, 22, 0, 0];
    const mkLayerF32 = (ovX, tr, tg, tb) => new Float32Array([
      ...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      0, 0, 400, 600, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 600,
      20, 20, 1, 14, tr, tg, tb, 1, 0, 0, 400, 600,
      ...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      ovX, 0, 288, 600, 0.95, 0.95, 0.96, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 600,
    ]);
    const uploadsBefore = r.baseUploads, hitsBefore = r.baseCacheHits;
    r.present(layerOps, 5, mkLayerF32(-288, 0.1, 0.1, 0.1), 96, layerI32s, 15, ["Router"], 1, 0xFFFFFFFF, 400, 600, 2);
    const rastersAfterFirst = r.atlasRasterizations;
    for (let s = 1; s <= 5; s++) {
      r.present(layerOps, 5, mkLayerF32(-288 + s * 50, 0.1, 0.1, 0.1), 96, [0, 42, 2, 34, 3, 4, 0, 0, 500, 1, 1 + s, 1, 22, 0, 0], 15, ["Router"], 1, 0xFFFFFFFF, 400, 600, 2);
    }
    assert.equal(r.baseUploads, uploadsBefore + 1);
    assert.equal(r.baseCacheHits, hitsBefore + 5);
    assert.equal(r.baseRing.length, 3);
    const prevSlot = r.baseSlot;
    r.present(layerOps, 5, mkLayerF32(0, 0.93, 0.93, 0.94), 96, [0, 43, 2, 34, 3, 4, 0, 0, 500, 1, 9, 1, 22, 0, 0], 15, ["Router"], 1, 0x18181BFF, 400, 600, 2);
    assert.notEqual(r.baseSlot, prevSlot);
    assert.equal(r.atlasRasterizations, rastersAfterFirst, "theme color change must cause 0 glyph rasterizations");

    // Overlay vs Base layer isolation in presentCompScroll
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 120, 288, 420, -48, 140, true), true);
    assert.equal(drawLog.length, 2);
    assert.deepEqual(drawLog[0].scrollClip, [0, 0, 0, 0]);
    assert.deepEqual(drawLog[1].scrollClip, [0, 120, 288, 420]);
    assert.equal(drawLog[1].scrollShift[0], -48);
    // Horizontal GPU overlay slide mode (`clipW < 0`): base stays anchored, overlay translates dx & preserves exact fractional scrimAlpha
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 0, -1, 600, 137.25, 0.625, true), true);
    assert.equal(drawLog.length, 2);
    assert.deepEqual(drawLog[0].scrollClip, [0, 0, 0, 0]);
    assert.deepEqual(drawLog[1].scrollClip, [0, 0, -1, 600]);
    assert.equal(drawLog[1].scrollShift[0], 137.5);
    assert.equal(drawLog[1].scrollShift[1], 0.625);
    // Offscreen FBO snapshot blit mode: bakes base+ov once, then 2-3 quad blits/frame with 0 re-bakes & 0 VBO uploads
    Object.assign(mockGl, { FRAMEBUFFER: 1, COLOR_ATTACHMENT0: 2, FRAMEBUFFER_COMPLETE: 3, createFramebuffer: () => ({}), bindFramebuffer: () => {}, framebufferTexture2D: () => {}, checkFramebufferStatus: () => 3, disable: () => {} });
    assert.equal(r.presentCompScroll(0, 0, -1, 600, 90, 0.5, true), true);
    assert.equal(r.fboBakes, 2); assert.equal(r.fboSlideBlits, 1);
    drawLog.length = 0;
    for (let k = 1; k <= 4; k++) assert.equal(r.presentCompScroll(0, 0, -1, 600, 90 + k * 20, 0.4, true), true);
    assert.equal(r.fboBakes, 2); assert.equal(r.fboSlideBlits, 5); assert(drawLog.length <= 12);
    // Unified OP_LAYER_DEF: Base + promoted layer (lid=20) upload once, then cached 0-upload FBO blits + concurrent scroll
    const bUp0 = r.baseUploads, lUp0 = r.layerUploads, bHit0 = r.baseCacheHits, lHit0 = r.layerCacheHits, bakes0 = r.fboBakes, blits0 = r.fboLayerBlits;
    const mkHdr = (bx, by, bw, bh, tx, ty, sc, op, scW, shX) => [bx, by, bw, bh, tx, ty, sc, op, 0, 0, 0, 0, 400, 600, 0, 60, scW, scW > 0 ? 500 : 0, shX, 80];
    const quad = (x, y, w, h) => [x, y, w, h, 0.2, 0.4, 0.9, 1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 400, 600];
    r.present([6, 1, 6, 1, 1], 5, new Float32Array([...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), ...quad(0, 0, 400, 600), ...mkHdr(120, 500, 160, 40, 0, 16, 1, 0.5, 0, 0), ...quad(120, 500, 160, 40), ...quad(130, 510, 140, 20)]), 106, [0, 101, 1, 22, 0, 4, 20, 201, 2, 44, 0, 16], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.baseUploads, bUp0 + 1); assert.equal(r.layerUploads, lUp0 + 1); assert.equal(r.fboBakes, bakes0 + 2);
    drawLog.length = 0;
    for (let k = 1; k <= 4; k++) {
      r.present([6, 6], 2, new Float32Array([...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 400, -k * 12), ...mkHdr(120, 500, 160, 40, 0, 16 - k * 4, 1, 0.5 + k * 0.1, 0, 0)]), 40, [0, 101, 0, 0, 0, 7, 20, 201, 0, 0, 0, 17], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    }
    assert.equal(r.baseUploads, bUp0 + 1); assert.equal(r.layerUploads, lUp0 + 1);
    assert.equal(r.baseCacheHits, bHit0 + 4); assert.equal(r.layerCacheHits, lHit0 + 4);
    assert.equal(r.fboBakes, bakes0 + 2, "cached promoted FBO must never re-bake on transform/opacity animation");
    assert(r.fboLayerBlits >= blits0 + 4);
    assert.deepEqual(drawLog[0].scrollClip, [0, 60, 400, 500]);
    // Consecutive dirty Base frames alongside an animated promoted layer must skip full-viewport Base FBO re-baking
    const bakesStreak0 = r.fboBakes;
    for (let k = 1; k <= 5; k++) {
      r.present([6, 1, 6], 3, new Float32Array([
        ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), ...quad(0, k, 400, 600),
        ...mkHdr(120, 500, 160, 40, 0, 16 - k * 2, 1, 0.5 + k * 0.08, 0, 0),
      ]), 62, [0, 110 + k, 1, 22, 0, 4, 20, 201, 0, 0, 0, 17], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    }
    assert.equal(r.fboBakes, bakesStreak0 + 1, "consecutive dirty Base frames must skip Base FBO re-baking after the first dirty frame");
    // Once Base stops mutating, next frame re-enables Base FBO caching and stays at 0 re-bakes
    r.present([6, 6], 2, new Float32Array([
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      ...mkHdr(120, 500, 160, 40, 0, 6, 1, 0.85, 0, 0),
    ]), 40, [0, 115, 0, 0, 0, 5, 20, 201, 0, 0, 0, 17], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    const bakesSettled = r.fboBakes;
    assert.equal(bakesSettled, bakesStreak0 + 2, "settled Base frame resumes FBO bake once");
    r.present([6, 6], 2, new Float32Array([
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      ...mkHdr(120, 500, 160, 40, 0, 4, 1, 0.9, 0, 0),
    ]), 40, [0, 115, 0, 0, 0, 5, 20, 201, 0, 0, 0, 17], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.fboBakes, bakesSettled, "settled Base stays cached with 0 extra FBO bakes");
    // 60Hz-on-120Hz alternating-dirty opaque promoted layer (e.g. Spinner/Progress) must produce 0 FBO bakes
    const bakesAlt0 = r.fboBakes;
    for (let k = 0; k < 8; k++) {
      const dirty = (k % 2) === 0;
      r.present(dirty ? [6, 6, 1, 1] : [6, 6], dirty ? 4 : 2, new Float32Array(dirty ? [
        ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
        ...mkHdr(40, 80, 24, 24, 0, 0, 1, 1, 0, 0), ...quad(40, 80, 24, 24), ...quad(44, 84, 16, 16),
      ] : [
        ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
        ...mkHdr(40, 80, 24, 24, 0, 0, 1, 1, 0, 0),
      ]), dirty ? 84 : 40, dirty ? [0, 115, 0, 0, 0, 5, 22, 300 + k, 2, 44, 0, 16] : [0, 115, 0, 0, 0, 5, 22, 300 + k - 1, 0, 0, 0, 17], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    }
    assert.equal(r.fboBakes, bakesAlt0, "opaque alternating-dirty promoted layer must produce 0 FBO bakes");
    // Zero-upload GPU elastic band scroll via presentCompScroll(..., elastic) produces 0 Base uploads and resets cleanly
    const bUpEl = r.baseUploads;
    assert.equal(r.presentCompScroll(0, 60, 400, 500, 0, 60, false, { bands: new Float32Array([160, 4.0, 320, 18.0]), count: 2, tailDy: 26.0 }), true);
    assert.equal(r.baseUploads, bUpEl, "GPU elastic scroll must perform 0 Base VBO uploads");
    assert.equal(r.glElasticActive, false, "elastic uniform must reset cleanly after frame composite");

    // Unified Zero-Upload Compositor Hard Gate (390x844 @ 3x DPR mobile TBDR):
    // Scroll, elastic overscroll, slide/drawer tx, opacity fade, and scale animations MUST perform
    // 0 Base uploads, 0 layer uploads, 0 gl.bufferData/bufferSubData calls, and 0 FBO bakes after Frame 0.
    {
      let glBufCalls = 0;
      const prevBD = mockGl.bufferData, prevBSD = mockGl.bufferSubData;
      mockGl.bufferData = (...a) => { glBufCalls++; return prevBD(...a); };
      mockGl.bufferSubData = (...a) => { glBufCalls++; return prevBSD(...a); };
      try {
        const mkMobHdr = (bx, by, bw, bh, tx, ty, sc, op) => [bx, by, bw, bh, tx, ty, sc, op, 0, 0, 0, 0, 390, 844, 0, 0, 0, 0, 0, 0];
        // Frame 0: Base (TopBar + 160 tall scroll quads spanning 3200px + scrollbar thumb) + Scrim (lid=50) + Drawer/Modal (lid=51)
        const baseOps = [6];
        const baseF32 = [...mkMobHdr(0, 0, 390, 844, 0, 0, 1, 1)];
        // Fixed top bar (outside scroll clip)
        baseOps.push(1); baseF32.push(0, 0, 390, 52, 0.1, 0.1, 0.1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 390, 52);
        // 160 scroll content rows spanning y=52..3252 inside scroll clip (0, 52, 390, 792)
        for (let row = 0; row < 160; row++) {
          baseOps.push(1);
          baseF32.push(16, 60 + row * 20, 358, 16, 0.2, 0.2, 0.25, 1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 52, 390, 792);
        }
        // Scrollbar thumb (mode=-1) inside same scroll clip
        baseOps.push(1); baseF32.push(384, 56, 3, 60, 0.5, 0.5, 0.5, 0.6, 0, 0, 0, 0, 0, 0, 0, 0, 1.5, -1, 0, 52, 390, 792);
        const baseOpN = baseOps.length - 1;
        // Scrim (lid=50, 1 quad) + Animated panel (lid=51, 2 quads)
        const initOps = [...baseOps, 6, 1, 6, 1, 1];
        const initF32 = new Float32Array([
          ...baseF32,
          ...mkMobHdr(0, 0, 390, 844, 0, 0, 1, 0.0), 0, 0, 390, 844, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 390, 844,
          ...mkMobHdr(0, 0, 292, 844, -292, 0, 1, 1.0), 0, 0, 292, 844, 0.1, 0.1, 0.12, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 390, 844,
          16, 16, 260, 40, 0.2, 0.2, 0.24, 1, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 390, 844,
        ]);
        const initI32 = [0, 900, baseOpN, baseOpN * 22, 0, 4, 50, 901, 1, 22, 0, 80, 51, 902, 2, 44, 0, 80];
        r.present(initOps, initOps.length, initF32, initF32.length, initI32, initI32.length, [], 0, 0x0F1011FF, 390, 844, 3);
        // Reset counters after Frame 0 initial geometry upload
        glBufCalls = 0;
        const gateBaseUp = r.baseUploads, gateLayerUp = r.layerUploads, gateFboBakes = r.fboBakes, gateCulled0 = r.culledBatches;
        // 1) Slide + Scrim Fade + Scale + Opacity Pulse frames (all cached headers)
        for (let k = 1; k <= 8; k++) {
          const p = k / 8;
          const animF32 = new Float32Array([
            ...mkMobHdr(0, 0, 390, 844, 0, 0, 1, 1),
            ...mkMobHdr(0, 0, 390, 844, 0, 0, 1, p),
            ...mkMobHdr(0, 0, 292, 844, -292 * (1 - p), 0, 0.96 + 0.04 * p, 1.0),
          ]);
          r.present([6, 6, 6], 3, animF32, animF32.length, [0, 900, 0, 0, 0, 5, 50, 901, 0, 0, 0, 81, 51, 902, 0, 0, 0, 81], 18, [], 0, 0x0F1011FF, 390, 844, 3);
        }
        // 2) Vertical scroll + Elastic overscroll frames
        for (let k = 1; k <= 4; k++) {
          assert.equal(r.presentCompScroll(0, 52, 390, 792, -k * 120, 56 + k * 10, false), true);
        }
        assert.equal(r.presentCompScroll(0, 52, 390, 792, 0, 56, false, { bands: new Float32Array([140, 3.0, 280, 14.0]), count: 2, tailDy: 22.0 }), true);
        assert.equal(r.baseUploads, gateBaseUp, "Unified zero-upload gate: 0 Base VBO uploads during animations/scroll");
        assert.equal(r.layerUploads, gateLayerUp, "Unified zero-upload gate: 0 promoted layer uploads during animations/scroll");
        assert.equal(glBufCalls, 0, "Unified zero-upload gate: 0 gl.bufferData/bufferSubData calls across slide/fade/scale/scroll/elastic");
        assert.equal(r.fboBakes, gateFboBakes, "Unified zero-upload gate: 0 FBO bakes on 3x mobile TBDR animations");
        assert(r.culledBatches > gateCulled0, "Spatial Y-band batching must cull offscreen pure-quad scroll bands even with TopBar + Thumb");
      } finally {
        mockGl.bufferData = prevBD; mockGl.bufferSubData = prevBSD;
      }
    }
    // Promoted overlay layer (lid=24, flags|=64) slides rigidly with overlay via presentCompScroll + diagonal OP_LINE uses mode=4 SDF
    r.present([6, 1, 6, 1, 6, 3], 6, new Float32Array([
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), ...quad(0, 0, 400, 600),
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), ...quad(0, 0, 400, 600),
      ...mkHdr(10, 20, 10, 10, 0, 0, 1, 1, 0, 0), 10, 20, 15, 25, 1.65, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600,
    ]), 117, [0, 102, 1, 22, 0, 4, 1, 202, 1, 22, 0, 0, 24, 302, 1, 13, 0, 64], 18, [], 0, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.ovBuf[17], 4.0, "diagonal OP_LINE must pack mode=4.0 anti-aliased SDF segment");
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 0, -1, 600, 180, 0.5, true), true);
    assert.deepEqual(drawLog[drawLog.length - 1].scrollClip, [0, 0, -1, 600], "promoted overlay layer must use unified overlay-slide uniform");
    assert.deepEqual(drawLog[drawLog.length - 1].scrollShift, [180, 0.5], "promoted overlay layer must pass slide dx and scrimAlpha via scrollShift");
    assert.equal(drawLog[drawLog.length - 1].layerXf[0], 0, "promoted overlay layer must not shift layerXf (which would displace mode=-2 scrims)");
    delete mockGl.createFramebuffer; delete mockGl.framebufferTexture2D;
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 500, -32, 80, false), true);
    assert.deepEqual(drawLog[0].scrollClip, [0, 60, 400, 500]);
    assert.deepEqual(drawLog[1].scrollClip, [0, 0, 0, 0]);

    // Promoted scroll-container layer (lid=28, flags=64|128, even when Layer 1 is empty!) receives presentCompScroll while Base stays untouched
    r.ovCount = 0; r.ovBatches = []; r.lastOvSlot = null;
    r.present([6, 1, 6, 1], 4, new Float32Array([
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), ...quad(0, 0, 400, 600),
      ...mkHdr(8, 100, 384, 300, 0, 0, 1, 1, 0, 0), ...quad(8, 100, 384, 300),
    ]), 84, [0, 103, 1, 22, 0, 4, 28, 303, 1, 22, 0, 64 | 128], 12, [], 0, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.canCompScroll(true), true, "promoted overlay scroll container must enable canCompScroll(true) even when Layer 1 is empty");
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(8, 100, 384, 300, -44, 150, true), true);
    assert.equal(drawLog.length, 2);
    assert.deepEqual(drawLog[0].scrollClip, [0, 0, 0, 0], "Base layer must remain untouched when promoted overlay scroll container scrolls");
    assert.deepEqual(drawLog[1].scrollClip, [8, 100, 384, 300]);
    assert.equal(drawLog[1].scrollShift[0], -44);

    // Off-screen OP_IMAGE batch culling during presentCompScroll
    const culledBefore = r.culledBatches;
    r.imgCache.set("on.png", { tex: { id: 901 }, texId: 901, width: 100, height: 100 });
    r.imgCache.set("off.png", { tex: { id: 902 }, texId: 902, width: 100, height: 100 });
    r.present([6, 4, 4], 3, new Float32Array([
      ...mkHdr(0, 0, 400, 600, 0, 0, 1, 1, 0, 0),
      20, 100, 100, 100, 0, 0, 1, 1, 4, 1, 0, 60, 400, 500,
      20, 1800, 100, 100, 0, 0, 1, 1, 4, 1, 0, 60, 400, 500,
    ]), 48, new Int32Array([0, 401, 2, 28, 2, 4, 0, 1]), 8, ["on.png", "off.png"], 2, 0xFFFFFFFF, 400, 600, 2);
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 500, -10, 70, false), true);
    assert.equal(drawLog.length, 1);
    assert(r.culledBatches > culledBefore);

    // OP_IMAGE onload binds TEXTURE2 without clobbering TEXTURE0 glyph atlas
    let lastImg = null;
    globalThis.Image = class MockImage {
      constructor() { this.naturalWidth = 390; this.naturalHeight = 844; lastImg = this; }
      set src(v) { this._src = v; }
    };
    const custom = new CarafeWebGLRenderer({ width: 400, height: 600, getContext: () => mockGl }, null, {
      loadImage: (img, url) => { img.src = "blob:" + url; },
    });
    custom.getImageEntry("/picture");
    assert.equal(lastImg._src, "blob:/picture");
    const gEntry = r.getAtlasEntry("AtlasGuard", 0, 14, 500, 0.1, 0.1, 0.1, 2);
    assert(gEntry && gEntry.page === 0);
    const imgEntry = r.getImageEntry("/shot.png");
    lastImg.onload();
    assert.equal(mockGl._state().boundByUnit.get(mockGl.TEXTURE0), r.pages[0].tex);
    assert.equal(mockGl._state().boundByUnit.get(mockGl.TEXTURE2), imgEntry.tex);

    // SVG data: URL & uploadImage MIME sniffing + onerror -> onImageLoaded(-1, -1)
    const imgEvents = [];
    const prevOnImg = r.onImageLoaded;
    r.onImageLoaded = (u, w, h) => imgEvents.push({ u, w, h });
    const svgDataUrl = "data:image/svg+xml;charset=utf-8,%3Csvg%20width=%22256%22%20height=%22256%22%3E%3C/svg%3E";
    const svgEntry = r.getImageEntry(svgDataUrl);
    assert.equal(lastImg.crossOrigin, undefined, "data: URL must not set crossOrigin");
    lastImg.naturalWidth = 256; lastImg.naturalHeight = 256;
    lastImg.onload();
    assert(svgEntry.tex && svgEntry.isSvg === true && svgEntry.width === 256 && svgEntry.height === 256);
    assert(ctxOps.some((c) => c.op === "drawImage" && c.w >= 512 && c.h >= 512), "SVG must rasterize through Retina 2D canvas before WebGL upload");
    assert.deepEqual(imgEvents[imgEvents.length - 1], { u: svgDataUrl, w: 256, h: 256 });
    r.uploadImage("/api/artifacts/icon.svg", Buffer.from("<svg width=\"256\" height=\"256\"/>").toString("base64"));
    assert(lastImg._src.startsWith("data:image/svg+xml;base64,"), "uploadImage must sniff SVG base64 MIME");
    const brokenEntry = r.getImageEntry("/broken.svg");
    lastImg.onerror();
    assert.equal(brokenEntry.tex, null);
    assert.deepEqual(imgEvents[imgEvents.length - 1], { u: "/broken.svg", w: -1, h: -1 });
    r.onImageLoaded = prevOnImg;

    // 1-texel transparent gutter + page rotation zero-clear + mid-frame eviction repack + ultra-long chunking
    texClears.length = 0; texSubUploads.length = 0; ctxOps.length = 0;
    const e1 = r.getAtlasEntry("LineAlpha", 0, 14, 400, 0.1, 0.1, 0.1, 3);
    assert.equal(texClears.length, 1);
    const up1 = texSubUploads[0];
    assert.equal(up1.x, Math.round(e1.u0 * r.atlasSize) - 1);
    assert.equal(up1.y, Math.round(e1.v0 * r.atlasSize) - 1);
    assert.deepEqual(ctxOps.findLast((c) => c.op === "clearRect"), { op: "clearRect", x: 0, y: 0, w: up1.w, h: up1.h });
    assert.deepEqual(ctxOps.findLast((c) => c.op === "setTransform"), { op: "setTransform", a: 3, b: 0, c: 0, d: 3, e: 1, f: 1 });

    r.rotatePage(); // lazy alloc page 1
    assert.equal(r.activePage, 1);
    r.rotatePage(); // recycle page 0 -> zero-clear
    assert.equal(r.activePage, 0);
    assert.equal(r.atlasEvictions, 1);
    r.getAtlasEntry("KeepMe", 0, 14, 400, 0.1, 0.1, 0.1, 3);
    r.rotatePage();
    r.pages[1].colX = r.atlasSize - Math.min(1024, r.atlasSize);
    r.pages[1].shelfY = r.atlasSize - 10;
    let pGen = 500;
    const pBase = (ops, f32s, i32s, strs, bg, w, h, dpr) => r.present([6, ...ops], 1 + ops.length, new Float32Array([...mkHdr0(0, 0, w, h, 0, 0, 1, 1, 0, 0), ...f32s]), 20 + f32s.length, [0, ++pGen, ops.length, f32s.length, i32s.length, 4, ...i32s], 6 + i32s.length, strs, strs.length, bg, w, h, dpr);
    pBase([2, 2], [10, 10, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0, 10, 32, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 0, 400, 1, 0, 400], ["KeepMe", "OverflowTrigger"], 0xFFFFFFFF, 400, 600, 3);
    assert.equal(r.activePage, 0);
    assert(r.buf[4] !== r.buf[26] || r.buf[5] !== r.buf[27]);

    const longLine = "Streaming token word reuse keeps the glyph atlas warm and avoids full-line churn across very long single-line code or JSON payloads that would otherwise exceed the 4K atlas texture width on 3x Retina mobile displays";
    pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 0, 400], [longLine], 0xffffffff, 400, 600, 2.0);
    const rAfterLong = r.atlasRasterizations;
    pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 0, 400], [longLine + " forever"], 0xffffffff, 400, 600, 2.0);
    assert(r.atlasRasterizations - rAfterLong <= 2);

    // Fractional Windows DPI (1.25 / 1.5) 1:1 atlas texel sizing, physical-pixel quad snapping, Windows font stack & DirectWrite gamma
    for (const fracDpr of [1.25, 1.5]) {
      const fe = r.getAtlasEntry("FracDpr中文", 0, 14, 400, 0.1, 0.1, 0.1, fracDpr);
      assert(Math.abs(fe.logicalW * fracDpr - Math.round((fe.u1 - fe.u0) * r.atlasSize)) < 1e-4);
      assert(Math.abs(fe.logicalH * fracDpr - Math.round((fe.v1 - fe.v0) * r.atlasSize)) < 1e-4);
      const lastFill = ctxOps.findLast((c) => c.op === "fillText");
      assert(Math.abs(lastFill.x * fracDpr - Math.round(lastFill.x * fracDpr)) < 1e-4);
      assert(Math.abs(lastFill.y * fracDpr - Math.round(lastFill.y * fracDpr)) < 1e-4);
    }
    assert(lastCtxFont.includes('"Segoe UI"') && lastCtxFont.includes('"Microsoft YaHei UI"'));
    pBase([2, 2], [12.34, 45.67, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0, 22.11, 68.33, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 0, 400, 1, 0, 400], ["SnapTest", "😀"], 0xFFFFFFFF, 401, 601, 1.25);
    assert(Math.abs(r.buf[0] * 1.25 - Math.round(r.buf[0] * 1.25)) < 1e-4);
    assert(Math.abs(r.buf[1] * 1.25 - Math.round(r.buf[1] * 1.25)) < 1e-4);
    assert.equal(r.buf[12], 1.0);
    assert.equal(r.buf[34], 0.0);
    assert(curBgLum > 0.99);
    pBase([2, 2], [12.34, 45.67, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0, 22.11, 68.33, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 0, 400, 1, 0, 400], ["SnapTest", "😀"], 0x16161AFF, 401, 601, 1.25);
    assert(curBgLum < 0.15);
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        configurable: true,
      });
      const winR = new CarafeWebGLRenderer({ width: 400, height: 600, getContext: () => mockGl }, null, {});
      assert.equal(winR.textGamma, 1.6);
      assert.equal(curTextGamma, 1.6);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete globalThis.navigator;
    }

    // Non-Apple platforms keep scratchCanvas detached (macOS/iOS attach with -webkit-font-smoothing:antialiased),
    // non-Windows pass-through gamma (1.0), batched setTransform flushBand (0 per-glyph save/clip/restore),
    // hybrid CJK single-char + punctuation-cluster shaping, compact flushAtlas upload bounding,
    // 2048px 4-page atlas >95% hit rate, bindImgTex layer invalidation, tabular-nums & OP_ICON tinting
    assert.equal(r.textGamma, 1.0, "non-Windows WebGL2 renderer must use 1.0 pass-through gamma");
    {
      const prevNavPlat = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      Object.defineProperty(globalThis, "navigator", { value: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36" }, configurable: true });
      const linR = new CarafeWebGLRenderer({ width: 200, height: 200, getContext: () => makeMockGl() }, null, {});
      assert.equal(linR.scratchAttached, false, "non-Apple Chromium/Gecko renderer must keep scratchCanvas detached");
      linR.dispose();
      Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15" }, configurable: true });
      const wkR = new CarafeWebGLRenderer({ width: 200, height: 200, getContext: () => makeMockGl() }, null, {});
      assert(wkR.scratchAttached && wkR.scratchCanvas.style.cssText.includes("-webkit-font-smoothing:antialiased"), "macOS/WebKit renderer must attach scratchCanvas with -webkit-font-smoothing:antialiased");
      wkR.dispose();
      if (prevNavPlat) Object.defineProperty(globalThis, "navigator", prevNavPlat);
      else delete globalThis.navigator;
    }
    ctxOps.length = 0;
    texSubUploads.length = 0;
    const cjkPunctLine = "标点挤压：（https://loom.hcyue.me/）：（强刷一次最稳）已发布上线，访问校验正常。";
    pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 600, 600, 0], [0, 0, 400], [cjkPunctLine], 0xFFFFFFFF, 600, 600, 2.0);
    const cjkFillTexts = ctxOps.filter((c) => c.op === "fillText").map((c) => c.txt);
    const textSaves = ctxOps.filter((c) => c.op === "save").length;
    const textClips = ctxOps.filter((c) => c.op === "clip").length;
    const textFontSets = ctxOps.filter((c) => c.op === "font").length;
    assert.equal(textSaves, 0, "flushBand text path must not call ctx.save() per glyph");
    assert.equal(textClips, 0, "flushBand text path must not call ctx.clip() per glyph");
    assert(textFontSets <= 2, `flushBand must deduplicate ctx.font across glyphs, got ${textFontSets} sets for ${cjkFillTexts.length} fillTexts`);
    assert(cjkFillTexts.includes("：（"), "adjacent CJK punctuation `：（` must rasterize in 1 cluster fillText to preserve punctuation compression");
    assert(cjkFillTexts.includes("）：（"), "adjacent CJK punctuation `）：（` must rasterize in 1 cluster fillText to preserve punctuation compression");
    assert(cjkFillTexts.includes("标") && cjkFillTexts.includes("压"), "ordinary CJK Hanzi must cache per-character for high cross-line reuse");
    for (const up of texSubUploads) {
      assert(up.w <= 1024 && up.h <= 256, `flushAtlas upload must stay tightly bounded, got ${up.w}x${up.h}`);
    }
    assert(r.scratchCanvas.width <= 1024 && r.scratchCanvas.height <= 256, "scratchCanvas must remain compact");

    // P0-3 fast path (Gecko/Blink with ink metrics & !hasNativeCjkCtx): 0 O(N^2) prefix measureText calls,
    // exact 1/8 em autospace & chws compression, plus P0-2 slot-selective invalidation without resetAllPages()
    {
      const fastR = new CarafeWebGLRenderer({ width: 600, height: 600, getContext: () => makeMockGl() }, null, {});
      let mtCalls = 0;
      const seenPrefixes = [];
      fastR.measureCtx.measureText = (txt) => {
        mtCalls += 1;
        if (txt && txt.length > 20) seenPrefixes.push(txt);
        const w = (txt ? txt.length : 0) * 16.0;
        const isStop = txt === "，" || txt === "。" || txt === "、" || txt === "：" || txt === "；";
        return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: isStop ? 6.0 : w };
      };
      fastR.configureFontSlot(3, '"LXGW WenKai Lite"', 1.0, 0, 700);
      const longMixed = "Hello world from Carafe WebGL2 renderer with 中文123（测试），and more English words here!";
      const pFast = (fid, txt) => fastR.present(
        [6, 2], 2,
        new Float32Array([...mkHdr0(0, 0, 600, 600, 0, 0, 1, 1, 0, 0), 10, 20, 1, 16, 0.1, 0.1, 0.1, 1, 0, 0, 600, 600, 0]),
        33, [0, ++pGen, 1, 13, 3, 4, 0, fid, 400], 9, [txt], 1, 0xFFFFFFFF, 600, 600, 2.0
      );
      pFast(0, longMixed);
      assert.equal(seenPrefixes.length, 0, `fastCjkPair emitRun must make 0 prefix measureText calls, saw: ${seenPrefixes.join("|")}`);
      // Warm atlas second frame should make 0 canvas measureText calls
      mtCalls = 0;
      pFast(0, longMixed);
      assert.equal(mtCalls, 0, `warm atlas emitRun must make 0 measureText calls, got ${mtCalls}`);
      // Slot-selective invalidation: loading LXGW WenKai Lite (slot 3) preserves slot 0 (Sans) & iconCache without resetAllPages
      pFast(3, "楷体强调");
      fastR.getIconAtlasEntry("M0 0L10 10", 16, 1.5, 24, 0, 2.0);
      const genBefore = fastR.atlasGen;
      const sansEntriesBefore = fastR.monoStyleCache.get(((0 & 7) << 24) | (0 << 21) | ((400 & 1023) << 11) | (160 & 2047))?.size || 0;
      assert(sansEntriesBefore > 0 && fastR.iconCache.size === 1);
      const maskEmpty = fastR.affectedFontSlotsMask([]);
      assert.equal(maskEmpty, 0, "empty fontfaces must match 0 slots");
      const maskLxgw = fastR.affectedFontSlotsMask([{ family: '"LXGW WenKai Lite"' }]);
      assert.equal(maskLxgw, (1 << 3) | (1 << 7), "LXGW WenKai Lite must match only CJK emphasis slots 3 and 7");
      assert.equal(fastR.invalidateFontSlots(maskLxgw), true);
      assert.equal(fastR.atlasGen, genBefore, "slot-selective invalidation must NOT call resetAllPages (atlasGen unchanged)");
      assert.equal(fastR.iconCache.size, 1, "slot-selective invalidation must preserve iconCache");
      const sansEntriesAfter = fastR.monoStyleCache.get(((0 & 7) << 24) | (0 << 21) | ((400 & 1023) << 11) | (160 & 2047))?.size || 0;
      assert.equal(sansEntriesAfter, sansEntriesBefore, "slot-selective invalidation of slot 3 must preserve slot 0 Sans glyphs");
      const cjkEntriesAfter = fastR.monoStyleCache.get(((3 & 7) << 24) | (0 << 21) | ((400 & 1023) << 11) | (160 & 2047))?.size || 0;
      assert.equal(cjkEntriesAfter, 0, "slot-selective invalidation of slot 3 must clear slot 3 glyphs");
      fastR.dispose();
    }

    // Contextual CoreText/WebKit CJK punctuation (`。` = 8px trailing vs 16px mid-line) + CJK-Latin (+2px)
    // chunk anchoring: hybrid emitRun must place `v` at exact whole-run measureText position with 0 drift!
    {
      const origMeasure = r.measureCtx.measureText.bind(r.measureCtx);
      r.measureCtx.measureText = (txt) => {
        let w = 0, prevKind = 0;
        for (let i = 0; i < txt.length; i++) {
          const cp = txt.charCodeAt(i);
          const isLast = i === txt.length - 1;
          const isPunct = cp === 0x3002 || cp === 0xff0c;
          const isCjk = !isPunct && cp >= 0x4e00 && cp <= 0x9fff;
          const isLat = (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
          if ((prevKind === 1 && isLat) || (prevKind === 2 && isCjk)) w += 2;
          if (isPunct) { w += isLast ? 8 : 16; prevKind = 3; }
          else if (isCjk) { w += 16; prevKind = 1; }
          else if (isLat) { w += 8; prevKind = 2; }
          else { w += 4; prevKind = 3; }
        }
        return { width: w };
      };
      r.mtHot.clear(); r.mtWarm.clear(); r.mtN = 0;
      const sample = "cli 来执行。如果切换模型就触v";
      const tx0 = 10;
      pBase([2], [tx0, 20, 1, 16, 0.1, 0.1, 0.1, 1, 0, 0, 600, 600, 0], [0, 0, 400], [sample], 0xFFFFFFFF, 600, 600, 2.0);
      const baseLayer = r.layers.get(0);
      const lastInstOff = (baseLayer.count - 1) * 22;
      const vEntry = r.getAtlasEntry("v", 0, 16, 400, 0.1, 0.1, 0.1, 2.0);
      const drawnVX = r.buf[lastInstOff] + vEntry.padLPx / 2.0;
      const expectedVX = tx0 + r.measureText(sample, 0, 16, 400) - r.measureText("v", 0, 16, 400);
      assert(Math.abs(drawnVX - expectedVX) <= 0.5, `hybrid emitRun drifted: drawnVX=${drawnVX} expectedVX=${expectedVX}`);
      r.measureCtx.measureText = origMeasure;
      r.mtHot.clear(); r.mtWarm.clear(); r.mtN = 0;
    }

    // 2048px 4-page mobile/low-end GPU atlas: 240 distinct CJK+Latin chat lines must achieve >95% hit rate, 0 evictions, & <200KB max texSubImage2D
    {
      const mobUploads = [];
      const mobGl = makeMockGl({
        onTexSubImage: (unit, x, y, w, h) => mobUploads.push({ unit, x, y, w, h }),
      });
      mobGl.getParameter = () => 2048;
      const mr = new CarafeWebGLRenderer({ width: 400, height: 600, getContext: () => mobGl }, null, {});
      assert.equal(mr.atlasSize, 2048);
      assert.equal(mr.pages.length, 4, "2048px GPU must allocate 4 lazy atlas pages");
      const vocab = "标点挤压已完成全端部署测试任务访问校验正常性能根治缓存命中流式输出滚动隔离图层合成内存清理";
      let mg = 1;
      for (let lineIdx = 0; lineIdx < 240; lineIdx++) {
        let s = "";
        for (let k = 0; k < 28; k++) s += vocab[(lineIdx * 7 + k * 3) % vocab.length];
        s += `：（https://loom.hcyue.me/task/${lineIdx % 12}），状态正常。`;
        mr.present([6, 2], 2, new Float32Array([...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), 10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0]), 33, [0, ++mg, 1, 13, 3, 4, 0, 0, 400], 9, [s], 1, 0xFFFFFFFF, 400, 600, 2.0);
      }
      const totalLookups = mr.atlasHits + mr.atlasRasterizations;
      const hitRate = totalLookups > 0 ? (mr.atlasHits / totalLookups) : 0;
      const maxUploadBytes = mobUploads.reduce((mx, u) => Math.max(mx, u.w * u.h * 4), 0);
      assert.equal(mr.atlasEvictions, 0, "hybrid cache on 2048px 4-page atlas must incur 0 evictions across 240 mixed CJK+Latin lines");
      assert(hitRate >= 0.95, `expected >=95% atlas hit rate across 240 chat lines, got ${(hitRate * 100).toFixed(2)}%`);
      assert(maxUploadBytes <= 1024 * 1024, `expected <=1MB coalesced 2D texSubImage2D upload (<=1024x256), got ${maxUploadBytes} bytes`);
      // Verify rotatePage cleans empty sub-Maps & layer raw.strs only slices layer-local strings
      mr.present([6, 2, 6, 1], 4, new Float32Array([
        ...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), 10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0,
        ...mkHdr0(10, 10, 40, 40, 0, 0, 1, 1, 0, 0), 10, 10, 40, 40, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 400, 600,
      ]), 75, [0, ++mg, 1, 13, 3, 4, 0, 0, 400, 20, 1, 1, 22, 0, 0], 15, ["BaseOnlyString", "UnusedGlobal"], 2, 0xFFFFFFFF, 400, 600, 2.0);
      assert.deepEqual(mr.layers.get(0).raw.strs, ["BaseOnlyString"], "layer raw.strs must retain only strings referenced by that layer");
      assert.deepEqual(mr.layers.get(20).raw.strs, [], "quad-only promoted layer must retain 0 strings");
      // Verify bindImgTex invalidates pending-image layers' contentGen
      let pendImg = null;
      globalThis.Image = class PendMockImage {
        constructor() { this.naturalWidth = 80; this.naturalHeight = 80; pendImg = this; }
        set src(v) { this._src = v; }
      };
      mr.present([6, 4], 2, new Float32Array([
        ...mkHdr0(0, 0, 400, 600, 0, 0, 1, 1, 0, 0), 20, 20, 80, 80, 0, 0, 1, 1, 4, 1, 0, 0, 400, 600,
      ]), 34, [0, 777, 1, 14, 1, 4, 0], 7, ["/pending-avatar.png"], 1, 0xFFFFFFFF, 400, 600, 2.0);
      assert.equal(mr.layers.get(0).hasPendingImages, true);
      assert.equal(mr.layers.get(0).contentGen, 777);
      pendImg.onload();
      assert.equal(mr.layers.get(0).contentGen, -1, "bindImgTex must invalidate layers with pending images");
      // Verify rotatePage deletes empty style sub-Maps
      for (let p = 0; p < 4; p++) mr.rotatePage();
      assert.equal(mr.monoStyleCache.size, 0, "rotatePage must prune empty style sub-Maps");
      mr.dispose();
    }
    const m1 = r.measureText("11:11.11", 4, 14, 400);
    const m8 = r.measureText("88:88.88", 4, 14, 400);
    assert(Math.abs(m1 - m8) < 1e-6, "tabular-nums (fid=4) must give identical advance for 11:11.11 and 88:88.88");
    // Tick a tabular clock across all digits so both subpixel phases warm, then further ticks must cause 0 rasterizations
    for (let s = 0; s < 10; s++) {
      const ds = `${s}${s}:${s}${s}:${s}${s}`;
      pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 4, 400], [ds], 0xFFFFFFFF, 400, 600, 2.0);
    }
    const rAfterTabWarm = r.atlasRasterizations;
    pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 4, 400], ["12:34:56"], 0xFFFFFFFF, 400, 600, 2.0);
    pBase([2], [10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600, 0], [0, 4, 400], ["09:58:47"], 0xFFFFFFFF, 400, 600, 2.0);
    assert.equal(r.atlasRasterizations, rAfterTabWarm, "tabular ticking timer must reuse cached digit glyphs with 0 rasterizations");

    // OP_ICON (op=7): synchronous white-mask atlas rasterization, pure geometric AA (v_borders.y=0), 0 re-raster on tint change
    const iconPathD = "M11 4A7 7 0 1 0 11 18A7 7 0 1 0 11 4Z M16.2 16.2L20 20";
    const rBeforeIcon = r.atlasRasterizations;
    pBase([7], [20, 30, 16, 1.5, 0.11, 0.31, 0.85, 1.0, 24, 0, 0, 400, 600], [0, 0], [iconPathD], 0xFFFFFFFF, 400, 600, 2.0);
    assert.equal(r.atlasRasterizations, rBeforeIcon + 1, "OP_ICON must rasterize once into GPU atlas");
    assert.equal(r.buf[12], 1.0, "OP_ICON must set tinted=1.0");
    assert.equal(r.buf[13], 0.0, "OP_ICON must set isText=0.0 (pure geometric AA without font gamma)");
    pBase([7], [20, 30, 16, 1.5, 0.96, 0.96, 0.97, 1.0, 24, 0, 0, 400, 600], [0, 0], [iconPathD], 0x111214FF, 400, 600, 2.0);
    assert.equal(r.atlasRasterizations, rBeforeIcon + 1, "OP_ICON tint/theme change must cause 0 re-rasterizations");

    r.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.Image = prevImage;
  }
}

// ============================================================================
// 4. mountCarafe: Mirrored `<textarea>` IME, iOS Trackpad, Thin Touch/Swipe/Wheel,
//    `carafe_host_present_scroll`, Cmd/Ctrl+V Single-Paste & File Batching
// ============================================================================
{
  const prevWin = globalThis.window, prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame, prevCaf = globalThis.cancelAnimationFrame;
  const origPerfNow = performance.now;
  let nowMs = 50000;
  const rafQueue = [], scrollShifts = [];
  let createdTa = null, createdFileInputs = [], valueWrites = 0, setSelCalls = 0;

  const mockGl = makeMockGl({
    onScrollShift: (dx, ty) => { if (Math.abs(dx) > 0.01) scrollShifts.push({ dy: dx, thumbY: ty }); },
  });
  const mockWin = Object.assign(mkTarget(), {
    innerWidth: 440, innerHeight: 820, devicePixelRatio: 3,
    location: { href: "http://localhost/" },
    matchMedia: (q) => ({ matches: q.includes("coarse"), addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const mockDoc = Object.assign(mkTarget(), {
    activeElement: null,
    documentElement: { style: {} },
    fonts: Object.assign(mkTarget(), { load: () => Promise.resolve([]) }),
    head: { appendChild(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; } },
    getElementById: () => null,
    body: {
      style: {},
      appendChild(el) {
        el.parentNode = this;
        if (el.tagName === "TEXTAREA") createdTa = el;
        if (el.tagName === "INPUT") createdFileInputs.push(el);
      },
      removeChild(el) { el.parentNode = null; },
    },
    createElement(tag) {
      if (tag === "canvas") return makeMockCanvas2d();
      let _val = "";
      const el = Object.assign(mkTarget(), {
        tagName: tag.toUpperCase(), style: {}, selectionStart: 0, selectionEnd: 0, selectionDirection: "none",
        attrs: {},
        _browserSet(v, caret) { _val = String(v); this.selectionStart = caret; this.selectionEnd = caret; },
        setSelectionRange(a, b) { setSelCalls += 1; this.selectionStart = a; this.selectionEnd = b; },
        setAttribute(k, v) { this.attrs[k] = v; },
        removeAttribute(k) { delete this.attrs[k]; },
        focus() { this._focusCalls = (this._focusCalls || 0) + 1; mockDoc.activeElement = this; },
        blur() { this._blurCalls = (this._blurCalls || 0) + 1; if (mockDoc.activeElement === this) mockDoc.activeElement = null; },
        click() { this._clicked = (this._clicked || 0) + 1; },
      });
      Object.defineProperty(el, "value", {
        get() { return _val; },
        set(v) { valueWrites += 1; _val = String(v); },
      });
      return el;
    },
  });
  const mockCanvas = Object.assign({
    width: 440 * 3, height: 820 * 3,
    style: {}, parentElement: mockDoc.body,
    get clientWidth() { return String(this.style.width || "").endsWith("px") ? parseFloat(this.style.width) : (mockWin.innerWidth || 440); },
    get clientHeight() { return String(this.style.height || "").endsWith("px") ? parseFloat(this.style.height) : (mockWin.innerHeight || 820); },
    getBoundingClientRect() {
      return { left: parseFloat(this.style.left) || 0, top: parseFloat(this.style.top) || 0, width: this.clientWidth, height: this.clientHeight };
    },
    getContext: () => mockGl,
  }, mkTarget());

  globalThis.__carafeHostTest = {
    text: "你好😀\nworld", anchor: 10, cursor: 10, preedit: "", focused: 0, gen: 1,
    initOrder: [], keyDowns: [], textInputs: [], clipboardReads: 0, setSelEvents: [],
    touchEvents: [], wheelEvents: [], edgePhase: 0, edgeCompleted: 0,
    fileBatches: [], fileItems: [], pastedFiles: [], pasteActive: 1, pasteNodeId: 7, pasteMaxBytes: 1024 * 1024, clipDeliveries: [], pendingCompDelta: 0,
    lastFrameW: 0, lastFrameH: 0, sendHits: 0, touchAction: null, fontsLoadedCalls: 0,
  };
  const glueSrc = `
    let envRef = null;
    const st = globalThis.__carafeHostTest;
    const selLo = () => Math.min(st.anchor, st.cursor);
    const selHi = () => Math.max(st.anchor, st.cursor);
    const insertAtSel = (txt) => {
      const lo = selLo(), hi = selHi();
      st.text = st.text.slice(0, lo) + txt + st.text.slice(hi);
      st.anchor = st.cursor = lo + txt.length;
      st.gen += 1;
    };
    export async function instantiate(_m, imports) { envRef = imports.env; st.env = imports.env; }
    export function carafe_hmr_restore(snap) { st.initOrder.push("restore:" + snap); return true; }
    export function carafe_init() { st.initOrder.push("init"); envRef.carafe_host_set_file_drop(1, 1024 * 1024); }
    export function carafe_step_frame(w, h) {
      st.lastFrameW = w; st.lastFrameH = h;
      if (st.pendingCompDelta !== 0) {
        const d = st.pendingCompDelta; st.pendingCompDelta = 0;
        return envRef.carafe_host_present_scroll(0, 50, 440, 700, d, 120, 0) !== 0;
      }
      const ops = new Int32Array([6, 1, 1]);
      const f32s = new Float32Array([
        0, 0, w, h, 0, 0, 1, 1, 0, 0, 0, 0, w, h, 0, 0, 0, 0, 0, 0,
        0, 0, 440, 50, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,440,50,
        16, 120, 408, 60, 0.1,0.1,0.1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,50,440,700,
      ]);
      envRef.carafe_host_present(ops, 3, f32s, f32s.length, new Int32Array([0, 1, 2, 44, 0, 4]), 6, [], 0, 0xFFFFFFFF);
      if (st.animStepMs > 0) envRef.carafe_host_request_redraw();
      return true;
    }
    export function carafe_pointer_move() {}
    export function carafe_pointer_drag() { st.touchEvents.push(["drag"]); }
    export function carafe_pointer_down() {}
    export function carafe_pointer_up() {}
    export function carafe_touch_start(x, y) { st.touchEvents.push(["start", x, y]); }
    export function carafe_touch_move(x, y) {
      st.touchEvents.push(["move", x, y]);
      st.pendingCompDelta = -40;
      envRef.carafe_host_request_redraw();
    }
    export function carafe_touch_end(x, y) {
      st.touchEvents.push(["end", x, y]);
      if (st.touchAction === "blur") { st.focused = 0; envRef.carafe_host_blur_ime(); return; }
      if (st.touchAction === "send") { if (y >= 300 && y <= 350) st.sendHits += 1; st.focused = 0; envRef.carafe_host_blur_ime(); return; }
      if (st.touchAction === "switch") { st.focused = 1; envRef.carafe_host_focus_ime(2, st.text, 10, 120, 340, 40, "search"); return; }
      if (y >= 700) {
        st.focused = 1;
        envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
      }
    }
    export function carafe_touch_cancel() { st.touchEvents.push(["cancel"]); }
    export function carafe_touch_is_scrolling() { return false; }
    export function carafe_scroll_wheel(x, y, dx, dy) { st.wheelEvents.push([x, y, dx, dy]); }
    export function carafe_ime_info(f) {
      if (f === 8) return st.gen;
      if (!st.focused) return f === 1 ? -1 : 0;
      if (f === 0 || f === 1) return 1;
      if (f === 4) return st.multi === undefined ? 1 : st.multi;
      if (f === 2) return selLo();
      if (f === 3) return selHi();
      if (f === 5) return st.anchor;
      if (f === 6) return st.cursor;
      if (f === 7) return 220;
      if (f === 9) return st.box ? st.box[0] : 10;
      if (f === 10) return st.box ? st.box[1] : 700;
      if (f === 11) return st.box ? st.box[2] : 340;
      if (f === 12) return st.box ? st.box[3] : 80;
      if (f >= 14 && f <= 19 && st.inner) return st.inner[f - 14];
      return 0;
    }
    export function carafe_ime_text() { return st.focused ? st.text : ""; }
    export function carafe_ime_set_selection(a, c) { st.anchor = a; st.cursor = c; st.gen += 1; st.setSelEvents.push([a, c]); }
    export function carafe_ime_preedit(p) { st.preedit = p || ""; }
    export function carafe_ime_commit(c) { st.preedit = ""; if (c) insertAtSel(c); envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter"); }
    export function carafe_text_input(t) { st.preedit = ""; st.textInputs.push(t); if (t) insertAtSel(t); envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter"); }
    export function carafe_key_down(key, shift, cmd) {
      st.keyDowns.push({ key, shift, cmd });
      if (cmd && (key === "v" || key === "V")) { st.clipboardReads += 1; envRef.carafe_host_clipboard_read(); }
      if (key === "Backspace") {
        const lo = selLo(), hi = selHi();
        if (hi > lo) { st.text = st.text.slice(0, lo) + st.text.slice(hi); st.anchor = st.cursor = lo; }
        else if (lo > 0) {
          const step = (lo >= 2 && st.text.charCodeAt(lo - 1) >= 0xDC00 && st.text.charCodeAt(lo - 1) <= 0xDFFF) ? 2 : 1;
          st.text = st.text.slice(0, lo - step) + st.text.slice(lo); st.anchor = st.cursor = lo - step;
        }
        st.gen += 1;
        envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
      }
    }
    export function carafe_on_file_batch_start(batchId, count) { st.fileBatches.push({ batchId, count }); }
    export function carafe_on_file_batch_item(batchId, name, mime, size, b64, err) { st.fileItems.push({ batchId, name, mime, size, b64, err }); }
    export function carafe_file_paste_info(field) {
      if (!st.pasteActive) return field === 1 ? -1 : 0;
      return field === 0 ? 1 : (field === 1 ? st.pasteNodeId : st.pasteMaxBytes);
    }
    export function carafe_on_file_pasted(nid, name, mime, size, b64, err) { st.pastedFiles.push({ nid, name, mime, size, b64, err }); }
    export function carafe_on_clipboard(txt) { st.clipDeliveries.push(txt); }
    export function carafe_on_fonts_loaded() { st.fontsLoadedCalls += 1; }
    export function carafe_anim_step_ms() { return st.animStepMs || 0; }
    export function carafe_file_picker_info(f) {
      if (!st.lastFrameH) return 0;
      return [1, 18, Math.max(0, st.lastFrameH - 46), 36, 36, 9, 1, 1024 * 1024][f] || 0;
    }
    export function carafe_blur() { st.focused = 0; }
  `;
  const testGlueUrl = "data:text/javascript;base64," + Buffer.from(glueSrc).toString("base64");

  globalThis.window = mockWin;
  globalThis.document = mockDoc;
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => {};
  performance.now = () => nowMs;
  const flushRaf = () => {
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const fn of batch) fn(nowMs);
  };

  try {
    const calls = [];
    const mounted = await mountCarafe(mockCanvas, testGlueUrl, {
      fetchImpl: (url, init) => { calls.push([url, init.method]); return new Promise(() => {}); },
      openUrl: url => calls.push([url, "open"]),
      hmr: false,
      initialSnapshot: JSON.stringify({ "loom.darkMode": "1" }),
    });
    const st = globalThis.__carafeHostTest;
    assert.deepEqual(st.initOrder, ['restore:{"loom.darkMode":"1"}', "init"]);

    st.env.carafe_host_http_send(81, "POST", "/text", "", "x");
    st.env.carafe_host_http_send_bytes(82, "PUT", "/bytes", "", new Uint8Array(1), 1);
    st.env.carafe_host_sse_open(83, "/stream");
    st.env.carafe_host_sse_close(83);
    st.env.carafe_host_open_url("/file");
    assert.deepEqual(calls, [["/text", "POST"], ["/bytes", "PUT"], ["/stream", "GET"], ["/file", "open"]]);

    // OS cancellation must discard a pointer sample queued for the next rAF.
    mockCanvas.dispatch("pointerdown", { pointerType: "pen", clientX: 10, clientY: 40 });
    mockCanvas.dispatch("pointermove", { pointerType: "pen", clientX: 30, clientY: 50 });
    mockWin.dispatch("pointercancel", { pointerType: "pen" });
    flushRaf();
    assert.deepEqual(st.touchEvents, [["cancel"]]);

    // Thin touch forwarding + carafe_host_present_scroll -> WebGL2 u_scrollShift
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 200, clientY: 400 }] });
    mockCanvas.dispatch("touchmove", { touches: [{ clientX: 200, clientY: 360 }] });
    flushRaf();
    assert(scrollShifts.length === 1 && scrollShifts[0].dy === -40, "carafe_host_present_scroll drives u_scrollShift");

    // Unified touch forwarder sends raw touchstart/move/end to Sidra (edge-swipe lives in Sidra)
    const teBefore = st.touchEvents.length;
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 100, clientY: 300 }] });
    const swMove = mockCanvas.dispatch("touchmove", { touches: [{ clientX: 150, clientY: 302 }] });
    assert.equal(swMove.defaultPrevented, true);
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 210, clientY: 304 }] });
    assert(st.touchEvents.length >= teBefore + 3);

    // Thin wheel forwarding converts deltaMode lines -> logical px
    mockCanvas.dispatch("wheel", { clientX: 100, clientY: 200, deltaX: 0, deltaY: 3, deltaMode: 1 });
    assert.deepEqual(st.wheelEvents[0], [100, 200, 0, 48]);

    // Unfocused mirror starts parked (`pointer-events: none`) with selectable text style
    assert.equal(createdTa.style.pointerEvents, "none");
    assert.equal(createdTa.style.userSelect, "text");
    assert.equal(createdTa.style.webkitUserSelect, "text");

    // Tap input synchronously focuses mirrored `<textarea>` + activates hit-testing for iOS spacebar trackpad
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 720 }] });
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 40, clientY: 720 }] });
    assert.equal(mockDoc.activeElement, createdTa);
    assert.equal(createdTa.style.pointerEvents, "auto", "focused mirror must be hit-testable for WebKit visiblePositionForPoint");
    assert.equal(createdTa.style.zIndex, "2");
    assert.equal(createdTa.style.whiteSpace, "pre-wrap");
    assert.equal(createdTa.style.overflowY, "auto");
    assert.equal(createdTa.value, "你好😀\nworld");
    assert.equal(createdTa.selectionStart, 10);

    // Keyboard open / auto-grow updates mirror box + innerRect font/wrapping parity even when `imeStateGen` is unchanged
    st.box = [14, 420, 360, 112]; mounted.redraw();
    assert.equal(createdTa.style.left, "14px"); assert.equal(createdTa.style.top, "420px");
    assert.equal(createdTa.style.width, "360px"); assert.equal(createdTa.style.height, "112px");
    st.inner = [30, 431, 330, 96, 140, 1600]; mounted.redraw();
    assert.equal(createdTa.style.left, "26px"); assert.equal(createdTa.style.top, "431px"); assert.equal(createdTa.style.fontWeight, "400");
    st.inner = null;

    // Direct touch on focused mirror prevents native loupe/callout and forwards to Carafe
    const prevTouches = st.touchEvents.length;
    const imeTs = createdTa.dispatch("touchstart", { touches: [{ clientX: 50, clientY: 440 }] });
    assert.equal(imeTs.defaultPrevented, true, "touchstart on focused mirror must prevent native iOS loupe/handles");
    assert.equal(st.touchEvents.length, prevTouches + 1);

    // Continuous iOS spacebar-trackpad drag fires selectionchange on document OR textarea with zero DOM resets (even on mid-surrogate)
    valueWrites = 0; setSelCalls = 0;
    for (const [idx, pos] of [9, 5, 3, 2, 1].entries()) {
      nowMs += 16;
      createdTa.selectionStart = createdTa.selectionEnd = pos;
      (idx % 2 === 0 ? createdTa : mockDoc).dispatch("selectionchange", {});
      mounted.redraw();
      assert.equal(st.cursor, pos);
    }
    assert.equal(valueWrites, 0, "iOS trackpad drag must NEVER rewrite textarea.value");
    assert.equal(setSelCalls, 0, "iOS trackpad drag must NEVER call setSelectionRange");

    // Blur immediately disarms pointer-events so next tap hits canvas cleanly
    createdTa.dispatch("blur", {});
    assert.equal(createdTa.style.pointerEvents, "none");
    assert.equal(createdTa.style.zIndex, "-1");
    // Refocus for subsequent IME & paste assertions
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 720 }] });
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 40, clientY: 720 }] });
    assert.equal(createdTa.style.pointerEvents, "auto");

    // Safari CJK composition (`deleteCompositionText -> insertFromComposition -> compositionend`) commits once
    nowMs += 100;
    createdTa.dispatch("compositionstart", {});
    createdTa.dispatch("compositionupdate", { data: "men" });
    createdTa._browserSet("你men好😀\nworld", 4);
    createdTa.dispatch("input", { inputType: "insertCompositionText", data: "men", isComposing: true });
    assert.equal(st.preedit, "men");
    nowMs += 30;
    createdTa.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdTa._browserSet("你好😀\nworld", 1);
    createdTa.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
    createdTa.dispatch("beforeinput", { inputType: "insertFromComposition", data: "们", isComposing: true });
    createdTa._browserSet("你们好😀\nworld", 2);
    createdTa.dispatch("input", { inputType: "insertFromComposition", data: "们", isComposing: true });
    createdTa.dispatch("compositionend", { data: "们" });
    assert.equal(st.text, "你们好😀\nworld");

    // Third-party IME single-letter Backspace leaves zero leftover char
    nowMs += 100;
    createdTa.dispatch("compositionstart", {});
    createdTa.dispatch("compositionupdate", { data: "a" });
    createdTa._browserSet("你们a好😀\nworld", 3);
    createdTa.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: true });
    createdTa._browserSet("你们好😀\nworld", 2);
    createdTa.dispatch("input", { inputType: "deleteContentBackward", isComposing: true });
    createdTa.dispatch("compositionend", { data: "a" });
    assert.equal(st.text, "你们好😀\nworld", "stale compositionend after composing Backspace must not commit");

    // The browser may commit marked text with a selection inside it.
    // A subsequent space accepts the separator by advancing one position.
    nowMs += 500;
    st.text = "汉字"; st.anchor = st.cursor = 0; st.gen++;
    mounted.redraw();
    createdTa.dispatch("compositionstart", {});
    createdTa.dispatch("compositionupdate", { data: "abc " });
    createdTa._browserSet("abc 汉字", 3);
    createdTa.dispatch("input", { inputType: "insertCompositionText", data: "abc ", isComposing: true });
    createdTa.dispatch("compositionend", { data: "abc " });
    const committedCaret = createdTa.selectionStart;
    createdTa.selectionStart = createdTa.selectionEnd = committedCaret + 1;
    createdTa.dispatch("selectionchange", {});
    assert.deepEqual([st.text, committedCaret, st.cursor], ["abc 汉字", 3, 4]);

    // Cmd+V + native paste inserts text exactly once (zero double-paste!)
    st.textInputs.length = 0;
    const kdPaste = mockWin.dispatch("keydown", { key: "v", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    assert.equal(kdPaste.defaultPrevented, false);
    assert.equal(st.clipboardReads, 0);
    const evPaste = mockWin.dispatch("paste", { clipboardData: { getData: (t) => t === "text/plain" ? "pasted" : "" } });
    assert.equal(evPaste.defaultPrevented, true);
    assert.deepEqual(st.textInputs, ["pasted"]);

    // Synchronous file batch start before async FileReader resolves
    const prevFR = globalThis.FileReader;
    const pendingFR = [];
    globalThis.FileReader = class MockFR { readAsDataURL(f) { pendingFR.push({ r: this, f }); } };
    try {
      mockWin.dispatch("drop", {
        dataTransfer: {
          types: ["Files"],
          files: [
            { name: "doc.pdf", type: "application/pdf", size: 120 },
            { name: "bad.bin", type: "application/octet-stream", size: 64 },
          ],
        },
      });
      assert.equal(st.fileBatches.length, 1);
      assert.equal(st.fileBatches[0].count, 2);
      assert.equal(st.fileItems.length, 0);
      pendingFR[0].r.result = "data:application/pdf;base64,JVBERi0=";
      pendingFR[0].r.onload();
      await Promise.resolve(); await Promise.resolve();
      assert.equal(st.fileItems.length, 1);
      assert.equal(st.fileItems[0].b64, "JVBERi0=");
      pendingFR[1].r.onerror();
      await Promise.resolve(); await Promise.resolve();
      assert.equal(st.fileItems.length, 2);
      assert(st.fileItems[1].err.length > 0);

      // Paste unnamed screenshot blob + duplicate item in `items` -> auto-named once, zero duplicate!
      st.textInputs.length = 0;
      const shotBlob = { name: "", type: "image/png", size: 240 };
      const evShot = mockWin.dispatch("paste", {
        clipboardData: { files: [shotBlob], items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "", type: "image/png", size: 240 }) }], getData: () => "" },
      });
      assert.equal(evShot.defaultPrevented, true); assert.equal(st.fileBatches.length, 2);
      assert.equal(st.fileBatches[1].count, 1, "duplicate files+items screenshot must deduplicate to 1");
      pendingFR[2].r.result = "data:image/png;base64,iVBORw0KGgo="; pendingFR[2].r.onload();
      await Promise.resolve(); await Promise.resolve();
      assert.equal(st.fileItems[2].name, "pasted-image.png"); assert.equal(st.fileItems[2].b64, "iVBORw0KGgo=");
      assert.deepEqual(st.textInputs, []);

      // Finder file copy exposes BOTH `Files` and `text/plain` filename -> attach files, do NOT paste filename text
      const evFinder = mockWin.dispatch("paste", {
        clipboardData: {
          files: [{ name: "report.pdf", type: "application/pdf", size: 512 }, { name: "notes.txt", type: "text/plain", size: 80 }],
          items: [
            { kind: "string", type: "text/plain" },
            { kind: "file", type: "application/pdf", getAsFile: () => ({ name: "report.pdf", type: "application/pdf", size: 512 }) },
            { kind: "file", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", getAsFile: () => ({ name: "brief.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 256 }) },
          ],
          getData: (t) => t === "text/plain" ? "report.pdf\nnotes.txt\nbrief.docx" : "",
        },
      });
      assert.equal(evFinder.defaultPrevented, true); assert.equal(st.fileBatches.length, 3); assert.equal(st.fileBatches[2].count, 3);
      assert.deepEqual(st.textInputs, [], "Finder file paste must suppress filename text insertion");
      pendingFR[3].r.result = "data:application/pdf;base64,JVBERi0="; pendingFR[3].r.onload(); await Promise.resolve(); await Promise.resolve();
      pendingFR[4].r.result = "data:text/plain;base64,aGk="; pendingFR[4].r.onload(); await Promise.resolve(); await Promise.resolve();
      pendingFR[5].r.result = "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEs="; pendingFR[5].r.onload(); await Promise.resolve(); await Promise.resolve();
      assert.equal(st.fileItems[3].name, "report.pdf"); assert.equal(st.fileItems[4].name, "notes.txt"); assert.equal(st.fileItems[5].name, "brief.docx");

      // When `onFilePaste` is inactive (e.g. focused in search input), Finder copy falls back to text/plain
      st.pasteActive = 0;
      const evInactive = mockWin.dispatch("paste", {
        clipboardData: { files: [{ name: "report.pdf", type: "application/pdf", size: 512 }], getData: (t) => t === "text/plain" ? "report.pdf" : "" },
      });
      assert.equal(evInactive.defaultPrevented, true); assert.equal(st.fileBatches.length, 3); assert.deepEqual(st.textInputs, ["report.pdf"]);
      st.pasteActive = 1;

      // Floating toolbar Paste (`carafe_host_clipboard_read`) reads image via `navigator.clipboard.read()` and drains text callback
      const prevNavRead = globalThis.navigator?.clipboard;
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { ...(globalThis.navigator || {}), clipboard: { read: async () => [{ types: ["image/png"], getType: async () => ({ type: "image/png", size: 96 }) }], readText: async () => "fallback" } },
      });
      try {
        st.env.carafe_host_clipboard_read();
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        assert.deepEqual(st.clipDeliveries, [""]); assert.equal(st.fileBatches.length, 4); assert.equal(st.fileBatches[3].count, 1);
        pendingFR[6].r.result = "data:image/png;base64,AAAA"; pendingFR[6].r.onload(); await Promise.resolve(); await Promise.resolve();
        assert.equal(st.fileItems[6].name, "pasted-image.png");
      } finally {
        if (prevNavRead !== undefined) Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...(globalThis.navigator || {}), clipboard: prevNavRead } });
      }
    } finally { globalThis.FileReader = prevFR; }

    // P0-2: document.fonts `loadingdone` guards empty fontfaces (Firefox cold-start bug), ignores unrelated/unused
    // slots, coalesces rapid chunk bursts via debounce, and avoids full resetAllPages()
    {
      st.fontsLoadedCalls = 0;
      mounted.renderer.configureFontSlot(3, '"LXGW WenKai Lite"', 1.0, 0, 700);
      mounted.renderer.measureText("中文楷体", 3, 14, 400);
      const genBeforeFonts = mounted.renderer.atlasGen;
      // 1. Empty fontfaces (Gecko media='all' stylesheet flip): 0 invalidations
      mockDoc.fonts.dispatch("loadingdone", { fontfaces: [] });
      // 2. Unrelated font family: 0 invalidations
      mockDoc.fonts.dispatch("loadingdone", { fontfaces: [{ family: '"UnusedDomFont"' }] });
      await new Promise((res) => setTimeout(res, 130));
      assert.equal(st.fontsLoadedCalls, 0, "empty or unrelated loadingdone must trigger 0 carafe_on_fonts_loaded calls");
      assert.equal(mounted.renderer.atlasGen, genBeforeFonts);
      // 3. Rapid burst of 3 LXGW WenKai Lite chunks coalesces into 1 debounced slot-selective invalidation
      nowMs += 10; mockDoc.fonts.dispatch("loadingdone", { fontfaces: [{ family: '"LXGW WenKai Lite"' }] });
      nowMs += 20; mockDoc.fonts.dispatch("loadingdone", { fontfaces: [{ family: 'LXGW WenKai Lite' }] });
      nowMs += 20; mockDoc.fonts.dispatch("loadingdone", { fontfaces: [{ family: '"LXGW WenKai Lite"' }] });
      assert.equal(st.fontsLoadedCalls, 0, "rapid loadingdone burst must wait for debounce window");
      await new Promise((res) => setTimeout(res, 130));
      assert.equal(st.fontsLoadedCalls, 1, "3 rapid unicode-range chunks must coalesce into 1 carafe_on_fonts_loaded");
      assert.equal(mounted.renderer.atlasGen, genBeforeFonts, "chunked font load must NOT resetAllPages()");
    }

    // Adaptive vsync pacing: ambient loop (`animStepMs > 1.5*frameMs`) defers rAF via setTimeout,
    // while user input immediately cancels the pace timer and schedules next-vsync rAF.
    const prevSetTimeout = globalThis.setTimeout, prevClearTimeout = globalThis.clearTimeout, paceTimers = [];
    let clearedPace = 0;
    globalThis.setTimeout = (fn, ms) => { const id = paceTimers.length + 1; paceTimers.push({ id, fn, ms, active: true }); return id; };
    globalThis.clearTimeout = (id) => { const t = paceTimers.find((x) => x.id === id); if (t && t.active) { t.active = false; clearedPace++; } };
    try {
      flushRaf(); st.animStepMs = 66.67; mounted.redraw();
      assert.equal(rafQueue.length, 0, "paced ambient loop must defer rAF via timer"); assert.equal(paceTimers.length, 1);
      assert(paceTimers[0].ms >= 50 && paceTimers[0].ms <= 62, `expected ~58ms vsync lead wait, got ${paceTimers[0].ms}`);
      nowMs += 1000; mockCanvas.dispatch("pointerdown", { clientX: 20, clientY: 20, pointerType: "mouse" });
      assert.equal(clearedPace, 1, "user input must cancel pending pace timer");
      assert.equal(rafQueue.length, 1, "user input must wake next-vsync rAF immediately");
      st.animStepMs = 0;
    } finally { globalThis.setTimeout = prevSetTimeout; globalThis.clearTimeout = prevClearTimeout; }

    // Rich clipboard write (`carafe_host_clipboard_write_rich`) via ClipboardItem + fallback
    let richItems = null;
    const prevClip = globalThis.navigator?.clipboard, prevCI = globalThis.ClipboardItem;
    globalThis.ClipboardItem = class MockClipboardItem { constructor(map) { this.map = map; } };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...(globalThis.navigator || {}), clipboard: { write: async (items) => { richItems = items; }, writeText: async () => {} } } });
    try {
      st.env.carafe_host_clipboard_write_rich("Hello bold", "<p>Hello <strong>bold</strong></p>");
      assert(Array.isArray(richItems) && richItems.length === 1);
      assert.equal(await richItems[0].map["text/plain"].text(), "Hello bold");
      assert.equal(await richItems[0].map["text/html"].text(), "<p>Hello <strong>bold</strong></p>");
    } finally {
      globalThis.ClipboardItem = prevCI;
      if (prevClip !== undefined) Object.defineProperty(globalThis, "navigator", { configurable: true, value: { ...(globalThis.navigator || {}), clipboard: prevClip } });
    }

    mounted.dispose();

    // Mobile soft-keyboard dismiss recovery (zero lag while iOS visualViewport.resize is delayed,
    // without breaking Send-button hits on blur-before-touchend, focus switches, or pinch-zoom).
    const mockVv = Object.assign(mkTarget(), { width: 390, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1 });
    let scrollResets = 0;
    const saVars = { "--carafe-sat": "59px", "--carafe-sar": "0px", "--carafe-sab": "34px", "--carafe-sal": "0px" };
    const prevVv = mockWin.visualViewport, prevGcs = mockWin.getComputedStyle, prevScrollTo = mockWin.scrollTo;
    const prevIW = mockWin.innerWidth, prevIH = mockWin.innerHeight;
    mockWin.innerWidth = 390; mockWin.innerHeight = 844; mockWin.scrollY = 0; mockWin.scrollX = 0;
    mockWin.visualViewport = mockVv;
    mockWin.getComputedStyle = () => ({ getPropertyValue: (k) => saVars[k] || "0px" });
    mockWin.scrollTo = (x, y) => { scrollResets += 1; mockWin.scrollX = x; mockWin.scrollY = y; };
    const kbdMounted = await mountCarafe(mockCanvas, testGlueUrl, { hmr: false });
    try {
      const openKbd = () => {
        st.focused = 1; st.touchAction = null;
        st.env.carafe_host_focus_ime(1, st.text, 10, 300, 340, 44, "enter");
        mockVv.height = 410; mockVv.offsetTop = 24; mockVv.scale = 1; mockWin.scrollY = 24;
        mockVv.dispatch("resize", {}); flushRaf();
        assert.equal(mockCanvas.style.height, "351px"); // 410 - 59 (kbOpen -> effBottom=0)
        assert.equal(mockCanvas.style.top, "83px");     // 24 + 59
        assert.equal(st.lastFrameH, 351);
      };
      // 1. Native keyboard Dismiss/Done button: blur fires while visualViewport is still stale at 410px
      openKbd();
      createdTa.blur(); createdTa.dispatch("blur", {});
      await Promise.resolve(); flushRaf();
      assert.equal(st.focused, 0, "external OS keyboard blur clears Wasm focus");
      assert.equal(scrollResets, 1, "dismiss resets stale page scroll");
      assert.equal(mockCanvas.style.height, "751px", "immediately restores full height (844 - 59 - 34) without waiting for vv.resize");
      assert.equal(mockCanvas.style.top, "59px", "immediately clears stale visualViewport.offsetTop");
      assert.equal(st.lastFrameH, 751);
      // Intermediate stale vv.resize mid-animation must NOT bounce composer back up
      mockVv.height = 520; mockVv.dispatch("resize", {}); flushRaf();
      assert.equal(st.lastFrameH, 751);
      // Final settled vv.resize clears optimistic recovery cleanly with zero jump
      mockVv.height = 844; mockVv.offsetTop = 0; mockVv.dispatch("resize", {}); flushRaf();
      assert.equal(st.lastFrameH, 751);

      // 2. Tap blank canvas to dismiss: synchronously recovers full height inside touchend redraw
      openKbd();
      st.touchAction = "blur";
      mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 200, clientY: 180 }] });
      mockCanvas.dispatch("touchstart", { touches: [{ clientX: 200, clientY: 180 }] });
      mockWin.dispatch("touchend", { target: mockCanvas, touches: [], changedTouches: [{ clientX: 200, clientY: 180 }] });
      mockCanvas.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 200, clientY: 180 }] });
      assert.equal(st.lastFrameH, 751, "tap-outside dismiss recovers full height on same touchend frame");

      // 3. Tap Send button when browser blurs on touchstart: must NOT shift button before touchend
      openKbd();
      st.sendHits = 0; st.touchAction = "send";
      mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 340, clientY: 400 }] });
      mockCanvas.dispatch("touchstart", { touches: [{ clientX: 340, clientY: 400 }] });
      createdTa.blur(); createdTa.dispatch("blur", {});
      await Promise.resolve(); flushRaf();
      assert.equal(st.lastFrameH, 351, "blur during active touch must NOT shift Send button before touchend");
      mockWin.dispatch("touchend", { target: mockCanvas, touches: [], changedTouches: [{ clientX: 340, clientY: 400 }] });
      mockCanvas.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 340, clientY: 400 }] });
      assert.equal(st.sendHits, 1, "Send button must hit cleanly at pre-dismiss coordinates (400 - 83 = 317)");
      assert.equal(st.lastFrameH, 751, "viewport restores immediately after Send tap completes");

      // 4. Focus switch Input A -> Input B: transient blur during touch must NOT flicker viewport
      openKbd();
      st.touchAction = "switch";
      mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 120, clientY: 200 }] });
      mockCanvas.dispatch("touchstart", { touches: [{ clientX: 120, clientY: 200 }] });
      createdTa.blur(); createdTa.dispatch("blur", {});
      await Promise.resolve(); flushRaf();
      mockWin.dispatch("touchend", { target: mockCanvas, touches: [], changedTouches: [{ clientX: 120, clientY: 200 }] });
      mockCanvas.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 120, clientY: 200 }] });
      await Promise.resolve(); flushRaf();
      assert.equal(mockDoc.activeElement, createdTa, "focus switch keeps mirror textarea focused");
      assert.equal(st.lastFrameH, 351, "focus switch between inputs must not flicker viewport height");

      // 5. Pinch-zoomed viewport (scale > 1) must NOT snap to window.innerHeight on blur
      openKbd();
      mockVv.scale = 2.0; mockVv.offsetTop = 0; mockWin.scrollY = 0;
      createdTa.blur(); createdTa.dispatch("blur", {});
      await Promise.resolve(); flushRaf();
      assert.equal(st.lastFrameH, 351, "pinch-zoomed visualViewport must not be overridden on blur");

      // 6. iOS `+` triggerFileInput click: synchronously moves anchor to post-keyboard bottom BEFORE default WebKit
      //    popover activation (both blur-on-touchstart & blur-on-click paths), and cancel/blur race never kills refocus.
      const trigFi = createdFileInputs[createdFileInputs.length - 1];
      openKbd();
      assert.equal(trigFi.style.top, "388px", "while keyboard is open, + overlay tracks mid-screen (83 + 351 - 46)");
      mockWin.dispatch("touchstart", { target: trigFi, touches: [{ clientX: 28, clientY: 388 }] });
      trigFi.dispatch("touchstart", { touches: [{ clientX: 28, clientY: 388 }] });
      createdTa.blur(); createdTa.dispatch("blur", {});
      mockWin.dispatch("touchend", { target: trigFi, touches: [], changedTouches: [{ clientX: 28, clientY: 388 }] });
      trigFi.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 28, clientY: 388 }] });
      await Promise.resolve(); trigFi.focus(); trigFi.dispatch("click", {});
      assert.equal(st.lastFrameH, 751, "+ click must synchronously restore full height before WebKit reads popover rect");
      assert.equal(trigFi.style.top, "764px", "+ overlay must synchronously anchor at bottom (59 + 751 - 46) before menu opens");
      assert.equal(st.focused, 0); flushRaf();
      trigFi.dispatch("cancel", {}); assert.notEqual(mockDoc.activeElement, trigFi, "cancel releases triggerFileInput focus");
      // Direct click while imeInput is still activeElement also synchronously moves + anchor to bottom
      openKbd();
      assert.equal(trigFi.style.top, "388px");
      trigFi.dispatch("click", {});
      assert.equal(st.lastFrameH, 751); assert.equal(trigFi.style.top, "764px", "blur-on-click path also snaps + anchor to bottom");
      assert.notEqual(mockDoc.activeElement, createdTa); assert.equal(st.focused, 0);
      // Keyboard-closed + click keeps bottom anchor unchanged
      mockVv.height = 844; mockVv.offsetTop = 0; mockVv.scale = 1; mockWin.scrollY = 0; mockVv.dispatch("resize", {}); flushRaf();
      trigFi.focus(); trigFi.dispatch("click", {});
      assert.equal(trigFi.style.top, "764px");
      // Even if iOS popover closed without firing `cancel` (trigFi still activeElement), tapping input releases it & focuses cleanly
      st.touchAction = null;
      const fc0 = createdTa._focusCalls || 0;
      mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 40, clientY: 760 }] });
      mockCanvas.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 760 }] });
      assert.notEqual(mockDoc.activeElement, trigFi, "touchstart on canvas releases stale file-input focus");
      mockWin.dispatch("touchend", { target: mockCanvas, touches: [], changedTouches: [{ clientX: 40, clientY: 760 }] });
      mockCanvas.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 40, clientY: 760 }] });
      await Promise.resolve(); flushRaf();
      assert.equal(mockDoc.activeElement, createdTa); assert.equal(createdTa._focusCalls, fc0 + 1); assert.equal(st.focused, 1);

      // 7. window.blur (native Photo Library/Files sheet or app switch) blurs mirror so returning tap focuses cleanly
      openKbd(); mockWin.dispatch("blur", {});
      assert.notEqual(mockDoc.activeElement, createdTa); assert.equal(createdTa.style.pointerEvents, "none"); assert.equal(st.focused, 0);
      mockVv.height = 844; mockVv.offsetTop = 0; mockWin.scrollY = 0; mockWin.dispatch("focus", {}); flushRaf();
      const fc1 = createdTa._focusCalls || 0;
      mockCanvas.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 760 }] });
      mockCanvas.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 40, clientY: 760 }] });
      assert.equal(mockDoc.activeElement, createdTa); assert.equal(createdTa._focusCalls, fc1 + 1);

      // 8. Re-tapping ALREADY-focused mirror: closed keyboard cycles blur->focus; open keyboard keeps loupe preventDefault w/o bounce
      assert.equal(mockDoc.activeElement, createdTa); assert.equal(st.focused, 1);
      const fc2 = createdTa._focusCalls || 0, bc2 = createdTa._blurCalls || 0;
      assert.equal(createdTa.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 760 }] }).defaultPrevented, false);
      createdTa.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 40, clientY: 760 }] });
      assert.equal(createdTa._blurCalls, bc2 + 1); assert.equal(createdTa._focusCalls, fc2 + 1);
      assert.equal(mockDoc.activeElement, createdTa); assert.equal(createdTa.style.pointerEvents, "auto");
      mockVv.height = 410; mockVv.offsetTop = 0; mockVv.dispatch("resize", {}); flushRaf();
      const fc3 = createdTa._focusCalls || 0, bc3 = createdTa._blurCalls || 0;
      assert.equal(createdTa.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 320 }] }).defaultPrevented, true);
      createdTa.dispatch("touchend", { touches: [], changedTouches: [{ clientX: 40, clientY: 320 }] });
      assert.equal(createdTa._blurCalls, bc3); assert.equal(createdTa._focusCalls, fc3);
    } finally {
      kbdMounted.dispose();
      mockWin.visualViewport = prevVv; mockWin.getComputedStyle = prevGcs; mockWin.scrollTo = prevScrollTo;
      mockWin.innerWidth = prevIW; mockWin.innerHeight = prevIH;
    }

    // Zero-copy `carafe_on_file_handle` path: multi-file paste & drop share `extractTransferFiles`,
    // delivering all mixed files synchronously with distinct handles and zero duplicates.
    {
      globalThis.__carafeHandleTest = { batches: [], handles: [], texts: [] };
      const handleGlueSrc = `
        let envRef = null;
        const h = globalThis.__carafeHandleTest;
        export async function instantiate(_m, imports) { envRef = imports.env; }
        export function carafe_init() { envRef.carafe_host_set_file_drop(1, 1024 * 1024); }
        export function carafe_step_frame() { return false; }
        export function carafe_file_paste_info(f) { return f === 0 ? 1 : (f === 1 ? 11 : 1024 * 1024); }
        export function carafe_on_file_batch_start(batchId, count) { h.batches.push({ batchId, count }); }
        export function carafe_on_file_handle(kind, tid, hid, name, mime, size, err) {
          h.handles.push({ kind, tid, hid, name, mime, size, err });
          return true;
        }
        export function carafe_text_input(t) { h.texts.push(t); }
      `;
      const handleGlueUrl = "data:text/javascript;base64," + Buffer.from(handleGlueSrc).toString("base64");
      const hMounted = await mountCarafe(mockCanvas, handleGlueUrl, { wasmBytes: new Uint8Array(0) });
      try {
        const h = globalThis.__carafeHandleTest;
        const evMultiPaste = mockWin.dispatch("paste", {
          clipboardData: {
            files: [
              { name: "", type: "image/png", size: 180 },
              { name: "spec.pdf", type: "application/pdf", size: 613753 },
            ],
            items: [
              { kind: "file", type: "image/png", getAsFile: () => ({ name: "", type: "image/png", size: 180 }) },
              { kind: "file", type: "application/pdf", getAsFile: () => ({ name: "spec.pdf", type: "application/pdf", size: 613753 }) },
              { kind: "file", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", getAsFile: () => ({ name: "notes.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 12576 }) },
            ],
            getData: (t) => t === "text/plain" ? "spec.pdf\nnotes.docx" : "",
          },
        });
        assert.equal(evMultiPaste.defaultPrevented, true);
        assert.deepEqual(h.texts, []);
        assert.equal(h.batches.length, 1);
        assert.equal(h.batches[0].count, 3);
        assert.equal(h.handles.length, 3);
        assert.deepEqual(h.handles.map((x) => x.name), ["pasted-image-1.png", "spec.pdf", "notes.docx"]);
        assert.equal(new Set(h.handles.map((x) => x.hid)).size, 3, "each pasted file must receive a distinct handleId");
        assert(h.handles.every((x) => x.kind === "batch" && x.tid === h.batches[0].batchId && x.err === ""));

        // Drop shares the same `extractTransferFiles` primitive (merges `files` + `items`-only extras without duplicates)
        mockWin.dispatch("drop", {
          dataTransfer: {
            types: ["Files"],
            files: [{ name: "a.pdf", type: "application/pdf", size: 100 }],
            items: [
              { kind: "file", type: "application/pdf", getAsFile: () => ({ name: "a.pdf", type: "application/pdf", size: 100 }) },
              { kind: "file", type: "text/markdown", getAsFile: () => ({ name: "b.md", type: "text/markdown", size: 42 }) },
            ],
          },
        });
        assert.equal(h.batches.length, 2);
        assert.equal(h.batches[1].count, 2);
        assert.deepEqual(h.handles.slice(3).map((x) => x.name), ["a.pdf", "b.md"]);

        // Plain-text paste still inserts text with zero regression
        const evText = mockWin.dispatch("paste", {
          clipboardData: { files: [], items: [{ kind: "string", type: "text/plain" }], getData: (t) => t === "text/plain" ? "hello" : "" },
        });
        assert.equal(evText.defaultPrevented, true);
        assert.deepEqual(h.texts, ["hello"]);
      } finally {
        hMounted.dispose();
        delete globalThis.__carafeHandleTest;
      }
    }
  } finally {
    delete globalThis.__carafeHostTest; performance.now = origPerfNow;
    globalThis.window = prevWin; globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf; globalThis.cancelAnimationFrame = prevCaf;
  }
}

console.log(`[PASS] WasmGC M2 showcase + Web SSE + WebGL2 Atlas/Scroll + Mirrored IME + Thin Host smoke test (ops=${lastOps}, strings=${lastStrs.length}, timers=${timersStarted.length})`);
