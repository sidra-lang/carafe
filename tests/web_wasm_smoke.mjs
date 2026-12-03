// End-to-end WasmGC smoke test for Carafe Showcase (`node tests/web_wasm_smoke.mjs`)
// Verifies that the compiled `build/web/showcase.wasm` + `showcase.mjs` glue instantiates
// cleanly in Node 22+, renders valid 4-primitive GPU buffers, skips idle frames, and
// reacts to pointer click + Generic AutoForm tab switching.

import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

const glueUrl = pathToFileURL(path.resolve("build/web/showcase.mjs")).href;
const glue = await import(glueUrl);

let presents = 0;
let lastOps = 0;
let lastStrs = [];

const env = {
  carafe_host_measure_text: (text, _fid, sizePx, _weight) =>
    Math.fround((text ? text.length : 0) * sizePx * 0.58),
  carafe_host_present: (_ops, opCount, _f32s, f32Count, _i32s, _i32Count, strs, strCount, _bg) => {
    presents += 1;
    lastOps = opCount;
    assert(f32Count > 0, "expected non-empty float payload");
    lastStrs = Array.from(strs).slice(0, strCount);
  },
  carafe_host_set_cursor: () => {},
  carafe_host_focus_ime: () => {},
  carafe_host_blur_ime: () => {},
};

await glue.instantiate(null, { env });

glue.carafe_init(1040, 720);
const drew1 = glue.carafe_step_frame(1040, 720);
assert.equal(drew1, true, "initial frame must render");
assert.equal(presents, 1);
assert(lastOps > 20, `expected >20 draw ops, got ${lastOps}`);
assert(lastStrs.includes("carafe"), "expected 'carafe' title in Overview draw strings");

// 0%-idle redraw check
const drewIdle = glue.carafe_step_frame(1040, 720);
assert.equal(drewIdle, false, "idle frame must not re-render");
assert.equal(presents, 1);

// Click AutoForm tab (auto-derived via Generic Choice)
glue.carafe_pointer_move(155, 82);
glue.carafe_pointer_down(155, 82);
glue.carafe_pointer_up(155, 82);
const drew2 = glue.carafe_step_frame(1040, 720);
assert.equal(drew2, true, "clicking AutoForm tab must trigger redraw");
assert(lastStrs.includes("darkMode"), "expected Generic Form field 'darkMode'");
assert(lastStrs.includes("Cobalt"), "expected Generic Form enum choice 'Cobalt'");

console.log(`[PASS] WasmGC showcase smoke test (ops=${lastOps}, strings=${lastStrs.length})`);
