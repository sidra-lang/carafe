// End-to-end WasmGC smoke test for Carafe M2 Showcase (`node tests/web_wasm_smoke.mjs`)
// Verifies that `build/web/showcase.wasm` + `showcase.mjs` glue instantiates cleanly in Node 22+,
// renders valid 4-primitive GPU buffers (including OP_IMAGE), skips idle frames, switches tabs
// (Overview -> Workspace -> AutoForm -> Virtual 2000 rows), and handles timers & clipboard callbacks.

import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const glueUrl = pathToFileURL(path.resolve("build/web/showcase.mjs")).href;
const glue = await import(glueUrl);

let presents = 0;
let lastOps = 0;
let lastOpCodes = [];
let lastStrs = [];
let timersStarted = [];
let lastClipboard = "";

const env = {
  carafe_host_measure_text: (text, _fid, sizePx, _weight) =>
    Math.fround((text ? text.length : 0) * sizePx * 0.58),
  carafe_host_present: (ops, opCount, _f32s, f32Count, _i32s, _i32Count, strs, strCount, _bg) => {
    presents += 1;
    lastOps = opCount;
    lastOpCodes = Array.from(ops).slice(0, opCount);
    assert(f32Count > 0, "expected non-empty float payload");
    lastStrs = Array.from(strs).slice(0, strCount);
  },
  carafe_host_set_cursor: () => {},
  carafe_host_focus_ime: () => {},
  carafe_host_blur_ime: () => {},
  carafe_host_http_send: () => {},
  carafe_host_sse_open: () => {},
  carafe_host_sse_close: () => {},
  carafe_host_timer_start: (id, ms, rep) => { timersStarted.push({ id, ms, rep }); },
  carafe_host_timer_stop: () => {},
  carafe_host_clipboard_write: (txt) => { lastClipboard = txt; },
  carafe_host_clipboard_read: () => {},
  carafe_host_open_url: () => {},
  carafe_host_request_redraw: () => {},
  carafe_host_reduced_motion: () => 0,
};

await glue.instantiate(null, { env });

glue.carafe_init(1040, 720);
const drew1 = glue.carafe_step_frame(1040, 720);
assert.equal(drew1, true, "initial frame must render");
assert.equal(presents, 1);
assert(lastOps > 25, `expected >25 draw ops, got ${lastOps}`);
assert(lastOpCodes.includes(4), "expected OP_IMAGE (opcode 4) in Overview header");
assert(lastStrs.includes("carafe"), "expected 'carafe' title in Overview draw strings");
assert(timersStarted.length >= 1, "expected setInterval timer registration");

// 0%-idle redraw check
const drewIdle = glue.carafe_step_frame(1040, 720);
assert.equal(drewIdle, false, "idle frame must not re-render");
assert.equal(presents, 1);

// Click Workspace tab (second tab ~x=155, y=80)
glue.carafe_pointer_move(155, 80);
glue.carafe_pointer_down(155, 80);
glue.carafe_pointer_up(155, 80);
const drewWs = glue.carafe_step_frame(1040, 720);
assert.equal(drewWs, true, "clicking Workspace tab must trigger redraw");
assert(lastStrs.includes("Agent 对话与多行输入"), "expected Workspace chat heading");

// Fire timer callback -> verifies async wake-up & tick counter update
glue.carafe_on_timer(timersStarted[0].id);
const drewTick = glue.carafe_step_frame(1040, 720);
assert.equal(drewTick, true, "timer tick must trigger dirty redraw");
assert(lastStrs.includes("tick 1s"), "expected timer tick 'tick 1s'");

// Click AutoForm tab (~x=255, y=80)
glue.carafe_pointer_move(255, 80);
glue.carafe_pointer_down(255, 80);
glue.carafe_pointer_up(255, 80);
const drewForm = glue.carafe_step_frame(1040, 720);
assert.equal(drewForm, true);
assert(lastStrs.includes("darkMode"), "expected Generic Form field 'darkMode'");
assert(lastStrs.includes("Cobalt"), "expected Generic Form enum 'Cobalt'");

