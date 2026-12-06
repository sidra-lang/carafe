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
  carafe_host_pick_files: () => {},
  carafe_host_set_file_drop: () => {},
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
assert.equal(typeof glue.carafe_touch_mode, "function", "expected carafe_touch_mode export");
assert.equal(typeof glue.carafe_edge_auto_scroll, "function", "expected carafe_edge_auto_scroll export");
assert.equal(typeof glue.carafe_set_touch_scrolling, "function", "expected carafe_set_touch_scrolling export");
assert.equal(typeof glue.carafe_wheel_target, "function", "expected carafe_wheel_target export");
assert.equal(glue.carafe_touch_mode(), 0, "idle touch mode must be 0");
assert.equal(glue.carafe_edge_auto_scroll(16.0), false, "edge auto-scroll must be inactive when idle");
glue.carafe_set_touch_scrolling(false);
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
  let clearCalls = 0;
  let totalInstances = 0;
  const boundOffsets = [];
  const boundImgTexs = [];
  const boundByUnit = new Map();
  let activeUnit = 100;
  let boundVao = null;
  let curScrollClip = [0, 0, 0, 0];
  let curScrollShift = [0, 0];
  let curTextGamma = null;
  let curBgLum = null;
  let lastCtxFont = "";
  const drawLog = [];
  const texClears = [];
  const texSubUploads = [];
  const ctxOps = [];
  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, FLOAT: 7, TEXTURE_2D: 8,
    TEXTURE_MIN_FILTER: 9, TEXTURE_MAG_FILTER: 10, TEXTURE_WRAP_S: 11, TEXTURE_WRAP_T: 12,
    NEAREST: 13, LINEAR: 14, CLAMP_TO_EDGE: 15, RGBA: 16, UNSIGNED_BYTE: 17,
    MAX_TEXTURE_SIZE: 18, BLEND: 19, ONE: 20, ONE_MINUS_SRC_ALPHA: 21, COLOR_BUFFER_BIT: 22,
    TEXTURE0: 100, TEXTURE1: 101, TEXTURE2: 102, TRIANGLES: 23, TRIANGLE_STRIP: 5, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 24,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getUniformLocation: (_p, name) => name,
    createVertexArray: () => ({ id: Math.random() }),
    createBuffer: () => ({}),
    bindVertexArray: (vao) => { boundVao = vao; },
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
    texImage2D: (_t, _lvl, _ifmt, w, h, _b, _fmt, _ty, data) => {
      if (data === null && w > 1 && h > 1) {
        texClears.push({ unit: activeUnit, tex: boundByUnit.get(activeUnit), w, h });
      }
    },
    texSubImage2D: (_t, _lvl, x, y, w, h) => {
      texSubUploads.push({ unit: activeUnit, tex: boundByUnit.get(activeUnit), x, y, w, h });
    },
    pixelStorei: () => {},
    getParameter: () => 4096,
    useProgram: () => {},
    uniform1i: () => {},
    uniform1f: (loc, v) => {
      if (loc === "u_textGamma") curTextGamma = v;
      else if (loc === "u_bgLum") curBgLum = v;
    },
    uniform2f: (loc, a, b) => { if (loc === "u_scrollShift") curScrollShift = [a, b]; },
    uniform4f: (loc, a, b, c, d) => { if (loc === "u_scrollClip") curScrollClip = [a, b, c, d]; },
    viewport: () => {},
    enable: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clear: () => { clearCalls += 1; },
    drawArraysInstanced: (_m, _f, _c, insts) => {
      drawCalls += 1;
      totalInstances += insts;
      drawLog.push({ vao: boundVao, insts, scrollClip: [...curScrollClip], scrollShift: [...curScrollShift] });
    },
  };
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => {
      const ctxObj = {
        _font: "",
        set font(v) { this._font = v; lastCtxFont = v; },
        get font() { return this._font; },
        setTransform: () => {},
        clearRect: (x, y, w, h) => { ctxOps.push({ op: "clearRect", x, y, w, h }); },
        save: () => { ctxOps.push({ op: "save" }); },
        beginPath: () => {},
        rect: (x, y, w, h) => { ctxOps.push({ op: "rect", x, y, w, h }); },
        clip: () => { ctxOps.push({ op: "clip" }); },
        translate: (x, y) => { ctxOps.push({ op: "translate", x, y }); },
        scale: () => {},
        fillText: (txt, x, y) => { ctxOps.push({ op: "fillText", txt, x, y }); },
        restore: () => { ctxOps.push({ op: "restore" }); },
        measureText: (s) => ({ width: s.length * 8.13 }),
      };
      return {
        width: 0,
        height: 0,
        getContext: () => ctxObj,
      };
    },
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
    drawCalls = 0; clearCalls = 0; totalInstances = 0; boundOffsets.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 400, -40, 40, 800, 60, 400, 1200, false), true);
    assert.equal(clearCalls, 1, "first presentCompScroll must clear once");
    assert.equal(drawCalls, 2, "presentCompScroll must replay both image batches");
    assert.equal(totalInstances, 4);
    assert.equal(boundOffsets[boundOffsets.length - 1], 3 * 22 * 4, "batch 1 must bind vertexAttribPointer offset at instance 3");

    // Regression: every presentCompScroll call MUST clear and draw cleanly
    // (never skip a preserveDrawingBuffer:false rAF frame, which causes flicker on WebKit/iOS!)
    drawCalls = 0; clearCalls = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 400, -40.02, 40, 800, 60, 400, 1200, false), true);
    assert.equal(clearCalls, 1, "consecutive presentCompScroll must still clear once");
    assert.equal(drawCalls, 2, "consecutive presentCompScroll must still replay both image batches");

    // Verify `presentCompScroll` renders multi-batch OP_IMAGE scroll frames cleanly without re-uploading VBOs
    r.present(ops, ops.length, mkFrame(120, 55), 64, i32s, i32s.length, strs, strs.length, 0xFFFFFFFF, 400, 600, 2);
    assert.equal(r.canCompScroll(false), true, "base layer must support GPU uniform compositor scroll");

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
    // Also verify triple-buffered base VBO ring rotates to a fresh VBO slot (zero Metal bufferSubData stalls)
    assert.equal(r.baseRing.length, 3, "base layer must use a 3-slot triple-buffered VBO ring");
    const baseSlotBefore = r.baseSlot;
    const layerI32sDark = [43, 3, 34, 7, 0, 0, 500];
    r.present(layerOps, layerOps.length, mkLayerF32(0, 0.93, 0.93, 0.94), 56, layerI32sDark, layerI32sDark.length, layerStrs, 1, 0x18181BFF, 400, 600, 2);
    assert.notEqual(r.baseSlot, baseSlotBefore, "new base upload must advance to next triple-buffered VBO ring slot");
    assert.equal(r.atlasRasterizations, rastersAfterFirst, "GPU white-glyph tinting must cause 0 atlas rasterizations on color/theme change");

    // 7a. Physical-pixel snapping in presentCompScroll (at DPR=2, -17.3412 snaps to exact -17.5px physical grid)
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 500, -17.3412, 17.3412, 800, 60, 500, 1300, false, false), true);
    assert.equal(drawLog[0].scrollShift[0], -17.5, "presentCompScroll must snap u_scrollShift.x to physical pixel grid (1/dpr)");

    // 7b. Off-screen OP_IMAGE batch culling during presentCompScroll (skip texture bind + draw call for far overscan image batch)
    {
      const culledBefore = r.culledBatches;
      const texA = { id: 901 }, texB = { id: 902 };
      r.imgCache.set("https://example.com/onscreen.png", { tex: texA, texId: 901, width: 100, height: 100 });
      r.imgCache.set("https://example.com/offscreen.png", { tex: texB, texId: 902, width: 100, height: 100 });
      const imgOps = [4, 4];
      const imgF32 = new Float32Array([
        // On-screen OP_IMAGE inside scroll clip [0, 60, 400, 500] at y=100..200
        20, 100, 100, 100, 4, 1, 0, 60, 400, 500,
        // Far off-screen OP_IMAGE inside scroll clip [0, 60, 400, 500] at y=1800..1900 (in overscan)
        20, 1800, 100, 100, 4, 1, 0, 60, 400, 500,
      ]);
      const imgI32 = new Int32Array([0, 0, 1, 0]);
      const imgStrs = ["https://example.com/onscreen.png", "https://example.com/offscreen.png"];
      r.present(imgOps, 2, imgF32, imgF32.length, imgI32, imgI32.length, imgStrs, 2, 0xFFFFFFFF, 400, 600, 2);
      assert.equal(r.batches.length, 2, "two distinct image textures create 2 batches");
      drawLog.length = 0;
      assert.equal(r.presentCompScroll(0, 60, 400, 500, -10, 10, 2200, 60, 500, 2700, false, false), true);
      assert.equal(drawLog.length, 1, "off-screen OP_IMAGE batch in overscan must be culled during presentCompScroll");
      assert(r.culledBatches > culledBefore, "culledBatches counter must increment when skipping off-screen batch");
      // Restore two-layer frame for subsequent overlay checks
      r.present(layerOps, layerOps.length, mkLayerF32(0, 0.93, 0.93, 0.94), 56, layerI32sDark, layerI32sDark.length, layerStrs, 1, 0x18181BFF, 400, 600, 2);
    }

    // 7b. Regression: GPU compositor scroll (`presentCompScroll`) MUST keep the overlay layer visible
    //     and isolate `u_scrollClip`/`u_scrollShift` strictly to the active layer (`inOverlay` vs base)!
    assert.equal(r.canCompScroll(false), true, "base layer must support compositor scroll");
    assert.equal(r.canCompScroll(true), true, "overlay layer must support compositor scroll when overlay ops exist");
    assert(r.lastOvSlot !== null, "present() must retain lastOvSlot for compositor scroll replay");

    // Scrolling an overlay scrollBox (e.g. mobile drawer task list): base layer draws UNSHIFTED, overlay draws SHIFTED!
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 120, 288, 420, -48, 48, 400, 120, 420, 820, false, true), true);
    assert.equal(drawLog.length, 2, "overlay compositor scroll must draw both baseSlot and lastOvSlot");
    assert.equal(drawLog[0].vao, r.baseSlot.vao, "pass 0 must draw base layer underneath");
    assert.deepEqual(drawLog[0].scrollClip, [0, 0, 0, 0], "base layer must NOT receive overlay scroll clip");
    assert.equal(drawLog[1].vao, r.lastOvSlot.vao, "pass 1 must draw overlay layer on top (drawer must never vanish)");
    assert.deepEqual(drawLog[1].scrollClip, [0, 120, 288, 420], "overlay layer must receive overlay scroll clip");
    assert.equal(drawLog[1].scrollShift[0], -48, "overlay layer must receive scroll deltaY");

    // Scrolling a base scrollBox while an overlay is visible: base layer draws SHIFTED, overlay draws UNSHIFTED on top!
    drawLog.length = 0;
    assert.equal(r.presentCompScroll(0, 60, 400, 500, -32, 32, 800, 60, 500, 1300, false, false), true);
    assert.equal(drawLog.length, 2, "base compositor scroll must preserve visible overlay on top");
    assert.equal(drawLog[0].vao, r.baseSlot.vao, "pass 0 must draw base layer");
    assert.deepEqual(drawLog[0].scrollClip, [0, 60, 400, 500], "base layer must receive base scroll clip");
    assert.equal(drawLog[0].scrollShift[0], -32, "base layer must receive scroll deltaY");
    assert.equal(drawLog[1].vao, r.lastOvSlot.vao, "pass 1 must draw overlay layer on top");
    assert.deepEqual(drawLog[1].scrollClip, [0, 0, 0, 0], "overlay layer must NOT shift during base-layer scroll");

    // When overlay closes (no overlay ops after baseOpEnd), lastOvSlot clears cleanly and canCompScroll(true) is false
    const baseOnlyOps = [5, 1, 2];
    const baseOnlyF32 = mkLayerF32(0, 0.93, 0.93, 0.94).subarray(0, 34);
    r.present(baseOnlyOps, baseOnlyOps.length, baseOnlyF32, 34, layerI32sDark, layerI32sDark.length, layerStrs, 1, 0x18181BFF, 400, 600, 2);
    assert.equal(r.lastOvSlot, null, "closing overlay must clear lastOvSlot");
    assert.equal(r.canCompScroll(true), false, "overlay compositor scroll must be disabled when overlay is closed");
    assert.equal(r.canCompScroll(false), true, "base compositor scroll must remain enabled when overlay is closed");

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

      // 8b. Regression: Glyph atlas linear-filter bleed prevention (recycled page zero-clear +
      //     1-texel transparent padding ring + mid-frame eviction repack).
      texClears.length = 0;
      texSubUploads.length = 0;
      ctxOps.length = 0;

      // Fresh glyph upload at dpr=3 (iPhone scale): must clear & upload (pxW+2)x(pxH+2) at (shelfX-1, shelfY-1)
      // and clip rasterization strictly to [1..pxW, 1..pxH] so edge texels are guaranteed transparent (0,0,0,0).
      const e1 = r.getAtlasEntry("LineAlpha", 0, 14, 400, 0.1, 0.1, 0.1, 3);
      assert(e1 && e1.page === 0);
      assert.equal(texClears.length, 1, "DPR change (2 -> 3) resetAllPages must zero-clear allocated atlas page 0");
      assert.equal(texClears[0].unit, mockGl.TEXTURE0);
      assert.equal(texClears[0].tex, r.pages[0].tex);
      assert.equal(texSubUploads.length, 1);
      const up1 = texSubUploads[0];
      const pxW1 = Math.round((e1.u1 - e1.u0) * r.atlasSize);
      const pxH1 = Math.round((e1.v1 - e1.v0) * r.atlasSize);
      const sx1 = Math.round(e1.u0 * r.atlasSize);
      const sy1 = Math.round(e1.v0 * r.atlasSize);
      assert.equal(up1.x, sx1 - 1, "texSubImage2D must start 1 texel left of u0 for transparent gutter");
      assert.equal(up1.y, sy1 - 1, "texSubImage2D must start 1 texel above v0 for transparent gutter");
      assert.equal(up1.w, pxW1 + 2, "texSubImage2D width must include 1px transparent gutter on left+right");
      assert.equal(up1.h, pxH1 + 2, "texSubImage2D height must include 1px transparent gutter on top+bottom");
      const lastClear = ctxOps.findLast((c) => c.op === "clearRect");
      const lastClipRect = ctxOps.findLast((c) => c.op === "rect");
      assert.deepEqual(lastClear, { op: "clearRect", x: 0, y: 0, w: pxW1 + 2, h: pxH1 + 2 });
      assert.deepEqual(lastClipRect, { op: "rect", x: 1, y: 1, w: pxW1, h: pxH1 });

      // Adjacent glyph on same shelf must not overlap previous glyph's 1px transparent gutter
      const e2 = r.getAtlasEntry("LineBeta", 0, 14, 400, 0.1, 0.1, 0.1, 3);
      assert(e2 && e2.page === 0);
      const up2 = texSubUploads[texSubUploads.length - 1];
      assert(up2.x >= up1.x + up1.w, `adjacent glyph upload (${up2.x}) must not overlap prior gutter (${up1.x + up1.w})`);

      // Rotate page 0 -> page 1 (lazy alloc, no eviction yet), then page 1 -> page 0 (recycles page 0: MUST zero-clear!)
      const evictionsBefore = r.atlasEvictions;
      texClears.length = 0;
      r.rotatePage(); // allocates page 1
      assert.equal(r.activePage, 1);
      assert.equal(r.atlasEvictions, evictionsBefore, "first lazy page 1 allocation must not count as eviction");
      assert.equal(texClears.length, 1, "new page 1 allocation initializes texture to transparent");
      assert.equal(texClears[0].unit, mockGl.TEXTURE1);

      texClears.length = 0;
      r.rotatePage(); // recycles page 0!
      assert.equal(r.activePage, 0);
      assert.equal(r.atlasEvictions, evictionsBefore + 1, "recycling page 0 must increment atlasEvictions");
      assert.equal(texClears.length, 1, "recycling existing page 0 MUST zero-clear its GPU texture");
      assert.equal(texClears[0].unit, mockGl.TEXTURE0);
      assert.equal(texClears[0].tex, r.pages[0].tex);
      assert.equal(r.boundAtlas0, r.pages[0].tex);

      // Mid-frame base eviction: put "KeepMe" on page 0, move activePage to page 1 nearly full,
      // then render a base frame with ["KeepMe", "OverflowTrigger"] so op 1 evicts page 0 mid-pass.
      // present() MUST detect atlasEvictions change and repack op 0 cleanly onto the cleared page 0!
      const keepEntry = r.getAtlasEntry("KeepMe", 0, 14, 400, 0.1, 0.1, 0.1, 3);
      assert.equal(keepEntry.page, 0);
      r.rotatePage(); // now on page 1 (evicted page 1; "KeepMe" still cached on page 0!)
      assert.equal(r.activePage, 1);
      r.pages[1].shelfY = r.atlasSize - 10; // next new glyph on page 1 overflows -> rotates back to & clears page 0!
      const evOps = [2, 2];
      const evF32 = new Float32Array([
        10, 10, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600,
        10, 32, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600,
      ]);
      const evI32 = [0, 0, 400, 1, 0, 400];
      const evStrs = ["KeepMe", "OverflowTrigger"];
      r.present(evOps, evOps.length, evF32, evF32.length, evI32, evI32.length, evStrs, evStrs.length, 0xFFFFFFFF, 400, 600, 3);
      assert.equal(r.activePage, 0, "overflow on page 1 must rotate back to page 0");
      // After mid-frame repack, "KeepMe" (instance 0) and "OverflowTrigger" (instance 1) must both reside on fresh page 0
      // with distinct non-overlapping UVs!
      const inst0U0 = r.buf[4], inst0V0 = r.buf[5], inst0Mode = r.buf[17];
      const inst1U0 = r.buf[22 + 4], inst1V0 = r.buf[22 + 5], inst1Mode = r.buf[22 + 17];
      assert.equal(inst0Mode, 1.0, "repacked op 0 must sample atlas0");
      assert.equal(inst1Mode, 1.0, "op 1 must sample atlas0");
      assert(inst0U0 !== inst1U0 || inst0V0 !== inst1V0, "repacked op 0 and op 1 must not collide at the same recycled UV origin");

      // 8c. Regression: Fractional Windows DPI (1.25 / 1.5) 1:1 atlas texel sizing, physical-pixel
      //     quad origin snapping, tinted flag (`a_borders.x`), font stack, and DirectWrite gamma.
      for (const fracDpr of [1.25, 1.5]) {
        const fe = r.getAtlasEntry("FracDpr中文", 0, 14, 400, 0.1, 0.1, 0.1, fracDpr);
        const fPxW = Math.round((fe.u1 - fe.u0) * r.atlasSize);
        const fPxH = Math.round((fe.v1 - fe.v0) * r.atlasSize);
        assert(Math.abs(fe.logicalW * fracDpr - fPxW) < 1e-4, `logicalW*dpr must match exact atlas pxW at dpr=${fracDpr}`);
        assert(Math.abs(fe.logicalH * fracDpr - fPxH) < 1e-4, `logicalH*dpr must match exact atlas pxH at dpr=${fracDpr}`);
        const lastFill = ctxOps.findLast((c) => c.op === "fillText");
        assert(lastFill, "fillText must be called");
        assert(Math.abs(lastFill.x * fracDpr - Math.round(lastFill.x * fracDpr)) < 1e-4, `fillText x must snap to physical pixel at dpr=${fracDpr}`);
        assert(Math.abs(lastFill.y * fracDpr - Math.round(lastFill.y * fracDpr)) < 1e-4, `fillText y must snap to physical pixel at dpr=${fracDpr}`);
      }
      assert(lastCtxFont.includes('"Segoe UI"') && lastCtxFont.includes('"Microsoft YaHei UI"'), "sans font stack must include Segoe UI and Microsoft YaHei UI for Windows");

      const fracOps = [2, 2];
      const fracF32 = new Float32Array([
        12.34, 45.67, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600,
        22.11, 68.33, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600,
      ]);
      const fracI32 = [0, 0, 400, 1, 0, 400];
      const fracStrs = ["SnapTest", "😀"];
      r.present(fracOps, 2, fracF32, fracF32.length, fracI32, fracI32.length, fracStrs, 2, 0xFFFFFFFF, 401, 601, 1.25);
      assert(Math.abs(r.buf[0] * 1.25 - Math.round(r.buf[0] * 1.25)) < 1e-4, "monochrome text X must snap to physical pixel at 1.25x");
      assert(Math.abs(r.buf[1] * 1.25 - Math.round(r.buf[1] * 1.25)) < 1e-4, "monochrome text Y must snap to physical pixel at 1.25x");
      assert.equal(r.buf[12], 1.0, "monochrome tinted glyph must set a_borders.x = 1.0");
      assert.equal(r.buf[22 + 12], 0.0, "color emoji glyph must set a_borders.x = 0.0");
      assert(curBgLum > 0.99, "light background must set u_bgLum near 1.0");
      r.present(fracOps, 2, fracF32, fracF32.length, fracI32, fracI32.length, fracStrs, 2, 0x16161AFF, 401, 601, 1.25);
      assert(curBgLum < 0.15, "dark background must update u_bgLum below 0.15");

      // Windows UA sets u_textGamma = 1.8 while non-Windows keeps 1.0
      const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      try {
        Object.defineProperty(globalThis, "navigator", {
          value: { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
          configurable: true,
        });
        const winR = new CarafeWebGLRenderer(mockCanvas, null, {});
        assert.equal(winR.textGamma, 1.8, "Windows must enable DirectWrite gamma compensation (1.8)");
        assert.equal(curTextGamma, 1.8, "u_textGamma uniform must be uploaded as 1.8 on Windows");
      } finally {
        if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
        else delete globalThis.navigator;
      }
    } finally {
      globalThis.Image = prevImage;
    }
  } finally {
    globalThis.document = prevDoc;
  }
}

