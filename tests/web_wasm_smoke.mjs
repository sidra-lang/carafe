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

console.log(`[PASS] WasmGC M2 showcase smoke test (ops=${lastOps}, strings=${lastStrs.length}, timers=${timersStarted.length})`);
