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
    renderer.restoreContext();
    const restored = center();
    if (!(Math.abs(restored - 16) < 0.1)) throw Error("restored center " + restored + ", expected 16");
    if (!(Math.abs(first - 40) < 0.1 && Math.abs(second - 16) < 0.1)) {
      throw Error("scale " + s + " expected centers 40 and 16, got " + first + " and " + second);
    }
  }

  // Same retained cell and fixed viewport as the Metal pixel test.
  const data = new Float32Array([
    0,0,64,128, 0,0,1,1, 0,0, 0,0,64,128, 0,0,0,0,0,0,
    0,0,64,128, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,128,
    8,8,160,112, 0,0,1,1, 0,0, 8,8,48,112, 0,0,0,0,0,0,
    64,72,64,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 72,8,48,112,
  ]);
  renderer.present([6,1,6,1], 4, data, data.length, [0,2,1,22,0,4, 17,2,1,22,0,32], 12, [], 0, 0x000000ff, 64, 128, 1);
  const layer = renderer.layers.get(17), version = layer.vboVer;
  data.copyWithin(20, 42, 62);
  for (let step = 0; step < 3; step++) {
    if (step === 2) {
      if (!renderer.presentCompScroll(0, 8, 64, 112, -68, 10)) throw Error("parent replay failed");
    } else {
      data[24] = step ? -80 : -48;
      renderer.present([6,6], 2, data, 40, [0,2,0,0,0,5, 17,2,0,0,0,33], 12, [], 0, 0x000000ff, 64, 128, 1);
    }
    if (layer.vboVer !== version) throw Error("horizontal replay uploaded geometry");
    const pixels = new Uint8Array(128 * 64 * 4);
    gl.readPixels(0, 0, 64, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    for (let y = 0; y < 128; ++y) for (let x = 0; x < 64; ++x) {
      const red = x >= (step ? 8 : 24) && x < (step ? 40 : 56)
        && y >= (step === 2 ? 8 : 72) && y < (step === 2 ? 20 : 88);
      if (pixels[((127 - y) * 64 + x) * 4] !== (red ? 255 : 0)) {
        throw Error("horizontal replay " + step + " pixel mismatch at " + x + "," + y);
      }
    }
  }

  // Overlay-slide full-width page with left outer shadow through FBO composite + attenuation.
  const ovData = new Float32Array([
    0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
    0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
    0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,-1,64,32,1,
    -13,-13,90,90, 0,0,0,0.8, 13,0,0,0, 0,0,0,4, 0,-3, -64,0,192,64,
    0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
  ]);
  const readR = (x, y) => {
    const px = new Uint8Array(4);
    gl.readPixels(x, 63 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return px[0];
  };
  renderer.present([6,1,6,1,1], 5, ovData, ovData.length, [0,3,1,22,0,4, 1,3,2,44,0,8], 12, [], 0, 0xffffffff, 64, 64, 1);
  const fullNear = readR(30, 32), fullMid = readR(24, 32), fullFar = readR(4, 32), insidePage = readR(40, 32);
  if (!(fullNear < 210 && fullNear < fullMid && fullMid < fullFar && fullFar === 255 && insidePage === 255)) {
    throw Error("WebGL2 slide shadow mismatch: " + [fullNear, fullMid, fullFar, insidePage]);
  }
  if (!renderer.presentCompScroll(0, 0, -1, 64, 32, 0.5, true)) throw Error("WebGL2 slide replay 0.5 failed");
  const halfNear = readR(30, 32);
  if (!(halfNear > fullNear + 20 && halfNear < 245 && readR(40, 32) === 255)) {
    throw Error("WebGL2 slide shadow half attenuation mismatch: " + halfNear + " vs " + fullNear);
  }
  if (!renderer.presentCompScroll(0, 0, -1, 64, 32, 0.0, true)) throw Error("WebGL2 slide replay 0.0 failed");
  if (!(readR(30, 32) === 255 && readR(40, 32) === 255)) throw Error("WebGL2 slide shadow did not fade to 0");
  if (!renderer.presentCompScroll(0, 0, -1, 64, 0, 1.0, true)) throw Error("WebGL2 slide replay dx=0 failed");
  if (!(readR(0, 32) === 255 && readR(1, 32) === 255)) throw Error("WebGL2 slide shadow leaked at dx=0");

  // Wave 2 bilingual typography: 1/8 em autospace, chws punctuation compression, left-ink probe & OP_TEXT parity
  const wHan = renderer.measureText("国", 0, 16, 400);
  const wLat = renderer.measureText("a", 0, 16, 400);
  const wPair = renderer.measureText("国a", 0, 16, 400);
  const wPairRev = renderer.measureText("a国", 0, 16, 400);
  const wPairNoAsp = renderer.measureText("国a", 8, 16, 400);
  const wPairMono = renderer.measureText("国a", 1, 16, 400);
  const wMonoSep = renderer.measureText("国", 1, 16, 400) + renderer.measureText("a", 1, 16, 400);
  const wSpace = renderer.measureText("国 a", 0, 16, 400);
  const wSpaceSep = wHan + renderer.measureText(" ", 0, 16, 400) + wLat;
  if (!(Math.abs((wPair - wHan - wLat) - 2.0) < 0.25)) throw Error("Web autospace Han+Lat expected +2px, got " + (wPair - wHan - wLat));
  if (!(Math.abs((wPairRev - wHan - wLat) - 2.0) < 0.25)) throw Error("Web autospace Lat+Han expected +2px, got " + (wPairRev - wHan - wLat));
  if (!(Math.abs(wPairNoAsp - (wHan + wLat)) < 0.25)) throw Error("Web noAutospace expected 0 gap, got " + (wPairNoAsp - wHan - wLat));
  if (!(Math.abs(wPairMono - wMonoSep) < 0.25)) throw Error("Web mono expected 0 autospace, got " + (wPairMono - wMonoSep));
  if (!(Math.abs(wSpace - wSpaceSep) < 0.25)) throw Error("Web explicit space expected 0 extra gap, got " + (wSpace - wSpaceSep));
  // Closing bracket before ASCII comma compresses by 0.5 em
  const wClose = renderer.measureText("）", 0, 16, 400);
  const wAsciiComma = renderer.measureText(",", 0, 16, 400);
  const wCloseAscii = renderer.measureText("）,", 0, 16, 400);
  if (wClose >= wHan * 0.85 && !(wCloseAscii < wClose + wAsciiComma - wHan * 0.35)) {
    throw Error("Web closing bracket before ASCII comma not compressed: " + [wClose, wAsciiComma, wCloseAscii]);
  }
  // Left-ink probe for clause stops (，。、：；) succeeds cleanly on system SC font
  const caps = renderer.getCjkShaperCaps(0, 400);
  if (!caps || !Array.isArray(caps.stopLeft) || caps.stopLeft.length !== 5) throw Error("Missing cjk shaper caps");

  // Independent FontProse(16) / FontProseItalic(18) / FontProseCjkEmphasis(19) & FontMono(1) hot-switching
  const sansBefore = renderer.cssFont(0, 14.5, 400);
  renderer.configureFontSlot(16, '"Georgia", "Songti SC", serif', 1.05, 0, 700);
  const sansAfter = renderer.cssFont(0, 14.5, 400);
  const proseCss = renderer.cssFont(16, 14.5, 400);
  const proseItCss = renderer.cssFont(18, 14.5, 400);
  if (sansBefore !== sansAfter) throw Error("FontProse mutated UI Chrome FontSans");
  if (!proseCss.includes('"Georgia"') || !proseCss.includes("15.225")) throw Error("Unexpected FontProse cssFont: " + proseCss);
  if (!proseItCss.startsWith("italic ") || !proseItCss.includes('"Georgia"')) throw Error("FontProseItalic did not inherit FontProse: " + proseItCss);
  if (renderer.cjkCapsCache.size !== 0) throw Error("configureFontSlot did not clear cjkCapsCache");
  const proseCaps = renderer.getCjkShaperCaps(16, 400);
  if (!proseCaps || renderer.cjkCapsCache.size === 0) throw Error("FontProse cjkCaps probe failed");
  const mProse = renderer.getFontMetrics(16, 14.5, 400);
  const mProseCjk = renderer.getFontMetrics(19, 14.5, 400);
  if (Math.abs(mProse.baselineOff - mProseCjk.baselineOff) > 0.001) throw Error("FontProseCjkEmphasis baseline not locked to FontProse");
  renderer.configureFontSlot(1, '"Courier New", monospace', 1.0, 0, 0);
  if (!renderer.cssFont(1, 13, 400).includes('"Courier New"')) throw Error("FontMono hot-switch failed");
  renderer.configureFontSlot(16, "", 1.0, 0, 0);
  renderer.configureFontSlot(1, "", 1.0, 0, 0);

  // Vertical 1024px shelf strip + 2D coalesced flushAtlas + zero measureText on revisit
  const texSubCalls = [];
  const origTexSub = gl.texSubImage2D.bind(gl);
  gl.texSubImage2D = (...args) => { texSubCalls.push(args); return origTexSub(...args); };
  const mtCount = { n: 0 };
  const origC2dMT = renderer.measureCtx.measureText.bind(renderer.measureCtx);
  renderer.measureCtx.measureText = (...args) => { mtCount.n++; return origC2dMT(...args); };
  const strs = [
    "Alpha row one 111", "Beta bold two 222", "Mono code 333", "Gamma row four 444",
    "Delta row five 555", "Epsilon bold 666", "Zeta mono 777", "Eta row eight 888",
    "Theta bold nine 9", "Iota mono ten 10", "Kappa eleven 11", "Lambda twelve 12",
  ];
  const makeTextFrame = (ver) => {
    const ops = [6, 1];
    const data = [
      0,0,128,192, 0,0,1,1, 0,0, 0,0,128,192, 0,0,0,0,0,0,
      0,0,128,192, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,128,192,
    ];
    const i32 = [0, ver, 1 + strs.length, 22 + strs.length * 12, strs.length * 3, 4];
    for (let i = 0; i < strs.length; i++) {
      ops.push(2);
      const fid = i % 3 === 2 ? 1 : 0;
      const wt = i % 3 === 1 ? 700 : 400;
      data.push(4, 2 + i * 15, 1.0, 12.0, 0, 0, 0, 1, 0, 0, 128, 192);
      i32.push(i, fid, wt);
    }
    return { ops, data: new Float32Array(data), i32 };
  };
  const f1 = makeTextFrame(10);
  renderer.present(f1.ops, f1.ops.length, f1.data, f1.data.length, f1.i32, f1.i32.length, strs, strs.length, 0xffffffff, 128, 192, 1);
  if (texSubCalls.length === 0 || texSubCalls.length > 2) {
    throw Error("Expected 2D coalesced atlas upload (1-2 texSubImage2D calls), got " + texSubCalls.length);
  }
  const pxAll = new Uint8Array(128 * 192 * 4);
  gl.readPixels(0, 0, 128, 192, gl.RGBA, gl.UNSIGNED_BYTE, pxAll);
  for (let i = 0; i < strs.length; i++) {
    let darkPx = 0;
    const y0 = 2 + i * 15;
    for (let y = y0; y < Math.min(192, y0 + 14); y++) {
      const glY = 191 - y;
      for (let x = 4; x < 120; x++) {
        if (pxAll[(glY * 128 + x) * 4] < 200) darkPx++;
      }
    }
    if (darkPx < 20) throw Error("Coalesced atlas text row " + i + " missing ink pixels: " + darkPx);
  }
  texSubCalls.length = 0;
  mtCount.n = 0;
  const f2 = makeTextFrame(11);
  renderer.present(f2.ops, f2.ops.length, f2.data, f2.data.length, f2.i32, f2.i32.length, strs, strs.length, 0xffffffff, 128, 192, 1);
  if (texSubCalls.length !== 0 || mtCount.n !== 0) {
    throw Error("Expected zero texSubImage2D & measureText on cached text revisit, got texSub=" + texSubCalls.length + " mt=" + mtCount.n);
  }
  gl.texSubImage2D = origTexSub;
  renderer.measureCtx.measureText = origC2dMT;

  // Promoted overlay layer (layerId >= 16, flags = inOverlay(64)|overlaySlide(8)) with scrim (mode -2) + sliding drawer:
  // Scrim must stay anchored full-screen (including far right x=60!) and attenuate by scrimAlpha on both present and presentCompScroll.
  const psOps = [6, 1, 6, 1, 1];
  const psInts = [0, 20, 1, 22, 0, 4, 17, 20, 2, 44, 0, 72];
  const psData = new Float32Array([
    0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
    0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
    0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,-1,64,-20,0.5,
    0,0,64,64, 0,0,0,0.5, 0,0,0,0, 0,0,0,0, 0,-2, 0,0,64,64,
    0,0,40,64, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
  ]);
  renderer.present(psOps, psOps.length, psData, psData.length, psInts, psInts.length, [], 0, 0xffffffff, 64, 64, 1);
  const readPx = (x, y) => { const p = new Uint8Array(4); gl.readPixels(x, 63 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); return p; };
  const pDrawer = readPx(10, 32), pMid = readPx(30, 32), pFar = readPx(60, 32);
  if (pDrawer[0] !== 255 || pDrawer[1] !== 0) throw Error("Promoted drawer body not at x=10: " + [...pDrawer]);
  if (pMid[0] < 184 || pMid[0] > 198 || pFar[0] !== pMid[0]) {
    throw Error("Promoted overlay-slide scrim shifted or unfaded: mid=" + [...pMid] + " far=" + [...pFar]);
  }
  if (!renderer.presentCompScroll(0, 0, -1, 64, -28, 0.25, true)) throw Error("presentCompScroll rejected promoted overlay slide");
  const pDrawer2 = readPx(8, 32), pMid2 = readPx(15, 32), pFar2 = readPx(60, 32);
  if (pDrawer2[0] !== 255 || pDrawer2[1] !== 0) throw Error("Promoted compScroll drawer body not at x=8: " + [...pDrawer2]);
  if (pMid2[0] < 216 || pMid2[0] > 230 || pFar2[0] !== pMid2[0]) {
    throw Error("Promoted compScroll scrim shifted or unfaded: mid=" + [...pMid2] + " far=" + [...pFar2]);
  }

  // Rounded capsule 1px border AA, radius clamping, hollow border premul, and translucent hairline Source-Over:
  for (const dpr of [1, 2]) {
    const rw = 96, rh = 96;
    const rOps = [6, 1, 1, 1, 1, 1];
    const rInts = [0, 30 + dpr, 5, 110, 0, 4];
    const rData = new Float32Array([
      0,0,rw,rh, 0,0,1,1, 0,0, 0,0,rw,rh, 0,0,0,0,0,0,
      // White upper background + pure blue lower background
      0,0,rw,72, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,rw,rh,
      0,72,rw,24, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,rw,rh,
      // 1) 1px capsule with unclamped radius=999 on height=46 (x=8..88, y=4..50), dark #333 border on #FFF fill
      8,4,80,46, 1,1,1,1, 0.2,0.2,0.2,1, 1,1,1,1, 999,0, 0,0,rw,rh,
      // 2) Hollow outline pill (fill=transparent, border=#B3B3B3=0.7) at y=54..68 (h=14, r=7)
      8,54,80,14, 0,0,0,0, 0.7,0.7,0.7,1, 1,1,1,1, 7,0, 0,0,rw,rh,
      // 3) Opaque white card with translucent 20% black 1px hairline border over pure blue bg (y=76..92, h=16, r=6)
      8,76,80,16, 1,1,1,1, 0,0,0,0.2, 1,1,1,1, 6,0, 0,0,rw,rh,
    ]);
    renderer.present(rOps, rOps.length, rData, rData.length, rInts, rInts.length, [], 0, 0xffffffff, rw, rh, dpr);
    const pw = rw * dpr, ph = rh * dpr;
    const buf = new Uint8Array(pw * ph * 4);
    gl.readPixels(0, 0, pw, ph, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const pxAt = (x, y) => {
      const o = ((ph - 1 - y) * pw + x) * 4;
      return [buf[o], buf[o + 1], buf[o + 2], buf[o + 3]];
    };
    // 1a) Zero outer halo bleed above integer top straight edge (y=4 logical -> row 4*dpr - 1) & crisp inside (row 4*dpr)
    const outTop = pxAt(48 * dpr, 4 * dpr - 1);
    const onTop = pxAt(48 * dpr, 4 * dpr);
    const inTop = pxAt(48 * dpr, 5 * dpr);
    if (outTop[0] !== 255 || Math.abs(onTop[0] - 51) > 2 || inTop[0] !== 255) {
      throw Error(`WebGL2 capsule straight border mismatch @${dpr}x: out=${outTop} on=${onTop} in=${inTop}`);
    }
    // 1b) 45° arc of capsule right end (center (65, 27), outer R=23, mid-border R=22.5) must have crisp border ink
    const ax = Math.floor((65 + 22.5 * Math.SQRT1_2) * dpr);
    const ay = Math.floor((27 - 22.5 * Math.SQRT1_2) * dpr);
    let minArcR = 255;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      minArcR = Math.min(minArcR, pxAt(ax + dx, ay + dy)[0]);
    }
    if (minArcR > 95) {
      throw Error(`WebGL2 capsule 45deg arc too faint @${dpr}x: minArcR=${minArcR}`);
    }
    // 2) Hollow outline pill: zero double-premultiplied dark halo (all pixels in pill region >= 176)
    for (let y = 53 * dpr; y < 70 * dpr; y++) {
      for (let x = 7 * dpr; x < 90 * dpr; x++) {
        const c = pxAt(x, y);
        if (c[0] < 176) {
          throw Error(`WebGL2 hollow border dark halo @${dpr}x at (${x},${y}): ${c}`);
        }
      }
    }
    // 3) Translucent hairline over opaque white on blue bg: must NOT leak blue background into top border
    const hlTop = pxAt(48 * dpr, 76 * dpr);
    if (Math.abs(hlTop[0] - 204) > 3 || Math.abs(hlTop[2] - hlTop[0]) > 3) {
      throw Error(`WebGL2 translucent border leaked background @${dpr}x: ${hlTop}`);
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
  console.log("PASS WebGL2 scaled and horizontal layer scroll and zero-upload replay");
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