// 9. Regression: Hidden IME `<input>` event chain in `mountCarafe` for third-party / mobile IMEs
//    (e.g. juxu / Sogou / WeType / Gboard / Safari WebKit): typing a single letter then pressing
//    Backspace must NEVER leave the letter in the input box across all IME event sequences.
{
  const { mountCarafe } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
  const mkTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = map.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        const e = Object.assign({
          type,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
        }, ev);
        for (const fn of (map.get(type) || []).slice()) fn(e);
        return e;
      },
    };
  };

  let nowMs = 1000;
  const origPerfNow = performance.now.bind(performance);
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;

  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, STREAM_DRAW: 6, FLOAT: 7, TEXTURE_2D: 8,
    TEXTURE_MIN_FILTER: 9, TEXTURE_MAG_FILTER: 10, TEXTURE_WRAP_S: 11, TEXTURE_WRAP_T: 12,
    NEAREST: 13, LINEAR: 14, CLAMP_TO_EDGE: 15, RGBA: 16, UNSIGNED_BYTE: 17,
    MAX_TEXTURE_SIZE: 18, BLEND: 19, ONE: 20, ONE_MINUS_SRC_ALPHA: 21, COLOR_BUFFER_BIT: 22,
    TEXTURE0: 100, TEXTURE1: 101, TEXTURE2: 102, TRIANGLES: 23, TRIANGLE_STRIP: 5, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 24,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {}, getShaderParameter: () => true,
    createProgram: () => ({}), attachShader: () => {}, linkProgram: () => {}, getProgramParameter: () => true,
    getUniformLocation: () => 0, createVertexArray: () => ({}), createBuffer: () => ({}),
    bindVertexArray: () => {}, bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => ({}), activeTexture: () => {}, bindTexture: () => {},
    texParameteri: () => {}, texImage2D: () => {}, texSubImage2D: () => {}, pixelStorei: () => {},
    getParameter: () => 4096, useProgram: () => {}, uniform1i: () => {}, uniform1f: () => {},
    uniform2f: () => {}, uniform4f: () => {}, viewport: () => {}, enable: () => {}, blendFunc: () => {},
    clearColor: () => {}, clear: () => {}, drawArraysInstanced: () => {},
  };

  let createdImeInput = null;
  let createdFileInput = null;
  let createdTriggerFileInput = null;
  let injectedShellStyle = null;
  const mockWin = Object.assign(mkTarget(), {
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 2,
    location: { href: "http://localhost/" },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const mockDoc = Object.assign(mkTarget(), {
    activeElement: null,
    head: {
      appendChild(el) {
        el.parentNode = this;
        if (el.tagName === "STYLE") injectedShellStyle = el;
      },
      removeChild(el) { el.parentNode = null; },
    },
    getElementById: () => null,
    body: {
      appendChild(el) {
        el.parentNode = this;
        if (el.tagName === "INPUT" && el.type === "file") {
          if (el.className === "carafe-file-trigger") createdTriggerFileInput = el;
          else createdFileInput = el;
        } else if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") createdImeInput = el;
      },
      removeChild(el) { el.parentNode = null; },
    },
    createElement(tag) {
      if (tag === "canvas") {
        return {
          tagName: "CANVAS",
          width: 0,
          height: 0,
          style: {},
          getContext: () => ({
            setTransform: () => {},
            clearRect: () => {},
            scale: () => {},
            fillText: () => {},
            measureText: (s) => ({ width: (s || "").length * 8 }),
          }),
        };
      }
      const attrs = new Map();
      const el = Object.assign(mkTarget(), {
        tagName: tag.toUpperCase(),
        style: {},
        value: "",
        selectionStart: 0,
        selectionEnd: 0,
        clicked: 0,
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        click() { this.clicked += 1; },
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
        focus() { mockDoc.activeElement = this; },
        blur() { if (mockDoc.activeElement === this) mockDoc.activeElement = null; },
      });
      return el;
    },
  });
  const mockCanvas = Object.assign(mkTarget(), {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    style: {},
    parentElement: mockDoc.body,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    getContext: () => mockGl,
  });

  // In-memory Wasm-side editor state module loaded via data: ESM URL
  globalThis.__carafeImeHarnessState = {
    text: "", preedit: "", enterCount: 0, hint: "enter",
    edgePhase: 0, edgeEnded: 0, edgeLastVx: 0,
    dropActive: false, dropped: [], picked: [],
    triggerVisible: true, nodePicked: [],
  };
  const fakeGlueSrc = `
    let envRef = null;
    const st = globalThis.__carafeImeHarnessState;
    export async function instantiate(_m, imports) { envRef = imports.env; }
    export function carafe_init() { envRef.carafe_host_set_file_drop(1, 1024 * 1024); }
    export function carafe_step_frame() { return true; }
    export function carafe_file_picker_info(field) {
      if (!st.triggerVisible) return 0;
      if (field === 0) return 1;
      if (field === 1) return 18;
      if (field === 2) return 524;
      if (field === 3) return 32;
      if (field === 4) return 32;
      if (field === 5) return 42;
      if (field === 6) return 1;
      if (field === 7) return 1024 * 1024;
      return 0;
    }
    export function carafe_file_picker_accept() { return "image/*,.pdf"; }
    export function carafe_on_node_file_picked(nid, name, mime, size, b64, err) {
      st.nodePicked.push({ nid, name, mime, size, b64, err });
    }
    export function carafe_pointer_down() { envRef.carafe_host_focus_ime(1, st.text, 10, 10, 200, 40, st.hint); }
    export function carafe_pointer_move() {}
    export function carafe_pointer_drag() {}
    export function carafe_pointer_up() {}
    export function carafe_touch_start() {}
    export function carafe_touch_move() {}
    export function carafe_touch_end() { envRef.carafe_host_focus_ime(1, st.text, 10, 10, 200, 40, st.hint); }
    export function carafe_scroll_wheel() {}
    export function carafe_blur() { st.preedit = ""; }
    export function carafe_ime_preedit(p) { st.preedit = p || ""; }
    export function carafe_ime_commit(c) {
      st.preedit = "";
      if (c && c.length > 0) st.text += c;
      envRef.carafe_host_focus_ime(1, st.text, 10, 10, 200, 40, st.hint);
    }
    export function carafe_text_input(t) {
      st.preedit = "";
      if (t && t.length > 0) st.text += t;
      envRef.carafe_host_focus_ime(1, st.text, 10, 10, 200, 40, st.hint);
    }
    export function carafe_key_down(key) {
      if (key === "Backspace") {
        if (st.preedit.length > 0) {
          st.preedit = "";
        } else if (st.text.length > 0) {
          st.text = st.text.slice(0, -1);
        }
        envRef.carafe_host_focus_ime(1, st.text, 10, 10, 200, 40, st.hint);
      } else if (key === "Enter") {
        st.enterCount += 1;
      }
    }
    export function carafe_edge_swipe_start(x, _y) {
      st.edgePhase = x <= 56 ? 1 : 0;
      return st.edgePhase;
    }
    export function carafe_edge_swipe_move(x, _y) {
      if (st.edgePhase === 1 && x >= 30) st.edgePhase = 2;
      return st.edgePhase;
    }
    export function carafe_edge_swipe_end(vx, cancelled) {
      const wasLocked = st.edgePhase === 2;
      st.edgePhase = 0;
      if (wasLocked && !cancelled) { st.edgeEnded += 1; st.edgeLastVx = vx; }
      return wasLocked;
    }
    export function carafe_trigger_pick() { envRef.carafe_host_pick_files(7, "image/*", 1, 1024 * 1024); }
    export function carafe_on_file_picked(reqId, name, mime, size, b64, err) {
      st.picked.push({ reqId, name, mime, size, b64, err });
    }
    export function carafe_on_file_drop_state(active) { st.dropActive = !!active; }
    export function carafe_on_file_dropped(name, mime, size, b64, err) {
      st.dropped.push({ name, mime, size, b64, err });
    }
  `;
  const fakeGlueUrl = "data:text/javascript;base64," + Buffer.from(fakeGlueSrc).toString("base64");

  globalThis.window = mockWin;
  globalThis.document = mockDoc;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  performance.now = () => nowMs;
  try {
    const mounted = await mountCarafe(mockCanvas, fakeGlueUrl, { hmr: false });
    const st = globalThis.__carafeImeHarnessState;
    assert(createdImeInput, "mountCarafe must create hidden imeInput");

    // Focus via desktop pointerdown -> sentinel initialized to "  " (caret at 1)
    mockCanvas.dispatch("pointerdown", { pointerType: "mouse", clientX: 20, clientY: 20 });
    assert.equal(mockDoc.activeElement, createdImeInput);
    assert.equal(createdImeInput.value, "  ");
    assert.equal(createdImeInput.selectionStart, 1);

    // Case A: Desktop third-party IME types "a" then Backspace sends key="Process", code="Backspace"
    nowMs += 100;
    createdImeInput.value = " a ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "a" });
    assert.equal(st.text, "a");
    assert.equal(createdImeInput.value, "  ");
    nowMs += 100;
    mockWin.dispatch("keydown", { key: "Process", code: "Backspace", keyCode: 229, isComposing: false });
    assert.equal(st.text, "", "desktop Process+Backspace keydown must delete single char 'a'");
    // Duplicate beforeinput within 16ms must NOT double-delete
    st.text = "keep";
    nowMs += 4;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.text, "keep", "same-keystroke beforeinput after keydown must not double-delete");
    st.text = "";

    // Case B: Third-party / mobile IME with NO keydown("Backspace"), only beforeinput("deleteContentBackward" / "deleteWordBackward")
    nowMs += 100;
    createdImeInput.value = "a"; // third-party keyboard stripped sentinel spaces!
    createdImeInput.dispatch("input", { inputType: "insertText", data: "a" });
    assert.equal(st.text, "a", "sentinel-stripped single letter 'a' must insert 'a', NOT trigger backspace");
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.text, "", "beforeinput deleteContentBackward must delete single letter 'a'");
    nowMs += 100;
    createdImeInput.value = " b ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "b" });
    assert.equal(st.text, "b");
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteWordBackward", isComposing: false });
    assert.equal(st.text, "", "beforeinput deleteWordBackward must delete single letter 'b'");

    // Case C: Fallback input-only Backspace (no keydown, no beforeinput, sentinel shrinks "  " -> " ")
    nowMs += 100;
    createdImeInput.value = " c ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "c" });
    assert.equal(st.text, "c");
    nowMs += 100;
    createdImeInput.value = " ";
    createdImeInput.dispatch("input", { inputType: "" });
    assert.equal(st.text, "", "input-only sentinel shrink must delete single letter 'c'");

    // Case D: IME composition 1-char "a" + Backspace via deleteContentBackward/input WITHOUT compositionupdate("") or compositionend!
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "a" });
    createdImeInput.value = " a ";
    createdImeInput.dispatch("input", { inputType: "insertCompositionText", data: "a", isComposing: true });
    assert.equal(st.preedit, "a");
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: true });
    createdImeInput.value = "  ";
    createdImeInput.dispatch("input", { inputType: "deleteContentBackward", isComposing: true });
    assert.equal(st.preedit, "", "backspace during composition must clear preedit even without compositionend");
    assert.equal(st.text, "");

    // Case E: Safari / third-party IME emits compositionend with STALE ev.data="a" after Backspace emptied imeInput
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "a" });
    createdImeInput.value = " a ";
    nowMs += 50;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.value = "  ";
    createdImeInput.dispatch("compositionend", { data: "a" });
    assert.equal(st.preedit, "");
    assert.equal(st.text, "", "stale compositionend('a') after deleteCompositionText must NOT commit 'a'");

    // Case F: IME commits "a" on compositionend FIRST, then browser immediately fires beforeinput("deleteContentBackward")
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "a" });
    createdImeInput.value = " a ";
    nowMs += 50;
    createdImeInput.dispatch("compositionend", { data: "a" });
    assert.equal(st.text, "a");
    assert.equal(createdImeInput.value, "  ", "sentinel must remain non-empty after compositionend so follow-up deleteContentBackward fires");
    nowMs += 20;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.text, "", "follow-up deleteContentBackward after compositionend must delete 'a'");

    // Case G: Stuck composing self-heal with existing committed text ("hi" + stale preedit "a") must NOT double-delete "i"
    nowMs += 100;
    st.text = "hi";
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "a" });
    createdImeInput.value = " a ";
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.preedit, "", "self-heal beforeinput must clear stale preedit 'a'");
    assert.equal(st.text, "hi", "self-heal beforeinput must NOT also delete committed 'i'");
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.text, "h", "next Backspace after self-heal must delete committed 'i'");

    // Case H: Literal space typing & insertParagraph Enter handling
    st.text = "";
    nowMs += 100;
    createdImeInput.value = "   ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: " " });
    assert.equal(st.text, " ", "typing a literal space inside '  ' sentinel must insert ' '");
    nowMs += 100;
    createdImeInput.dispatch("beforeinput", { inputType: "insertParagraph", isComposing: false });
    assert.equal(st.enterCount, 1, "insertParagraph beforeinput must dispatch Enter once");

    // Case I: Safari / iOS WebKit IME commit (`deleteCompositionText` -> `insertFromComposition` -> `compositionend`)
    // Regression for double-input bug ("上上面面", "现在输入法现在输入法") where `deleteCompositionText`
    // prematurely cleared `composing = false`, causing both `insertFromComposition` AND `compositionend` to commit.
    st.text = "";
    const runSafariCommit = (preedit, committed, insertIsComposing = true) => {
      nowMs += 100;
      createdImeInput.dispatch("compositionstart", {});
      createdImeInput.dispatch("compositionupdate", { data: preedit });
      createdImeInput.value = ` ${preedit} `;
      createdImeInput.dispatch("beforeinput", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      createdImeInput.dispatch("input", { inputType: "insertCompositionText", data: preedit, isComposing: true });
      nowMs += 30;
      createdImeInput.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
      createdImeInput.value = "  ";
      createdImeInput.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
      createdImeInput.dispatch("beforeinput", { inputType: "insertFromComposition", data: committed, isComposing: insertIsComposing });
      createdImeInput.value = ` ${committed} `;
      createdImeInput.dispatch("input", { inputType: "insertFromComposition", data: committed, isComposing: insertIsComposing });
      createdImeInput.dispatch("compositionend", { data: committed });
    };
    runSafariCommit("hh", "上", true);
    runSafariCommit("dmjd", "面", true);
    runSafariCommit("xianzai", "现在输入法", true);
    assert.equal(st.text, "上面现在输入法", "Safari deleteCompositionText -> insertFromComposition -> compositionend must commit each phrase once");
    assert.equal(st.preedit, "");

    // Case J: Safari / WebKit `insertFromComposition` emitting `isComposing: false` right before `compositionend`
    st.text = "";
    runSafariCommit("yigezi", "一个字", false);
    assert.equal(st.text, "一个字", "insertFromComposition(isComposing:false) + compositionend must commit once");

    // Case K: Alternate WebKit order: `deleteCompositionText` -> `compositionend` -> trailing `input(insertFromComposition)`
    st.text = "";
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "shuru" });
    createdImeInput.value = " shuru ";
    createdImeInput.dispatch("input", { inputType: "insertCompositionText", data: "shuru", isComposing: true });
    nowMs += 20;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.value = "  ";
    createdImeInput.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.dispatch("compositionend", { data: "输入" });
    createdImeInput.value = " 输入 ";
    createdImeInput.dispatch("input", { inputType: "insertFromComposition", data: "输入", isComposing: false });
    assert.equal(st.text, "输入", "compositionend followed by insertFromComposition must NOT double-commit");

    // Case K2: Alternate WebKit order when committing raw preedit text ("a" -> "a")
    st.text = "";
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "a" });
    createdImeInput.value = " a ";
    nowMs += 20;
    createdImeInput.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.value = "  ";
    createdImeInput.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.dispatch("compositionend", { data: "a" });
    createdImeInput.value = " a ";
    createdImeInput.dispatch("input", { inputType: "insertFromComposition", data: "a", isComposing: false });
    assert.equal(st.text, "a", "committing raw 'a' via deleteCompositionText -> compositionend -> insertFromComposition must commit once");

    // Case L: `compositionend` immediately followed by trailing `input(insertText)` (juxu / third-party / mobile IMEs)
    st.text = "";
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "liangci" });
    createdImeInput.value = " 两次 ";
    createdImeInput.dispatch("compositionend", { data: "两次" });
    nowMs += 2;
    createdImeInput.value = " 两次 ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "两次", isComposing: false });
    assert.equal(st.text, "两次", "compositionend followed by duplicate insertText input must NOT double-commit");

    // Case M: Inverted third-party IME order: `beforeinput(insertText, isComposing:false)` -> `input(insertText)` -> `compositionend`
    st.text = "";
    nowMs += 100;
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "b" });
    createdImeInput.value = " b ";
    nowMs += 20;
    createdImeInput.dispatch("beforeinput", { inputType: "insertText", data: "了", isComposing: false });
    createdImeInput.value = " 了 ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "了", isComposing: false });
    nowMs += 2;
    createdImeInput.dispatch("compositionend", { data: "了" });
    assert.equal(st.text, "了", "insertText(isComposing:false) followed by compositionend must NOT double-commit");

    // Case N: Two consecutive intentional IME commits of the exact same character ("了了")
    st.text = "";
    runSafariCommit("b", "了", true);
    nowMs += 5; // even very fast consecutive compositionstart clears dedup state
    createdImeInput.dispatch("compositionstart", {});
    createdImeInput.dispatch("compositionupdate", { data: "b" });
    createdImeInput.value = " b ";
    createdImeInput.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.value = "  ";
    createdImeInput.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
    createdImeInput.dispatch("beforeinput", { inputType: "insertFromComposition", data: "了", isComposing: true });
    createdImeInput.value = " 了 ";
    createdImeInput.dispatch("input", { inputType: "insertFromComposition", data: "了", isComposing: true });
    createdImeInput.dispatch("compositionend", { data: "了" });
    assert.equal(st.text, "了了", "two distinct IME commits of identical character must both commit");

    // Case O: Rapid non-composition English double letter ("aa")
    st.text = "";
    nowMs += 100;
    createdImeInput.value = " a ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "a", isComposing: false });
    nowMs += 10;
    createdImeInput.value = " a ";
    createdImeInput.dispatch("input", { inputType: "insertText", data: "a", isComposing: false });
    assert.equal(st.text, "aa", "rapid non-composition English double-letter must keep both chars");

    // 10. Verify default shell styles, EnterKeyHint sync, conditional-preventDefault edge-swipe,
    //     and native hidden `<input type="file">` + drag-and-drop host wiring.
    assert(injectedShellStyle && injectedShellStyle.textContent.includes("100dvh"), "mountCarafe must inject 100dvh shell styles");
    assert(injectedShellStyle.textContent.includes("overscroll-behavior-x: none"), "mountCarafe must inject overscroll-behavior-x: none");
    assert.equal(mockCanvas.style.webkitTapHighlightColor, "transparent", "canvas must set transparent tap highlight");
    assert.equal(mockCanvas.style.touchAction, "none", "canvas must set touch-action: none");

    // EnterKeyHint attribute sync on focus
    assert.equal(createdImeInput.getAttribute("enterkeyhint"), "enter", "initial focus must sync enterkeyhint='enter'");
    st.hint = "search";
    mockCanvas.dispatch("pointerdown", { pointerType: "mouse", clientX: 20, clientY: 20 });
    assert.equal(createdImeInput.getAttribute("enterkeyhint"), "search", "focus must update enterkeyhint='search'");

    // Edge-swipe arbitration: passive touchstart + conditional preventDefault only when locked
    const tsEv = mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 16, clientY: 200 }] });
    assert.equal(tsEv.defaultPrevented, false, "touchstart must remain passive (never preventDefault)");
    nowMs += 16;
    const tmSmall = mockWin.dispatch("touchmove", { target: mockCanvas, touches: [{ clientX: 22, clientY: 200 }] });
    assert.equal(tmSmall.defaultPrevented, false, "undecided touchmove before lock must NOT preventDefault");
    nowMs += 16;
    const tmLock = mockWin.dispatch("touchmove", { target: mockCanvas, touches: [{ clientX: 60, clientY: 200 }] });
    assert.equal(tmLock.defaultPrevented, true, "locked edge-swipe touchmove MUST preventDefault");
    nowMs += 16;
    const teEnd = mockWin.dispatch("touchend", { target: mockCanvas, changedTouches: [{ clientX: 140, clientY: 200 }] });
    assert.equal(teEnd.defaultPrevented, true, "locked edge-swipe touchend must suppress tap");
    assert.equal(st.edgeEnded, 1, "edge-swipe must invoke carafe_edge_swipe_end once");

    // Native file picker (`carafe_host_pick_files`) & drag-and-drop (`carafe_host_set_file_drop`)
    // Including iOS 26 Safari Liquid Glass WKFileUploadPanel fix: never `display:none`, anchor 32x32 at tap point, park on cancel/change
    assert(createdFileInput, "mountCarafe must create hidden file input");
    assert.notEqual(createdFileInput.style.display, "none", "file input must stay in render tree (never display:none)");
    assert.equal(createdFileInput.style.position, "fixed");
    assert.equal(createdFileInput.style.opacity, "0");
    assert.equal(createdFileInput.style.pointerEvents, "none");
    assert.equal(createdFileInput.style.borderRadius, "8px");
    mockWin.dispatch("touchend", { changedTouches: [{ clientX: 44, clientY: 540 }] });
    mounted.api.carafe_trigger_pick();
    assert.equal(createdFileInput.clicked, 1, "pickFiles must click hidden file input");
    assert.equal(createdFileInput.accept, "image/*");
    assert.equal(createdFileInput.multiple, true);
    assert.equal(createdFileInput.style.width, "32px", "file input must anchor as 32x32 over trigger button before .click()");
    assert.equal(createdFileInput.style.height, "32px");
    assert.equal(createdFileInput.style.left, "28px", "file input left must center on last tap X (44 - 16)");
    assert.equal(createdFileInput.style.top, "524px", "file input top must center on last tap Y (540 - 16)");
    createdFileInput.dispatch("cancel", {});
    assert.equal(createdFileInput.style.left, "-9999px", "file input must park offscreen after cancel");
    assert.equal(createdFileInput.style.width, "1px");

    // Declarative `onFilePick` direct `<input type="file">` overlay (eliminates iOS 26 Liquid Glass white circle)
    assert(createdTriggerFileInput, "mountCarafe must create triggerFileInput for onFilePick");
    assert.equal(createdTriggerFileInput.style.pointerEvents, "auto", "visible unobscured onFilePick trigger must accept direct taps");
    assert.equal(createdTriggerFileInput.style.left, "18px");
    assert.equal(createdTriggerFileInput.style.top, "524px");
    assert.equal(createdTriggerFileInput.style.width, "32px");
    assert.equal(createdTriggerFileInput.style.height, "32px");
    assert.equal(createdTriggerFileInput.accept, "image/*,.pdf");
    assert.equal(createdTriggerFileInput.multiple, true);
    // When obscured by an overlay (triggerVisible=false), overlay input must immediately hide & disable pointer-events
    st.triggerVisible = false;
    mounted.redraw();
    assert.equal(createdTriggerFileInput.style.pointerEvents, "none", "obscured onFilePick trigger must disable pointer-events");
    assert.equal(createdTriggerFileInput.style.left, "-9999px");

    const dragEnterEv = mockWin.dispatch("dragenter", { dataTransfer: { types: ["Files"] } });
    assert.equal(dragEnterEv.defaultPrevented, true);
    assert.equal(st.dropActive, true, "dragenter with Files must set file drop state active");
    mockWin.dispatch("dragleave", {});
    assert.equal(st.dropActive, false, "dragleave back to depth 0 must clear file drop state");

    // Oversized file drop must emit error immediately without FileReader
    mockWin.dispatch("drop", {
      dataTransfer: { types: ["Files"], files: [{ name: "huge.bin", type: "application/octet-stream", size: 5 * 1024 * 1024 }] },
    });
    assert.equal(st.dropped.length, 1);
    assert(st.dropped[0].err.includes("too large"), "oversized file drop must report size limit error");

    mounted.dispose();
  } finally {
    delete globalThis.__carafeImeHarnessState;
    performance.now = origPerfNow;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
  }
}

