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
  // Left-ink probe for clause stops (，。、：；) & quoteMask succeeds cleanly on system SC font
  const caps = renderer.getCjkShaperCaps(0, 400);
  if (!caps || !Array.isArray(caps.stopLeft) || caps.stopLeft.length !== 5 || !Array.isArray(caps.stopFull) || typeof caps.quoteMask !== "number") {
    throw Error("Missing cjk shaper caps fields");
  }

  // Proportional curly quotes + full-width CJK punctuation (regular & bold serif):
  // never apply -0.5em chws compression to proportional U+201C/201D/2018/2019, while preserving full-width pairs.
  renderer.configureFontSlot(16, '"Georgia", "Songti SC", serif', 1.0, 0, 700);
  for (const wt of [400, 700]) {
    const scCaps = renderer.getCjkShaperCaps(16, wt);
    if (scCaps.closeFull && !scCaps.nativeChws && scCaps.quoteMask === 0) {
      const wHanS = renderer.measureText("国", 16, 16, wt);
      for (const pair of ["”）", "’）", "”」", "”》", "”，", "”。", "”,", "（“", "「“", "“（", "“‘", "’”", "）”", "。”", "》”"]) {
        const w0 = renderer.measureText(pair[0], 16, 16, wt);
        const w1 = renderer.measureText(pair[1], 16, 16, wt);
        const wp = renderer.measureText(pair, 16, 16, wt);
        if (Math.abs(wp - (w0 + w1)) > 0.35) {
          throw Error(`Web proportional quote pair ${pair} (w=${wt}) over-compressed: got ${wp}, expected ${w0 + w1}`);
        }
      }
      for (const pair of ["），", "」（", "（「", "）, "].map((s) => s.trim())) {
        const w0 = renderer.measureText(pair[0], 16, 16, wt);
        const w1 = renderer.measureText(pair[1], 16, 16, wt);
        const wp = renderer.measureText(pair, 16, 16, wt);
        if (!(wp < w0 + w1 - wHanS * 0.35)) {
          throw Error(`Web full-width CJK pair ${pair} (w=${wt}) lost chws compression: got ${wp}, sum=${w0 + w1}`);
        }
      }
    }
  }
  renderer.configureFontSlot(16, "", 1.0, 0, 0);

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
    const i32 = [0, ver, 1 + strs.length, 22 + strs.length * 13, strs.length * 3, 4];
    for (let i = 0; i < strs.length; i++) {
      ops.push(2);
      const fid = i % 3 === 2 ? 1 : 0;
      const wt = i % 3 === 1 ? 700 : 400;
      data.push(4, 2 + i * 15, 1.0, 12.0, 0, 0, 0, 1, 0, 0, 128, 192, 0.0);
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

  // Continuous G2 corners (Scheme A1): Apple-matched silhouette, 0..90 deg 1px border width <= 0.01px,
  // exact 34/36px circle & H=48 R=24 pill fast path, and glitch-free dynamic height growth (48 -> 140).
  {
    const dpr = 4;
    const rw = 136, rh = 136, pw = rw * dpr, ph = rh * dpr;
    const R = 24.0;
    const cOps = [6, 1, 1];
    const cInts = [0, 50, 2, 44, 0, 4];
    const cData = new Float32Array([
      0,0,rw,rh, 0,0,1,1, 0,0, 0,0,rw,rh, 0,0,0,0,0,0,
      0,0,rw,rh, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,rw,rh,
      // 120x120 R=24 quad at (8,8) with 1px black border on white fill (room == 1.0)
      8,8,120,120, 1,1,1,1, 0,0,0,1, 1,1,1,1, R,0, 0,0,rw,rh,
    ]);
    renderer.present(cOps, cOps.length, cData, cData.length, cInts, cInts.length, [], 0, 0xffffffff, rw, rh, dpr);
    const buf = new Uint8Array(pw * ph * 4);
    gl.readPixels(0, 0, pw, ph, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const inkAt = (px, py) => 1.0 - buf[((ph - 1 - py) * pw + px) * 4] / 255.0;
    const bilin = (lx, ly) => {
      const fx = lx * dpr - 0.5, fy = ly * dpr - 0.5;
      const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
      return (1 - tx) * (1 - ty) * inkAt(ix, iy) + tx * (1 - ty) * inkAt(ix + 1, iy)
           + (1 - tx) * ty * inkAt(ix, iy + 1) + tx * ty * inkAt(ix + 1, iy + 1);
    };
    // 1) Contour separation from G1 at shoulder u = 21.33px (t=0.65: A1 v=0.459px vs G1 v=0.149px):
    //    Sample outer half-edge center y where ink crosses 0.5 from outside: must match A1 (8 + 0.459) within 0.08px.
    const sx = 128.0 - 21.33;
    let yA1 = 8.0;
    for (let y = 7.5; y <= 9.5; y += 0.01) {
      if (bilin(sx, y) >= 0.5) { yA1 = y; break; }
    }
    if (Math.abs(yA1 - (8.0 + 0.459)) > 0.08) {
      throw Error(`WebGL2 A1 shoulder contour mismatch at u=21.33px: got y=${yA1.toFixed(3)}, expected ~8.459 (G1 would be 8.149)`);
    }
    // 2) 0..90 deg 1px border width uniformity <= 0.01px along exact A1 normals
    const c = 0.94204524, Ra = 0.92, L = 1.52536758, p3y = 0.06958748;
    const ax = -1.26039433, bx = 0.51898590, cx = -0.13383420;
    const stripW = (lx0, ly0, inx, iny) => {
      const tx = -iny, ty = inx;
      let tot = 0.0;
      for (let k = 0; k < 8; k++) {
        const off = ((k - 3.5) / 8.0) * (Math.SQRT2 / dpr);
        let acc = 0.0;
        for (let s = -1.0; s <= 2.0001; s += 0.025) acc += bilin(lx0 + off * tx + s * inx, ly0 + off * ty + s * iny);
        tot += acc * 0.025;
      }
      return tot / 8.0;
    };
    const testNormals = [[2.0, 0.0, 0.0, -1.0]];
    for (const t of [0.4, 0.7]) {
      const u0 = L + t * (ax + t * (bx + t * cx)), v0 = p3y * t * t * t;
      const dxt = ax + t * (2 * bx + 3 * cx * t), dyt = 3 * p3y * t * t, spd = Math.hypot(dxt, dyt);
      testNormals.push([u0, v0, -dyt / spd, dxt / spd]);
    }
    for (const deg of [25, 35, 45]) {
      const th = deg * Math.PI / 180;
      testNormals.push([c - Ra * Math.sin(th), c - Ra * Math.cos(th), -Math.sin(th), -Math.cos(th)]);
    }
    for (const [u0, v0, nx, ny] of testNormals) {
      const w1 = stripW(128.0 - u0 * R, 8.0 + v0 * R, nx, -ny);
      const w2 = stripW(128.0 - v0 * R, 8.0 + u0 * R, ny, -nx);
      if (Math.abs(w1 - 1.0) > 0.01 || Math.abs(w2 - 1.0) > 0.01) {
        throw Error(`WebGL2 A1 1px border width error > 0.01px: w1=${w1.toFixed(5)} w2=${w2.toFixed(5)}`);
      }
    }

    // 3) Exact circle (34px, 36px) & single-line full pill (120x48, R=24) match FP64 analytical circle <= 1/255
    for (const [cid, bw, bh, br] of [[51, 34, 34, 17], [52, 36, 36, 18], [53, 120, 48, 24]]) {
      const cd = 2, crw = 136, crh = 64, cpw = crw * cd, cph = crh * cd;
      const dArr = new Float32Array([
        0,0,crw,crh, 0,0,1,1, 0,0, 0,0,crw,crh, 0,0,0,0,0,0,
        0,0,crw,crh, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,crw,crh,
        8,8,bw,bh, 0.9255,0.9255,0.9255,1, 0,0,0,0, 0,0,0,0, br,0, 0,0,crw,crh,
      ]);
      renderer.present([6, 1, 1], 3, dArr, dArr.length, [0, cid, 2, 44, 0, 4], 6, [], 0, 0xffffffff, crw, crh, cd);
      const cb = new Uint8Array(cpw * cph * 4);
      gl.readPixels(0, 0, cpw, cph, gl.RGBA, gl.UNSIGNED_BYTE, cb);
      const hx = bw * 0.5, hy = bh * 0.5, cx0 = 8 + hx, cy0 = 8 + hy;
      for (let py = 0; py < cph; py++) for (let px = 0; px < cpw; px++) {
        const lx = (px + 0.5) / cd, ly = (py + 0.5) / cd;
        const qx = Math.abs(lx - cx0) - hx + br, qy = Math.abs(ly - cy0) - hy + br;
        const sd = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - br;
        const cov = Math.max(0, Math.min(1, 0.5 - sd * cd));
        const exp = Math.round(255.0 * (1 - cov) + 0.9255 * 255.0 * cov);
        const got = cb[((cph - 1 - py) * cpw + px) * 4];
        if (Math.abs(got - exp) > 1) {
          throw Error(`WebGL2 exact circle/pill mismatch (${bw}x${bh} r=${br}) at (${px},${py}): got=${got} exp=${exp}`);
        }
      }
    }

    // 4) Dynamic height growth (48 -> 48.05 -> 56 -> 140, W=120, R=24): zero glitches, smooth border ink
    let prevInk = 0.0;
    for (const [idx, H] of [[60, 48.0], [61, 48.05], [62, 56.0], [63, 140.0]]) {
      const gd = 2, grw = 136, grh = 156, gpw = grw * gd, gph = grh * gd;
      const gArr = new Float32Array([
        0,0,grw,grh, 0,0,1,1, 0,0, 0,0,grw,grh, 0,0,0,0,0,0,
        0,0,grw,grh, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,grw,grh,
        8,8,120,H, 1,1,1,1, 0,0,0,1, 1,1,1,1, 24,0, 0,0,grw,grh,
      ]);
      renderer.present([6, 1, 1], 3, gArr, gArr.length, [0, idx, 2, 44, 0, 4], 6, [], 0, 0xffffffff, grw, grh, gd);
      const gb = new Uint8Array(gpw * gph * 4);
      gl.readPixels(0, 0, gpw, gph, gl.RGBA, gl.UNSIGNED_BYTE, gb);
      // Interior center must stay pure white (255), outer top row pure white (255), total ink monotonically increases
      const gPx = (x, y) => gb[((gph - 1 - y) * gpw + x) * 4];
      if (gPx(68 * gd, Math.round((8 + H * 0.5) * gd)) !== 255 || gPx(68 * gd, 7 * gd) !== 255) {
        throw Error(`WebGL2 dynamic height H=${H} corrupted interior/exterior`);
      }
      let inkSum = 0.0;
      for (let i = 0; i < gpw * gph; i++) inkSum += (255 - gb[i * 4]) / 255.0;
      const inkArea = inkSum / (gd * gd);
      if (prevInk > 0 && inkArea < prevInk - 0.1) {
        throw Error(`WebGL2 dynamic height H=${H} non-monotonic border ink: ${inkArea} < ${prevInk}`);
      }
      if (H === 48.05 && Math.abs(inkArea - prevInk) > 1.0) {
        throw Error(`WebGL2 dynamic height H=48->48.05 border ink spike: ${prevInk} -> ${inkArea}`);
      }
      prevInk = inkArea;
    }

    // 5) Consecutive dirty promoted layer (id >= 16) skips offscreen FBO rebake thrashing
    //    starting on consecutiveDirty >= 2, and resumes FBO caching cleanly once settled.
    const fb0 = renderer.fboBakes;
    for (let step = 0; step < 5; step++) {
      const xShift = step < 4 ? step * 2 : 6;
      const d = new Float32Array([
        0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
        0,0,64,64, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
        8,8,24,24, 0,0,1,0.5, 0,0, 0,0,64,64, 0,0,0,0,0,0,
        8+xShift,8,12,12, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
        14+xShift,14,12,12, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
      ]);
      const ver = step < 4 ? (100 + step) : 103;
      renderer.present([6,1,6,1,1], 5, d, d.length, [0,1,1,22,0,4, 24,ver,2,44,0,16], 12, [], 0, 0xffffffff, 64, 64, 1);
    }
    const fbDelta = renderer.fboBakes - fb0;
    // Frame 0 (base+layer=2), Frame 1 (layer dirty #1=1), Frames 2..3 (consecutiveDirty>=2 -> 0), Frame 4 (settled -> 1): total <= 4 (vs 6 without guard).
    if (fbDelta > 4) {
      throw Error(`WebGL2 promoted layer FBO thrash guard failed: fboBakes delta=${fbDelta}, expected <= 4`);
    }

    // 6) Nested scrollable container inside outer scroll overscan (`OP_SCROLL_CLIP`, op = 8):
    //    - Topbar (red) at y = 0..16, outer scroll viewport = (0, 16, 64, 48).
    //    - Nested scrollBox at y = 40..96 (straddling vpBot = 64 by 32px) with a green body (40..96)
    //      and a blue overflow quad above the nested clip (20..40) that MUST remain clipped.
    //    - Verify:
    //      (a) static frame shows green at y=50, white at y=30 (clipped by nested box), red at y=8;
    //      (b) zero-upload `presentCompScroll(deltaY=-36)` shifts nested box to y=4..60, showing green
    //          at y=50 (former y=86, NOT truncated!) and y=25 while clipping cleanly at topbar y=16 (red at y=8);
    //      (c) static frame with nested box straddling topbar (y=4..60) under OP_SCROLL_CLIP still clips at y=16.
    const ncOps = [6, 1, 8, 1, 1, 8];
    const ncF32 = new Float32Array([
      // OP_LAYER_DEF (base, id=0, 20 floats)
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      // OP_QUAD #1: red topbar y=0..16, clip=(0,0,64,64)
      0,0,64,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
      // OP_SCROLL_CLIP: outer scroll viewport (0,16,64,48)
      0,16,64,48,
      // OP_QUAD #2: blue out-of-nested-bounds quad y=20..40, nested clip=(8,40,48,56) -> must be clipped!
      8,20,48,20, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 8,40,48,56,
      // OP_QUAD #3: green nested scrollBox rows y=40..96, nested clip=(8,40,48,56) -> straddles vpBot=64!
      8,40,48,56, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 8,40,48,56,
      // OP_SCROLL_CLIP: close scope (0,0,0,0)
      0,0,0,0,
    ]);
    renderer.present(ncOps, ncOps.length, ncF32, ncF32.length, [0, 777, 5, 22 * 3 + 8, 0, 4], 6, [], 0, 0xffffffff, 64, 64, 1);
    const readPx = (x, y) => {
      const px = new Uint8Array(4);
      gl.readPixels(x, 63 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return [px[0], px[1], px[2]];
    };
    const eqRgb = (a, b) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;
    if (!eqRgb(readPx(20, 8), [255, 0, 0]) || !eqRgb(readPx(20, 30), [255, 255, 255]) || !eqRgb(readPx(20, 50), [0, 255, 0])) {
      throw Error(`OP_SCROLL_CLIP static frame mismatch: top=${readPx(20, 8)} mid=${readPx(20, 30)} bot=${readPx(20, 50)}`);
    }
    const okSc = renderer.presentCompScroll(0, 16, 64, 48, -36, 20, false);
    if (!okSc) throw Error("OP_SCROLL_CLIP presentCompScroll returned false");
    if (!eqRgb(readPx(20, 8), [255, 0, 0]) || !eqRgb(readPx(20, 25), [0, 255, 0]) || !eqRgb(readPx(20, 50), [0, 255, 0])) {
      throw Error(`OP_SCROLL_CLIP compScroll(-36) mismatch: top=${readPx(20, 8)} y25=${readPx(20, 25)} y50=${readPx(20, 50)}`);
    }
    // Static frame with nested clip straddling topbar (y=4..60) under OP_SCROLL_CLIP(0,16,64,48) must NOT bleed over topbar
    const ncF32Top = new Float32Array([
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      0,0,64,16, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
      0,16,64,48,
      8,4,48,56, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 8,4,48,56,
      0,0,0,0,
    ]);
    renderer.present([6, 1, 8, 1, 8], 5, ncF32Top, ncF32Top.length, [0, 778, 4, 22 * 2 + 8, 0, 4], 6, [], 0, 0xffffffff, 64, 64, 1);
    if (!eqRgb(readPx(20, 8), [255, 0, 0]) || !eqRgb(readPx(20, 30), [0, 255, 0])) {
      throw Error(`OP_SCROLL_CLIP static topbar clamp mismatch: top=${readPx(20, 8)} y30=${readPx(20, 30)}`);
    }

    // 7) Cached scrolled promoted layer (id >= 16 with baked by=1040, ty=-1000 -> live screen y=40..52)
    //    must sample elastic bands in LIVE screen space ((by + bh*0.5)*sc + ty + deltaY = 46 < cut 56 -> dy=-20),
    //    staying pixel-locked to its parent card (NOT falling into tailDy=-2 and dropping 18px behind!).
    const elOps = [6, 1, 6, 1];
    const elF32 = new Float32Array([
      // Base (id=0): blue card at y=36..56 inside scrollClip (0,16,64,48)
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      8,36,48,20, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,16,64,48,
      // Promoted child layer (id=32, flags=32=inScroll): baked at y=1040..1052 with doc-space clip (0,1000,64,200), ty=-1000 -> live screen y=40..52 (green)
      12,1040,40,12, 0,-1000,1,1, 0,0, 0,16,64,48, 0,0,0,0,0,0,
      12,1040,40,12, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,1000,64,200,
    ]);
    renderer.present(elOps, elOps.length, elF32, elF32.length, [0, 780, 1, 22, 0, 4, 32, 781, 1, 22, 0, 32], 12, [], 0, 0xffffffff, 64, 64, 1);
    const okEl = renderer.presentCompScroll(0, 16, 64, 48, 0, 20, false, { bands: new Float32Array([56, -20]), count: 1, tailDy: -2 });
    if (!okEl) throw Error("Elastic promoted layer presentCompScroll returned false");
    // Both blue card (36..56 -> 16..36) and green child (40..52 -> 20..32) must move by -20px together!
    if (!eqRgb(readPx(32, 26), [0, 255, 0]) || !eqRgb(readPx(32, 44), [255, 255, 255])) {
      throw Error(`Elastic scrolled promoted layer misaligned: y26=${readPx(32, 26)} (want green) y44=${readPx(32, 44)} (want white)`);
    }

    // 8) >16 GPU elastic bands (24 bands across multiple vec4 uniform groups) must sample accurately
    //    without capping at 16, keeping zero uploads.
    const band24 = new Float32Array(48);
    for (let i = 0; i < 24; i++) {
      band24[i * 2] = 10 + i * 2;        // cutY: 10, 12, ..., 56
      band24[i * 2 + 1] = (i === 20) ? -12 : 0; // band 20 (cut=50, i.e. y=48..50) shifts up by -12 -> y=36..38!
    }
    const b24Ops = [6, 1];
    const b24F32 = new Float32Array([
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      8,48,2,2, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
    ]);
    renderer.present(b24Ops, b24Ops.length, b24F32, b24F32.length, [0, 782, 1, 22, 0, 4], 6, [], 0, 0xffffffff, 64, 64, 1);
    const ok24 = renderer.presentCompScroll(0, 0, 64, 64, 0, 20, false, { bands: band24, count: 24, tailDy: -1 });
    if (!ok24) throw Error("24-band elastic presentCompScroll returned false");
    if (!eqRgb(readPx(9, 37), [255, 0, 0]) || !eqRgb(readPx(9, 49), [255, 255, 255])) {
      throw Error(`24-band GPU elastic shift failed: y37=${readPx(9, 37)} (want red) y49=${readPx(9, 49)} (want white)`);
    }

    // 9) Adjacent sibling promoted layer (bx == scR, flags = 128) and nested child promoted layer
    //    (flags = 32 | 128 inside scrollClip) must NOT hijack Base Layer 0 presentCompScroll.
    const adjOps = [6, 1, 1, 6, 1, 6, 1];
    const adjInts = [0, 790, 2, 44, 0, 4, 17, 790, 1, 22, 0, 128, 18, 790, 1, 22, 0, 32 | 128];
    const adjF32 = new Float32Array([
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      0,0,64,64, 0,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
      4,32,24,10, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,4,32,56,
      32,0,32,64, 0,0,1,1, 0,0, 32,0,32,64, 0,0,0,0,0,0,
      36,32,24,10, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 32,4,32,56,
      4,46,24,10, 0,0,1,1, 0,0, 0,4,32,56, 0,0,0,0,0,0,
      4,46,24,10, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,4,32,56,
    ]);
    renderer.present(adjOps, adjOps.length, adjF32, adjF32.length, adjInts, adjInts.length, [], 0, 0x000000ff, 64, 64, 1);
    if (!renderer.presentCompScroll(0, 4, 32, 56, -16, 10, false)) throw Error("Adjacent sibling Base compScroll failed");
    if (!eqRgb(readPx(16, 20), [255, 0, 0]) || !eqRgb(readPx(16, 36), [0, 0, 255]) || !eqRgb(readPx(48, 36), [0, 255, 0])) {
      throw Error(`Adjacent sibling hijacked Base scroll: base=${readPx(16, 20)} child=${readPx(16, 36)} sib=${readPx(48, 36)}`);
    }
    if (!renderer.presentCompScroll(32, 4, 32, 56, -12, 10, false)) throw Error("Adjacent sibling self compScroll failed");
    if (!eqRgb(readPx(48, 24), [0, 255, 0]) || !eqRgb(readPx(16, 36), [255, 0, 0])) {
      throw Error(`Adjacent sibling self scroll failed: sib=${readPx(48, 24)} base=${readPx(16, 36)}`);
    }

    // 10) Zero-distortion 1:1 item height + widened inter-item spacing + strict [scX, scY, scW, scH]
    //     clipping against fixed top header & bottom dock (Base + OP_SCROLL_CLIP overscan + promoted child)
    //     with ZERO VBO uploads during elastic frames.
    const readFull = () => {
      const fb = new Uint8Array(64 * 64 * 4);
      renderer.gl.readPixels(0, 0, 64, 64, renderer.gl.RGBA, renderer.gl.UNSIGNED_BYTE, fb);
      return (x, y) => {
        const o = ((63 - y) * 64 + x) * 4;
        return [fb[o], fb[o + 1], fb[o + 2]];
      };
    };
    const clOps = [6, 1, 1, 1, 1, 8, 1, 8, 6, 1];
    const clInts = [0, 795, 7, 22 * 5 + 8, 0, 4, 21, 795, 1, 22, 0, 32];
    const clF32 = new Float32Array([
      0,0,64,64, 0,0,1,1, 0,0, 0,0,64,64, 0,0,0,0,0,0,
      0,0,64,14, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,     // fixed blue top header (y=0..14)
      0,52,64,12, 0,0,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,    // fixed blue bottom dock (y=52..64)
      4,18,16,8, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,14,64,38,    // Base red item 0 (y=18..26, h=8)
      4,32,16,8, 1,0,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,14,64,38,    // Base red item 1 (y=32..40, h=8, rest gap=6)
      0,14,64,38,                                                // OP_SCROLL_CLIP open
      24,18,16,8, 1,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,    // Overscan yellow item with q.clip.y=0
      0,0,0,0,                                                   // OP_SCROLL_CLIP close
      44,18,16,8, 0,0,1,1, 0,0, 0,14,64,38, 0,0,0,0,0,0,        // Promoted child green item
      44,18,16,8, 0,1,0,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,64,64,
    ]);
    renderer.present(clOps, clOps.length, clF32, clF32.length, clInts, clInts.length, [], 0, 0xffffffff, 64, 64, 1);
    const uploadsBefore = renderer.baseUploads;
    // Top pull: item 0 shifts +2 (20..28), item 1 shifts +8 (40..48) -> heights remain 8px & gap widens 6px -> 12px!
    if (!renderer.presentCompScroll(0, 14, 64, 38, 0, 20, false, { bands: new Float32Array([29, 2]), count: 1, tailDy: 8 })) {
      throw Error("Elastic spacing presentCompScroll failed");
    }
    if (renderer.baseUploads !== uploadsBefore) throw Error("Elastic scroll must not re-upload Base VBO");
    const pxGap = readFull();
    let r0 = 0, r1 = 0, r0Last = -1, r1First = -1;
    for (let y = 14; y < 52; y++) {
      if (eqRgb(pxGap(10, y), [255, 0, 0])) {
        if (y < 34) { r0++; r0Last = y; }
        else { r1++; if (r1First < 0) r1First = y; }
      }
    }
    if (r0 !== 8 || r1 !== 8) throw Error(`Elastic item height distorted: r0=${r0} r1=${r1} (want 8, 8)`);
    if ((r1First - (r0Last + 1)) !== 12) throw Error(`Elastic gap did not widen cleanly: gap=${r1First - (r0Last + 1)} (want 12)`);

    // Pull upward -16px into top header (y=18..26 -> y=2..10): header y=0..13 MUST stay 100% pure blue!
    if (!renderer.presentCompScroll(0, 14, 64, 38, 0, 20, false, { bands: new Float32Array([29, -16]), count: 1, tailDy: -4 })) {
      throw Error("Elastic top-clip presentCompScroll failed");
    }
    const pxTop = readFull();
    for (let y = 0; y < 14; y++) {
      if (!eqRgb(pxTop(10, y), [0, 0, 255]) || !eqRgb(pxTop(30, y), [0, 0, 255]) || !eqRgb(pxTop(50, y), [0, 0, 255])) {
        throw Error(`Elastic overflowed into top header at y=${y}: red=${pxTop(10, y)} yel=${pxTop(30, y)} grn=${pxTop(50, y)}`);
      }
    }
    // Pull downward +40px into bottom dock (y=52..63): footer MUST stay 100% pure blue!
    if (!renderer.presentCompScroll(0, 14, 64, 38, 0, 20, false, { bands: new Float32Array([29, 40]), count: 1, tailDy: 40 })) {
      throw Error("Elastic bottom-clip presentCompScroll failed");
    }
    const pxBot = readFull();
    for (let y = 52; y < 64; y++) {
      if (!eqRgb(pxBot(10, y), [0, 0, 255]) || !eqRgb(pxBot(30, y), [0, 0, 255]) || !eqRgb(pxBot(50, y), [0, 0, 255])) {
        throw Error(`Elastic overflowed into bottom dock at y=${y}: red=${pxBot(10, y)} yel=${pxBot(30, y)} grn=${pxBot(50, y)}`);
      }
    }
  }

  // Letter-spacing (OP_TEXT float[12]) increases rendered ink span on WebGL2
  {
    const renderTracked = (ver, ls) => {
      const ops = [6, 1, 2];
      const data = new Float32Array([
        0,0,128,32, 0,0,1,1, 0,0, 0,0,128,32, 0,0,0,0,0,0,
        0,0,128,32, 1,1,1,1, 0,0,0,0, 0,0,0,0, 0,0, 0,0,128,32,
        4, 4, 1.0, 14.0, 0, 0, 0, 1, 0, 0, 128, 32, ls,
      ]);
      renderer.present(ops, ops.length, data, data.length, [0, ver, 2, 35, 3, 4, 0, 0, 600], 9, ["ABCD"], 1, 0xffffffff, 128, 32, 1);
      const px = new Uint8Array(128 * 32 * 4);
      gl.readPixels(0, 0, 128, 32, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let maxX = -1;
      for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) {
        const idx = ((31 - y) * 128 + x) * 4;
        if (px[idx] < 200) { if (x > maxX) maxX = x; }
      }
      return maxX;
    };
    const right0 = renderTracked(900, 0.0);
    const rightWide = renderTracked(901, 6.0);
    if (!(right0 > 20 && rightWide >= right0 + 14)) {
      throw Error(`OP_TEXT letterSpacing did not expand rendered span: right0=${right0} rightWide=${rightWide}`);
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