// Click Virtual tab (~x=340, y=80)
glue.carafe_pointer_move(340, 80);
glue.carafe_pointer_down(340, 80);
glue.carafe_pointer_up(340, 80);
const drewVirt = glue.carafe_step_frame(1040, 720);
assert.equal(drewVirt, true);
assert(lastStrs.includes("O(visible) 虚拟列表（2,000 行）"), "expected VirtualList heading");

// Verify mobile touch & scroll compositor exports exist and skip virtualList for native tile scroll
assert.equal(typeof glue.carafe_scroll_info, "function", "expected carafe_scroll_info export");
assert.equal(typeof glue.carafe_touch_long_press, "function", "expected carafe_touch_long_press export");
assert.equal(typeof glue.carafe_touch_double_tap, "function", "expected carafe_touch_double_tap export");
assert.equal(typeof glue.carafe_touch_is_scrolling, "function", "expected carafe_touch_is_scrolling export");
assert.equal(glue.carafe_scroll_info(100), 0, "virtualList must not advertise ±1400px native tile overscan");

// Stateful WasmGC HMR round-trip: save snapshot -> dispose -> instantiate fresh Wasm -> restore -> verify state survived
assert.equal(typeof glue.carafe_hmr_save, "function", "expected carafe_hmr_save export");
assert.equal(typeof glue.carafe_hmr_restore, "function", "expected carafe_hmr_restore export");
assert.equal(typeof glue.carafe_hmr_dispose, "function", "expected carafe_hmr_dispose export");
const hmrSnap = glue.carafe_hmr_save();
const parsedSnap = JSON.parse(hmrSnap);
assert.equal(parsedSnap["showcase.tab"], "Virtual", "HMR snapshot must capture active tab");
assert.equal(parsedSnap["showcase.ticks"], "1", "HMR snapshot must capture timer ticks");
let stoppedTimers = 0;
env.carafe_host_timer_stop = () => { stoppedTimers += 1; };
glue.carafe_hmr_dispose();
assert(stoppedTimers >= 1, "carafe_hmr_dispose must stop active timers");

await glue.instantiate(null, { env });
const restored = glue.carafe_hmr_restore(hmrSnap);
assert.equal(restored, true, "carafe_hmr_restore must return true on valid snapshot");
glue.carafe_init(1040, 720);
const drewAfterHmr = glue.carafe_step_frame(1040, 720);
assert.equal(drewAfterHmr, true, "post-HMR frame must render");
assert(lastStrs.includes("O(visible) 虚拟列表（2,000 行）"), "post-HMR instance must remain on Virtual tab");
assert.equal(JSON.parse(glue.carafe_hmr_save())["showcase.ticks"], "1", "post-HMR instance must preserve timer tick count");
// Switch back to Workspace tab to confirm restored timer tick renders visibly
glue.carafe_pointer_move(155, 80);
glue.carafe_pointer_down(155, 80);
glue.carafe_pointer_up(155, 80);
assert.equal(glue.carafe_step_frame(1040, 720), true);
assert(lastStrs.includes("tick 1s"), "post-HMR Workspace tab must render restored 'tick 1s'");

// Verify fetch-based Web SSE parser handles named events (`event: state`), multi-line data,
// heartbeat comments (`: ping`), CRLF, chunk boundaries, and EOF / clean abort parity with Apple.
const { openSseStream, CarafeWebGLRenderer } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
const sseEvents = [];
const sseErrors = [];
const enc = new TextEncoder();
const mockFetch = async (_url, init) => {
  assert.equal(init.headers.Accept, "text/event-stream");
  const chunks = [
    enc.encode(": ping\n\nevent: state\ndata: {\"ver"),
    enc.encode("sion\":42}\r\n\r\ndata: line1\ndata: line2\n\n"),
  ];
  let idx = 0;
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      pull(controller) {
        if (idx < chunks.length) controller.enqueue(chunks[idx++]);
        else controller.close();
      },
    }),
  };
};
await new Promise((resolve) => {
  openSseStream("/api/events", {
    onEvent: (evType, payload) => sseEvents.push({ evType, payload }),
    onError: (err) => { sseErrors.push(err); resolve(); },
  }, mockFetch);
});
assert.deepEqual(sseEvents, [
  { evType: "state", payload: "{\"version\":42}" },
  { evType: "message", payload: "line1\nline2" },
]);
assert.deepEqual(sseErrors, ["sse closed"]);