// 11. Mirrored multi-line `<textarea>` IME + continuous iOS spacebar-trackpad `selectionchange` drag
//     (verifies UTF-16 <-> UTF-8 CJK/Emoji/newline mirroring, ZERO value/setSelectionRange resets during drag,
//      and Safari/WeType IME composition inside existing text with zero duplication).
{
  const { mountCarafe } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const origPerfNow = performance.now;
  let nowMs = 50000;

  const mkTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = map.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        ev.type = type;
        ev.defaultPrevented = false;
        ev.preventDefault = () => { ev.defaultPrevented = true; };
        ev.stopPropagation = () => {};
        for (const fn of (map.get(type) || []).slice()) fn(ev);
        return ev;
      },
    };
  };

  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, STATIC_DRAW: 7, FLOAT: 8, UNSIGNED_BYTE: 9,
    TEXTURE_2D: 10, RGBA: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13,
    TEXTURE_WRAP_S: 14, TEXTURE_WRAP_T: 15, LINEAR: 16, CLAMP_TO_EDGE: 17,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 18, BLEND: 19, ONE: 20, ONE_MINUS_SRC_ALPHA: 21,
    COLOR_BUFFER_BIT: 22, TRIANGLE_STRIP: 23, TEXTURE0: 24, TEXTURE1: 25, MAX_TEXTURE_SIZE: 26,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, createProgram: () => ({}), attachShader: () => {},
    linkProgram: () => {}, getProgramParameter: () => true, getUniformLocation: () => ({}),
    createVertexArray: () => ({}), bindVertexArray: () => {}, createBuffer: () => ({}),
    bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => ({}), activeTexture: () => {}, bindTexture: () => {},
    texParameteri: () => {}, texImage2D: () => {}, texSubImage2D: () => {}, pixelStorei: () => {},
    getParameter: () => 4096, useProgram: () => {}, uniform1i: () => {}, uniform1f: () => {},
    uniform2f: () => {}, uniform4f: () => {}, viewport: () => {}, enable: () => {}, blendFunc: () => {},
    clearColor: () => {}, clear: () => {}, drawArraysInstanced: () => {},
  };

  let createdTextarea = null;
  let valueWrites = 0;
  let setSelCalls = 0;
  const mockWin = Object.assign(mkTarget(), {
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    location: { href: "http://localhost/" },
    matchMedia: (q) => ({ matches: q.includes("coarse"), addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const mockDoc = Object.assign(mkTarget(), {
    activeElement: null,
    documentElement: { style: {} },
    head: { appendChild(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; } },
    getElementById: () => null,
    body: {
      style: {},
      appendChild(el) {
        el.parentNode = this;
        if (el.tagName === "TEXTAREA") createdTextarea = el;
      },
      removeChild(el) { el.parentNode = null; },
    },
    createElement(tag) {
      if (tag === "canvas") {
        return {
          tagName: "CANVAS", width: 0, height: 0, style: {},
          getContext: () => ({
            setTransform: () => {}, clearRect: () => {}, scale: () => {}, fillText: () => {},
            measureText: (s) => ({ width: (s || "").length * 8 }),
          }),
        };
      }
      const attrs = new Map();
      let _val = "";
      const el = Object.assign(mkTarget(), {
        tagName: tag.toUpperCase(),
        style: {},
        selectionStart: 0,
        selectionEnd: 0,
        selectionDirection: "none",
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        setSelectionRange(a, b) {
          setSelCalls += 1;
          this.selectionStart = a;
          this.selectionEnd = b;
        },
        focus() { mockDoc.activeElement = this; },
        blur() { if (mockDoc.activeElement === this) mockDoc.activeElement = null; },
      });
      Object.defineProperty(el, "value", {
        get() { return _val; },
        set(v) {
          valueWrites += 1;
          _val = String(v);
        },
      });
      // Helper for simulating native browser mutation without counting as host write
      el._browserSet = (v, s, e = s) => {
        _val = String(v);
        el.selectionStart = s;
        el.selectionEnd = e;
      };
      return el;
    },
  });
  const mockCanvas = Object.assign(mkTarget(), {
    width: 390, height: 844, clientWidth: 390, clientHeight: 844,
    style: {}, parentElement: mockDoc.body,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }),
    getContext: () => mockGl,
  });

  // In-memory Wasm mirror harness with UTF-16 selection tracking
  globalThis.__carafeMirrorState = {
    focused: 0, text: "你好😀\nworld", anchor: 10, cursor: 10, preedit: "", enterCount: 0,
    setSelEvents: [],
  };
  const mirrorGlueSrc = `
    let envRef = null;
    const st = globalThis.__carafeMirrorState;
    const clamp = (x) => Math.max(0, Math.min(st.text.length, x | 0));
    const selLo = () => Math.min(clamp(st.anchor), clamp(st.cursor));
    const selHi = () => Math.max(clamp(st.anchor), clamp(st.cursor));
    const insertAtSel = (ins) => {
      const lo = selLo(), hi = selHi();
      st.text = st.text.slice(0, lo) + ins + st.text.slice(hi);
      st.anchor = st.cursor = lo + ins.length;
    };
    export async function instantiate(_m, imports) { envRef = imports.env; }
    export function carafe_init() {}
    export function carafe_step_frame() { return true; }
    export function carafe_pointer_down() {
      st.focused = 1;
      envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
    }
    export function carafe_pointer_move() {}
    export function carafe_pointer_drag() {}
    export function carafe_pointer_up() {}
    export function carafe_touch_start() {}
    export function carafe_touch_move() {}
    export function carafe_touch_end() {
      st.focused = 1;
      envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
    }
    export function carafe_scroll_wheel() {}
    export function carafe_blur() { st.focused = 0; st.preedit = ""; }
    export function carafe_ime_info(field) {
      if (!st.focused) return field === 1 ? -1 : 0;
      if (field === 0) return 1;
      if (field === 1) return 1;
      if (field === 2) return selLo();
      if (field === 3) return selHi();
      if (field === 4) return 1;
      if (field === 5) return clamp(st.anchor);
      if (field === 6) return clamp(st.cursor);
      return 0;
    }
    export function carafe_ime_text() { return st.focused ? st.text : ""; }
    export function carafe_ime_set_selection(a, c) {
      st.anchor = clamp(a);
      st.cursor = clamp(c);
      st.preedit = "";
      st.setSelEvents.push([st.anchor, st.cursor]);
    }
    export function carafe_ime_preedit(p) { st.preedit = p || ""; }
    export function carafe_ime_commit(c) {
      st.preedit = "";
      if (c && c.length > 0) insertAtSel(c);
      envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
    }
    export function carafe_text_input(t) {
      st.preedit = "";
      if (t && t.length > 0) insertAtSel(t);
      envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
    }
    export function carafe_key_down(key) {
      if (key === "Backspace") {
        if (st.preedit.length > 0) {
          st.preedit = "";
        } else {
          const lo = selLo(), hi = selHi();
          if (hi > lo) {
            st.text = st.text.slice(0, lo) + st.text.slice(hi);
            st.anchor = st.cursor = lo;
          } else if (lo > 0) {
            const step = (lo >= 2 && st.text.charCodeAt(lo - 1) >= 0xDC00 && st.text.charCodeAt(lo - 1) <= 0xDFFF) ? 2 : 1;
            st.text = st.text.slice(0, lo - step) + st.text.slice(lo);
            st.anchor = st.cursor = lo - step;
          }
        }
        envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
      } else if (key === "Delete") {
        const lo = selLo(), hi = selHi();
        if (hi > lo) {
          st.text = st.text.slice(0, lo) + st.text.slice(hi);
          st.anchor = st.cursor = lo;
        } else if (lo < st.text.length) {
          const step = (lo + 1 < st.text.length && st.text.charCodeAt(lo) >= 0xD800 && st.text.charCodeAt(lo) <= 0xDBFF) ? 2 : 1;
          st.text = st.text.slice(0, lo) + st.text.slice(lo + step);
        }
        envRef.carafe_host_focus_ime(1, st.text, 10, 700, 340, 80, "enter");
      } else if (key === "Enter") {
        st.enterCount += 1;
      }
    }
  `;
  const mirrorGlueUrl = "data:text/javascript;base64," + Buffer.from(mirrorGlueSrc).toString("base64");

  globalThis.window = mockWin;
  globalThis.document = mockDoc;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  performance.now = () => nowMs;
  try {
    const mounted = await mountCarafe(mockCanvas, mirrorGlueUrl, { hmr: false });
    const st = globalThis.__carafeMirrorState;
    assert(createdTextarea && createdTextarea.tagName === "TEXTAREA", "imeInput must be a multi-line <textarea>");
    assert.equal(createdTextarea.style.fontSize, "16px", "hidden textarea must keep 16px font-size to prevent iOS zoom");
    assert.equal(createdTextarea.style.whiteSpace, "pre-wrap");

    // 1. Focus via mobile touch tap mirrors real multi-line CJK + Emoji text and exact UTF-16 caret
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 40, clientY: 720 }] });
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 40, clientY: 720 }] });
    assert.equal(mockDoc.activeElement, createdTextarea);
    assert.equal(createdTextarea.value, "你好😀\nworld");
    assert.equal(createdTextarea.selectionStart, 10);
    assert.equal(createdTextarea.selectionEnd, 10);

    // 2. Continuous iOS spacebar-trackpad drag across characters, lines, emoji, and CJK:
    //    MUST NEVER write `value` or call `setSelectionRange` during drag or redraw!
    valueWrites = 0;
    setSelCalls = 0;
    const dragPath = [9, 8, 5, 4, 2, 1, 0, 1];
    for (const pos of dragPath) {
      nowMs += 16;
      createdTextarea.selectionStart = pos;
      createdTextarea.selectionEnd = pos;
      mockDoc.dispatch("selectionchange", {});
      mounted.redraw();
      assert.equal(st.cursor, pos, `trackpad drag must move Wasm cursor to UTF-16 offset ${pos}`);
    }
    assert.equal(valueWrites, 0, "iOS trackpad drag must NEVER rewrite textarea.value");
    assert.equal(setSelCalls, 0, "iOS trackpad drag must NEVER call setSelectionRange (would abort iOS trackpad)");
    assert.equal(st.setSelEvents.length, dragPath.length);

    // 3. Safari CJK composition right at the trackpad-dragged position (between 你 and 好, offset 1)
    nowMs += 100;
    createdTextarea.dispatch("compositionstart", {});
    createdTextarea.dispatch("compositionupdate", { data: "men" });
    createdTextarea._browserSet("你men好😀\nworld", 4);
    createdTextarea.dispatch("beforeinput", { inputType: "insertCompositionText", data: "men", isComposing: true });
    createdTextarea.dispatch("input", { inputType: "insertCompositionText", data: "men", isComposing: true });
    assert.equal(st.preedit, "men");
    nowMs += 30;
    createdTextarea.dispatch("beforeinput", { inputType: "deleteCompositionText", isComposing: true });
    createdTextarea._browserSet("你好😀\nworld", 1);
    createdTextarea.dispatch("input", { inputType: "deleteCompositionText", isComposing: true });
    createdTextarea.dispatch("beforeinput", { inputType: "insertFromComposition", data: "们", isComposing: true });
    createdTextarea._browserSet("你们好😀\nworld", 2);
    createdTextarea.dispatch("input", { inputType: "insertFromComposition", data: "们", isComposing: true });
    createdTextarea.dispatch("compositionend", { data: "们" });
    assert.equal(st.text, "你们好😀\nworld", "Safari composition mid-string must commit once at trackpad cursor");
    assert.equal(createdTextarea.value, "你们好😀\nworld");
    assert.equal(createdTextarea.selectionStart, 2);

    // 4. Autocorrect / replacement & Backspace / Delete / Enter in mirror mode
    nowMs += 100;
    createdTextarea.selectionStart = 2;
    createdTextarea.selectionEnd = 5; // select "好😀"
    mockDoc.dispatch("selectionchange", {});
    assert.equal(st.anchor, 2);
    assert.equal(st.cursor, 5);
    createdTextarea.dispatch("beforeinput", { inputType: "deleteContentBackward", isComposing: false });
    assert.equal(st.text, "你们\nworld", "Backspace over trackpad-selected range must delete selection cleanly");
    assert.equal(createdTextarea.value, "你们\nworld");
    assert.equal(createdTextarea.selectionStart, 2);

    // Insert literal space + iOS double-space period shortcut ("你们 " -> "你们. ")
    nowMs += 100;
    createdTextarea._browserSet("你们 \nworld", 3);
    createdTextarea.dispatch("input", { inputType: "insertText", data: " " });
    assert.equal(st.text, "你们 \nworld");
    nowMs += 50;
    createdTextarea._browserSet("你们. \nworld", 4);
    createdTextarea.dispatch("input", { inputType: "insertText", data: ". " });
    assert.equal(st.text, "你们. \nworld", "iOS double-space period replacement must sync cleanly");

    // External Wasm clear (e.g. pressing Send button clears bound signal) -> redraw syncs textarea to ""
    st.text = "";
    st.anchor = 0;
    st.cursor = 0;
    mounted.redraw();
    assert.equal(createdTextarea.value, "", "external Wasm text clear must sync hidden textarea on redraw");
    assert.equal(createdTextarea.selectionStart, 0);

    // Safe-area CSS variables injected in shell styles
    assert.equal(mockCanvas.style.overscrollBehaviorX, "none");

    mounted.dispose();
  } finally {
    delete globalThis.__carafeMirrorState;
    performance.now = origPerfNow;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
  }
}

