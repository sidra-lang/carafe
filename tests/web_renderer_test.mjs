// Read actual WebGL2 pixels in headless Chrome, including zero-upload replay.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function testPixels() {
  const renderer = new CarafeWebGLRenderer(document.createElement("canvas"), () => {}, {});
  const gl = renderer.gl;
  const center = () => {
    const pixels = new Uint8Array(128 * 4);
    gl.readPixels(32, 0, 1, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let sum = 0, moment = 0;
    for (let y = 0; y < 128; ++y) {
      const red = pixels[4 * y];
      sum += red;
      moment += red * (127.5 - y);
    }
    return moment / sum;
  };
  for (const s of [0.75, 0.86, 1.08, 1.25]) {
    // Match the Metal test's promoted red dot centered at (32,80).
    const data = new Float32Array([
      0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,8,64,112,-40,10,
      0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
      26,74,12,12, 32*(1-s),80*(1-s),s,1, 32,80, 0,8,64,112, 0,8,64,112,-40,10,
      26,74,12,12, 1,0,0,1, 0,0,0,0, 0,0,0,0, 6,0, 0,8,64,112,
    ]);
    renderer.present([6,1,6,1], 4, data, data.length, [0,1,1,22,0,6, 16,1,1,22,0,32|16|2], 12, [], 0, 0x000000ff, 64, 128, 1);
    const first = center();
    if (!renderer.presentCompScroll(0, 8, 64, 112, -64, 10)) throw Error("replay failed");
    const second = center();
    if (!(Math.abs(first - 40) < 0.1 && Math.abs(second - 16) < 0.1)) {
      throw Error("scale " + s + " expected centers 40 and 16, got " + first + " and " + second);
    }
  }
}

const chrome = process.env.CHROME_BIN || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const dir = mkdtempSync(join(tmpdir(), "carafe-webgl-"));
try {
  const source = readFileSync(new URL("../host/web/carafe.js", import.meta.url), "utf8");
  const file = join(dir, "test.html");
  writeFileSync(file, `<body><output></output><script type="module">
    ${source}
    const result = document.querySelector("output");
    try { (${testPixels})(); result.textContent = "PASS"; }
    catch (e) { result.textContent = e.stack; }
  </script></body>`);
  const html = execFileSync(chrome, ["--headless", "--no-first-run", "--user-data-dir=" + dir,
    "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--dump-dom", pathToFileURL(file).href],
    { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(html.match(/<output>([\s\S]*?)<\/output>/)?.[1], "PASS");
  console.log("PASS WebGL2 scaled layer scroll and zero-upload replay");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