// Verify close() aborts without firing onError
let abortErrors = 0;
const abortStream = openSseStream("/api/events", {
  onEvent: () => {},
  onError: () => { abortErrors += 1; },
}, (_url, init) => new Promise((_res, rej) => {
  init.signal.addEventListener("abort", () => {
    const e = new Error("Aborted");
    e.name = "AbortError";
    rej(e);
  });
}));
abortStream.close();
await new Promise((r) => setTimeout(r, 20));
assert.equal(abortErrors, 0, "explicit close() must not emit onError");

// Verify CarafeWebGLRenderer multi-batch VBO replay (supporting OP_IMAGE during compositor scroll)
// and content-space tile hash invariance across unrelated mutations & scroll refills.
{
  let drawCalls = 0;
  let totalInstances = 0;
  const boundOffsets = [];
  const boundImgTexs = [];
  const boundByUnit = new Map();
  let activeUnit = 100;
  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, FLOAT: 7, TEXTURE_2D: 8,
    TEXTURE_MIN_FILTER: 9, TEXTURE_MAG_FILTER: 10, TEXTURE_WRAP_S: 11, TEXTURE_WRAP_T: 12,
    NEAREST: 13, LINEAR: 14, CLAMP_TO_EDGE: 15, RGBA: 16, UNSIGNED_BYTE: 17,
    MAX_TEXTURE_SIZE: 18, BLEND: 19, ONE: 20, ONE_MINUS_SRC_ALPHA: 21, COLOR_BUFFER_BIT: 22,
    TEXTURE0: 100, TEXTURE1: 101, TEXTURE2: 102, TRIANGLES: 23, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 24,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getUniformLocation: (_p, name) => name,
    createVertexArray: () => ({}),
    createBuffer: () => ({}),
    bindVertexArray: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: (loc, _sz, _ty, _norm, _stride, offset) => { if (loc === 0) boundOffsets.push(offset); },
    vertexAttribDivisor: () => {},
    createTexture: () => ({ id: Math.random() }),
    activeTexture: (u) => { activeUnit = u; },
    bindTexture: (_t, tex) => {
      boundByUnit.set(activeUnit, tex);
      if (activeUnit === 102) boundImgTexs.push(tex);
    },
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    pixelStorei: () => {},
    getParameter: () => 4096,
    useProgram: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform4f: () => {},
    viewport: () => {},
    enable: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clear: () => {},
    drawArraysInstanced: (_m, _f, _c, insts) => { drawCalls += 1; totalInstances += insts; },
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        setTransform: () => {},
        clearRect: () => {},
        scale: () => {},
        fillText: () => {},
        measureText: (s) => ({ width: s.length * 8 }),
      }),
    }),
  };
  try {
    const mockCanvas = { width: 400, height: 600, getContext: () => mockGl };
    const r = new CarafeWebGLRenderer(mockCanvas, null, {});
    const texA = { tag: "imgA" };
    const texB = { tag: "imgB" };
    r.imgCache.set("imgA", { tex: texA, texId: 101, width: 64, height: 64, loading: false });
    r.imgCache.set("imgB", { tex: texB, texId: 102, width: 64, height: 64, loading: false });

    // Frame with Quad -> ImageA -> Quad -> ImageB inside scroll clip (0, 60, 400, 400)
    const ops = [1, 4, 1, 4];
    const mkFrame = (scrollY, outerX) => {
      const f32s = [
        // Quad 0 (outside scroll, e.g. composer/header): changes with outerX
        outerX, 10, 100, 20, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 50,
        // Image A (inside scroll at contentY = 100) — 10 floats incl. alpha=1.0
        10, 100 - scrollY, 48, 48, 4, 1, 0, 60, 400, 400,
        // Quad 1 (inside scroll at contentY = 160)
        10, 160 - scrollY, 200, 30, 0.9, 0.9, 0.9, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 60, 400, 400,
        // Image B (inside scroll at contentY = 220) — 10 floats incl. alpha=1.0
        10, 220 - scrollY, 48, 48, 4, 1, 0, 60, 400, 400,
      ];
      return f32s;
    };
    const i32s = [0, 0, 1, 0];
    const strs = ["imgA", "imgB"];

    drawCalls = 0; totalInstances = 0; boundOffsets.length = 0; boundImgTexs.length = 0;
    r.present(ops, ops.length, mkFrame(0, 10), 64, i32s, i32s.length, strs, strs.length, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.canCompScroll(), true, "OP_IMAGE frames must still support compositor scroll");
    assert.equal(r.batches.length, 2, "2 distinct OP_IMAGE textures should emit 2 contiguous batches");
    assert.equal(drawCalls, 2);
    assert.equal(totalInstances, 4);

    // Replay compositor scroll across all batches
    drawCalls = 0; totalInstances = 0; boundOffsets.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 400, -40, 40, 800, 60, 400, 1200, false), true);
    assert.equal(drawCalls, 2, "presentCompScroll must replay both image batches");
    assert.equal(totalInstances, 4);
    assert.equal(boundOffsets[boundOffsets.length - 1], 3 * 22 * 4, "batch 1 must bind vertexAttribPointer offset at instance 3");

    // Hash invariance: typing outside scroll (outerX changes 10 -> 55) must keep tile hash identical!
    const h0 = r.computeTileHash(0, 60, 400, 400, 0, 0, 400, 0xFFFFFFFF, 2);
    r.present(ops, ops.length, mkFrame(0, 55), 64, i32s, i32s.length, strs, strs.length, 0xFFFFFFFF, 400, 600, 2);
    const hAfterOuterMut = r.computeTileHash(0, 60, 400, 400, 0, 0, 400, 0xFFFFFFFF, 2);
    assert.equal(hAfterOuterMut, h0, "mutation outside scroll clip must not invalidate scroll tile hash");

    // Hash invariance across scroll refill (scrollY shifts 0 -> 120, content-space positions unchanged)
    r.present(ops, ops.length, mkFrame(120, 55), 64, i32s, i32s.length, strs, strs.length, 0xFFFFFFFF, 400, 600, 2);
    const hAfterRefill = r.computeTileHash(0, 60, 400, 400, 120, 0, 400, 0xFFFFFFFF, 2);
    assert.equal(hAfterRefill, h0, "overlapping tile hash must remain identical across scroll refill");

    // 7. Verify OP_LAYER_META (opcode 5) O(1) base VBO cache hit + white-glyph GPU tinting (zero atlas churn on color changes)
    const layerOps = [5, 1, 2, 1]; // [META, baseQuad, baseText, overlayQuad]
    const layerI32s = [
      42, 3, 34, 7, // META: baseGen=42, baseOpEnd=3, baseF32End=34, baseI32End=7
      0, 0, 500,    // baseText: strIdx=0 ("Router"), fid=0, weight=500
    ];
    const mkLayerF32 = (ovX, txtR, txtG, txtB) => new Float32Array([
      // baseQuad (22 floats)
      0, 0, 400, 600, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 600,
      // baseText (12 floats)
      20, 20, 1, 14, txtR, txtG, txtB, 1, 0, 0, 400, 600,
      // overlayQuad (22 floats)
      ovX, 0, 288, 600, 0.95, 0.95, 0.96, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 400, 600,
    ]);
    const layerStrs = ["Router"];

    const uploadsBefore = r.baseUploads;
    const hitsBefore = r.baseCacheHits;
    r.present(layerOps, layerOps.length, mkLayerF32(-288, 0.1, 0.1, 0.1), 56, layerI32s, layerI32s.length, layerStrs, 1, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.baseUploads, uploadsBefore + 1, "first frame with baseGen=42 uploads base VBO");
    const rastersAfterFirst = r.atlasRasterizations;
    assert(rastersAfterFirst >= 1, "first monochrome text rasterizes once into white glyph atlas");

    // Animate overlay across 5 frames with same baseGen=42 -> 5/5 base VBO cache hits, 0 base uploads!
    for (let step = 1; step <= 5; step++) {
      r.present(layerOps, layerOps.length, mkLayerF32(-288 + step * 50, 0.1, 0.1, 0.1), 56, layerI32s, layerI32s.length, layerStrs, 1, 0xFFFFFFFF, 400, 600, 2);
    }
    assert.equal(r.baseUploads, uploadsBefore + 1, "overlay animation must NOT re-upload base VBO");
    assert.equal(r.baseCacheHits, hitsBefore + 5, "all 5 overlay frames must hit base VBO cache");
    assert.equal(r.ovUploads >= 5, true, "overlay frames upload only lightweight overlay ring VBO");

    // Theme/color switch (new baseGen=43, same text "Router" in bright white RGB) -> 0 new glyph rasterizations!
    const layerI32sDark = [43, 3, 34, 7, 0, 0, 500];
    r.present(layerOps, layerOps.length, mkLayerF32(0, 0.93, 0.93, 0.94), 56, layerI32sDark, layerI32sDark.length, layerStrs, 1, 0x18181BFF, 400, 600, 2);
    assert.equal(r.atlasRasterizations, rastersAfterFirst, "GPU white-glyph tinting must cause 0 atlas rasterizations on color/theme change");

    // 8. Regression: async OP_IMAGE `img.onload` right after glyph atlas upload (TEXTURE0 active)
    //    MUST bind the image on TEXTURE2 (`u_image`) and NEVER clobber TEXTURE0 (`u_atlas0`)!
    const prevImage = globalThis.Image;
    let lastMockImg = null;
    globalThis.Image = class MockImage {
      constructor() {
        this.naturalWidth = 390;
        this.naturalHeight = 844;
        lastMockImg = this;
      }
      set src(v) { this._src = v; }
      get src() { return this._src; }
    };
    try {
      // Force glyph upload on TEXTURE0 so activeUnit === TEXTURE0 before img.onload fires
      const gEntry = r.getAtlasEntry("AtlasGuardTest", 0, 14, 500, 0.1, 0.1, 0.1, 2);
      assert(gEntry && gEntry.page === 0);
      assert.equal(activeUnit, mockGl.TEXTURE0, "glyph rasterization leaves TEXTURE0 active");
      assert.equal(boundByUnit.get(mockGl.TEXTURE0), r.pages[0].tex);

      const imgEntry = r.getImageEntry("/api/artifacts/upload_shot.png");
      assert(lastMockImg && typeof lastMockImg.onload === "function");
      lastMockImg.onload();

      assert.equal(
        boundByUnit.get(mockGl.TEXTURE0),
        r.pages[0].tex,
        "img.onload must NEVER overwrite TEXTURE0 (u_atlas0) glyph atlas binding"
      );
      assert.equal(
        boundByUnit.get(mockGl.TEXTURE2),
        imgEntry.tex,
        "img.onload must upload image texture on TEXTURE2 (u_image)"
      );
      assert.equal(r.boundImg, imgEntry.tex, "boundImg cache must stay in sync with TEXTURE2");
      assert.equal(r.cachedBaseGen, -1, "img.onload must invalidate cachedBaseGen so next frame packs OP_IMAGE");

      // Next frame still keeps TEXTURE0 bound to glyph atlas page 0
      r.present(layerOps, layerOps.length, mkLayerF32(0, 0.1, 0.1, 0.1), 56, layerI32sDark, layerI32sDark.length, layerStrs, 1, 0xFFFFFFFF, 400, 600, 2);
      assert.equal(boundByUnit.get(mockGl.TEXTURE0), r.pages[0].tex, "TEXTURE0 must remain glyph atlas page 0 on subsequent draw");
    } finally {
      globalThis.Image = prevImage;
    }
  } finally {
    globalThis.document = prevDoc;
  }
}

console.log(`[PASS] WasmGC M2 showcase + Web SSE + multi-batch OP_IMAGE compositor scroll & tile-hash smoke test (ops=${lastOps}, strings=${lastStrs.length}, timers=${timersStarted.length})`);