// 12. Unified self-rendered mobile GPU touch scroll + onEdgeSwipe + tap-to-focus <textarea>:
//     Verifies NO native DOM scroll overlay (`.carafe-native-scroll`) is created on coarse touch,
//     vertical touch drag drives GPU uniform `presentCompScroll` + inertia + overscroll-behavior:none,
//     full-width right-swipe locks cleanly without triggering tap, and tapping input focuses `<textarea>`.
{
  const { mountCarafe } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const origPerfNow = performance.now;
  let nowMs = 80000;
  const rafQueue = [];

  const mkTarget = () => {
    const map = new Map();
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = map.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        ev.type = type;
        ev.defaultPrevented = false;
        ev.preventDefault = () => { ev.defaultPrevented = true; };
        ev.stopPropagation = () => {};
        for (const fn of (map.get(type) || []).slice()) fn(ev);
        return ev;
      },
    };
  };

  let scrollUniformShifts = [];
  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, STATIC_DRAW: 7, FLOAT: 8, UNSIGNED_BYTE: 9,
    TEXTURE_2D: 10, RGBA: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13,
    TEXTURE_WRAP_S: 14, TEXTURE_WRAP_T: 15, LINEAR: 16, CLAMP_TO_EDGE: 17,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 18, BLEND: 19, ONE: 20, ONE_MINUS_SRC_ALPHA: 21,
    COLOR_BUFFER_BIT: 22, TRIANGLE_STRIP: 23, TEXTURE0: 24, TEXTURE1: 25, MAX_TEXTURE_SIZE: 26,
    createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
    getShaderParameter: () => true, createProgram: () => ({}), attachShader: () => {},
    linkProgram: () => {}, getProgramParameter: () => true,
    getUniformLocation: (_p, name) => name,
    createVertexArray: () => ({}), bindVertexArray: () => {}, createBuffer: () => ({}),
    bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
    enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
    createTexture: () => ({}), activeTexture: () => {}, bindTexture: () => {},
    texParameteri: () => {}, texImage2D: () => {}, texSubImage2D: () => {}, pixelStorei: () => {},
    getParameter: () => 4096, useProgram: () => {}, uniform1i: () => {}, uniform1f: () => {},
    uniform2f: (loc, x, y) => {
      if (loc === "u_scrollShift" && Math.abs(x) > 0.01) scrollUniformShifts.push({ dy: x, thumbY: y });
    },
    uniform4f: () => {}, viewport: () => {}, enable: () => {}, blendFunc: () => {},
    clearColor: () => {}, clear: () => {}, flush: () => {}, drawArraysInstanced: () => {},
  };

  let createdNsDiv = null;
  let createdImeTa = null;
  const mockWin = Object.assign(mkTarget(), {
    innerWidth: 440,
    innerHeight: 820,
    devicePixelRatio: 3,
    location: { href: "http://localhost/" },
    matchMedia: (q) => ({ matches: q.includes("coarse"), addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const mockDoc = Object.assign(mkTarget(), {
    activeElement: null,
    documentElement: { style: {} },
    head: { appendChild(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; } },
    getElementById: () => null,
    body: {
      style: {},
      appendChild(el) {
        el.parentNode = this;
        if (el.className === "carafe-native-scroll") createdNsDiv = el;
        if (el.tagName === "TEXTAREA") createdImeTa = el;
      },
      removeChild(el) { el.parentNode = null; },
    },
    createElement(tag) {
      if (tag === "canvas") {
        return {
          tagName: "CANVAS", width: 0, height: 0, style: {},
          getContext: () => ({
            setTransform: () => {}, clearRect: () => {}, scale: () => {}, fillText: () => {},
            measureText: (s) => ({ width: (s || "").length * 8 }),
          }),
        };
      }
      return Object.assign(mkTarget(), {
        tagName: tag.toUpperCase(),
        className: "",
        style: {},
        value: "",
        selectionStart: 0,
        selectionEnd: 0,
        setAttribute() {}, getAttribute: () => null, hasAttribute: () => false, removeAttribute() {},
        setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
        focus() { mockDoc.activeElement = this; },
        blur() { if (mockDoc.activeElement === this) mockDoc.activeElement = null; },
      });
    },
  });
  const mockCanvas = Object.assign(mkTarget(), {
    width: 440 * 3, height: 820 * 3, clientWidth: 440, clientHeight: 820,
    style: {}, parentElement: mockDoc.body,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 440, height: 820 }),
    getContext: () => mockGl,
  });

  globalThis.__carafeUnifiedTouchState = {
    clipY: 50, clipH: 700, scrollY: 400, maxScrollY: 1400, contentH: 2100,
    wheelDeltas: [], taps: 0, edgePhase: 0, edgeCompleted: 0,
    focused: 0, text: "hello", cursor: 5,
    initOrder: [], keyDowns: [], textInputs: [], clipboardReads: 0,
    fileBatches: [], fileItems: [],
  };
  const touchGlueSrc = `
    let envRef = null;
    const st = globalThis.__carafeUnifiedTouchState;
    export async function instantiate(_m, imports) { envRef = imports.env; }
    export function carafe_hmr_restore(snap) { st.initOrder.push("restore:" + snap); return true; }
    export function carafe_init() {
      st.initOrder.push("init");
      envRef.carafe_host_set_file_drop(1, 1024 * 1024);
    }
    export function carafe_on_file_batch_start(batchId, count) {
      st.fileBatches.push({ batchId, count });
    }
    export function carafe_on_file_batch_item(batchId, name, mime, size, b64, err) {
      st.fileItems.push({ batchId, name, mime, size, b64, err });
    }
    export function carafe_step_frame() {
      const ops = new Int32Array([1, 1]);
      const f32s = new Float32Array([
        0, 49, 440, 1, 0.94, 0.94, 0.95, 1, 0,0,0,0, 0,0,0,0, 0,0, 0, 0, 440, 50,
        16, 120, 408, 60, 0.1, 0.1, 0.1, 1, 0,0,0,0, 0,0,0,0, 0,0, 0, st.clipY, 440, st.clipH,
      ]);
      const i32s = new Int32Array(0);
      envRef.carafe_host_present(ops, 2, f32s, f32s.length, i32s, 0, [], 0, 0xFFFFFFFF);
      return true;
    }
    export function carafe_scroll_info(field) {
      if (field >= 100) return 0;
      if (field === 0) return 1;
      if (field === 1) return 0;
      if (field === 2) return st.clipY;
      if (field === 3) return 440;
      if (field === 4) return st.clipH;
      if (field === 5) return st.scrollY;
      if (field === 6) return st.maxScrollY;
      if (field === 7) return st.clipY;
      if (field === 8) return st.clipH;
      if (field === 9) return st.contentH;
      if (field === 10) return 1400;
      if (field === 11) return 7;
      return 0;
    }
    export function carafe_scroll_wheel(_x, _y, _dx, dy) {
      st.wheelDeltas.push(dy);
      st.scrollY = Math.max(0, Math.min(st.maxScrollY, st.scrollY + dy));
    }
    export function carafe_touch_start() {}
    export function carafe_touch_move() {}
    export function carafe_touch_end(_x, y) {
      st.taps += 1;
      if (y >= 750) {
        st.focused = 1;
        envRef.carafe_host_focus_ime(1, st.text, 16, 756, 380, 44, "enter");
      }
    }
    export function carafe_touch_is_scrolling() { return true; }
    export function carafe_pointer_move() {}
    export function carafe_pointer_drag() {}
    export function carafe_pointer_down() {}
    export function carafe_pointer_up() {}
    export function carafe_edge_swipe_start(x, y) {
      st.edgePhase = y < 740 ? 1 : 0;
      st.edgeStartX = x;
      st.edgeStartY = y;
      return st.edgePhase;
    }
    export function carafe_edge_swipe_move(x, y) {
      if (st.edgePhase === 1) {
        const dx = x - st.edgeStartX, dy = y - st.edgeStartY;
        if (Math.abs(dy) >= 10 && Math.abs(dy) >= Math.abs(dx)) st.edgePhase = 0;
        else if (dx >= 10 && dx > Math.abs(dy) * 1.45) st.edgePhase = 2;
      }
      return st.edgePhase;
    }
    export function carafe_edge_swipe_end(_vx, cancelled) {
      const locked = st.edgePhase === 2;
      st.edgePhase = 0;
      if (locked && !cancelled) st.edgeCompleted += 1;
      return locked;
    }
    export function carafe_ime_info(f) {
      if (!st.focused) return f === 1 ? -1 : 0;
      if (f === 0 || f === 1 || f === 4) return 1;
      if (f === 2 || f === 3 || f === 5 || f === 6) return st.cursor;
      return 0;
    }
    export function carafe_ime_text() { return st.focused ? st.text : ""; }
    export function carafe_ime_set_selection(_a, c) { st.cursor = c; }
    export function carafe_key_down(key, shift, cmd) {
      st.keyDowns.push({ key, shift, cmd });
      if (cmd && (key === "v" || key === "V")) {
        st.clipboardReads += 1;
        envRef.carafe_host_clipboard_read();
      }
    }
    export function carafe_text_input(txt) {
      st.textInputs.push(txt);
      st.text += txt;
      st.cursor = st.text.length;
    }
    export function carafe_on_clipboard(txt) {
      st.textInputs.push("clip:" + txt);
      st.text += txt;
      st.cursor = st.text.length;
    }
    export function carafe_ime_preedit() {}
    export function carafe_ime_commit() {}
    export function carafe_blur() { st.focused = 0; }
  `;
  const touchGlueUrl = "data:text/javascript;base64," + Buffer.from(touchGlueSrc).toString("base64");

  globalThis.window = mockWin;
  globalThis.document = mockDoc;
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => {};
  performance.now = () => nowMs;
  const flushRafs = (steps = 4) => {
    for (let i = 0; i < steps && rafQueue.length > 0; i++) {
      nowMs += 16;
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const fn of batch) fn(nowMs);
    }
  };
  try {
    const mounted = await mountCarafe(mockCanvas, touchGlueUrl, {
      hmr: false,
      initialSnapshot: JSON.stringify({ "loom.darkMode": "1" }),
    });
    const st = globalThis.__carafeUnifiedTouchState;

    // 0. initialSnapshot restores persisted preferences BEFORE carafe_init runs
    assert.deepEqual(st.initOrder, ['restore:{"loom.darkMode":"1"}', "init"], "initialSnapshot must hydrate before carafe_init");

    // 1. No native DOM scroll overlay is created even on coarse touch; canvas enforces touchAction/overscroll
    assert.equal(createdNsDiv, null, "unified self-rendered host must NOT create .carafe-native-scroll DOM overlay");
    assert.equal(mockCanvas.style.touchAction, "none");
    assert.equal(mockCanvas.style.overscrollBehavior, "none");
    assert.equal(mockCanvas.style.overscrollBehaviorX, "none");

    // 2. Vertical touch drag on canvas yields onEdgeSwipe and drives GPU uniform scroll + inertia
    mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 200, clientY: 400 }] });
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 200, clientY: 400 }] });
    nowMs += 16;
    mockWin.dispatch("touchmove", { target: mockCanvas, touches: [{ clientX: 202, clientY: 360 }] });
    mockCanvas.dispatch("touchmove", { touches: [{ clientX: 202, clientY: 360 }] });
    flushRafs(2);
    assert(scrollUniformShifts.length > 0, "vertical touch drag must drive GPU u_scrollShift uniform scroll");
    assert.equal(st.edgeCompleted, 0, "vertical touch drag must yield onEdgeSwipe");
    nowMs += 16;
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 202, clientY: 320 }] });
    flushRafs(6);
    assert.equal(st.taps, 0, "vertical touch scroll must not trigger tap");

    // 3. Full-width right-swipe on canvas locks onEdgeSwipe cleanly and suppresses canvas tap
    mockWin.dispatch("touchstart", { target: mockCanvas, touches: [{ clientX: 180, clientY: 300 }] });
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 180, clientY: 300 }] });
    nowMs += 16;
    const swMove = mockWin.dispatch("touchmove", { target: mockCanvas, touches: [{ clientX: 240, clientY: 302 }] });
    assert.equal(swMove.defaultPrevented, true, "locked horizontal edge-swipe must preventDefault");
    nowMs += 16;
    const swEnd = mockWin.dispatch("touchend", { target: mockCanvas, changedTouches: [{ clientX: 310, clientY: 304 }] });
    assert.equal(swEnd.defaultPrevented, true, "locked horizontal edge-swipe end must suppress tap");
    assert.equal(st.edgeCompleted, 1, "full-width right-swipe must complete onEdgeSwipe");

    // 4. Direct tap on composer input synchronously focuses mirrored <textarea> inside touchend
    mockCanvas.dispatch("touchstart", { touches: [{ clientX: 120, clientY: 770 }] });
    mockCanvas.dispatch("touchend", { changedTouches: [{ clientX: 120, clientY: 770 }] });
    assert.equal(mockDoc.activeElement, createdImeTa, "tapping input on canvas must synchronously focus hidden <textarea>");
    assert.equal(createdImeTa.value, "hello");
    assert.equal(createdImeTa.selectionStart, 5);

    // 5. Regression: Cmd/Ctrl+V followed by browser native `paste` inserts text EXACTLY ONCE (no double-paste!)
    const kdPaste = mockWin.dispatch("keydown", { key: "v", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false });
    assert.equal(kdPaste.defaultPrevented, false, "Cmd+V keydown must NOT preventDefault so browser fires native paste");
    assert.equal(st.clipboardReads, 0, "Cmd+V keydown must NOT trigger async carafe_host_clipboard_read on Web");
    const nativePaste = mockWin.dispatch("paste", {
      clipboardData: { getData: (t) => (t === "text/plain" || t === "text") ? "loomPaste" : "" },
    });
    assert.equal(nativePaste.defaultPrevented, true, "native paste handler must preventDefault to avoid duplicate textarea input");
    assert.deepEqual(st.textInputs, ["loomPaste"], "Cmd+V + native paste must insert clipboard text exactly once");
    assert.equal(st.text, "helloloomPaste");

    // 6. Regression: drop notifies carafe_on_file_batch_start SYNCHRONOUSLY before FileReader resolves,
    //    and delivers both resolved files & read errors to carafe_on_file_batch_item with the same batchId!
    const prevFileReader = globalThis.FileReader;
    const pendingReaders = [];
    globalThis.FileReader = class MockFileReader {
      readAsDataURL(f) {
        pendingReaders.push({ reader: this, file: f });
      }
    };
    try {
      mockWin.dispatch("drop", {
        dataTransfer: {
          types: ["Files"],
          files: [
            { name: "delayed.pdf", type: "application/pdf", size: 120 },
            { name: "broken.bin", type: "application/octet-stream", size: 64 },
          ],
        },
      });
      assert.equal(st.fileBatches.length, 1, "drop must call carafe_on_file_batch_start synchronously");
      assert.equal(st.fileBatches[0].count, 2);
      assert.equal(st.fileItems.length, 0, "no file items delivered while FileReader is still pending");
      assert.equal(pendingReaders.length, 1, "first FileReader started");
      pendingReaders[0].reader.result = "data:application/pdf;base64,JVBERi0=";
      pendingReaders[0].reader.onload();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(st.fileItems.length, 1);
      assert.equal(st.fileItems[0].batchId, st.fileBatches[0].batchId);
      assert.equal(st.fileItems[0].name, "delayed.pdf");
      assert.equal(st.fileItems[0].b64, "JVBERi0=");
      assert.equal(st.fileItems[0].err, "");
      assert.equal(pendingReaders.length, 2, "second FileReader started");
      pendingReaders[1].reader.onerror();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(st.fileItems.length, 2);
      assert.equal(st.fileItems[1].batchId, st.fileBatches[0].batchId);
      assert.equal(st.fileItems[1].name, "broken.bin");
      assert(st.fileItems[1].err.length > 0, "read error must emit non-empty err to release batch slot");
    } finally {
      globalThis.FileReader = prevFileReader;
    }

    mounted.dispose();
  } finally {
    delete globalThis.__carafeUnifiedTouchState;
    performance.now = origPerfNow;
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
  }
}

    assert.equal(typeof glue.carafe_scroll_set_y, "function", "expected carafe_scroll_set_y export");
    assert.equal(typeof glue.carafe_anim_step_ms, "function", "expected carafe_anim_step_ms export");
    assert.equal(typeof glue.carafe_reset_anim_clock, "function", "expected carafe_reset_anim_clock export");
    assert.equal(glue.carafe_anim_step_ms(), 0, "idle anim step ms must be 0");
    assert.equal(glue.carafe_ime_info(8) >= 1, true, "imeStateGen field 8 must be positive");
    // Verify CarafeWebGLRenderer skips redundant physical-pixel-identical presentCompScroll frames
    {
      const prevDoc = globalThis.document;
      globalThis.document = {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({
            font: "", fillStyle: "", textBaseline: "",
            measureText: (s) => ({ width: (s ? s.length : 0) * 8 }),
            setTransform: () => {}, clearRect: () => {}, save: () => {},
            beginPath: () => {}, rect: () => {}, clip: () => {},
            translate: () => {}, scale: () => {}, fillText: () => {}, restore: () => {},
          }),
        }),
      };
      try {
        let clears = 0;
        let draws = 0;
        const mockGl2 = {
          VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
          ARRAY_BUFFER: 5, DYNAMIC_DRAW: 6, STREAM_DRAW: 7, FLOAT: 8,
          TEXTURE_2D: 9, TEXTURE_MIN_FILTER: 10, TEXTURE_MAG_FILTER: 11,
          TEXTURE_WRAP_S: 12, TEXTURE_WRAP_T: 13, NEAREST: 14, LINEAR: 15, CLAMP_TO_EDGE: 16,
          RGBA: 17, UNSIGNED_BYTE: 18, MAX_TEXTURE_SIZE: 19, BLEND: 20, ONE: 21,
          ONE_MINUS_SRC_ALPHA: 22, COLOR_BUFFER_BIT: 23, TEXTURE0: 100, TEXTURE1: 101,
          TEXTURE2: 102, TRIANGLES: 24, TRIANGLE_STRIP: 5, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 25,
          createShader: () => ({}), shaderSource: () => {}, compileShader: () => {},
          getShaderParameter: () => true, createProgram: () => ({}), attachShader: () => {},
          linkProgram: () => {}, getProgramParameter: () => true, getUniformLocation: () => ({}),
          createVertexArray: () => ({}), bindVertexArray: () => {}, createBuffer: () => ({}),
          bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {},
          enableVertexAttribArray: () => {}, vertexAttribPointer: () => {}, vertexAttribDivisor: () => {},
          createTexture: () => ({}), activeTexture: () => {}, bindTexture: () => {},
          texParameteri: () => {}, pixelStorei: () => {},
          texImage2D: (_t, _l, _i, w, h, _b, _f, _ty, data) => { if (w >= 2048 && data === null) clears += 1; },
          texSubImage2D: () => {}, getParameter: () => 4096, enable: () => {}, blendFunc: () => {},
          useProgram: () => {}, uniform1i: () => {}, uniform1f: () => {}, uniform2f: () => {},
          uniform4f: () => {}, viewport: () => {}, clearColor: () => {}, clear: () => {},
          drawArraysInstanced: () => { draws += 1; },
        };
        const { CarafeWebGLRenderer } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
        const r2 = new CarafeWebGLRenderer({ width: 0, height: 0, getContext: () => mockGl2 }, null);
        // First frame with ultra-long (>180 char) monochrome line: zero double-clear on startup, splits cleanly!
        const longLine = "Streaming token word reuse keeps the glyph atlas warm and avoids full-line churn across very long single-line code or JSON payloads that would otherwise exceed the 4K atlas texture width on 3x Retina mobile displays";
        r2.present(
          new Int32Array([2]), 1,
          new Float32Array([10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600]), 12,
          new Int32Array([0, 0, 400]), 3,
          [longLine], 1, 0xffffffff, 400, 600, 2.0
        );
        assert.equal(clears, 1, "startup first frame must allocate atlas page 0 only once (zero double-clear)");
        const rAfter1 = r2.atlasRasterizations;
        // Appending 1 word to the same ultra-long line reuses the cached leading segment!
        r2.present(
          new Int32Array([2]), 1,
          new Float32Array([10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600]), 12,
          new Int32Array([0, 0, 400]), 3,
          [longLine + " forever"], 1, 0xffffffff, 400, 600, 2.0
        );
        assert(r2.atlasRasterizations - rAfter1 <= 2, "ultra-long line append must reuse cached leading chunk");
        // Normal wrapped line (<180 chars) stays 1 single atlas rasterization (no refill chunk storm!)
        const rBeforeNorm = r2.atlasRasterizations;
        r2.present(
          new Int32Array([2]), 1,
          new Float32Array([10, 20, 1, 14, 0.1, 0.1, 0.1, 1, 0, 0, 400, 600]), 12,
          new Int32Array([0, 0, 400]), 3,
          ["A normal wrapped prose line in chat transcripts stays a single cached atlas quad."], 1, 0xffffffff, 400, 600, 2.0
        );
        assert.equal(r2.atlasRasterizations - rBeforeNorm, 1, "normal wrapped line must emit 1 single atlas entry");
        // Consecutive presentCompScroll frames always emit clear + draw (zero WebKit skipped-frame flicker)
        draws = 0;
        r2.presentCompScroll(0, 0, 400, 600, -10.02, 10.02, 500, 0, 600, 1100, false, false);
        assert.equal(draws, 1, "first presentCompScroll draws once");
        r2.presentCompScroll(0, 0, 400, 600, -10.08, 10.08, 500, 0, 600, 1100, false, false);
        assert.equal(draws, 2, "consecutive presentCompScroll always draws cleanly without skipping");
        r2.dispose();
      } finally {
        globalThis.document = prevDoc;
      }
    }

console.log(`[PASS] WasmGC M2 showcase + Web SSE + multi-batch OP_IMAGE GPU scroll + IME/Backspace/Trackpad mirror + unified mobile touch smoke test (ops=${lastOps}, strings=${lastStrs.length}, timers=${timersStarted.length})`);
