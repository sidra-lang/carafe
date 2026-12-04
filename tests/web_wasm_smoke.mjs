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
const { openSseStream } = await import(pathToFileURL(path.resolve("host/web/carafe.js")).href);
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

console.log(`[PASS] WasmGC M2 showcase + Web SSE fetch-stream smoke test (ops=${lastOps}, strings=${lastStrs.length}, timers=${timersStarted.length})`);
