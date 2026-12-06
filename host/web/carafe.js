// Carafe Web GPU Host (`host/web/carafe.js`)
//
// Zero-dependency ES Module executing Carafe's unified 4-primitive GPU DisplayList
// (`OP_QUAD` SDF rounded rects + independent 4-side borders, `OP_TEXT` Canvas2D RGBA8
// GPU Glyph Atlas with dual-page 4K LRU eviction, `OP_LINE` crisp strokes, `OP_IMAGE` async
// GPU textures with rounded SDF clip) in a SINGLE unified instanced WebGL2 Uber Shader
// (1 draw call + 1 bufferSubData per typical UI frame), driven by Sidra `wasm-gc` with
// rAF-coalesced 120Hz touch scroll + dt-normalized iOS physics inertia, draggable touch
// selection/caret handles, clipboard, `fetch`, `EventSource` SSE, timers, and CJK/iOS IME.

const FONT_FAMILIES = {
  0: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif',
  1: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
};

const SPECIAL_KEYS = new Set([
  "Tab", "Backspace", "Delete", "Enter", "Escape",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End",
]);
const CMD_KEYS = new Set(["a", "A", "c", "C", "x", "X", "v", "V", "z", "Z"]);

// Unified Uber Shader: renders quads, lines, dual-page glyph atlas runs, and OP_IMAGE
// in exact painter's order without switching WebGL2 programs or reallocating VBOs.
// a_extra.x = radius, a_extra.y = mode (0 = quad/SDF, 1 = atlas0, 2 = atlas1, 3 = image)
const UBER_VS = `#version 300 es
precision highp float;

uniform vec2 u_viewport;
uniform vec4 u_scrollClip;
uniform vec2 u_scrollShift;

layout(location = 0) in vec4 a_bounds;
layout(location = 1) in vec4 a_fill;
layout(location = 2) in vec4 a_borderColor;
layout(location = 3) in vec4 a_borders;
layout(location = 4) in vec2 a_extra;
layout(location = 5) in vec4 a_clip;

out vec2 v_localPos;
flat out vec2 v_size;
flat out vec4 v_fill;
flat out vec4 v_borderColor;
flat out vec4 v_borders;
flat out float v_radius;
flat out float v_mode;
out vec2 v_uv;

void main() {
  int vid = gl_VertexID;
  vec2 corner = vec2(float(vid & 1), float((vid >> 1) & 1));
  vec4 b = a_bounds;
  vec4 c = a_clip;
  float mode = a_extra.y;
  if (u_scrollClip.z > 0.0) {
    float scR = u_scrollClip.x + u_scrollClip.z;
    float scB = u_scrollClip.y + u_scrollClip.w;
    bool inScroll = (c.x >= u_scrollClip.x - 0.5)
                 && (c.y >= u_scrollClip.y - 0.5)
                 && (c.x + c.z <= scR + 0.5)
                 && (c.y + c.w <= scB + 0.5);
    if (inScroll) {
      bool isThumb = (mode < -0.5)
                  || ((mode < 0.5) && (b.z <= 5.0) && (b.x >= scR - 9.0) && (b.w >= 20.0));
      if (isThumb) {
        b.y = u_scrollShift.y;
      } else {
        b.y += u_scrollShift.x;
        if (c.y > u_scrollClip.y + 0.5 || (c.y + c.w) < scB - 0.5) {
          float ny0 = max(u_scrollClip.y, c.y + u_scrollShift.x);
          float ny1 = min(scB, c.y + c.w + u_scrollShift.x);
          c.y = ny0;
          c.w = max(0.0, ny1 - ny0);
        }
      }
    }
  }
  float pad = (mode < 0.5 && (a_extra.x > 0.001 || a_borderColor.a > 0.001)) ? 1.0 : 0.0;
  // Exact vertex-stage clip clamping: eliminates offscreen rasterization & fragment clip discard!
  vec2 visMin = max(b.xy - pad, c.xy);
  vec2 visMax = min(b.xy + b.zw + pad, c.xy + c.zw);
  if (c.z <= 0.0 || c.w <= 0.0 || visMin.x >= visMax.x || visMin.y >= visMax.y) {
    gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
    v_localPos = vec2(0.0);
    v_size = vec2(0.0);
    v_fill = vec4(0.0);
    v_borderColor = vec4(0.0);
    v_borders = vec4(0.0);
    v_radius = 0.0;
    v_mode = 0.0;
    v_uv = vec2(0.0);
    return;
  }
  vec2 p = mix(visMin, visMax, corner);
  vec2 ndc = vec2((p.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (p.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPos = p - b.xy;
  v_size = b.zw;
  v_fill = a_fill;
  v_borderColor = a_borderColor;
  v_borders = a_borders;
  v_radius = a_extra.x;
  v_mode = mode;
  vec2 uvT = (p - b.xy) / max(b.zw, vec2(0.00001));
  v_uv = mix(a_fill.xy, a_fill.zw, uvT);
}
`;

const UBER_FS = `#version 300 es
precision highp float;

uniform sampler2D u_atlas0;
uniform sampler2D u_atlas1;
uniform sampler2D u_image;
uniform float u_dpr;
uniform float u_textGamma;
uniform float u_bgLum;

in vec2 v_localPos;
flat in vec2 v_size;
flat in vec4 v_fill;
flat in vec4 v_borderColor;
flat in vec4 v_borders;
flat in float v_radius;
flat in float v_mode;
in vec2 v_uv;

out vec4 fragColor;

float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  float cr = clamp(r, 0.0, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + cr;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
}

void main() {
  if (v_mode < 0.5) {
    // Fast path for flat unrounded, unbordered quads (backgrounds, headers, dividers, highlights)
    if (v_radius <= 0.001 && v_borderColor.a <= 0.001) {
      float a = v_fill.a;
      fragColor = vec4(v_fill.rgb * a, a);
      return;
    }
    float aa = 0.65 / max(1.0, u_dpr);
    vec2 halfSz = v_size * 0.5;
    float outerD = sdRoundedBox(v_localPos - halfSz, halfSz, v_radius);
    float outerAlpha = 1.0 - smoothstep(-aa, aa, outerD);
    if (outerAlpha <= 0.001) discard;

    vec4 col = v_fill;
    float bT = v_borders.x, bR = v_borders.y, bB = v_borders.z, bL = v_borders.w;
    if (v_borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {
      // Zero-width sides push the inner box past the outer edge so the AA ramp
      // does not paint a faint half-pixel border line on sides that have none.
      vec2 innerMin = vec2(bL > 0.0 ? bL : -2.0, bT > 0.0 ? bT : -2.0);
      vec2 innerMax = v_size - vec2(bR > 0.0 ? bR : -2.0, bB > 0.0 ? bB : -2.0);
      vec2 innerSz = max(vec2(0.0), innerMax - innerMin);
      vec2 innerHalf = innerSz * 0.5;
      vec2 innerCenter = innerMin + innerHalf;
      float maxB = max(max(bT, bB), max(bL, bR));
      float innerR = max(0.0, v_radius - maxB);
      float innerD = sdRoundedBox(v_localPos - innerCenter, innerHalf, innerR);
      float borderMask = smoothstep(-aa, aa, innerD);
      col = mix(col, v_borderColor, borderMask);
    }
    float a = col.a * outerAlpha;
    fragColor = vec4(col.rgb * a, a);
    return;
  }

  vec4 c = (v_mode < 1.5) ? texture(u_atlas0, v_uv)
         : (v_mode < 2.5) ? texture(u_atlas1, v_uv)
         : texture(u_image, v_uv);
  if (v_mode < 2.5) {
    if (v_borders.x > 0.5 && u_textGamma > 1.01) {
      // Canvas2D #FFFFFF rasterization on Windows DirectWrite/Skia bakes white-on-black
      // gamma (a_w ~= cov^(1/gamma)), bloating antialiased edges when tinted dark over light.
      // Recover linear coverage and apply luminance-matched target gamma (1 - (1 - cov)^(1/gamma)).
      float aW = clamp(c.a, 0.0, 1.0);
      if (aW > 0.001 && aW < 0.999) {
        float cov = pow(aW, u_textGamma);
        float aB = 1.0 - pow(max(0.0, 1.0 - cov), 1.0 / u_textGamma);
        float fgLum = dot(v_borderColor.rgb, vec3(0.299, 0.587, 0.114));
        float darkWeight = (u_bgLum >= 0.5)
          ? (1.0 - smoothstep(0.72, 0.84, fgLum))
          : (1.0 - smoothstep(0.16, 0.28, fgLum));
        float aAdj = mix(aW, aB, darkWeight);
        c = vec4(aAdj);
      }
    }
    c *= vec4(v_borderColor.rgb * v_borderColor.a, v_borderColor.a);
  } else {
    c *= v_borderColor.a;
  }
  if (c.a <= 0.001) discard;

  if (v_radius > 0.001) {
    float aa = 0.65 / max(1.0, u_dpr);
    vec2 halfSz = v_size * 0.5;
    float d = sdRoundedBox(v_localPos - halfSz, halfSz, v_radius);
    float mask = 1.0 - smoothstep(-aa, aa, d);
    if (mask <= 0.001) discard;
    c *= mask;
  }
  fragColor = c;
}
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error("carafe shader compile error: " + gl.getShaderInfoLog(sh));
    }
    return sh;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error("carafe shader link error: " + gl.getProgramInfoLog(prog));
  }
  return prog;
}

const CSS_FONT_CACHE = new Map();
function cssFont(familyId, sizePx, weight) {
  const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
  const key = ((familyId & 7) << 21) | ((w & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
  let cached = CSS_FONT_CACHE.get(key);
  if (cached) return cached;
  const italic = familyId === 2 ? "italic " : "";
  const fam = FONT_FAMILIES[familyId === 1 ? 1 : 0] || FONT_FAMILIES[0];
  cached = `${italic}${w} ${sizePx}px ${fam}`;
  if (CSS_FONT_CACHE.size < 512) CSS_FONT_CACHE.set(key, cached);
  return cached;
}

function hasSurrogatePair(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDFFF) return true;
  }
  return false;
}

export class CarafeWebGLRenderer {
  constructor(canvas, onImageLoaded, opts) {
    this.canvas = canvas;
    this.onImageLoaded = onImageLoaded;
    const preserve = !!(opts && opts.preserveDrawingBuffer);
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: preserve,
      powerPreference: (opts && opts.powerPreference) || "low-power",
    });
    if (!gl) throw new Error("carafe: WebGL2 not available");
    this.gl = gl;

    this.uberProg = compileProgram(gl, UBER_VS, UBER_FS);
    this.uViewport = gl.getUniformLocation(this.uberProg, "u_viewport");
    this.uScrollClip = gl.getUniformLocation(this.uberProg, "u_scrollClip");
    this.uScrollShift = gl.getUniformLocation(this.uberProg, "u_scrollShift");
    this.uDpr = gl.getUniformLocation(this.uberProg, "u_dpr");
    this.uTextGamma = gl.getUniformLocation(this.uberProg, "u_textGamma");
    this.uBgLum = gl.getUniformLocation(this.uberProg, "u_bgLum");
    this.uAtlas0 = gl.getUniformLocation(this.uberProg, "u_atlas0");
    this.uAtlas1 = gl.getUniformLocation(this.uberProg, "u_atlas1");
    this.uImage = gl.getUniformLocation(this.uberProg, "u_image");

    const makeLayerVbo = (initFloats, usage) => {
      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, initFloats * 4, usage);
      const stride = 22 * 4;
      const setAttr = (loc, size, offFloats) => {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offFloats * 4);
        gl.vertexAttribDivisor(loc, 1);
      };
      setAttr(0, 4, 0);
      setAttr(1, 4, 4);
      setAttr(2, 4, 8);
      setAttr(3, 4, 12);
      setAttr(4, 2, 16);
      setAttr(5, 4, 18);
      gl.bindVertexArray(null);
      return { vao, vbo, capFloats: initFloats, attrOffset: 0 };
    };

    // Triple-buffered base-layer VBO ring (`rootId`, retained across overlay animations with O(1) OP_LAYER_META skip
    // and zero Safari/Metal GPU-CPU bufferSubData pipeline stalls on overscan refills)
    this.baseRing = [
      makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW),
      makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW),
      makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW),
    ];
    this.baseRingIdx = 0;
    this.baseSlot = this.baseRing[0];
    this.vao = this.baseSlot.vao;
    this.vbo = this.baseSlot.vbo;
    this.vboCapFloats = this.baseSlot.capFloats;
    this.buf = new Float32Array(this.baseSlot.capFloats);
    this.batches = [];
    this.lastCount = 0;
    this.cachedBaseGen = -1;
    this.cachedBaseAtlasGen = -1;

    // Triple-buffered overlay-layer VBO ring (zero GPU-CPU buffer contention during 60/120Hz animations)
    this.ovRing = [
      makeLayerVbo(22 * 256, gl.STREAM_DRAW),
      makeLayerVbo(22 * 256, gl.STREAM_DRAW),
      makeLayerVbo(22 * 256, gl.STREAM_DRAW),
    ];
    this.ovRingIdx = 0;
    this.ovBuf = new Float32Array(22 * 256);
    this.ovBatches = [];
    this.ovCount = 0;
    this.lastOvSlot = null;

    this.nextTexId = 1;
    this.lastBgColor = 0;
    this.lastW = 0;
    this.lastH = 0;
    this.lastDpr = 1;
    this.lastHadImages = false;

    // Dirty-tracked WebGL state to eliminate redundant per-frame driver calls
    this.glViewportW = -1;
    this.glViewportH = -1;
    this.glUniformW = -1;
    this.glUniformH = -1;
    this.glUniformDpr = -1;
    this.glClearBg = -1;
    this.glUniformBgLum = -1;
    const isWin = typeof navigator !== "undefined"
      && /Win/i.test(navigator.platform || navigator.userAgent || "");
    this.textGamma = isWin ? 1.8 : 1.0;
    this.glScrollActive = true;
    this.boundAtlas0 = null;
    this.boundAtlas1 = null;
    this.boundImg = null;

    // Perf telemetry counters (useful for benchmarks & diagnostics)
    this.baseCacheHits = 0;
    this.baseUploads = 0;
    this.ovUploads = 0;
    this.atlasRasterizations = 0;
    this.culledBatches = 0;

    // 1x1 dummy texture for unbound image slot (avoids WebGL2 sampler completeness warnings)
    this.dummyTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
    this.boundImg = this.dummyTex;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));

    // Dual-page 4096x4096 RGBA8 Glyph Atlas: allocate page 0 upfront and page 1 lazily on overflow (saves 64 MiB VRAM at startup)
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    this.atlasSize = Math.min(4096, maxTex);
    this.pages = [this.makeAtlasPage(0), null];
    this.activePage = 0;
    this.atlasGen = 1;
    this.atlasEvictions = 0;

    this.scratchCanvas = document.createElement("canvas");
    // Pre-allocate CPU-backed scratch canvas (`willReadFrequently: true`) to avoid WebKit
    // Metal/IOSurface synchronous pipeline flushes during texSubImage2D (~9x faster on Safari/iOS).
    this.scratchCanvas.width = 1536;
    this.scratchCanvas.height = 128;
    this.scratchCtx = this.scratchCanvas.getContext("2d", { willReadFrequently: true });
    this.measureCtx = document.createElement("canvas").getContext("2d");
    this.lastMeasureFont = "";

    // Two-level integer-keyed glyph caches: zero per-frame string allocations!
    this.monoStyleCache = new Map();
    this.emojiStyleCache = new Map();
    this.imgCache = new Map();
    this.cachedDpr = 0;

    // One-time static WebGL pipeline state
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.useProgram(this.uberProg);
    gl.uniform1i(this.uAtlas0, 0);
    gl.uniform1i(this.uAtlas1, 1);
    gl.uniform1i(this.uImage, 2);
    gl.uniform1f(this.uTextGamma, this.textGamma);
    gl.uniform1f(this.uBgLum, 1.0);
  }

  ensureCapacity(needed) {
    if (needed <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < needed) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.buf);
    this.buf = next;
  }

  ensureOvCapacity(needed) {
    if (needed <= this.ovBuf.length) return;
    let cap = this.ovBuf.length;
    while (cap < needed) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.ovBuf);
    this.ovBuf = next;
  }

  setSlotAttrBase(slot, baseInst) {
    if (slot.attrOffset === baseInst) return;
    slot.attrOffset = baseInst;
    const gl = this.gl;
    const stride = 22 * 4;
    const baseBytes = baseInst * stride;
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, baseBytes + 0);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, baseBytes + 16);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, baseBytes + 32);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, baseBytes + 48);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, baseBytes + 64);
    gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, baseBytes + 72);
  }

  bindAtlasTextures() {
    const gl = this.gl;
    const tex0 = this.pages[0].tex;
    const tex1 = this.pages[1] ? this.pages[1].tex : this.dummyTex;
    if (this.boundAtlas0 !== tex0) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex0);
      this.boundAtlas0 = tex0;
    }
    if (this.boundAtlas1 !== tex1) {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex1);
      this.boundAtlas1 = tex1;
    }
    if (this.boundImg === null) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
      this.boundImg = this.dummyTex;
    }
  }

  drawLayerBatches(slot, batches, scX = 0, scY = 0, scW = 0, scH = 0, shiftY = 0) {
    if (batches.length === 0) return;
    const gl = this.gl;
    gl.bindVertexArray(slot.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    const cullScroll = scW > 0 && scH > 0;
    const scR = scX + scW;
    const scB = scY + scH;

    for (let bi = 0; bi < batches.length; bi++) {
      const bt = batches[bi];
      if (bt.count <= 0) continue;
      if (cullScroll && !bt.hasThumb
        && bt.minClipX >= scX - 0.5 && bt.minClipY >= scY - 0.5
        && bt.maxClipR <= scR + 0.5 && bt.maxClipB <= scB + 0.5
        && (bt.maxY + shiftY < scY - 2.0 || bt.minY + shiftY > scB + 2.0)) {
        this.culledBatches += 1;
        continue;
      }
      const wantImg = bt.imgTex || this.dummyTex;
      if (wantImg !== this.boundImg) {
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, wantImg);
        this.boundImg = wantImg;
      }
      this.setSlotAttrBase(slot, bt.start);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP !== undefined ? gl.TRIANGLE_STRIP : gl.TRIANGLES, 0, gl.TRIANGLE_STRIP !== undefined ? 4 : 6, bt.count);
    }
  }

  drawBatches() {
    this.bindAtlasTextures();
    if (this.lastCount > 0 && this.batches.length > 0) {
      this.drawLayerBatches(this.baseSlot, this.batches);
    }
    if (this.lastOvSlot && this.ovCount > 0 && this.ovBatches.length > 0) {
      this.drawLayerBatches(this.lastOvSlot, this.ovBatches);
    }
  }

  makeAtlasPage(pageIdx = 0) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + pageIdx);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (pageIdx === 0) this.boundAtlas0 = tex;
    else this.boundAtlas1 = tex;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return { tex, shelfX: 2, shelfY: 2, shelfH: 0 };
  }

  clearAtlasPage(pageIdx, p) {
    if (!p) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + pageIdx);
    gl.bindTexture(gl.TEXTURE_2D, p.tex);
    if (pageIdx === 0) this.boundAtlas0 = p.tex;
    else this.boundAtlas1 = p.tex;
    // Zero-initialize the recycled 4K GPU texture so stale glyph pixels from a previous
    // generation can never bleed through GL_LINEAR filtering into new shelf gutters.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    p.shelfX = 2;
    p.shelfY = 2;
    p.shelfH = 0;
  }

  resetAllPages(dpr) {
    for (let i = 0; i < this.pages.length; i++) {
      if (this.pages[i]) this.clearAtlasPage(i, this.pages[i]);
    }
    this.activePage = 0;
    this.cachedDpr = dpr;
    this.monoStyleCache.clear();
    this.emojiStyleCache.clear();
    this.atlasGen += 1;
    this.cachedBaseGen = -1;
  }

  rotatePage() {
    const nextIdx = (this.activePage + 1) % this.pages.length;
    if (!this.pages[nextIdx]) {
      this.pages[nextIdx] = this.makeAtlasPage(nextIdx);
    } else {
      this.clearAtlasPage(nextIdx, this.pages[nextIdx]);
      this.atlasEvictions += 1;
    }
    const p = this.pages[nextIdx];
    const evictFrom = (outer) => {
      for (const sub of outer.values()) {
        for (const [k, v] of sub.entries()) {
          if (v.page === nextIdx) sub.delete(k);
        }
      }
    };
    evictFrom(this.monoStyleCache);
    evictFrom(this.emojiStyleCache);
    this.activePage = nextIdx;
    this.atlasGen += 1;
    this.cachedBaseGen = -1;
    return p;
  }

  measureText(text, familyId, sizePx, weight) {
    if (!text) return 0;
    const font = cssFont(familyId, sizePx, weight);
    if (this.lastMeasureFont !== font) {
      this.measureCtx.font = font;
      this.lastMeasureFont = font;
    }
    return this.measureCtx.measureText(text).width;
  }

  getImageEntry(url) {
    if (!url) return null;
    let entry = this.imgCache.get(url);
    if (entry) return entry;
    entry = { tex: null, width: 0, height: 0, loading: true };
    this.imgCache.set(url, entry);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const gl = this.gl;
      const tex = gl.createTexture();
      // Always upload OP_IMAGE textures on TEXTURE2 (`u_image`) and keep `boundImg` in sync
      // so async image loads never clobber TEXTURE0/TEXTURE1 (`u_atlas0`/`u_atlas1`) glyph atlases.
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      this.boundImg = tex;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      entry.tex = tex;
      entry.texId = this.nextTexId++;
      entry.width = img.naturalWidth || img.width;
      entry.height = img.naturalHeight || img.height;
      entry.loading = false;
      this.cachedBaseGen = -1;
      if (this.onImageLoaded) this.onImageLoaded(url, entry.width, entry.height);
    };
    img.onerror = () => { entry.loading = false; };
    img.src = url;
    return entry;
  }

  getAtlasEntry(str, fid, sizePx, weight, r, g, b, dpr) {
    if (!str) return null;
    if (this.cachedDpr === 0) {
      this.cachedDpr = dpr;
    } else if (Math.abs(dpr - this.cachedDpr) > 0.01) {
      this.resetAllPages(dpr);
    }
    const isColorEmoji = hasSurrogatePair(str);
    const styleKey = ((fid & 7) << 21) | ((weight & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    let sub;
    let lookupKey;
    if (!isColorEmoji) {
      sub = this.monoStyleCache.get(styleKey);
      if (!sub) {
        sub = new Map();
        this.monoStyleCache.set(styleKey, sub);
      }
      lookupKey = str;
    } else {
      const ri = Math.round(r * 255), gi = Math.round(g * 255), bi = Math.round(b * 255);
      const colorStyleKey = `${styleKey}:${ri},${gi},${bi}`;
      sub = this.emojiStyleCache.get(colorStyleKey);
      if (!sub) {
        sub = new Map();
        this.emojiStyleCache.set(colorStyleKey, sub);
      }
      lookupKey = str;
    }
    const hit = sub.get(lookupKey);
    if (hit) return hit;

    const font = cssFont(fid, sizePx, weight);
    if (this.lastMeasureFont !== font) {
      this.measureCtx.font = font;
      this.lastMeasureFont = font;
    }
    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
    const adv = this.measureCtx.measureText(str).width;
    const pxW = Math.max(1, Math.ceil((adv + 2) * dpr));
    const pxH = Math.max(1, Math.ceil((sizePx * 1.44 + 2) * dpr));
    const logicalW = pxW * invDpr;
    const logicalH = pxH * invDpr;
    if (pxW > this.atlasSize - 4 || pxH > this.atlasSize - 4) return null;

    let p = this.pages[this.activePage];
    if (p.shelfX + pxW + 2 >= this.atlasSize) {
      p.shelfX = 2;
      p.shelfY += p.shelfH + 2;
      p.shelfH = 0;
    }
    if (p.shelfY + pxH + 2 >= this.atlasSize) {
      p = this.rotatePage();
    }

    // Rasterize inside a 1-texel transparent gutter `[1..pxW, 1..pxH]` of `(pxW+2) x (pxH+2)`
    // and upload at `(shelfX - 1, shelfY - 1)` so GL_LINEAR edge taps always sample pure
    // transparent black (0,0,0,0) and never bleed from neighboring shelves or recycled pages.
    const padW = pxW + 2;
    const padH = pxH + 2;
    const sc = this.scratchCanvas;
    if (sc.width < padW) sc.width = padW;
    if (sc.height < padH) sc.height = padH;
    const ctx = this.scratchCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, padW, padH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(1, 1, pxW, pxH);
    ctx.clip();
    ctx.translate(1, 1);
    ctx.scale(dpr, dpr);
    ctx.font = font;
    if (!isColorEmoji) {
      ctx.fillStyle = "#FFFFFF";
    } else {
      const ri = Math.round(r * 255), gi = Math.round(g * 255), bi = Math.round(b * 255);
      ctx.fillStyle = `rgb(${ri},${gi},${bi})`;
    }
    const drawOffX = Math.max(1, Math.round(0.5 * dpr)) * invDpr;
    const drawOffY = Math.round(pxH * 0.5) * invDpr;
    ctx.textBaseline = "middle";
    ctx.fillText(str, drawOffX, drawOffY);
    ctx.restore();

    // Direct WebGL2 Canvas2D -> Texture sub-rect upload (zero getImageData CPU readback)
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + this.activePage);
    gl.bindTexture(gl.TEXTURE_2D, p.tex);
    if (this.activePage === 0) this.boundAtlas0 = p.tex;
    else this.boundAtlas1 = p.tex;
    gl.texSubImage2D(gl.TEXTURE_2D, 0, p.shelfX - 1, p.shelfY - 1, padW, padH, gl.RGBA, gl.UNSIGNED_BYTE, sc);
    this.atlasRasterizations += 1;

    const entry = {
      page: this.activePage,
      u0: p.shelfX / this.atlasSize,
      v0: p.shelfY / this.atlasSize,
      u1: (p.shelfX + pxW) / this.atlasSize,
      v1: (p.shelfY + pxH) / this.atlasSize,
      logicalW,
      logicalH,
      adv,
      tinted: !isColorEmoji,
    };
    p.shelfX += pxW + 2;
    if (pxH > p.shelfH) p.shelfH = pxH;
    sub.set(lookupKey, entry);
    return entry;
  }

  packOpRange(ops, startOi, endOi, f32s, f32Count, startFi, i32s, i32Count, startIi, strs, strCount, dpr, isOverlay) {
    const maxOps = Math.max(0, endOi - startOi);
    if (isOverlay) this.ensureOvCapacity(maxOps * 22);
    else this.ensureCapacity(maxOps * 22);
    let b = isOverlay ? this.ovBuf : this.buf;

    let len = 0;
    const batches = [];
    let curBatch = null;
    let hasAnyImage = false;
    const pushBatchInst = (imgTex, imgTexId) => {
      const instIdx = len / 22;
      const iy = b[len + 1];
      const ih = b[len + 3];
      const iw = b[len + 2];
      const mode = b[len + 17];
      const cx = b[len + 18];
      const cy = b[len + 19];
      const cr = cx + b[len + 20];
      const cb = cy + b[len + 21];
      const isThumb = (mode < -0.5) || ((mode < 0.5) && (iw <= 5.0) && (ih >= 20.0));
      if (!curBatch || (imgTex && curBatch.imgTex && curBatch.imgTex !== imgTex)) {
        curBatch = {
          start: instIdx,
          count: 1,
          imgTex: imgTex || null,
          imgTexId: imgTexId || 0,
          minY: iy,
          maxY: iy + ih,
          minClipX: cx,
          minClipY: cy,
          maxClipR: cr,
          maxClipB: cb,
          hasThumb: isThumb,
        };
        batches.push(curBatch);
      } else {
        if (imgTex && !curBatch.imgTex) {
          curBatch.imgTex = imgTex;
          curBatch.imgTexId = imgTexId || 0;
        }
        if (iy < curBatch.minY) curBatch.minY = iy;
        if (iy + ih > curBatch.maxY) curBatch.maxY = iy + ih;
        if (cx < curBatch.minClipX) curBatch.minClipX = cx;
        if (cy < curBatch.minClipY) curBatch.minClipY = cy;
        if (cr > curBatch.maxClipR) curBatch.maxClipR = cr;
        if (cb > curBatch.maxClipB) curBatch.maxClipB = cb;
        if (isThumb) curBatch.hasThumb = true;
        curBatch.count += 1;
      }
    };

    let fi = startFi, ii = startIi;
    for (let oi = startOi; oi < endOi; oi++) {
      const op = ops[oi];
      if (op === 1 && fi + 22 <= f32Count) {
        if (len + 22 > b.length) {
          if (isOverlay) { this.ensureOvCapacity(len + 22); b = this.ovBuf; }
          else { this.ensureCapacity(len + 22); b = this.buf; }
        }
        b[len + 0] = f32s[fi + 0];   b[len + 1] = f32s[fi + 1];   b[len + 2] = f32s[fi + 2];   b[len + 3] = f32s[fi + 3];
        b[len + 4] = f32s[fi + 4];   b[len + 5] = f32s[fi + 5];   b[len + 6] = f32s[fi + 6];   b[len + 7] = f32s[fi + 7];
        b[len + 8] = f32s[fi + 8];   b[len + 9] = f32s[fi + 9];   b[len + 10] = f32s[fi + 10]; b[len + 11] = f32s[fi + 11];
        b[len + 12] = f32s[fi + 12]; b[len + 13] = f32s[fi + 13]; b[len + 14] = f32s[fi + 14]; b[len + 15] = f32s[fi + 15];
        b[len + 16] = f32s[fi + 16]; b[len + 17] = f32s[fi + 17] < -0.5 ? -1.0 : 0.0;
        b[len + 18] = f32s[fi + 18]; b[len + 19] = f32s[fi + 19];
        b[len + 20] = f32s[fi + 20]; b[len + 21] = f32s[fi + 21];
        pushBatchInst(null, 0);
        len += 22;
        fi += 22;
      } else if (op === 2 && fi + 12 <= f32Count && ii + 3 <= i32Count) {
        const tx = f32s[fi + 0], ty = f32s[fi + 1];
        const tScale = f32s[fi + 2] > 0.001 ? f32s[fi + 2] : 1.0;
        const sz = f32s[fi + 3];
        const r = f32s[fi + 4], g = f32s[fi + 5], bl = f32s[fi + 6], a = f32s[fi + 7];
        const cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
        const sid = i32s[ii + 0], fid = i32s[ii + 1], wt = i32s[ii + 2];
        fi += 12;
        ii += 3;
        if (sid >= 0 && sid < strCount && a > 0.001) {
          const fullStr = strs[sid];
          const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
          const emitTextChunk = (chunk, drawX) => {
            const e = this.getAtlasEntry(chunk, fid, sz, wt, r, g, bl, dpr);
            if (!e) return 0;
            if (len + 22 > b.length) {
              if (isOverlay) { this.ensureOvCapacity(len + 22); b = this.ovBuf; }
              else { this.ensureCapacity(len + 22); b = this.buf; }
            }
            const snapX = tScale === 1.0 ? Math.round(drawX * dpr) * invDpr : drawX;
            const snapY = tScale === 1.0 ? Math.round(ty * dpr) * invDpr : ty;
            b[len + 0] = snapX; b[len + 1] = snapY; b[len + 2] = e.logicalW * tScale; b[len + 3] = e.logicalH * tScale;
            b[len + 4] = e.u0; b[len + 5] = e.v0; b[len + 6] = e.u1; b[len + 7] = e.v1;
            if (e.tinted) {
              b[len + 8] = r; b[len + 9] = g; b[len + 10] = bl; b[len + 11] = a;
            } else {
              b[len + 8] = 1.0; b[len + 9] = 1.0; b[len + 10] = 1.0; b[len + 11] = a;
            }
            b[len + 12] = e.tinted ? 1.0 : 0.0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
            b[len + 16] = 0.0;
            b[len + 17] = e.page === 0 ? 1.0 : 2.0; // mode 1 = atlas0, mode 2 = atlas1
            b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
            pushBatchInst(null, 0);
            len += 22;
            return e.adv;
          };
          // Only split ultra-long monochrome lines (>180 chars) so normal wrapped UI/chat lines stay
          // 1 cached atlas quad (zero refill upload storms or kerning seams) while >1364px lines never clip out.
          if (fullStr && fullStr.length > 180 && !hasSurrogatePair(fullStr)) {
            let pos = 0;
            let curX = tx;
            const flen = fullStr.length;
            while (pos < flen) {
              let end = Math.min(flen, pos + 120);
              if (end < flen) {
                const sp = fullStr.indexOf(" ", end);
                if (sp !== -1 && sp - pos <= 150) {
                  end = sp + 1;
                } else {
                  const prevSp = fullStr.lastIndexOf(" ", end);
                  if (prevSp > pos) end = prevSp + 1;
                }
              }
              if (end <= pos) end = Math.min(flen, pos + 120);
              const chunk = fullStr.slice(pos, end);
              const adv = emitTextChunk(chunk, curX);
              curX += adv * tScale;
              pos = end;
            }
          } else {
            emitTextChunk(fullStr, tx);
          }
        }
      } else if (op === 3 && fi + 13 <= f32Count) {
        if (len + 22 > b.length) {
          if (isOverlay) { this.ensureOvCapacity(len + 22); b = this.ovBuf; }
          else { this.ensureCapacity(len + 22); b = this.buf; }
        }
        const x1 = f32s[fi + 0], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
        const bx = Math.min(x1, x2), by = Math.min(y1, y2) - th * 0.5;
        const bw = Math.max(Math.abs(x2 - x1), th), bh = Math.max(Math.abs(y2 - y1), th);
        b[len + 0] = bx; b[len + 1] = by; b[len + 2] = bw; b[len + 3] = bh;
        b[len + 4] = f32s[fi + 5]; b[len + 5] = f32s[fi + 6]; b[len + 6] = f32s[fi + 7]; b[len + 7] = f32s[fi + 8];
        b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = 0;
        b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
        b[len + 16] = 0; b[len + 17] = 0;
        b[len + 18] = f32s[fi + 9]; b[len + 19] = f32s[fi + 10]; b[len + 20] = f32s[fi + 11]; b[len + 21] = f32s[fi + 12];
        pushBatchInst(null, 0);
        len += 22;
        fi += 13;
      } else if (op === 4 && fi + 10 <= f32Count && ii + 2 <= i32Count) {
        if (len + 22 > b.length) {
          if (isOverlay) { this.ensureOvCapacity(len + 22); b = this.ovBuf; }
          else { this.ensureCapacity(len + 22); b = this.buf; }
        }
        const ix = f32s[fi + 0], iy = f32s[fi + 1], iw = f32s[fi + 2], ih = f32s[fi + 3];
        const rad = f32s[fi + 4], alpha = f32s[fi + 5];
        const cx = f32s[fi + 6], cy = f32s[fi + 7], cw = f32s[fi + 8], ch = f32s[fi + 9];
        const uid = i32s[ii + 0], fit = i32s[ii + 1];
        fi += 10;
        ii += 2;
        if (uid >= 0 && uid < strCount && alpha > 0.001) {
          const ie = this.getImageEntry(strs[uid]);
          if (ie && ie.tex && ie.width > 0 && ie.height > 0) {
            hasAnyImage = true;
            let dx = ix, dy = iy, dw = iw, dh = ih;
            let u0 = 0, v0 = 0, u1 = 1, v1 = 1;
            const srcAsp = ie.width / ie.height;
            const dstAsp = ih > 0 ? iw / ih : 1;
            if (fit === 0) {
              if (srcAsp > dstAsp) { dh = iw / srcAsp; dy = iy + (ih - dh) * 0.5; }
              else { dw = ih * srcAsp; dx = ix + (iw - dw) * 0.5; }
            } else if (fit === 1) {
              if (srcAsp > dstAsp) { const k = dstAsp / srcAsp; u0 = (1 - k) * 0.5; u1 = 1 - u0; }
              else { const k = srcAsp / dstAsp; v0 = (1 - k) * 0.5; v1 = 1 - v0; }
            }
            b[len + 0] = dx; b[len + 1] = dy; b[len + 2] = dw; b[len + 3] = dh;
            b[len + 4] = u0; b[len + 5] = v0; b[len + 6] = u1; b[len + 7] = v1;
            b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = alpha;
            b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
            b[len + 16] = rad;
            b[len + 17] = 3.0; // mode 3 = OP_IMAGE
            b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
            pushBatchInst(ie.tex, ie.texId || 0);
            len += 22;
          }
        }
      } else if (op === 5 && ii + 4 <= i32Count) {
        ii += 4;
      }
    }
    return { len, batches, hasAnyImage, fi, ii };
  }

  uploadSlot(slot, srcBuf, len, usage) {
    if (len <= 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    if (len > slot.capFloats) {
      slot.capFloats = srcBuf.length;
      gl.bufferData(gl.ARRAY_BUFFER, srcBuf.byteLength, usage);
    }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, srcBuf, 0, len);
  }

  present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr) {
    const gl = this.gl;
    const pxW = Math.max(1, Math.round(w * dpr));
    const pxH = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== pxW) this.canvas.width = pxW;
    if (this.canvas.height !== pxH) this.canvas.height = pxH;
    if (this.glViewportW !== pxW || this.glViewportH !== pxH) {
      gl.viewport(0, 0, pxW, pxH);
      this.glViewportW = pxW;
      this.glViewportH = pxH;
    }

    const u = bgColor >>> 0;
    if (this.glClearBg !== u) {
      const br = ((u >>> 24) & 255) / 255;
      const bg = ((u >>> 16) & 255) / 255;
      const bb = ((u >>> 8) & 255) / 255;
      gl.clearColor(br, bg, bb, (u & 255) / 255);
      this.glClearBg = u;
      const bgLum = br * 0.299 + bg * 0.587 + bb * 0.114;
      if (Math.abs(this.glUniformBgLum - bgLum) > 0.001) {
        gl.uniform1f(this.uBgLum, bgLum);
        this.glUniformBgLum = bgLum;
      }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);

    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
    const vpW = pxW * invDpr;
    const vpH = pxH * invDpr;
    if (this.glUniformW !== vpW || this.glUniformH !== vpH) {
      gl.uniform2f(this.uViewport, vpW, vpH);
      this.glUniformW = vpW;
      this.glUniformH = vpH;
    }
    if (this.glUniformDpr !== dpr) {
      gl.uniform1f(this.uDpr, dpr);
      this.glUniformDpr = dpr;
    }
    if (this.glScrollActive) {
      gl.uniform4f(this.uScrollClip, 0.0, 0.0, 0.0, 0.0);
      gl.uniform2f(this.uScrollShift, 0.0, 0.0);
      this.glScrollActive = false;
    }

    const hasMeta = opCount > 0 && ops[0] === 5 && i32Count >= 4;
    let startOi = 0, startFi = 0, startIi = 0;
    let baseGen = 0, baseOpEnd = opCount, baseF32End = f32Count, baseI32End = i32Count;
    if (hasMeta) {
      baseGen = i32s[0];
      baseOpEnd = Math.min(opCount, Math.max(1, i32s[1]));
      baseF32End = Math.min(f32Count, Math.max(0, i32s[2]));
      baseI32End = Math.min(i32Count, Math.max(4, i32s[3]));
      startOi = 1;
      startIi = 4;
    }

    const baseHit = hasMeta
      && baseGen === this.cachedBaseGen
      && this.atlasGen === this.cachedBaseAtlasGen
      && w === this.lastW && h === this.lastH && dpr === this.lastDpr;

    let ovStartOi, ovStartFi, ovStartIi;
    if (baseHit) {
      this.baseCacheHits += 1;
      ovStartOi = baseOpEnd;
      ovStartFi = baseF32End;
      ovStartIi = baseI32End;
    } else {
      const preBaseEvictions = this.atlasEvictions;
      let baseRes = this.packOpRange(
        ops, startOi, baseOpEnd, f32s, f32Count, startFi, i32s, i32Count, startIi, strs, strCount, dpr, false
      );
      // If packing base glyphs evicted & cleared an existing atlas page mid-frame,
      // re-pack once so earlier ops in this frame do not keep UVs pointing at the cleared page.
      if (this.atlasEvictions !== preBaseEvictions) {
        baseRes = this.packOpRange(
          ops, startOi, baseOpEnd, f32s, f32Count, startFi, i32s, i32Count, startIi, strs, strCount, dpr, false
        );
      }
      this.lastHadImages = baseRes.hasAnyImage;
      this.lastCount = baseRes.len / 22;
      this.batches = baseRes.batches;
      this.baseRingIdx = (this.baseRingIdx + 1) % this.baseRing.length;
      this.baseSlot = this.baseRing[this.baseRingIdx];
      this.vao = this.baseSlot.vao;
      this.vbo = this.baseSlot.vbo;
      this.uploadSlot(this.baseSlot, this.buf, baseRes.len, gl.DYNAMIC_DRAW);
      this.vboCapFloats = this.baseSlot.capFloats;
      this.baseUploads += 1;
      this.cachedBaseGen = hasMeta ? baseGen : -1;
      this.cachedBaseAtlasGen = this.atlasGen;
      ovStartOi = baseOpEnd;
      ovStartFi = baseRes.fi;
      ovStartIi = baseRes.ii;
    }

    let ovSlot = null;
    if (ovStartOi < opCount) {
      const preOvAtlasGen = this.atlasGen;
      const preOvEvictions = this.atlasEvictions;
      let ovRes = this.packOpRange(
        ops, ovStartOi, opCount, f32s, f32Count, ovStartFi, i32s, i32Count, ovStartIi, strs, strCount, dpr, true
      );
      // Only re-pack base if packing overlay glyphs actually EVICTED an existing atlas page
      // (lazy creation of page 1 does not invalidate any page-0 UVs).
      if (this.atlasEvictions !== preOvEvictions) {
        const baseRes = this.packOpRange(
          ops, startOi, baseOpEnd, f32s, f32Count, startFi, i32s, i32Count, startIi, strs, strCount, dpr, false
        );
        this.lastHadImages = baseRes.hasAnyImage;
        this.lastCount = baseRes.len / 22;
        this.batches = baseRes.batches;
        this.baseRingIdx = (this.baseRingIdx + 1) % this.baseRing.length;
        this.baseSlot = this.baseRing[this.baseRingIdx];
        this.vao = this.baseSlot.vao;
        this.vbo = this.baseSlot.vbo;
        this.uploadSlot(this.baseSlot, this.buf, baseRes.len, gl.DYNAMIC_DRAW);
        this.vboCapFloats = this.baseSlot.capFloats;
        this.baseUploads += 1;
        this.cachedBaseGen = hasMeta ? baseGen : -1;
        this.cachedBaseAtlasGen = this.atlasGen;
        ovRes = this.packOpRange(
          ops, ovStartOi, opCount, f32s, f32Count, ovStartFi, i32s, i32Count, ovStartIi, strs, strCount, dpr, true
        );
      }
      this.ovCount = ovRes.len / 22;
      this.ovBatches = ovRes.batches;
      if (ovRes.len > 0) {
        this.ovRingIdx = (this.ovRingIdx + 1) % this.ovRing.length;
        ovSlot = this.ovRing[this.ovRingIdx];
        this.uploadSlot(ovSlot, this.ovBuf, ovRes.len, gl.STREAM_DRAW);
        this.ovUploads += 1;
      }
    } else {
      this.ovCount = 0;
      this.ovBatches = [];
    }
    this.lastOvSlot = ovSlot;

    this.lastBgColor = bgColor;
    this.lastW = w;
    this.lastH = h;
    this.lastDpr = dpr;

    this.bindAtlasTextures();
    if (this.lastCount > 0) {
      this.drawLayerBatches(this.baseSlot, this.batches);
    }
    if (ovSlot && this.ovCount > 0) {
      this.drawLayerBatches(ovSlot, this.ovBatches);
    }
  }

  canCompScroll(inOverlay = false) {
    if (inOverlay) {
      return !!(this.lastOvSlot && this.ovCount > 0 && this.ovBatches.length > 0);
    }
    return this.lastCount > 0 && this.batches.length > 0;
  }

  // Zero-Wasm, Zero-Copy, Zero-BufferUpload GPU vertex-shader uniform scroll frame
  // (multi-batch `OP_IMAGE` safe + two-layer base/overlay isolation so overlay drawers/modals
  // never vanish during drag and scroll shifts only apply to the active layer)!
  presentCompScroll(
    clipX, clipY, clipW, clipH,
    deltaY, curScrollY, maxScrollY,
    innerY, innerH, contentH,
    hideThumb = false,
    inOverlay = false
  ) {
    const hasBase = this.lastCount > 0 && this.batches.length > 0;
    const hasOv = !!(this.lastOvSlot && this.ovCount > 0 && this.ovBatches.length > 0);
    if (inOverlay ? !hasOv : !hasBase) return false;
    const w = this.lastW, h = this.lastH, dpr = this.lastDpr;

    let thumbY = -9999.0;
    if (!hideThumb) {
      const ratio = Math.max(0.08, Math.min(1.0, innerH / Math.max(1.0, contentH)));
      const thumbH = Math.max(24.0, innerH * ratio);
      const frac = maxScrollY > 0 ? Math.max(0.0, Math.min(1.0, curScrollY / maxScrollY)) : 0.0;
      thumbY = Math.max(-100.0, innerY + frac * (innerH - thumbH));
    }

    // Physical-pixel snapping eliminates subpixel shimmer on 1px hairlines & glyphs at DPR 2x/3x
    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
    const snappedDeltaY = Math.round(deltaY * dpr) * invDpr;
    const snappedThumbY = thumbY > -9000.0 ? (Math.round(thumbY * dpr) * invDpr) : thumbY;

    // Always emit clear + instanced draw (never skip a WebGL2 preserveDrawingBuffer:false rAF frame).
    const gl = this.gl;
    const pxW = Math.max(1, Math.round(w * dpr));
    const pxH = Math.max(1, Math.round(h * dpr));
    if (this.glViewportW !== pxW || this.glViewportH !== pxH) {
      gl.viewport(0, 0, pxW, pxH);
      this.glViewportW = pxW;
      this.glViewportH = pxH;
    }

    const u = this.lastBgColor >>> 0;
    if (this.glClearBg !== u) {
      const br = ((u >>> 24) & 255) / 255;
      const bg = ((u >>> 16) & 255) / 255;
      const bb = ((u >>> 8) & 255) / 255;
      gl.clearColor(br, bg, bb, (u & 255) / 255);
      this.glClearBg = u;
      const bgLum = br * 0.299 + bg * 0.587 + bb * 0.114;
      if (Math.abs(this.glUniformBgLum - bgLum) > 0.001) {
        gl.uniform1f(this.uBgLum, bgLum);
        this.glUniformBgLum = bgLum;
      }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);

    const vpW = pxW * invDpr;
    const vpH = pxH * invDpr;
    if (this.glUniformW !== vpW || this.glUniformH !== vpH) {
      gl.uniform2f(this.uViewport, vpW, vpH);
      this.glUniformW = vpW;
      this.glUniformH = vpH;
    }
    if (this.glUniformDpr !== dpr) {
      gl.uniform1f(this.uDpr, dpr);
      this.glUniformDpr = dpr;
    }

    this.bindAtlasTextures();
    if (inOverlay) {
      if (hasBase) {
        if (this.glScrollActive) {
          gl.uniform4f(this.uScrollClip, 0.0, 0.0, 0.0, 0.0);
          gl.uniform2f(this.uScrollShift, 0.0, 0.0);
          this.glScrollActive = false;
        }
        this.drawLayerBatches(this.baseSlot, this.batches);
      }
      gl.uniform4f(this.uScrollClip, clipX, clipY, clipW, clipH);
      gl.uniform2f(this.uScrollShift, snappedDeltaY, snappedThumbY);
      this.glScrollActive = true;
      this.drawLayerBatches(this.lastOvSlot, this.ovBatches, clipX, clipY, clipW, clipH, snappedDeltaY);
    } else {
      gl.uniform4f(this.uScrollClip, clipX, clipY, clipW, clipH);
      gl.uniform2f(this.uScrollShift, snappedDeltaY, snappedThumbY);
      this.glScrollActive = true;
      this.drawLayerBatches(this.baseSlot, this.batches, clipX, clipY, clipW, clipH, snappedDeltaY);
      if (hasOv) {
        gl.uniform4f(this.uScrollClip, 0.0, 0.0, 0.0, 0.0);
        gl.uniform2f(this.uScrollShift, 0.0, 0.0);
        this.glScrollActive = false;
        this.drawLayerBatches(this.lastOvSlot, this.ovBatches);
      }
    }
    return true;
  }

  dispose() {
    const gl = this.gl;
    if (!gl) return;
    try {
      for (const slot of this.baseRing) {
        if (slot.vao && typeof gl.deleteVertexArray === "function") gl.deleteVertexArray(slot.vao);
        if (slot.vbo && typeof gl.deleteBuffer === "function") gl.deleteBuffer(slot.vbo);
      }
      for (const slot of this.ovRing) {
        if (slot.vao && typeof gl.deleteVertexArray === "function") gl.deleteVertexArray(slot.vao);
        if (slot.vbo && typeof gl.deleteBuffer === "function") gl.deleteBuffer(slot.vbo);
      }
      for (const p of this.pages) {
        if (p && p.tex && typeof gl.deleteTexture === "function") gl.deleteTexture(p.tex);
      }
      if (this.dummyTex && typeof gl.deleteTexture === "function") gl.deleteTexture(this.dummyTex);
      for (const entry of this.imgCache.values()) {
        if (entry && entry.tex && typeof gl.deleteTexture === "function") gl.deleteTexture(entry.tex);
      }
      this.imgCache.clear();
      if (this.uberProg && typeof gl.deleteProgram === "function") gl.deleteProgram(this.uberProg);
    } catch (_) {}
  }
}

export function openSseStream(url, handlers, fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = new AbortController();
  let closed = false;

  const emitEvent = (evType, payload) => {
    if (!closed && handlers && typeof handlers.onEvent === "function") {
      handlers.onEvent(evType || "message", payload);
    }
  };
  const emitError = (msg) => {
    if (!closed && handlers && typeof handlers.onError === "function") {
      handlers.onError(msg);
    }
  };

  (async () => {
    try {
      const res = await doFetch(url, {
        method: "GET",
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        signal: ctrl.signal,
      });
      if (closed) return;
      if (!res.ok) {
        emitError(`HTTP ${res.status}`);
        return;
      }
      if (!res.body || typeof res.body.getReader !== "function") {
        emitError("sse stream unavailable");
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      let curEvent = "message";
      let curData = [];

      const flushEvent = () => {
        if (curData.length > 0) {
          const ev = curEvent || "message";
          const payload = curData.join("\n");
          curEvent = "message";
          curData = [];
          emitEvent(ev, payload);
        } else {
          curEvent = "message";
        }
      };

      const processLine = (rawLine) => {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) {
          flushEvent();
          return;
        }
        if (line.startsWith(":")) return;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) value = value.slice(1);
        if (field === "event") {
          curEvent = value.trim() || "message";
        } else if (field === "data") {
          curData.push(value);
        }
      };

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          processLine(line);
          if (closed) break;
        }
      }
      if (!closed) {
        buf += decoder.decode();
        if (buf.length > 0) processLine(buf);
        flushEvent();
        emitError("sse closed");
      }
    } catch (err) {
      if (!closed && (!err || err.name !== "AbortError")) {
        emitError(String(err || "sse error"));
      }
    }
  })();

  return {
    close() {
      if (closed) return;
      closed = true;
      try { ctrl.abort(); } catch (_) {}
    },
  };
}

export async function mountCarafe(canvas, glueUrl, opts) {
  const cleanups = [];
  const addEvt = (target, type, fn, evOpts) => {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, fn, evOpts);
    cleanups.push(() => {
      try { target.removeEventListener(type, fn, evOpts); } catch (_) {}
    });
  };
  let disposed = false;

  // Default viewport & touch shell styles (auto-injected unless `opts.injectShellStyles === false`)
  let shellStyleEl = null;
  if (!(opts && opts.injectShellStyles === false)) {
    const isFullscreenBodyCanvas = canvas.parentElement === document.body;
    if (isFullscreenBodyCanvas && document.head && typeof document.createElement === "function") {
      const existing = typeof document.getElementById === "function"
        ? document.getElementById("carafe-shell-styles")
        : null;
      if (!existing) {
        const st = document.createElement("style");
        st.id = "carafe-shell-styles";
        st.textContent = [
          ":root {",
          "  --carafe-sat: env(safe-area-inset-top, 0px);",
          "  --carafe-sar: env(safe-area-inset-right, 0px);",
          "  --carafe-sab: env(safe-area-inset-bottom, 0px);",
          "  --carafe-sal: env(safe-area-inset-left, 0px);",
          "}",
          "html, body {",
          "  margin: 0; padding: 0; width: 100%; height: 100%; height: 100dvh;",
          "  overflow: hidden; overscroll-behavior: none; overscroll-behavior-x: none;",
          "  user-select: none; -webkit-user-select: none;",
          "  -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent;",
          "}",
          "input.carafe-file-trigger::-webkit-file-upload-button,",
          "input.carafe-file-trigger::file-selector-button {",
          "  width: 100%; height: 100%; margin: 0; padding: 0; border: 0; opacity: 0; cursor: pointer;",
          "}",
        ].join("\n");
        document.head.appendChild(st);
        shellStyleEl = st;
      }
    }
    if (isFullscreenBodyCanvas) {
      Object.assign(canvas.style, {
        position: "fixed",
        inset: "0",
        display: "block",
        width: "100%",
        height: "100dvh",
      });
    } else {
      canvas.style.display = canvas.style.display || "block";
    }
  }

  // Prevent native browser DOM selection / iOS callout / tap flash on the canvas itself
  Object.assign(canvas.style, {
    userSelect: "none",
    webkitUserSelect: "none",
    webkitTouchCallout: "none",
    webkitTapHighlightColor: "transparent",
    touchAction: "none",
    overscrollBehavior: "none",
    overscrollBehaviorX: "none",
  });
  addEvt(canvas, "selectstart", (ev) => ev.preventDefault());
  addEvt(canvas, "mousedown", (ev) => ev.preventDefault());
  addEvt(canvas, "contextmenu", (ev) => ev.preventDefault());

  let api = null;
  let rafScheduled = false;
  let rafId = 0;
  let isHidden = typeof document !== "undefined" && !!document.hidden;
  let dirtyWhileHidden = false;
  let metricsDirty = false;
  let pendingHover = null;
  let pendingDrag = null;
  let rectLeft = 0;
  let rectTop = 0;
  let curW = canvas.clientWidth || window.innerWidth;
  let curH = canvas.clientHeight || window.innerHeight;
  let curDpr = window.devicePixelRatio || 1;
  let composing = false;
  let lastPreedit = "";
  let lastNonEmptyPreedit = "";
  let compositionClearedByDelete = false;
  let lastCompCommitText = "";
  let lastCompCommitTs = -1e9;
  let lastInputCommitText = "";
  let lastInputCommitTs = -1e9;
  let lastKeydownBackspaceTs = -1e9;
  let lastBeforeInputBackspaceTs = -1e9;
  let lastKeydownDeleteTs = -1e9;
  let lastBeforeInputDeleteTs = -1e9;
  let lastKeydownEnterTs = -1e9;
  let lastBeforeInputEnterTs = -1e9;
  let lastComposingBackspaceTs = -1e9;
  let lastSentinelResetTs = -1e9;
  let lastTouchEventTs = -1e9;
  let pointerDown = false;
  let pendingTouch = null;
  let isTouchFocused = false;
  let resettingSentinel = false;
  let syncingIme = false;
  let mirrorText = "";
  let mirrorStart = 0;
  let mirrorEnd = 0;
  let lastWasmText = "";
  let lastWasmStart = 0;
  let lastWasmEnd = 0;
  let compPrefix = "";
  let compSuffix = "";
  let lastSyncedBgColor = -1;
  let comp = null; // Active zero-upload GPU vertex-shader compositor scroll session
  let carriedVbo = null; // Preserved VBO scrollY across consecutive swipe catches without synchronous repaint
  let scrollRaf = 0; // Unified vsync-locked drag + inertia + wheel loop (zero frame drops!)
  let wheelSettleTimer = null; // Debounced Wasm sync after desktop trackpad/wheel burst settles
  let deferredRedrawWhileScrolling = false; // Defers decorative animations/SSE paints while GPU scroll is in flight
  let frameDtMs = 16.67; // Adaptive display frame interval (auto-converges to ~8.33ms on 120Hz ProMotion)
  let caughtInertiaVelY = 0; // Preserved velocity when user catches flying inertia for iOS same-direction stacking
  let caughtInertiaTs = 0;

  const isCompScrollInFlight = () =>
    !!(comp && (comp.moved || comp.phase === "inertia" || comp.phase === "wheel"));

  const isCoarseTouch = (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches)
    || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0 && /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || ""));

  if (isCoarseTouch) frameDtMs = 8.33;

  const cssRgbaFromU32 = (c) => {
    const u = c >>> 0;
    return `rgba(${(u >>> 24) & 255},${(u >>> 16) & 255},${(u >>> 8) & 255},${((u & 255) / 255).toFixed(3)})`;
  };

  const rubberBand = (over, dim) => {
    const d = Math.max(120, dim || 600);
    return (over * 0.55 * d) / (d + 0.55 * Math.abs(over));
  };

  const clearWheelSettleTimer = () => {
    if (wheelSettleTimer) {
      clearTimeout(wheelSettleTimer);
      wheelSettleTimer = null;
    }
  };

  const stopScrollLoop = () => {
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
  };

  const syncScrollOffsetToWasm = (c, clamped) => {
    const delta = clamped - c.wasmScrollY;
    if (Math.abs(delta) <= 0.01) return;
    if (typeof api.carafe_scroll_set_y === "function") {
      api.carafe_scroll_set_y(c.nodeId, clamped);
    } else {
      api.carafe_scroll_wheel(c.anchorX, c.anchorY, 0, delta);
    }
    c.wasmScrollY = clamped;
  };

  const flushCompScroll = (doRepaint, preserveVbo) => {
    clearWheelSettleTimer();
    stopScrollLoop();
    if (!comp || !api) return;
    const c = comp;
    comp = null;
    const clamped = Math.max(0, Math.min(c.maxScrollY, c.curScrollY));
    syncScrollOffsetToWasm(c, clamped);
    if (doRepaint) {
      carriedVbo = null;
      deferredRedrawWhileScrolling = false;
      const painted = !!api.carafe_step_frame(curW, curH);
      // If Wasm scrollY was already at `clamped` (e.g. rubber-band bounce at scroll bottom),
      // `carafe_step_frame` returns false; explicitly present the settled `clamped` frame so
      // the canvas never stays stuck at an overscrolled `renderedY`.
      if (!painted && Math.abs(clamped - c.renderedY) > 0.01 && renderer.canCompScroll(!!c.inOverlay)) {
        renderer.presentCompScroll(
          c.clipX, c.clipY, c.clipW, c.clipH,
          -(clamped - c.vboScrollY), clamped, c.maxScrollY,
          c.innerY, c.innerH, c.contentH,
          false,
          !!c.inOverlay
        );
      }
      syncNativeFilePicker();
      syncImeMirror(false);
    } else if (preserveVbo) {
      carriedVbo = {
        nodeId: c.nodeId,
        inOverlay: !!c.inOverlay,
        vboScrollY: c.vboScrollY,
        curScrollY: c.curScrollY,
        clipX: c.clipX,
        clipY: c.clipY,
        clipW: c.clipW,
        clipH: c.clipH,
      };
    } else {
      carriedVbo = null;
      if (deferredRedrawWhileScrolling) {
        deferredRedrawWhileScrolling = false;
        scheduleRedraw();
      }
    }
  };

  // Render `visualScrollY` (may include rubber-band overscroll outside `[0, maxScrollY]`) via GPU uniform.
  const applyCompScrollY = (visualScrollY) => {
    if (!comp || !api) return false;
    comp.curScrollY = visualScrollY;
    if (Math.abs(visualScrollY - comp.renderedY) < 0.04) return false;
    comp.renderedY = visualScrollY;
    const clampedY = Math.max(0, Math.min(comp.maxScrollY, visualScrollY));
    const deltaFromVbo = -(visualScrollY - comp.vboScrollY);
    const refillAt = Math.max(160, comp.overscanY * 0.80);
    if (Math.abs(clampedY - comp.vboScrollY) < refillAt) {
      return renderer.presentCompScroll(
        comp.clipX, comp.clipY, comp.clipW, comp.clipH,
        deltaFromVbo, clampedY, comp.maxScrollY,
        comp.innerY, comp.innerH, comp.contentH,
        false,
        !!comp.inOverlay
      );
    }
    // Crossed overscan window (even on the frame fast inertia hits top/bottom edge):
    // single Wasm sync to refill fresh GPU VBO, then immediately apply any rubber-band offset
    // in the same rAF turn so edge bounce never flashes missing content or snaps for 1 frame.
    syncScrollOffsetToWasm(comp, clampedY);
    const painted = !!api.carafe_step_frame(curW, curH);
    if (painted) {
      comp.vboScrollY = clampedY;
      carriedVbo = null;
    }
    if (!renderer.canCompScroll(!!comp.inOverlay)) {
      comp = null;
      if (deferredRedrawWhileScrolling) {
        deferredRedrawWhileScrolling = false;
        scheduleRedraw();
      }
    } else if (Math.abs(visualScrollY - clampedY) > 0.05) {
      renderer.presentCompScroll(
        comp.clipX, comp.clipY, comp.clipW, comp.clipH,
        -(visualScrollY - comp.vboScrollY), clampedY, comp.maxScrollY,
        comp.innerY, comp.innerH, comp.contentH,
        false,
        !!comp.inOverlay
      );
    }
    return true;
  };

  const readSafeAreaInsets = () => {
    if (typeof window.getComputedStyle !== "function" || !document.documentElement) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
    try {
      const cs = window.getComputedStyle(document.documentElement);
      return {
        top: Math.max(0, Math.round(parseFloat(cs.getPropertyValue("--carafe-sat")) || 0)),
        right: Math.max(0, Math.round(parseFloat(cs.getPropertyValue("--carafe-sar")) || 0)),
        bottom: Math.max(0, Math.round(parseFloat(cs.getPropertyValue("--carafe-sab")) || 0)),
        left: Math.max(0, Math.round(parseFloat(cs.getPropertyValue("--carafe-sal")) || 0)),
      };
    } catch (_) {
      return { top: 0, right: 0, bottom: 0, left: 0 };
    }
  };

  const refreshMetrics = () => {
    const vv = window.visualViewport;
    if (canvas.parentElement === document.body) {
      const sa = readSafeAreaInsets();
      const hasSafeArea = sa.top > 0 || sa.right > 0 || sa.bottom > 0 || sa.left > 0;
      const baseH = vv ? Math.round(vv.height) : Math.round(window.innerHeight || 0);
      const baseW = vv ? Math.round(vv.width) : Math.round(window.innerWidth || 0);
      const vt = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      const vl = vv ? Math.max(0, Math.round(vv.offsetLeft || 0)) : 0;
      // When the virtual keyboard is open on iOS standalone PWA, it covers the Home Indicator.
      const kbOpen = !!(vv && window.innerHeight > 0 && vv.height < window.innerHeight - 100);
      const effBottom = kbOpen ? 0 : sa.bottom;
      if (hasSafeArea) {
        const wantTop = `${vt + sa.top}px`;
        const wantLeft = `${vl + sa.left}px`;
        const targetW = Math.max(1, baseW - sa.left - sa.right);
        const targetH = Math.max(1, baseH - sa.top - effBottom);
        if (canvas.style.top !== wantTop) canvas.style.top = wantTop;
        if (canvas.style.left !== wantLeft) canvas.style.left = wantLeft;
        if (baseW > 0 && Math.abs(canvas.clientWidth - targetW) > 1) {
          canvas.style.width = `${targetW}px`;
        }
        if (baseH > 0 && Math.abs(canvas.clientHeight - targetH) > 1) {
          canvas.style.height = `${targetH}px`;
        }
      } else if (vv) {
        if (baseH > 0 && Math.abs(canvas.clientHeight - baseH) > 1) {
          canvas.style.height = `${baseH}px`;
        }
        // iOS Safari pans the layout viewport up when the virtual keyboard opens
        // (visualViewport.offsetTop > 0). Pin the canvas to the visible area so the
        // app does not slide under the status bar and leave a blank band above the keyboard.
        const want = `${vt}px`;
        if (canvas.style.top !== want) {
          canvas.style.top = want;
        }
      }
    }
    const r = canvas.getBoundingClientRect();
    rectLeft = r.left;
    rectTop = r.top;
    curW = r.width || canvas.clientWidth || (vv ? vv.width : window.innerWidth);
    curH = r.height || canvas.clientHeight || (vv ? vv.height : window.innerHeight);
    curDpr = window.devicePixelRatio || 1;
  };
  refreshMetrics();

  const redraw = () => {
    if (!api) return false;
    if (metricsDirty) {
      metricsDirty = false;
      refreshMetrics();
    }
    if (pendingDrag) {
      const pd = pendingDrag;
      pendingDrag = null;
      api.carafe_pointer_drag(pd.x, pd.y);
    } else if (pendingHover) {
      const ph = pendingHover;
      pendingHover = null;
      api.carafe_pointer_move(ph.x, ph.y);
    }
    if (pendingTouch) {
      const pt = pendingTouch;
      pendingTouch = null;
      if (comp && !longPressFired) {
        if (touchPanned) {
          if (!comp.moved) {
            comp.moved = true;
            comp.startY = touchStartY + Math.max(-5, Math.min(5, pt.y - touchStartY));
          }
          return applyCompScrollY(comp.startScrollY - (pt.y - comp.startY));
        }
        return false;
      }
      api.carafe_touch_move(pt.x, pt.y);
    }
    if (comp) {
      // Async update (SSE/timer/resize) arrived during compositor scroll: sync clamped scroll offset first
      const clampedY = Math.max(0, Math.min(comp.maxScrollY, comp.curScrollY));
      syncScrollOffsetToWasm(comp, clampedY);
      const painted = !!api.carafe_step_frame(curW, curH);
      if (painted) {
        comp.vboScrollY = clampedY;
        comp.renderedY = clampedY;
        carriedVbo = null;
        if (!renderer.canCompScroll(!!comp.inOverlay)) {
          comp = null;
        } else if (Math.abs(comp.curScrollY - clampedY) > 0.05) {
          const deltaFromVbo = -(comp.curScrollY - comp.vboScrollY);
          renderer.presentCompScroll(
            comp.clipX, comp.clipY, comp.clipW, comp.clipH,
            deltaFromVbo, clampedY, comp.maxScrollY,
            comp.innerY, comp.innerH, comp.contentH,
            false,
            !!comp.inOverlay
          );
          comp.renderedY = comp.curScrollY;
        }
      }
      return painted;
    }
    carriedVbo = null;
    const painted = !!api.carafe_step_frame(curW, curH);
    if (painted) syncNativeFilePicker();
    if (painted) syncImeMirror(false);
    return painted;
  };

  const scheduleRedraw = () => {
    if (disposed || !api) return;
    if (isHidden) {
      dirtyWhileHidden = true;
      return;
    }
    // Scroll-in-flight VBO shield: suspend decorative animations (pulseDot, loadingDots, clocks)
    // during active GPU uniform drag/inertia/wheel so scroll stays locked at 0 Wasm / 0 upload / 120Hz.
    if (isCompScrollInFlight() && !longPressFired && !pendingTouch) {
      deferredRedrawWhileScrolling = true;
      return;
    }
    if (rafScheduled) return;
    rafScheduled = true;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      rafScheduled = false;
      if (!disposed && !isHidden) {
        if (isCompScrollInFlight() && !longPressFired && !pendingTouch) {
          deferredRedrawWhileScrolling = true;
          return;
        }
        redraw();
      }
    });
  };

  const renderer = new CarafeWebGLRenderer(canvas, (url, w, h) => {
    if (api && typeof api.carafe_on_image_loaded === "function") {
      api.carafe_on_image_loaded(url, w, h);
      scheduleRedraw();
    }
  }, opts);
  const glue = await import(glueUrl);

  // Transparent hidden <textarea> for native CJK IME, iOS software keyboard & continuous spacebar-trackpad cursor dragging
  const imeInput = document.createElement("textarea");
  imeInput.autocomplete = "off";
  imeInput.autocapitalize = "off";
  imeInput.autocorrect = "off";
  imeInput.spellcheck = false;
  imeInput.rows = 1;
  imeInput.wrap = "soft";
  Object.assign(imeInput.style, {
    position: "fixed",
    opacity: "0",
    color: "transparent",
    caretColor: "transparent",
    background: "transparent",
    border: "0",
    outline: "0",
    padding: "0",
    margin: "0",
    resize: "none",
    overflow: "hidden",
    pointerEvents: "none",
    left: "0px",
    top: "0px",
    width: "20px",
    height: "24px",
    fontSize: "16px",
    lineHeight: "normal",
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  });
  document.body.appendChild(imeInput);

  const hasImeMirrorApi = () => !!(
    api
    && typeof api.carafe_ime_info === "function"
    && typeof api.carafe_ime_text === "function"
    && typeof api.carafe_ime_set_selection === "function"
  );

  // Legacy 2-space sentinel ("  ", caret at 1) fallback for older Wasm modules that do not export
  // `carafe_ime_info`/`carafe_ime_text`/`carafe_ime_set_selection`.
  const DELETE_BACKWARD_TYPES = new Set([
    "deleteContentBackward",
    "deleteCompositionText",
    "deleteByComposition",
    "deleteWordBackward",
    "deleteSoftLineBackward",
    "deleteHardLineBackward",
  ]);
  const stripSentinel = (val) => {
    if (!val) return "";
    if (val.length >= 2 && val.startsWith(" ") && val.endsWith(" ")) return val.slice(1, -1);
    if (val.startsWith("  ")) return val.slice(2);
    if (val.endsWith("  ")) return val.slice(0, -2);
    if (val.startsWith(" ")) return val.slice(1);
    if (val.endsWith(" ")) return val.slice(0, -1);
    return val;
  };
  const resetSentinel = () => {
    resettingSentinel = true;
    lastSentinelResetTs = performance.now();
    imeInput.value = "  ";
    try { imeInput.setSelectionRange(1, 1); } catch (_) {}
    resettingSentinel = false;
  };
  const resetTouchSentinel = resetSentinel;

  const extractCompDelta = (val) => {
    if (!hasImeMirrorApi()) return stripSentinel(val);
    if (val.startsWith(compPrefix) && val.endsWith(compSuffix)
      && val.length >= compPrefix.length + compSuffix.length) {
      return val.slice(compPrefix.length, val.length - compSuffix.length);
    }
    let p = 0;
    const maxP = Math.min(compPrefix.length, val.length);
    while (p < maxP && val.charCodeAt(p) === compPrefix.charCodeAt(p)) p++;
    let s = 0;
    const maxS = Math.min(compSuffix.length, val.length - p);
    while (s < maxS && val.charCodeAt(val.length - 1 - s) === compSuffix.charCodeAt(compSuffix.length - 1 - s)) s++;
    return val.slice(p, val.length - s);
  };

  const diffMirrorChange = (prev, next, prevStart, prevEnd) => {
    const pStart = Math.max(0, Math.min(prev.length, prevStart | 0));
    const pEnd = Math.max(pStart, Math.min(prev.length, prevEnd | 0));
    const prefix = prev.slice(0, pStart);
    const suffix = prev.slice(pEnd);
    if (next.startsWith(prefix) && next.endsWith(suffix) && next.length >= prefix.length + suffix.length) {
      return {
        delStart: pStart,
        delEnd: pEnd,
        inserted: next.slice(prefix.length, next.length - suffix.length),
      };
    }
    let p = 0;
    const minLen = Math.min(prev.length, next.length);
    while (p < minLen && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
    let s = 0;
    const maxS = Math.min(prev.length - p, next.length - p);
    while (s < maxS && prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s++;
    return {
      delStart: p,
      delEnd: prev.length - s,
      inserted: next.slice(p, next.length - s),
    };
  };

  let lastImeStateGen = -1;
  const syncImeMirror = (force) => {
    if (!api) return;
    if (!hasImeMirrorApi()) {
      if (force && !composing) resetSentinel();
      return;
    }
    if (composing || syncingIme) return;
    if (document.activeElement !== imeInput && !force) return;
    const focused = api.carafe_ime_info(0) | 0;
    if (focused !== 1) return;
    if (!force) {
      const gen = api.carafe_ime_info(8) | 0;
      if (gen > 0 && gen === lastImeStateGen) return;
      lastImeStateGen = gen;
    } else {
      lastImeStateGen = api.carafe_ime_info(8) | 0;
    }
    const lhTenths = api.carafe_ime_info(7) | 0;
    if (lhTenths > 0) {
      const wantLh = `${(lhTenths / 10).toFixed(1)}px`;
      if (imeInput.style.lineHeight !== wantLh) imeInput.style.lineHeight = wantLh;
    }
    const wText = String(api.carafe_ime_text() || "");
    const wStart = Math.max(0, Math.min(wText.length, api.carafe_ime_info(2) | 0));
    const wEnd = Math.max(wStart, Math.min(wText.length, api.carafe_ime_info(3) | 0));
    // Never touch DOM value/selection when Wasm state is unchanged (keeps iOS trackpad drag uninterrupted).
    if (!force && wText === lastWasmText && wStart === lastWasmStart && wEnd === lastWasmEnd && imeInput.value === wText) {
      return;
    }
    lastWasmText = wText;
    lastWasmStart = wStart;
    lastWasmEnd = wEnd;
    mirrorText = wText;
    mirrorStart = wStart;
    mirrorEnd = wEnd;
    const curStart = typeof imeInput.selectionStart === "number" ? imeInput.selectionStart : -1;
    const curEnd = typeof imeInput.selectionEnd === "number" ? imeInput.selectionEnd : -1;
    if (imeInput.value === wText && curStart === wStart && curEnd === wEnd) {
      return;
    }
    syncingIme = true;
    try {
      if (imeInput.value !== wText) {
        imeInput.value = wText;
      }
      try { imeInput.setSelectionRange(wStart, wEnd); } catch (_) {}
    } finally {
      syncingIme = false;
    }
  };

  const sseMap = new Map();
  const timerMap = new Map();
  let instanceGen = 0;
  let reloadSeq = 0;

  // Built-in native file picker (`pickFiles`) & OS/browser drag-and-drop (`onFileDrop`)
  const DEFAULT_MAX_FILE_BYTES = 72 * 1024 * 1024;
  let lastPickX = NaN;
  let lastPickY = NaN;
  const recordPickPoint = (x, y) => {
    if (Number.isFinite(x) && Number.isFinite(y)) {
      lastPickX = x;
      lastPickY = y;
    }
  };
  addEvt(window, "touchstart", (ev) => {
    if (ev.touches && ev.touches.length === 1) {
      recordPickPoint(ev.touches[0].clientX, ev.touches[0].clientY);
    }
  }, { capture: true, passive: true });
  addEvt(window, "touchend", (ev) => {
    if (ev.changedTouches && ev.changedTouches.length >= 1) {
      recordPickPoint(ev.changedTouches[0].clientX, ev.changedTouches[0].clientY);
    }
  }, { capture: true, passive: true });
  addEvt(window, "pointerdown", (ev) => {
    if (ev.isPrimary !== false) recordPickPoint(ev.clientX, ev.clientY);
  }, { capture: true, passive: true });

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.tabIndex = -1;
  if (typeof fileInput.setAttribute === "function") {
    fileInput.setAttribute("aria-hidden", "true");
  }
  Object.assign(fileInput.style, {
    position: "fixed",
    left: "-9999px",
    top: "-9999px",
    width: "1px",
    height: "1px",
    margin: "0",
    padding: "0",
    border: "0",
    outline: "0",
    opacity: "0",
    fontSize: "0",
    overflow: "hidden",
    background: "transparent",
    webkitAppearance: "none",
    appearance: "none",
    borderRadius: "8px",
    pointerEvents: "none",
    zIndex: "1",
  });
  document.body.appendChild(fileInput);

  let activeFilePickReqId = 0;
  let activeFilePickMaxBytes = DEFAULT_MAX_FILE_BYTES;
  let fileDropEnabled = false;
  let fileDropMaxBytes = DEFAULT_MAX_FILE_BYTES;
  let fileDragDepth = 0;

  const parkFileInput = () => {
    fileInput.style.left = "-9999px";
    fileInput.style.top = "-9999px";
    fileInput.style.width = "1px";
    fileInput.style.height = "1px";
  };

  const readFileAsBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error("failed to read file"));
    reader.onabort = () => reject(new Error("file read aborted"));
    reader.readAsDataURL(file);
  });

  let nextFileBatchId = 1;
  const deliverBrowserFiles = async (fileList, maxBytes, expectedGen, deliverFn) => {
    const arr = Array.from(fileList || []);
    if (arr.length === 0 || disposed || expectedGen !== instanceGen || !api) return;
    const limit = maxBytes > 0 ? maxBytes : DEFAULT_MAX_FILE_BYTES;
    const hasBatchApi = typeof api.carafe_on_file_batch_start === "function"
      && typeof api.carafe_on_file_batch_item === "function";
    const batchId = hasBatchApi ? (nextFileBatchId++) : 0;
    // Notify Wasm SYNCHRONOUSLY before the first `await readFileAsBase64` so apps bind the
    // target session and block premature sends immediately on drop/change (even during slow disk reads).
    if (hasBatchApi) {
      api.carafe_on_file_batch_start(batchId, arr.length);
      scheduleRedraw();
    }
    const emit = hasBatchApi
      ? (name, mime, size, b64, err) => api.carafe_on_file_batch_item(batchId, name, mime, size, b64, err)
      : deliverFn;
    for (const file of arr) {
      if (disposed || expectedGen !== instanceGen || !api) return;
      const fname = (file && file.name) || "";
      const fmime = (file && file.type) || "";
      const fsize = (file && Number.isFinite(file.size)) ? (file.size | 0) : 0;
      if (file && file.size > limit) {
        const mb = (file.size / (1024 * 1024)).toFixed(1);
        const limMb = Math.max(1, Math.round(limit / (1024 * 1024)));
        emit(fname, fmime, fsize, "", `${fname} is too large (${mb} MB; max ${limMb} MB)`);
        scheduleRedraw();
        continue;
      }
      try {
        const b64 = await readFileAsBase64(file);
        if (disposed || expectedGen !== instanceGen || !api) return;
        emit(fname, fmime, fsize, b64, "");
        scheduleRedraw();
      } catch (err) {
        if (disposed || expectedGen !== instanceGen || !api) return;
        emit(fname, fmime, fsize, "", String((err && err.message) || err || "failed to read file"));
        scheduleRedraw();
      }
    }
  };

  addEvt(fileInput, "change", () => {
    parkFileInput();
    const files = fileInput.files;
    const reqId = activeFilePickReqId;
    const maxBytes = activeFilePickMaxBytes;
    const gen = instanceGen;
    if (files && files.length > 0 && api
        && (typeof api.carafe_on_file_picked === "function" || typeof api.carafe_on_file_batch_item === "function")) {
      deliverBrowserFiles(files, maxBytes, gen, (name, mime, size, b64, err) => {
        api.carafe_on_file_picked(reqId, name, mime, size, b64, err);
      });
    }
  });
  addEvt(fileInput, "cancel", parkFileInput);

  // Declarative `onFilePick` native `<input type="file">` overlay:
  // Keeps a real transparent `<input type="file">` aligned directly over the active unobscured
  // trigger button (`pointer-events: auto`) so mobile taps hit the 32x32 input directly instead
  // of the fullscreen `<canvas>`. On iOS 26 Safari (Liquid Glass), `WKFileUploadPanel` uses
  // `_positionInformation.bounds` from the actual tapped DOM node; tapping the 32x32 input
  // directly eliminates the giant center-screen white circle morph artifact completely.
  const triggerFileInput = document.createElement("input");
  triggerFileInput.type = "file";
  triggerFileInput.className = "carafe-file-trigger";
  triggerFileInput.tabIndex = -1;
  if (typeof triggerFileInput.setAttribute === "function") {
    triggerFileInput.setAttribute("aria-label", "Attach files");
  }
  Object.assign(triggerFileInput.style, {
    position: "fixed",
    left: "-9999px",
    top: "-9999px",
    width: "1px",
    height: "1px",
    margin: "0",
    padding: "0",
    border: "0",
    outline: "0",
    opacity: "0",
    fontSize: "16px",
    overflow: "hidden",
    background: "transparent",
    webkitAppearance: "none",
    appearance: "none",
    webkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
    borderRadius: "8px",
    cursor: "pointer",
    pointerEvents: "none",
    zIndex: "3",
  });
  document.body.appendChild(triggerFileInput);

  let triggerFileNodeId = -1;
  let triggerFileMaxBytes = DEFAULT_MAX_FILE_BYTES;
  let triggerFileVisible = false;
  let lastTrigLeft = "";
  let lastTrigTop = "";
  let lastTrigW = "";
  let lastTrigH = "";

  const hideTriggerFileInput = () => {
    if (!triggerFileVisible && triggerFileNodeId < 0) return;
    triggerFileVisible = false;
    triggerFileNodeId = -1;
    lastTrigLeft = "-9999px";
    lastTrigTop = "-9999px";
    lastTrigW = "1px";
    lastTrigH = "1px";
    triggerFileInput.style.pointerEvents = "none";
    triggerFileInput.style.left = lastTrigLeft;
    triggerFileInput.style.top = lastTrigTop;
    triggerFileInput.style.width = lastTrigW;
    triggerFileInput.style.height = lastTrigH;
  };

  const syncNativeFilePicker = () => {
    if (!api || typeof api.carafe_file_picker_info !== "function") {
      hideTriggerFileInput();
      return;
    }
    const valid = api.carafe_file_picker_info(0) > 0.5;
    if (!valid) {
      hideTriggerFileInput();
      return;
    }
    const x = api.carafe_file_picker_info(1);
    const y = api.carafe_file_picker_info(2);
    const w = api.carafe_file_picker_info(3);
    const h = api.carafe_file_picker_info(4);
    const nid = Math.round(api.carafe_file_picker_info(5));
    const mult = api.carafe_file_picker_info(6) > 0.5;
    const maxB = Math.round(api.carafe_file_picker_info(7));
    const acc = typeof api.carafe_file_picker_accept === "function"
      ? String(api.carafe_file_picker_accept() || "")
      : "";
    if (w < 4 || h < 4) {
      hideTriggerFileInput();
      return;
    }
    triggerFileNodeId = nid;
    triggerFileMaxBytes = maxB > 0 ? maxB : DEFAULT_MAX_FILE_BYTES;
    if (triggerFileInput.accept !== acc) triggerFileInput.accept = acc;
    if (triggerFileInput.multiple !== mult) triggerFileInput.multiple = mult;
    const nextLeft = `${rectLeft + x}px`;
    const nextTop = `${rectTop + y}px`;
    const nextW = `${w}px`;
    const nextH = `${h}px`;
    if (nextLeft !== lastTrigLeft) { lastTrigLeft = nextLeft; triggerFileInput.style.left = nextLeft; }
    if (nextTop !== lastTrigTop) { lastTrigTop = nextTop; triggerFileInput.style.top = nextTop; }
    if (nextW !== lastTrigW) { lastTrigW = nextW; triggerFileInput.style.width = nextW; }
    if (nextH !== lastTrigH) { lastTrigH = nextH; triggerFileInput.style.height = nextH; }
    if (!triggerFileVisible) {
      triggerFileInput.style.pointerEvents = "auto";
      triggerFileVisible = true;
    }
  };

  addEvt(triggerFileInput, "click", (ev) => {
    ev.stopPropagation();
    triggerFileInput.value = "";
  });
  addEvt(triggerFileInput, "pointerdown", (ev) => {
    ev.stopPropagation();
  });
  addEvt(triggerFileInput, "touchstart", (ev) => {
    ev.stopPropagation();
  }, { passive: true });
  addEvt(triggerFileInput, "touchend", (ev) => {
    ev.stopPropagation();
  }, { passive: true });
  addEvt(triggerFileInput, "pointermove", (ev) => {
    if (ev.pointerType === "touch" || !api) return;
    const [lx, ly] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_move(lx, ly);
  }, { passive: true });
  addEvt(triggerFileInput, "pointerleave", (ev) => {
    if (ev.pointerType === "touch" || !api) return;
    api.carafe_pointer_move(-1, -1);
  }, { passive: true });
  addEvt(triggerFileInput, "change", () => {
    const files = triggerFileInput.files ? Array.from(triggerFileInput.files) : [];
    const nid = triggerFileNodeId;
    const maxBytes = triggerFileMaxBytes;
    const gen = instanceGen;
    triggerFileInput.value = "";
    if (files.length > 0 && nid >= 0 && api
        && (typeof api.carafe_on_node_file_picked === "function" || typeof api.carafe_on_file_batch_item === "function")) {
      deliverBrowserFiles(files, maxBytes, gen, (name, mime, size, b64, err) => {
        api.carafe_on_node_file_picked(nid, name, mime, size, b64, err);
      });
    }
  });

  const hasDragFiles = (ev) => !!(
    ev && ev.dataTransfer && Array.from(ev.dataTransfer.types || []).includes("Files")
  );
  addEvt(window, "dragenter", (ev) => {
    if (!fileDropEnabled || !hasDragFiles(ev)) return;
    ev.preventDefault();
    fileDragDepth += 1;
    if (fileDragDepth === 1 && api && typeof api.carafe_on_file_drop_state === "function") {
      api.carafe_on_file_drop_state(true);
      scheduleRedraw();
    }
  });
  addEvt(window, "dragover", (ev) => {
    if (!fileDropEnabled || !hasDragFiles(ev)) return;
    ev.preventDefault();
  });
  addEvt(window, "dragleave", () => {
    if (!fileDropEnabled || fileDragDepth <= 0) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (fileDragDepth === 0 && api && typeof api.carafe_on_file_drop_state === "function") {
      api.carafe_on_file_drop_state(false);
      scheduleRedraw();
    }
  });
  addEvt(window, "drop", (ev) => {
    if (!fileDropEnabled) return;
    ev.preventDefault();
    const wasActive = fileDragDepth > 0;
    fileDragDepth = 0;
    if (wasActive && api && typeof api.carafe_on_file_drop_state === "function") {
      api.carafe_on_file_drop_state(false);
      scheduleRedraw();
    }
    const files = ev && ev.dataTransfer && ev.dataTransfer.files;
    const gen = instanceGen;
    if (files && files.length > 0 && api
        && (typeof api.carafe_on_file_dropped === "function" || typeof api.carafe_on_file_batch_item === "function")) {
      deliverBrowserFiles(files, fileDropMaxBytes, gen, (name, mime, size, b64, err) => {
        api.carafe_on_file_dropped(name, mime, size, b64, err);
      });
    }
  });

  const baseHref = (typeof window !== "undefined" && window.location && window.location.href)
    ? window.location.href
    : "http://localhost/";
  const resolveUrl = (u) => {
    try { return new URL(u, baseHref).href; } catch (_) { return u; }
  };
  const deriveWasmUrl = (gUrl) => {
    if (opts && opts.wasmUrl) return resolveUrl(opts.wasmUrl);
    const abs = resolveUrl(gUrl);
    const q = abs.indexOf("?");
    const base = q === -1 ? abs : abs.slice(0, q);
    if (base.endsWith(".mjs")) return base.slice(0, -4) + ".wasm";
    if (base.endsWith(".js")) return base.slice(0, -3) + ".wasm";
    return base + ".wasm";
  };
  const withCacheBust = (url, token) => {
    try {
      const u = new URL(url, baseHref);
      u.searchParams.set("hmr", token);
      return u.href;
    } catch (_) {
      return url + (url.includes("?") ? "&" : "?") + "hmr=" + encodeURIComponent(token);
    }
  };
  const clearAsyncResources = () => {
    for (const stream of sseMap.values()) {
      try { stream.close(); } catch (_) {}
    }
    sseMap.clear();
    for (const t of timerMap.values()) {
      if (t.repeat) clearInterval(t.handle);
      else clearTimeout(t.handle);
    }
    timerMap.clear();
  };

  const makeEnv = (gen) => ({
    carafe_host_measure_text: (text, fid, sizePx, weight) =>
      Math.fround(renderer.measureText(text, fid, sizePx, weight)),
    carafe_host_present: (ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor) => {
      if (gen !== instanceGen) return;
      renderer.present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, curW, curH, curDpr);
      if (canvas.parentElement === document.body && bgColor !== lastSyncedBgColor) {
        lastSyncedBgColor = bgColor;
        const cssBg = cssRgbaFromU32(bgColor);
        if (document.documentElement && document.documentElement.style) {
          document.documentElement.style.backgroundColor = cssBg;
        }
        if (document.body && document.body.style) {
          document.body.style.backgroundColor = cssBg;
        }
      }
    },
    carafe_host_set_cursor: (cursor) => {
      if (gen !== instanceGen) return;
      canvas.style.cursor = cursor || "default";
    },
    carafe_host_focus_ime: (_id, _text, x, y, w, h, enterKeyHint) => {
      if (gen !== instanceGen) return;
      refreshMetrics();
      if (isCoarseTouch && performance.now() - lastTouchEventTs < 2000) {
        isTouchFocused = true;
      }
      const clampedX = Math.max(0, Math.min(curW - 20, x));
      const clampedY = Math.max(0, Math.min(curH - 20, y));
      imeInput.style.left = `${rectLeft + clampedX}px`;
      imeInput.style.top = `${rectTop + clampedY}px`;
      imeInput.style.width = `${Math.max(20, Math.min(curW, w))}px`;
      imeInput.style.height = `${Math.max(24, Math.min(curH, h))}px`;
      const hint = typeof enterKeyHint === "string" ? enterKeyHint : "";
      if (hint) {
        if (typeof imeInput.setAttribute === "function") {
          if (typeof imeInput.getAttribute !== "function" || imeInput.getAttribute("enterkeyhint") !== hint) {
            imeInput.setAttribute("enterkeyhint", hint);
          }
        }
        imeInput.enterKeyHint = hint;
      } else {
        if (typeof imeInput.removeAttribute === "function"
          && (typeof imeInput.hasAttribute !== "function" || imeInput.hasAttribute("enterkeyhint"))) {
          imeInput.removeAttribute("enterkeyhint");
        }
        imeInput.enterKeyHint = "";
      }
      if (document.activeElement !== imeInput) {
        syncingIme = true;
        try {
          imeInput.focus({ preventScroll: true });
        } finally {
          syncingIme = false;
        }
      }
      if (!composing) {
        if (hasImeMirrorApi()) {
          syncImeMirror(true);
        } else {
          resetSentinel();
        }
      }
    },
    carafe_host_blur_ime: () => {
      if (gen !== instanceGen) return;
      if (composing || lastPreedit.length > 0) {
        composing = false;
        lastPreedit = "";
        lastNonEmptyPreedit = "";
        compositionClearedByDelete = false;
        if (api && typeof api.carafe_ime_preedit === "function") {
          api.carafe_ime_preedit("");
        }
      }
      lastCompCommitText = "";
      lastInputCommitText = "";
      mirrorText = "";
      mirrorStart = 0;
      mirrorEnd = 0;
      lastWasmText = "";
      lastWasmStart = 0;
      lastWasmEnd = 0;
      compPrefix = "";
      compSuffix = "";
      isTouchFocused = false;
      syncingIme = true;
      try {
        if (hasImeMirrorApi()) imeInput.value = "";
        if (document.activeElement === imeInput) imeInput.blur();
      } finally {
        syncingIme = false;
      }
    },
    carafe_host_http_send: (reqId, method, url, headersJson, body) => {
      if (gen !== instanceGen) return;
      let headers = {};
      try { if (headersJson) headers = JSON.parse(headersJson); } catch (_) {}
      const init = { method: method || "GET", headers, cache: "no-store" };
      if (body && method !== "GET" && method !== "HEAD") init.body = body;
      fetch(url, init)
        .then(async (res) => {
          const text = await res.text();
          if (gen !== instanceGen || !api) return;
          api.carafe_on_http_response(reqId, res.status | 0, text);
        })
        .catch((err) => {
          if (gen !== instanceGen || !api) return;
          api.carafe_on_http_response(reqId, 0, String(err || "network error"));
        });
    },
    carafe_host_sse_open: (subId, url) => {
      if (gen !== instanceGen) return;
      const prev = sseMap.get(subId);
      if (prev) prev.close();
      const stream = openSseStream(url, {
        onEvent: (evType, payload) => {
          if (gen !== instanceGen || !api) return;
          api.carafe_on_sse_event(subId, evType, payload);
        },
        onError: (errMsg) => {
          if (gen !== instanceGen || !api) return;
          sseMap.delete(subId);
          api.carafe_on_sse_error(subId, errMsg);
        },
      });
      sseMap.set(subId, stream);
    },
    carafe_host_sse_close: (subId) => {
      if (gen !== instanceGen) return;
      const stream = sseMap.get(subId);
      if (stream) { stream.close(); sseMap.delete(subId); }
    },
    carafe_host_timer_start: (timerId, delayMs, repeat) => {
      if (gen !== instanceGen) return;
      const ms = Math.max(1, delayMs | 0);
      const handle = repeat
        ? setInterval(() => {
            if (gen !== instanceGen || !api || isHidden) return;
            api.carafe_on_timer(timerId);
          }, ms)
        : setTimeout(() => {
            timerMap.delete(timerId);
            if (gen !== instanceGen || !api) return;
            api.carafe_on_timer(timerId);
          }, ms);
      timerMap.set(timerId, { handle, repeat: !!repeat });
    },
    carafe_host_timer_stop: (timerId) => {
      if (gen !== instanceGen) return;
      const t = timerMap.get(timerId);
      if (t) {
        if (t.repeat) clearInterval(t.handle);
        else clearTimeout(t.handle);
        timerMap.delete(timerId);
      }
    },
    carafe_host_clipboard_write: (text) => {
      if (gen !== instanceGen) return;
      const str = text || "";
      const fallbackCopy = () => {
        try {
          const ta = document.createElement("textarea");
          ta.value = str;
          ta.setAttribute("readonly", "");
          Object.assign(ta.style, {
            position: "fixed",
            left: "-9999px",
            top: "-9999px",
            opacity: "0",
          });
          document.body.appendChild(ta);
          ta.select();
          ta.setSelectionRange(0, str.length);
          document.execCommand("copy");
          document.body.removeChild(ta);
        } catch (_) {}
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(str).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
    },
    carafe_host_clipboard_read: () => {
      if (gen !== instanceGen) return;
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then((txt) => {
          if (gen !== instanceGen || !api) return;
          api.carafe_on_clipboard(txt || "");
          scheduleRedraw();
        }).catch(() => {});
      }
    },
    carafe_host_open_url: (url) => {
      if (gen !== instanceGen) return;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    },
    carafe_host_request_redraw: () => {
      if (gen !== instanceGen) return;
      scheduleRedraw();
    },
    carafe_host_reduced_motion: () => {
      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0;
      }
      return 0;
    },
    carafe_host_pick_files: (reqId, accept, multiple, maxBytes) => {
      if (gen !== instanceGen) return;
      activeFilePickReqId = reqId | 0;
      activeFilePickMaxBytes = (maxBytes | 0) > 0 ? (maxBytes | 0) : DEFAULT_MAX_FILE_BYTES;
      fileInput.accept = accept || "";
      fileInput.multiple = !!multiple;
      // Anchor hidden `<input type="file">` (rendered in layout with opacity:0) directly over the
      // tapped trigger button before `.click()` so iOS Safari's WKFileUploadPanel presents cleanly
      // without falling back to a full-canvas center morph artifact.
      const vv = window.visualViewport;
      const vw = (vv && vv.width) || window.innerWidth || curW || 390;
      const vh = (vv && vv.height) || window.innerHeight || curH || 844;
      const vl = (vv && vv.offsetLeft) || 0;
      const vt = (vv && vv.offsetTop) || 0;
      const ax = Number.isFinite(lastPickX) ? lastPickX : (vl + 34);
      const ay = Number.isFinite(lastPickY) ? lastPickY : (vt + Math.max(40, vh - 38));
      const left = Math.max(vl + 4, Math.min(vl + vw - 36, Math.round(ax - 16)));
      const top = Math.max(vt + 4, Math.min(vt + vh - 36, Math.round(ay - 16)));
      fileInput.style.left = `${left}px`;
      fileInput.style.top = `${top}px`;
      fileInput.style.width = "32px";
      fileInput.style.height = "32px";
      void fileInput.offsetWidth;
      fileInput.value = "";
      if (typeof fileInput.click === "function") fileInput.click();
    },
    carafe_host_set_file_drop: (enabled, maxBytes) => {
      if (gen !== instanceGen) return;
      fileDropEnabled = !!enabled;
      fileDropMaxBytes = (maxBytes | 0) > 0 ? (maxBytes | 0) : DEFAULT_MAX_FILE_BYTES;
      if (!fileDropEnabled) fileDragDepth = 0;
    },
  });

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const rmq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onRmChange = (ev) => {
      if (api && typeof api.carafe_set_reduced_motion === "function") {
        api.carafe_set_reduced_motion(!!ev.matches);
        scheduleRedraw();
      }
    };
    if (typeof rmq.addEventListener === "function") {
      rmq.addEventListener("change", onRmChange);
      cleanups.push(() => rmq.removeEventListener("change", onRmChange));
    }
  }

  await glue.instantiate(null, { env: makeEnv(instanceGen) });
  api = glue;

  if (opts && typeof opts.initialSnapshot === "string" && opts.initialSnapshot.length > 0
      && typeof api.carafe_hmr_restore === "function") {
    api.carafe_hmr_restore(opts.initialSnapshot);
  }
  api.carafe_init(curW, curH);
  redraw();
  syncNativeFilePicker();

  const localXY = (clientX, clientY) => [clientX - rectLeft, clientY - rectTop];

  // Desktop pointer handlers (rAF-coalesced drag & clean hover: zero redundant Wasm hitTests/rAFs)
  addEvt(canvas, "pointermove", (ev) => {
    if (ev.pointerType === "touch") return;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    if (pointerDown) {
      pendingDrag = { x, y };
      scheduleRedraw();
    } else {
      api.carafe_pointer_move(x, y);
    }
  }, { passive: true });
  addEvt(canvas, "pointerdown", (ev) => {
    if (ev.pointerType === "touch") return;
    if (isCoarseTouch && performance.now() - lastTouchEventTs < 800) return;
    if (comp) flushCompScroll(false, false);
    pendingDrag = null;
    pendingHover = null;
    refreshMetrics();
    isTouchFocused = false;
    pointerDown = true;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_down(x, y);
    scheduleRedraw();
  });
  addEvt(window, "pointerup", (ev) => {
    if (ev.pointerType === "touch") return;
    if (!pointerDown) return;
    pointerDown = false;
    if (pendingDrag) {
      const pd = pendingDrag;
      pendingDrag = null;
      api.carafe_pointer_drag(pd.x, pd.y);
    }
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_up(x, y);
    scheduleRedraw();
  }, { passive: true });
  addEvt(canvas, "dblclick", (ev) => {
    if (comp) flushCompScroll(false, false);
    const [x, y] = localXY(ev.clientX, ev.clientY);
    if (typeof api.carafe_touch_double_tap === "function") {
      api.carafe_touch_double_tap(x, y);
    } else {
      api.carafe_pointer_down(x, y);
      api.carafe_key_down("a", false, true);
      api.carafe_pointer_up(x, y);
    }
    scheduleRedraw();
  });

  // Mobile touch: GPU uniform scroll, locked rAF touch prediction, iOS rubber-band & spring momentum
  let touchStartX = 0, touchStartY = 0;
  let lastTouchY = 0, lastTouchTs = 0, lastUsedTouchTs = 0, dragVy = 0, predOffset = 0, predMisses = 0;
  let touchPanned = false;
  let touchCaughtInertia = false;
  let longPressTimer = null;
  let longPressFired = false;
  let momentumRaf = 0;
  let edgeAutoScrollRaf = 0;
  let touchInertiaScrolling = false;
  let lastTapTs = 0, lastTapX = 0, lastTapY = 0;
  const touchSamples = []; // { x, y, t } recent 90ms samples for accurate px/ms velocity

  const stopEdgeAutoScroll = () => {
    if (edgeAutoScrollRaf) {
      cancelAnimationFrame(edgeAutoScrollRaf);
      edgeAutoScrollRaf = 0;
    }
  };
  const isHandleDragMode = () => {
    if (!api || typeof api.carafe_touch_mode !== "function") return false;
    const m = api.carafe_touch_mode() | 0;
    return m === 5 || m === 6 || m === 7;
  };
  const isSelectionGestureMode = () => {
    if (!api || typeof api.carafe_touch_mode !== "function") return false;
    const m = api.carafe_touch_mode() | 0;
    return m === 5 || m === 6 || m === 7 || m === 8;
  };
  const ensureEdgeAutoScroll = () => {
    if (edgeAutoScrollRaf || !api || typeof api.carafe_edge_auto_scroll !== "function") return;
    let prevTs = 0;
    const stepAuto = (ts) => {
      if (disposed || !api || !isHandleDragMode()) {
        edgeAutoScrollRaf = 0;
        return;
      }
      const dt = prevTs === 0 ? 16.67 : Math.min(48, Math.max(4, ts - prevTs));
      prevTs = ts;
      if (api.carafe_edge_auto_scroll(dt)) {
        redraw();
      }
      edgeAutoScrollRaf = requestAnimationFrame(stepAuto);
    };
    edgeAutoScrollRaf = requestAnimationFrame(stepAuto);
  };
  const clearTouchInertiaFlag = (doRedraw) => {
    if (touchInertiaScrolling) {
      touchInertiaScrolling = false;
      if (api && typeof api.carafe_set_touch_scrolling === "function") {
        api.carafe_set_touch_scrolling(false);
        if (doRedraw) scheduleRedraw();
      }
    }
  };

  const stopMomentum = (forTouchStart) => {
    stopScrollLoop();
    if (momentumRaf) {
      cancelAnimationFrame(momentumRaf);
      momentumRaf = 0;
    }
    clearTouchInertiaFlag(!forTouchStart);
    if (comp) {
      // Carry VBO across consecutive swipe catches without a synchronous draw outside rAF
      flushCompScroll(!forTouchStart, !!forTouchStart);
    }
  };
  const cancelLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  // Unified vsync-locked drag + inertia + desktop wheel loop:
  // transitioning drag -> inertia on touchend never cancels/re-schedules rAF,
  // auto-adapts to 120Hz ProMotion vs 60Hz displays, and locks 0 Wasm / 0 upload per frame!
  const ensureScrollLoop = () => {
    if (scrollRaf || !comp) return;
    let prevTs = 0;
    const stepScroll = (ts) => {
      if (!comp || longPressFired) {
        scrollRaf = 0;
        return;
      }
      let dt = frameDtMs;
      if (prevTs > 0) {
        const rawDt = ts - prevTs;
        if (rawDt >= 3.5 && rawDt <= 32.0) {
          dt = rawDt;
          frameDtMs = frameDtMs * 0.85 + rawDt * 0.15;
        } else {
          dt = Math.min(32.0, Math.max(3.5, rawDt));
        }
      }
      prevTs = ts;

      if (comp.phase === "wheel") {
        const targetY = comp.targetScrollY;
        const drew = applyCompScrollY(targetY);
        if (!comp) {
          scrollRaf = 0;
          return;
        }
        if (Math.abs(comp.targetScrollY - comp.curScrollY) > 0.05) {
          scrollRaf = requestAnimationFrame(stepScroll);
          return;
        }
        scrollRaf = 0;
        return;
      }

      if (comp.phase === "drag") {
        if (!touchPanned) {
          scrollRaf = 0;
          return;
        }
        let effectiveY = lastTouchY;
        if (lastTouchTs !== lastUsedTouchTs) {
          lastUsedTouchTs = lastTouchTs;
          predOffset = 0;
          predMisses = 0;
        } else {
          const age = Math.max(0, ts - lastTouchTs);
          const predCap = Math.min(8.0, frameDtMs * 0.75);
          if (predMisses === 0 && age < 22 && Math.abs(dragVy) > 0.14) {
            predOffset = dragVy * Math.min(predCap, dt * 0.65);
            predMisses = 1;
          } else {
            predMisses++;
            predOffset *= 0.60;
            if (Math.abs(predOffset) < 0.12) predOffset = 0;
          }
          effectiveY = lastTouchY + predOffset;
        }
        const rawScrollY = comp.startScrollY - (effectiveY - comp.startY);
        let visualY = rawScrollY;
        if (rawScrollY < 0) {
          visualY = rubberBand(rawScrollY, comp.clipH);
        } else if (rawScrollY > comp.maxScrollY) {
          visualY = comp.maxScrollY + rubberBand(rawScrollY - comp.maxScrollY, comp.clipH);
        }
        const drew = applyCompScrollY(visualY);
        if (!drew && predOffset === 0 && lastTouchTs === lastUsedTouchTs) {
          // Finger held stationary: stop rAF until next touchmove or touchend inertia
          scrollRaf = 0;
          return;
        }
        scrollRaf = requestAnimationFrame(stepScroll);
        return;
      }

      if (comp.phase === "inertia") {
        const yCur = comp.curScrollY;
        const overTop = yCur < 0;
        const overBot = yCur > comp.maxScrollY;
        if (overTop || overBot) {
          // Smooth critically-damped iOS edge bounce & return (k=210, c=29 -> 2*sqrt(210)=28.98, zero oscillation)
          const target = overTop ? 0 : comp.maxScrollY;
          const dtSec = dt * 0.001;
          const disp = yCur - target;
          const velPxSec = comp.velY * 1000.0;
          const acc = -210.0 * disp - 29.0 * velPxSec;
          const nextVelSec = velPxSec + acc * dtSec;
          const nextY = yCur + nextVelSec * dtSec;
          comp.velY = nextVelSec * 0.001;
          if ((overTop && nextY >= 0) || (overBot && nextY <= comp.maxScrollY)
            || (Math.abs(nextY - target) < 0.45 && Math.abs(comp.velY) < 0.035)) {
            comp.curScrollY = target;
            scrollRaf = 0;
            flushCompScroll(true);
            return;
          }
          applyCompScrollY(nextY);
          scrollRaf = requestAnimationFrame(stepScroll);
          return;
        }

        // Standard iOS UIScrollView exponential deceleration (`0.998^dt`) with silky low-velocity settle
        comp.velY *= Math.pow(0.998, dt);
        if (Math.abs(comp.velY) < 0.018) {
          scrollRaf = 0;
          flushCompScroll(true);
          return;
        }
        let nextY = yCur + comp.velY * dt;
        if (nextY < 0) {
          nextY = rubberBand(nextY, comp.clipH);
          comp.velY *= 0.55;
        } else if (nextY > comp.maxScrollY) {
          nextY = comp.maxScrollY + rubberBand(nextY - comp.maxScrollY, comp.clipH);
          comp.velY *= 0.55;
        }
        applyCompScrollY(nextY);
        scrollRaf = requestAnimationFrame(stepScroll);
        return;
      }

      scrollRaf = 0;
    };
    scrollRaf = requestAnimationFrame(stepScroll);
  };

  addEvt(canvas, "touchstart", (ev) => {
    const nowStart = performance.now();
    const wasCoasting = !!(comp && comp.phase === "inertia" && Math.abs(comp.velY) > 0.15);
    if (wasCoasting) {
      caughtInertiaVelY = comp.velY;
      caughtInertiaTs = nowStart;
    } else {
      caughtInertiaVelY = 0;
      caughtInertiaTs = 0;
    }
    stopMomentum(true);
    stopEdgeAutoScroll();
    cancelLongPress();
    pendingTouch = null;
    if (ev.touches.length !== 1) return;
    isTouchFocused = true;
    lastTouchEventTs = performance.now();
    const t = ev.touches[0];
    const [x, y] = localXY(t.clientX, t.clientY);
    const now = performance.now();
    touchStartX = x;
    touchStartY = y;
    lastTouchY = y;
    lastTouchTs = now;
    lastUsedTouchTs = 0;
    dragVy = 0;
    predOffset = 0;
    predMisses = 0;
    touchSamples.length = 0;
    touchSamples.push({ x, y, t: now });
    touchPanned = false;
    touchCaughtInertia = wasCoasting;
    longPressFired = false;
    api.carafe_touch_start(x, y);
    const hitSelectionOverlay = isSelectionGestureMode();

    // Arm zero-upload GPU vertex-shader scroll fast-path when touching a vertical scroll container
    const scrollValid = !hitSelectionOverlay && typeof api.carafe_scroll_info === "function" && api.carafe_scroll_info(0) > 0.5;
    const scrollInOverlay = scrollValid && api.carafe_scroll_info(12) > 0.5;
    if (scrollValid && renderer.canCompScroll(scrollInOverlay)) {
      const clipX = api.carafe_scroll_info(1);
      const clipY = api.carafe_scroll_info(2);
      const clipW = api.carafe_scroll_info(3);
      const clipH = api.carafe_scroll_info(4);
      const sy = api.carafe_scroll_info(5);
      const nodeId = Math.round(api.carafe_scroll_info(11));
      const sameVbo = carriedVbo
        && carriedVbo.inOverlay === scrollInOverlay
        && carriedVbo.nodeId === nodeId
        && Math.abs(carriedVbo.clipX - clipX) < 0.5
        && Math.abs(carriedVbo.clipY - clipY) < 0.5
        && Math.abs(carriedVbo.clipW - clipW) < 0.5
        && Math.abs(carriedVbo.clipH - clipH) < 0.5;
      const vboSy = sameVbo ? carriedVbo.vboScrollY : sy;
      const curSy = sameVbo ? carriedVbo.curScrollY : sy;
      carriedVbo = null;
      comp = {
        nodeId,
        inOverlay: scrollInOverlay,
        clipX,
        clipY,
        clipW,
        clipH,
        startScrollY: curSy,
        wasmScrollY: sy,
        vboScrollY: vboSy,
        curScrollY: curSy,
        renderedY: curSy,
        maxScrollY: api.carafe_scroll_info(6),
        innerY: api.carafe_scroll_info(7),
        innerH: api.carafe_scroll_info(8),
        contentH: api.carafe_scroll_info(9),
        overscanY: api.carafe_scroll_info(10),
        anchorX: x,
        anchorY: y,
        startY: y,
        moved: false,
        phase: "drag",
        velY: 0,
      };
    } else if (hitSelectionOverlay || (typeof api.carafe_touch_is_scrolling === "function" && !api.carafe_touch_is_scrolling())) {
      carriedVbo = null;
      scheduleRedraw();
    } else {
      carriedVbo = null;
    }

    if (hitSelectionOverlay) {
      if (isHandleDragMode()) ensureEdgeAutoScroll();
      return;
    }

    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!touchPanned && !touchCaughtInertia) {
        stopScrollLoop();
        comp = null;
        longPressFired = true;
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          try { navigator.vibrate(10); } catch (_) {}
        }
        if (typeof api.carafe_touch_long_press === "function") {
          api.carafe_touch_long_press(touchStartX, touchStartY);
        } else {
          api.carafe_pointer_down(touchStartX, touchStartY);
          api.carafe_key_down("a", false, true);
          api.carafe_pointer_up(touchStartX, touchStartY);
        }
        if (isHandleDragMode()) ensureEdgeAutoScroll();
        scheduleRedraw();
      }
    }, 380);
  }, { passive: true });

  addEvt(canvas, "touchmove", (ev) => {
    if (ev.touches.length !== 1) return;
    ev.preventDefault();
    const t = ev.touches[0];
    const [x, y] = localXY(t.clientX, t.clientY);
    const now = performance.now();
    if (!touchPanned && (Math.abs(x - touchStartX) > 4 || Math.abs(y - touchStartY) > 4)) {
      touchPanned = true;
      cancelLongPress();
      const dx0 = x - touchStartX;
      const dy0 = y - touchStartY;
      if (comp && Math.abs(dx0) > Math.abs(dy0) * 1.15) {
        // Horizontal swipe intent: release vertical GPU fast-path so Wasm can pan nested scrollBoxX
        stopScrollLoop();
        comp = null;
      } else if (comp && !comp.moved) {
        comp.moved = true;
        // Anchor smoothly near first delivered touchmove so Safari's initial touch slop never teleports +25px
        comp.startY = y - Math.sign(dy0) * Math.min(4, Math.abs(dy0));
      }
    }
    if (!longPressFired) {
      const dt = now - lastTouchTs;
      if (dt > 0.5 && dt < 90) {
        const instVy = (y - lastTouchY) / dt;
        dragVy = Math.abs(dragVy) < 0.001 ? instVy : (dragVy * 0.4 + instVy * 0.6);
      }
      lastTouchY = y;
      lastTouchTs = now;
      touchSamples.push({ x, y, t: now });
      while (touchSamples.length > 16 || (touchSamples.length > 2 && now - touchSamples[0].t > 100)) {
        touchSamples.shift();
      }
    }
    if (comp && !longPressFired) {
      if (touchPanned) {
        comp.phase = "drag";
        ensureScrollLoop();
      }
      // Sub-4px pre-pan micro-jitter during armed GPU scroll: wake zero rAFs
    } else {
      pendingTouch = { x, y };
      scheduleRedraw();
    }
  }, { passive: false });

  addEvt(canvas, "touchend", (ev) => {
    cancelLongPress();
    stopEdgeAutoScroll();
    const t = ev.changedTouches[0];
    if (!t) return;
    const [x, y] = localXY(t.clientX, t.clientY);
    if (pendingTouch && !comp) {
      const pt = pendingTouch;
      pendingTouch = null;
      api.carafe_touch_move(pt.x, pt.y);
    } else {
      pendingTouch = null;
    }
    const wasSelOverlay = isSelectionGestureMode();
    const wasScroll = comp !== null || (typeof api.carafe_touch_is_scrolling === "function"
      ? !!api.carafe_touch_is_scrolling()
      : !longPressFired);

    const now = performance.now();
    if (longPressFired) {
      stopScrollLoop();
      comp = null;
      longPressFired = false;
      api.carafe_touch_end(x, y);
      scheduleRedraw();
      return;
    }

    // Detect clean double-tap for word selection in selectable text & text inputs (never on selection toolbar/handles)
    if (!wasSelOverlay && !touchPanned && !touchCaughtInertia && now - lastTapTs < 300 && Math.hypot(x - lastTapX, y - lastTapY) < 26) {
      stopScrollLoop();
      comp = null;
      lastTapTs = 0;
      api.carafe_touch_end(x, y);
      if (typeof api.carafe_touch_double_tap === "function") {
        api.carafe_touch_double_tap(x, y);
      }
      scheduleRedraw();
      return;
    }
    if (!touchPanned && !touchCaughtInertia) {
      stopScrollLoop();
      comp = null;
      if (!wasSelOverlay) {
        lastTapTs = now;
        lastTapX = x;
        lastTapY = y;
      } else {
        lastTapTs = 0;
      }
      api.carafe_touch_end(x, y);
      redraw();
      return;
    }
    touchCaughtInertia = false;

    // Pan gesture ended: clear Wasm dragMode without firing tap click
    if (comp) {
      api.carafe_pointer_up(x, y);
    } else {
      api.carafe_touch_end(x, y);
    }

    // De-jittered recency-weighted release velocity sampling (filters Safari lift-pause micro-jitter)
    let vx = 0, vy = 0;
    if (wasScroll && touchPanned && touchSamples.length >= 2) {
      const last = touchSamples[touchSamples.length - 1];
      if (now - last.t < 55) {
        let wSum = 0, vxSum = 0, vySum = 0;
        for (let i = touchSamples.length - 1; i >= 1; i--) {
          const s1 = touchSamples[i];
          const s0 = touchSamples[i - 1];
          const age = last.t - s0.t;
          if (age > 75 && wSum > 0) break;
          const segDt = s1.t - s0.t;
          if (segDt < 1.5 || segDt > 60) continue;
          const w = Math.exp(-age / 32.0) * segDt;
          vxSum += ((s1.x - s0.x) / segDt) * w;
          vySum += ((s1.y - s0.y) / segDt) * w;
          wSum += w;
        }
        if (wSum > 0) {
          vx = vxSum / wSum;
          const trajVy = vySum / wSum;
          vy = (dragVy * trajVy > 0) ? (trajVy * 0.72 + dragVy * 0.28) : trajVy;
          const speed = Math.hypot(vx, vy);
          const maxSpeed = 7.5;
          if (speed > maxSpeed) {
            const s = maxSpeed / speed;
            vx *= s;
            vy *= s;
          }
        }
      }
    }

    const isOverscrolled = comp !== null && (comp.curScrollY < -0.2 || comp.curScrollY > comp.maxScrollY + 0.2);
    if (wasScroll && comp && (isOverscrolled || Math.abs(vy) > 0.08)) {
      // Native iOS consecutive same-direction fast-flick momentum stacking
      let launchVelY = -vy;
      if (caughtInertiaVelY !== 0 && (now - caughtInertiaTs) < 420
        && caughtInertiaVelY * launchVelY > 0
        && Math.abs(launchVelY) > 0.35 && Math.abs(caughtInertiaVelY) > 0.35) {
        launchVelY = Math.max(-9.0, Math.min(9.0, launchVelY + caughtInertiaVelY * 0.58));
      }
      caughtInertiaVelY = 0;
      caughtInertiaTs = 0;
      // Seamless zero-drop handoff inside the ALREADY-RUNNING scrollRaf loop!
      comp.phase = "inertia";
      comp.velY = launchVelY;
      ensureScrollLoop();
    } else if (wasScroll && !comp && Math.hypot(vx, vy) > 0.10) {
      const anchorX = touchStartX;
      const anchorY = touchStartY;
      touchInertiaScrolling = true;
      if (typeof api.carafe_set_touch_scrolling === "function") {
        api.carafe_set_touch_scrolling(true);
      }
      let prevTs = 0;
      const stepInertia = (ts) => {
        const dt = prevTs === 0 ? 16.67 : Math.min(32, Math.max(4, ts - prevTs));
        prevTs = ts;
        const decay = Math.pow(0.998, dt);
        vx *= decay;
        vy *= decay;
        if (Math.hypot(vx, vy) < 0.025) {
          momentumRaf = 0;
          clearTouchInertiaFlag(true);
          return;
        }
        api.carafe_scroll_wheel(anchorX, anchorY, -vx * dt, -vy * dt);
        const moved = redraw();
        if (!moved) {
          momentumRaf = 0;
          clearTouchInertiaFlag(true);
          return;
        }
        momentumRaf = requestAnimationFrame(stepInertia);
      };
      momentumRaf = requestAnimationFrame(stepInertia);
    } else if (comp) {
      stopScrollLoop();
      requestAnimationFrame(() => flushCompScroll(true));
    } else {
      scheduleRedraw();
    }
  });

  addEvt(canvas, "touchcancel", () => {
    cancelLongPress();
    stopEdgeAutoScroll();
    stopMomentum(false);
    pendingTouch = null;
    longPressFired = false;
  });

  // Declarative Edge-Swipe Gesture Arbitration (`onEdgeSwipe`):
  // - `touchstart` stays `{ passive: true }` so native iOS back-swipe & 120Hz scrolling stay untouched.
  // - Non-passive `touchmove` is ONLY attached while Sidra's arbiter arms an active edge-swipe,
  //   and `preventDefault()` is called conditionally ONLY once horizontal direction locks!
  let edgeSwipe = null;
  let edgeSwipeRaf = 0;
  let edgeSwipePending = null;
  let edgeSwipeListenersAttached = false;

  const cancelEdgeSwipeRaf = () => {
    if (edgeSwipeRaf) {
      cancelAnimationFrame(edgeSwipeRaf);
      edgeSwipeRaf = 0;
    }
    edgeSwipePending = null;
  };

  const flushEdgeSwipeMove = () => {
    edgeSwipeRaf = 0;
    if (!edgeSwipePending || !edgeSwipe || !edgeSwipe.locked || !api) return;
    const pt = edgeSwipePending;
    edgeSwipePending = null;
    api.carafe_edge_swipe_move(pt.x, pt.y);
    redraw();
  };

  const onEdgeTouchMove = (ev) => {
    if (!edgeSwipe || !api || typeof api.carafe_edge_swipe_move !== "function") return;
    if (!ev.touches || ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const [lx, ly] = localXY(t.clientX, t.clientY);
    const now = performance.now();

    if (!edgeSwipe.locked) {
      const state = api.carafe_edge_swipe_move(lx, ly) | 0;
      if (state === 0) {
        detachEdgeSwipeListeners();
        edgeSwipe = null;
        return;
      }
      if (state !== 2) {
        return;
      }
      edgeSwipe.locked = true;
      cancelLongPress();
      stopMomentum(false);
      pendingTouch = null;
      touchPanned = false;
      longPressFired = false;
      ev.preventDefault();
      ev.stopPropagation();
      edgeSwipe.lastX = lx;
      edgeSwipe.lastY = ly;
      edgeSwipe.samples.push({ x: lx, t: now });
      redraw();
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();
    edgeSwipe.lastX = lx;
    edgeSwipe.lastY = ly;
    edgeSwipe.samples.push({ x: lx, t: now });
    while (edgeSwipe.samples.length > 8 || (edgeSwipe.samples.length > 2 && now - edgeSwipe.samples[0].t > 90)) {
      edgeSwipe.samples.shift();
    }
    edgeSwipePending = { x: lx, y: ly };
    if (!edgeSwipeRaf) {
      edgeSwipeRaf = requestAnimationFrame(flushEdgeSwipeMove);
    }
  };

  const finishEdgeSwipe = (ev, cancelled) => {
    const cur = edgeSwipe;
    detachEdgeSwipeListeners();
    edgeSwipe = null;
    cancelEdgeSwipeRaf();
    if (!cur || !api || typeof api.carafe_edge_swipe_end !== "function") return;
    if (!cur.locked) {
      api.carafe_edge_swipe_end(0, true);
      return;
    }
    if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
    if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
    touchPanned = false;
    longPressFired = false;
    let vx = 0;
    if (!cancelled && cur.samples.length >= 2) {
      const last = cur.samples[cur.samples.length - 1];
      const first = cur.samples[0];
      const dt = Math.max(8, last.t - first.t);
      if (performance.now() - last.t < 100) {
        vx = (last.x - first.x) / dt;
      }
    }
    if (typeof api.carafe_edge_swipe_move === "function") {
      api.carafe_edge_swipe_move(cur.lastX, cur.lastY);
    }
    api.carafe_edge_swipe_end(vx, !!cancelled);
    redraw();
  };

  const onEdgeTouchEnd = (ev) => finishEdgeSwipe(ev, false);
  const onEdgeTouchCancel = (ev) => finishEdgeSwipe(ev, true);

  const attachEdgeSwipeListeners = () => {
    if (edgeSwipeListenersAttached) return;
    edgeSwipeListenersAttached = true;
    window.addEventListener("touchmove", onEdgeTouchMove, { capture: true, passive: false });
    window.addEventListener("touchend", onEdgeTouchEnd, { capture: true, passive: false });
    window.addEventListener("touchcancel", onEdgeTouchCancel, { capture: true, passive: false });
  };

  const detachEdgeSwipeListeners = () => {
    if (!edgeSwipeListenersAttached) return;
    edgeSwipeListenersAttached = false;
    try { window.removeEventListener("touchmove", onEdgeTouchMove, { capture: true, passive: false }); } catch (_) {}
    try { window.removeEventListener("touchend", onEdgeTouchEnd, { capture: true, passive: false }); } catch (_) {}
    try { window.removeEventListener("touchcancel", onEdgeTouchCancel, { capture: true, passive: false }); } catch (_) {}
  };

  addEvt(window, "touchstart", (ev) => {
    if (!api || typeof api.carafe_edge_swipe_start !== "function") return;
    if (!ev.touches || ev.touches.length !== 1) {
      if (edgeSwipe) finishEdgeSwipe(null, true);
      return;
    }
    const tgt = ev.target;
    if (tgt !== canvas) return;
    const t = ev.touches[0];
    const [lx, ly] = localXY(t.clientX, t.clientY);
    const mode = api.carafe_edge_swipe_start(lx, ly) | 0;
    if (mode !== 1 && mode !== 2) return;
    const now = performance.now();
    edgeSwipe = {
      mode,
      locked: false,
      lastX: lx,
      lastY: ly,
      samples: [{ x: lx, t: now }],
    };
    attachEdgeSwipeListeners();
  }, { capture: true, passive: true });

  addEvt(canvas, "wheel", (ev) => {
    ev.preventDefault();
    const [x, y] = localXY(ev.clientX, ev.clientY);
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16.0 : (ev.deltaMode === 2 ? ev.deltaY * curH : ev.deltaY);
    const dx = ev.deltaMode === 1 ? ev.deltaX * 16.0 : (ev.deltaMode === 2 ? ev.deltaX * curW : ev.deltaX);

    // Desktop trackpad / wheel zero-upload GPU uniform scroll fast-path (dominant-vertical, non-pinch)
    const verticalDominant = Math.abs(dy) > 0.01 && Math.abs(dy) >= Math.abs(dx) * 1.5 && !ev.ctrlKey;
    if (verticalDominant && typeof api.carafe_wheel_target === "function" && typeof api.carafe_scroll_info === "function") {
      // Reuse active wheel GPU session when pointer remains inside its clip rect (0 Wasm calls!)
      if (comp && comp.phase === "wheel"
        && x >= comp.clipX && x <= comp.clipX + comp.clipW
        && y >= comp.clipY && y <= comp.clipY + comp.clipH) {
        const nextTarget = Math.max(0, Math.min(comp.maxScrollY, comp.targetScrollY + dy));
        if (Math.abs(nextTarget - comp.targetScrollY) < 0.01 && Math.abs(nextTarget - comp.curScrollY) < 0.05) {
          return;
        }
        comp.anchorX = x;
        comp.anchorY = y;
        comp.targetScrollY = nextTarget;
        clearWheelSettleTimer();
        wheelSettleTimer = setTimeout(() => {
          wheelSettleTimer = null;
          if (comp && comp.phase === "wheel") flushCompScroll(true);
        }, 110);
        ensureScrollLoop();
        return;
      }
      if (comp) flushCompScroll(false, true);
      if (api.carafe_wheel_target(x, y) && api.carafe_scroll_info(200) > 0.5) {
        const scrollInOverlay = api.carafe_scroll_info(212) > 0.5;
        if (renderer.canCompScroll(scrollInOverlay)) {
          const clipX = api.carafe_scroll_info(201);
          const clipY = api.carafe_scroll_info(202);
          const clipW = api.carafe_scroll_info(203);
          const clipH = api.carafe_scroll_info(204);
          const sy = api.carafe_scroll_info(205);
          const maxScrollY = api.carafe_scroll_info(206);
          const nodeId = Math.round(api.carafe_scroll_info(211));
          const sameVbo = carriedVbo
            && carriedVbo.inOverlay === scrollInOverlay
            && carriedVbo.nodeId === nodeId
            && Math.abs(carriedVbo.clipX - clipX) < 0.5
            && Math.abs(carriedVbo.clipY - clipY) < 0.5
            && Math.abs(carriedVbo.clipW - clipW) < 0.5
            && Math.abs(carriedVbo.clipH - clipH) < 0.5;
          const vboSy = sameVbo ? carriedVbo.vboScrollY : sy;
          const curSy = sameVbo ? carriedVbo.curScrollY : sy;
          const nextTarget = Math.max(0, Math.min(maxScrollY, curSy + dy));
          if (Math.abs(nextTarget - curSy) < 0.01) {
            return;
          }
          carriedVbo = null;
          comp = {
            nodeId,
            inOverlay: scrollInOverlay,
            clipX,
            clipY,
            clipW,
            clipH,
            startScrollY: curSy,
            wasmScrollY: sy,
            vboScrollY: vboSy,
            curScrollY: curSy,
            renderedY: curSy,
            targetScrollY: nextTarget,
            maxScrollY,
            innerY: api.carafe_scroll_info(207),
            innerH: api.carafe_scroll_info(208),
            contentH: api.carafe_scroll_info(209),
            overscanY: api.carafe_scroll_info(210),
            anchorX: x,
            anchorY: y,
            startY: y,
            moved: true,
            phase: "wheel",
            velY: 0,
          };
          clearWheelSettleTimer();
          wheelSettleTimer = setTimeout(() => {
            wheelSettleTimer = null;
            if (comp && comp.phase === "wheel") flushCompScroll(true);
          }, 110);
          ensureScrollLoop();
          return;
        }
      }
    }
    if (comp) stopMomentum(false);
    api.carafe_scroll_wheel(x, y, dx, dy);
    scheduleRedraw();
  }, { passive: false });

  // CJK / third-party IME & mobile software keyboard handling
  addEvt(imeInput, "compositionstart", () => {
    composing = true;
    lastPreedit = "";
    lastNonEmptyPreedit = "";
    compositionClearedByDelete = false;
    lastCompCommitText = "";
    lastInputCommitText = "";
    if (hasImeMirrorApi()) {
      compPrefix = mirrorText.slice(0, mirrorStart);
      compSuffix = mirrorText.slice(mirrorEnd);
    }
  });
  addEvt(imeInput, "compositionupdate", (ev) => {
    composing = true;
    const data = (ev && ev.data) || "";
    lastPreedit = data;
    if (data.length > 0) {
      lastNonEmptyPreedit = data;
      compositionClearedByDelete = false;
    } else {
      compositionClearedByDelete = true;
    }
    api.carafe_ime_preedit(data);
    scheduleRedraw();
  });
  addEvt(imeInput, "compositionend", (ev) => {
    const wasCleared = compositionClearedByDelete;
    const prevPreedit = lastPreedit || lastNonEmptyPreedit;
    composing = false;
    compositionClearedByDelete = false;
    lastPreedit = "";
    lastNonEmptyPreedit = "";
    const now = performance.now();
    const evData = (ev && ev.data) || "";
    const domText = extractCompDelta(imeInput.value);
    const recentCompBackspace = (now - lastComposingBackspaceTs) < 80;
    const isMirror = hasImeMirrorApi();

    // Guard 1: If a preceding `input` (`insertText` / `insertFromComposition`) with `isComposing=false`
    // already committed this exact text right before `compositionend`, never commit a second copy.
    if (evData.length > 0
      && (domText.length === 0 || (isMirror && imeInput.value === mirrorText))
      && evData === lastInputCommitText && (now - lastInputCommitTs) < 80) {
      lastInputCommitText = "";
      lastCompCommitText = "";
      api.carafe_ime_commit("");
      syncImeMirror(true);
      scheduleRedraw();
      return;
    }

    // Guard 2: Guard against third-party / WebKit IMEs that emit `compositionend` with stale `ev.data`
    // (e.g. single letter "a") right after Backspace already emptied the composing buffer.
    // In Safari's `deleteCompositionText` -> `compositionend("上")` -> `insertFromComposition("上")` order,
    // `domText` is empty during `compositionend` while `evData` ("上") differs from `prevPreedit` ("hh"),
    // so only suppress when `evData` is empty or matches `prevPreedit`.
    let committed = evData;
    if (domText.length === 0 && (
      (wasCleared && (evData.length === 0 || evData === prevPreedit))
      || (recentCompBackspace && evData.length > 0 && evData === prevPreedit)
    )) {
      committed = "";
    }
    if (committed.length > 0) {
      lastCompCommitText = committed;
      lastCompCommitTs = now;
    } else {
      lastCompCommitText = "";
    }
    api.carafe_ime_commit(committed);
    syncImeMirror(true);
    scheduleRedraw();
  });
  addEvt(imeInput, "blur", () => {
    if (composing || lastPreedit.length > 0) {
      composing = false;
      lastPreedit = "";
      lastNonEmptyPreedit = "";
      compositionClearedByDelete = false;
      if (api && typeof api.carafe_ime_preedit === "function") {
        api.carafe_ime_preedit("");
        scheduleRedraw();
      }
    }
    lastCompCommitText = "";
    lastInputCommitText = "";
  });
  addEvt(imeInput, "beforeinput", (ev) => {
    const itype = (ev && ev.inputType) || "";
    const isDeleteBack = DELETE_BACKWARD_TYPES.has(itype);
    const isDeleteFwd = itype === "deleteContentForward" || itype === "deleteWordForward";
    const isEmptyCompInsert = itype === "insertCompositionText" && (!ev.data || ev.data.length === 0);
    const isCompEvent = itype.includes("Composition");
    const domText = extractCompDelta(imeInput.value);

    // Self-heal stuck `composing` state when browser signals composition ended or buffer + preedit are both empty
    if (composing && ((ev && ev.isComposing === false && !isCompEvent)
      || (isDeleteBack && !isCompEvent && lastPreedit.length === 0 && domText.length === 0))) {
      const hadPreedit = lastPreedit.length > 0;
      composing = false;
      compositionClearedByDelete = false;
      if (hadPreedit) {
        lastPreedit = "";
        lastNonEmptyPreedit = "";
        api.carafe_ime_preedit("");
        scheduleRedraw();
        if (isDeleteBack) {
          ev.preventDefault();
          lastBeforeInputBackspaceTs = performance.now();
          syncImeMirror(true);
          return;
        }
      }
    }

    if (composing) {
      if (itype === "insertFromComposition") {
        compositionClearedByDelete = false;
        return;
      }
      if (isDeleteBack || isEmptyCompInsert) {
        lastComposingBackspaceTs = performance.now();
        if (isEmptyCompInsert || itype === "deleteCompositionText" || itype === "deleteByComposition" || lastPreedit.length <= 1) {
          compositionClearedByDelete = true;
        }
      }
      return;
    }

    const now = performance.now();
    if (isDeleteBack) {
      ev.preventDefault();
      if (now - lastKeydownBackspaceTs > 16) {
        lastBeforeInputBackspaceTs = now;
        api.carafe_key_down("Backspace", false, false);
        scheduleRedraw();
      }
      syncImeMirror(true);
    } else if (isDeleteFwd) {
      ev.preventDefault();
      if (now - lastKeydownDeleteTs > 16) {
        lastBeforeInputDeleteTs = now;
        api.carafe_key_down("Delete", false, false);
        scheduleRedraw();
      }
      syncImeMirror(true);
    } else if (itype === "insertLineBreak" || itype === "insertParagraph") {
      ev.preventDefault();
      if (now - lastKeydownEnterTs > 50) {
        lastBeforeInputEnterTs = now;
        api.carafe_key_down("Enter", false, false);
        scheduleRedraw();
      }
      syncImeMirror(true);
    }
  });
  addEvt(imeInput, "input", (ev) => {
    if (resettingSentinel || syncingIme) return;
    const itype = (ev && ev.inputType) || "";
    const val = imeInput.value;
    const isMirror = hasImeMirrorApi();
    const domText = isMirror ? extractCompDelta(val) : stripSentinel(val);
    const now = performance.now();

    if (!composing && ev && ev.isComposing === true && itype === "insertCompositionText") {
      composing = true;
      if (isMirror) {
        compPrefix = mirrorText.slice(0, mirrorStart);
        compSuffix = mirrorText.slice(mirrorEnd);
      }
    }

    if (composing) {
      // Safari / iOS WebKit emits `insertFromComposition` as part of an active composition commit
      // right before `compositionend`. Keep `composing = true` so `compositionend` commits once.
      if (itype === "insertFromComposition") {
        compositionClearedByDelete = false;
        return;
      }
      // Third-party / mobile IMEs often delete the final composing letter via `input`
      // without emitting `compositionupdate("")` or `compositionend`; sync preedit to DOM.
      const isDel = DELETE_BACKWARD_TYPES.has(itype)
        || (itype === "insertCompositionText" && (!ev.data || ev.data.length === 0));
      if (domText.length === 0 && (isDel || lastPreedit.length > 0 || (ev && ev.isComposing === false))) {
        compositionClearedByDelete = true;
        if (lastPreedit.length > 0) {
          lastPreedit = "";
          api.carafe_ime_preedit("");
          scheduleRedraw();
        }
        // NEVER clear `composing` on `deleteCompositionText` / `deleteByComposition` — Safari/WebKit
        // emits `deleteCompositionText` as step 1 of EVERY IME commit (followed by `insertFromComposition`
        // + `compositionend`). Clearing `composing` here caused double commits!
        if ((ev && ev.isComposing === false && !itype.includes("Composition"))
          || itype === "deleteContentBackward") {
          composing = false;
          compositionClearedByDelete = false;
          lastNonEmptyPreedit = "";
          if (isMirror) {
            syncImeMirror(true);
          } else if (imeInput.value !== "  ") {
            resetSentinel();
          }
        }
      } else if (domText.length > 0 && domText !== lastPreedit && (isDel || itype === "insertCompositionText")) {
        lastPreedit = domText;
        lastNonEmptyPreedit = domText;
        compositionClearedByDelete = false;
        api.carafe_ime_preedit(domText);
        scheduleRedraw();
      }
      return;
    }

    if (isMirror) {
      const evData = (ev && typeof ev.data === "string") ? ev.data : "";
      const diff = diffMirrorChange(mirrorText, val, mirrorStart, mirrorEnd);

      // Ignore Safari / third-party IME trailing `insertFromComposition` or duplicate `insertText`
      // immediately after `compositionend` already committed the exact same text.
      if (itype === "insertFromComposition") {
        if ((diff.inserted.length === 0 && diff.delStart === diff.delEnd)
          || ((diff.inserted === lastCompCommitText || evData === lastCompCommitText) && (now - lastCompCommitTs) < 80)) {
          lastCompCommitText = "";
          syncImeMirror(true);
          return;
        }
      }
      if ((itype === "insertText" || itype === "")
        && lastCompCommitText.length > 0 && (now - lastCompCommitTs) < 80
        && (diff.inserted === lastCompCommitText || evData === lastCompCommitText || (diff.inserted.length === 0 && val === mirrorText))) {
        lastCompCommitText = "";
        syncImeMirror(true);
        return;
      }

      if (DELETE_BACKWARD_TYPES.has(itype)) {
        if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
          if (diff.delEnd > diff.delStart && !(diff.delStart === mirrorStart && diff.delEnd === mirrorEnd)) {
            api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
          }
          api.carafe_key_down("Backspace", false, false);
          scheduleRedraw();
        }
        syncImeMirror(true);
        return;
      }
      if (itype === "deleteContentForward" || itype === "deleteWordForward") {
        if (now - lastKeydownDeleteTs > 16 && now - lastBeforeInputDeleteTs > 16) {
          if (diff.delEnd > diff.delStart && !(diff.delStart === mirrorStart && diff.delEnd === mirrorEnd)) {
            api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
          }
          api.carafe_key_down("Delete", false, false);
          scheduleRedraw();
        }
        syncImeMirror(true);
        return;
      }
      if (itype === "insertLineBreak" || itype === "insertParagraph") {
        if (now - lastKeydownEnterTs > 50 && now - lastBeforeInputEnterTs > 50) {
          api.carafe_key_down("Enter", false, false);
          scheduleRedraw();
        }
        syncImeMirror(true);
        return;
      }

      if (diff.delStart === diff.delEnd && diff.inserted.length === 0) {
        syncImeMirror(false);
        return;
      }
      if (diff.inserted.length === 0 && diff.delEnd > diff.delStart) {
        // Fallback input-only deletion (e.g. mobile keyboards that mutate DOM without `beforeinput`)
        if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
          if (diff.delStart === mirrorStart && diff.delEnd === mirrorEnd && mirrorStart < mirrorEnd) {
            api.carafe_key_down("Backspace", false, false);
          } else if (diff.delEnd === mirrorStart && diff.delStart === mirrorStart - 1 && mirrorStart === mirrorEnd) {
            api.carafe_key_down("Backspace", false, false);
          } else if (diff.delStart === mirrorStart && diff.delEnd === mirrorStart + 1 && mirrorStart === mirrorEnd) {
            api.carafe_key_down("Delete", false, false);
          } else {
            api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
            api.carafe_key_down("Backspace", false, false);
          }
          scheduleRedraw();
        }
        syncImeMirror(true);
        return;
      }

      if (diff.inserted.length > 0) {
        if (diff.delStart !== mirrorStart || diff.delEnd !== mirrorEnd) {
          api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
        }
        lastInputCommitText = diff.inserted;
        lastInputCommitTs = now;
        api.carafe_text_input(diff.inserted);
        scheduleRedraw();
      }
      syncImeMirror(true);
      return;
    }

    // Legacy sentinel mode (when Wasm app does not export mirror APIs)
    if (itype === "insertFromComposition") {
      if (domText.length === 0 || (domText === lastCompCommitText && (now - lastCompCommitTs) < 80)) {
        lastCompCommitText = "";
        resetSentinel();
        return;
      }
    }
    if ((itype === "insertText" || itype === "") && domText.length > 0
      && domText === lastCompCommitText && (now - lastCompCommitTs) < 80) {
      lastCompCommitText = "";
      resetSentinel();
      return;
    }

    if (DELETE_BACKWARD_TYPES.has(itype)) {
      if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
        api.carafe_key_down("Backspace", false, false);
        scheduleRedraw();
      }
      resetSentinel();
      return;
    }
    if (itype === "deleteContentForward" || itype === "deleteWordForward") {
      if (now - lastKeydownDeleteTs > 16 && now - lastBeforeInputDeleteTs > 16) {
        api.carafe_key_down("Delete", false, false);
        scheduleRedraw();
      }
      resetSentinel();
      return;
    }

    if (val.length < 2 && domText.length === 0) {
      // Fallback backspace detection on IMEs/browsers that mutate the sentinel without `beforeinput`
      if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
        api.carafe_key_down("Backspace", false, false);
        scheduleRedraw();
      }
      resetSentinel();
      return;
    }

    if (domText.length > 0) {
      lastInputCommitText = domText;
      lastInputCommitTs = now;
      api.carafe_text_input(domText);
      scheduleRedraw();
    }
    resetSentinel();
  });

  // Continuous iOS keyboard spacebar-trackpad cursor sliding & selection sync:
  // In mirrored `<textarea>` mode, NEVER mutate `imeInput.value` or call `setSelectionRange`
  // during drag so iOS keeps the trackpad session alive smoothly across characters & lines!
  addEvt(document, "selectionchange", () => {
    if (composing || syncingIme || resettingSentinel || document.activeElement !== imeInput) return;
    if (hasImeMirrorApi()) {
      if (imeInput.value !== mirrorText) return;
      const s = typeof imeInput.selectionStart === "number" ? imeInput.selectionStart : 0;
      const e = typeof imeInput.selectionEnd === "number" ? imeInput.selectionEnd : s;
      if (s === mirrorStart && e === mirrorEnd) return;
      const dir = imeInput.selectionDirection;
      const anchor = dir === "backward" ? e : s;
      const cursor = dir === "backward" ? s : e;
      mirrorStart = s;
      mirrorEnd = e;
      lastWasmStart = s;
      lastWasmEnd = e;
      api.carafe_ime_set_selection(anchor, cursor);
      scheduleRedraw();
      return;
    }
    if (!isTouchFocused) return;
    if (performance.now() - lastSentinelResetTs < 80) return;
    if (imeInput.value !== "  ") return;
    if (imeInput.selectionStart !== imeInput.selectionEnd) return;
    const pos = imeInput.selectionStart;
    if (pos === 0) {
      api.carafe_key_down("ArrowLeft", false, false);
      resetTouchSentinel();
      scheduleRedraw();
    } else if (pos === 2) {
      api.carafe_key_down("ArrowRight", false, false);
      resetTouchSentinel();
      scheduleRedraw();
    }
  });

  addEvt(window, "paste", (ev) => {
    const raw = ev.clipboardData && (ev.clipboardData.getData("text/plain") || ev.clipboardData.getData("text"));
    if (raw) {
      ev.preventDefault();
      const txt = raw.replace(/\r\n?/g, "\n");
      api.carafe_text_input(txt);
      syncImeMirror(true);
      scheduleRedraw();
    }
  });

  addEvt(window, "keydown", (ev) => {
    const isImeiUnknownKey = ev.key === "Process" || ev.key === "Unidentified" || ev.keyCode === 229;
    const isPhysicalBackspace = ev.key === "Backspace" || ev.code === "Backspace" || ev.keyCode === 8;
    const isPhysicalDelete = ev.key === "Delete" || ev.code === "Delete" || ev.keyCode === 46;

    if (composing) {
      // Self-heal stuck `composing` flag if browser explicitly reports `isComposing === false`
      if (ev.isComposing === false && !isImeiUnknownKey) {
        const hadPreedit = lastPreedit.length > 0;
        composing = false;
        compositionClearedByDelete = false;
        if (hadPreedit) {
          lastPreedit = "";
          api.carafe_ime_preedit("");
          scheduleRedraw();
          if (isPhysicalBackspace && extractCompDelta(imeInput.value).length === 0) {
            ev.preventDefault();
            lastKeydownBackspaceTs = performance.now();
            syncImeMirror(true);
            return;
          }
        }
      } else {
        if (isPhysicalBackspace) {
          lastComposingBackspaceTs = performance.now();
        }
        return;
      }
    }

    if (!isImeiUnknownKey && ev.key && ev.key.length === 1) {
      lastCompCommitText = "";
    }
    const cmd = ev.metaKey || ev.ctrlKey;
    const cmdKey = cmd && CMD_KEYS.has(ev.key);
    let resolvedKey = ev.key;
    // Handle desktop third-party IMEs that report Backspace/Delete with `key: "Process"`/`"Unidentified"`
    // when not composing (note: mobile soft keyboards leave `ev.code === ""` and go via `beforeinput`/`input`).
    if (isImeiUnknownKey && !ev.isComposing) {
      if (ev.code === "Backspace" || ev.keyCode === 8) resolvedKey = "Backspace";
      else if (ev.code === "Delete" || ev.keyCode === 46) resolvedKey = "Delete";
    }
    if (SPECIAL_KEYS.has(resolvedKey) || cmdKey) {
      if (cmd && !ev.altKey && (resolvedKey === "v" || resolvedKey === "V")) {
        // Let the browser's native `paste` event insert clipboard text once synchronously;
        // forwarding `Cmd/Ctrl+V` into Wasm would also trigger async `navigator.clipboard.readText()`
        // and double-paste the same text.
        return;
      }
      ev.preventDefault();
      const now = performance.now();
      if (resolvedKey === "Backspace") lastKeydownBackspaceTs = now;
      else if (resolvedKey === "Delete") lastKeydownDeleteTs = now;
      else if (resolvedKey === "Enter") lastKeydownEnterTs = now;
      api.carafe_key_down(resolvedKey, ev.shiftKey, cmd);
      if (document.activeElement === imeInput && hasImeMirrorApi()) {
        syncImeMirror(true);
      }
      scheduleRedraw();
    } else if (ev.key.length === 1 && !cmd && !ev.altKey && document.activeElement !== imeInput) {
      api.carafe_text_input(ev.key);
      scheduleRedraw();
    }
  });

  const onViewportResize = () => {
    if (comp) flushCompScroll(false, false);
    metricsDirty = true;
    scheduleRedraw();
  };
  let resizeObserver = null;
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(onViewportResize);
    resizeObserver.observe(canvas);
  }
  addEvt(window, "resize", onViewportResize);
  if (window.visualViewport) {
    addEvt(window.visualViewport, "resize", onViewportResize);
    addEvt(window.visualViewport, "scroll", onViewportResize);
  }
  if (typeof document !== "undefined") {
    addEvt(document, "visibilitychange", () => {
      isHidden = !!document.hidden;
      if (isHidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        rafScheduled = false;
        stopScrollLoop();
        stopEdgeAutoScroll();
        if (momentumRaf) { cancelAnimationFrame(momentumRaf); momentumRaf = 0; }
      } else {
        if (api && typeof api.carafe_reset_anim_clock === "function") {
          api.carafe_reset_anim_clock();
        }
        metricsDirty = true;
        dirtyWhileHidden = false;
        scheduleRedraw();
      }
    });
  }
  addEvt(canvas, "webglcontextlost", (ev) => {
    if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    rafScheduled = false;
    stopScrollLoop();
  });
  addEvt(canvas, "webglcontextrestored", () => {
    renderer.cachedBaseGen = -1;
    renderer.resetAllPages(curDpr);
    scheduleRedraw();
  });
  addEvt(window, "blur", () => {
    composing = false;
    lastPreedit = "";
    lastNonEmptyPreedit = "";
    compositionClearedByDelete = false;
    lastCompCommitText = "";
    lastInputCommitText = "";
    if (api) { api.carafe_blur(); scheduleRedraw(); }
  });

  // ============================================================================
  // Stateful Hot Module Replacement (Zero-Flash WasmGC Swap + Flat Error Overlay)
  // ============================================================================
  let hmrOverlayEl = null;
  let hmrPillEl = null;
  let hmrPillTimer = null;
  let hmrStream = null;
  let hmrReconnectTimer = null;
  let hmrClosed = false;
  let hmrInFlight = false;
  let hmrPendingReload = null;
  let hmrCount = 0;

  const hideHmrOverlay = () => {
    if (hmrOverlayEl && hmrOverlayEl.parentNode) {
      hmrOverlayEl.parentNode.removeChild(hmrOverlayEl);
    }
    hmrOverlayEl = null;
  };

  const showHmrOverlay = (title, message) => {
    hideHmrOverlay();
    const wrap = document.createElement("div");
    wrap.id = "carafe-hmr-overlay";
    Object.assign(wrap.style, {
      position: "fixed",
      inset: "0",
      zIndex: "2147483646",
      background: "rgba(17, 18, 20, 0.84)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "24px",
      boxSizing: "border-box",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    });

    const box = document.createElement("div");
    Object.assign(box.style, {
      width: "min(780px, 100%)",
      maxHeight: "82vh",
      display: "flex",
      flexDirection: "column",
      background: "#18191C",
      color: "#F4F4F5",
      border: "1px solid #DC2626",
      borderRadius: "4px",
      overflow: "hidden",
    });

    const hdr = document.createElement("div");
    Object.assign(hdr.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "10px 14px",
      background: "#221518",
      borderBottom: "1px solid #DC2626",
      fontSize: "13px",
      fontWeight: "600",
      color: "#FCA5A5",
    });
    const hdrTitle = document.createElement("span");
    hdrTitle.textContent = title || "Carafe HMR Build Error";
    const dismissBtn = document.createElement("button");
    dismissBtn.textContent = "Dismiss (Esc)";
    Object.assign(dismissBtn.style, {
      background: "#18191C",
      color: "#F4F4F5",
      border: "1px solid #4E5360",
      borderRadius: "3px",
      padding: "4px 10px",
      fontSize: "12px",
      cursor: "pointer",
      fontFamily: "inherit",
    });
    dismissBtn.addEventListener("click", hideHmrOverlay);
    hdr.appendChild(hdrTitle);
    hdr.appendChild(dismissBtn);

    const pre = document.createElement("pre");
    pre.textContent = String(message || "Unknown build failure");
    Object.assign(pre.style, {
      margin: "0",
      padding: "14px",
      overflow: "auto",
      fontSize: "12.5px",
      lineHeight: "1.55",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      color: "#F4F4F5",
      background: "#18191C",
      userSelect: "text",
      webkitUserSelect: "text",
    });

    box.appendChild(hdr);
    box.appendChild(pre);
    wrap.appendChild(box);
    document.body.appendChild(wrap);
    hmrOverlayEl = wrap;
  };

  const showHmrPill = (text, tone) => {
    if (hmrPillTimer) { clearTimeout(hmrPillTimer); hmrPillTimer = null; }
    if (!hmrPillEl) {
      const el = document.createElement("div");
      el.id = "carafe-hmr-pill";
      Object.assign(el.style, {
        position: "fixed",
        right: "14px",
        bottom: "14px",
        zIndex: "2147483645",
        padding: "5px 10px",
        borderRadius: "3px",
        fontSize: "12px",
        fontWeight: "600",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        pointerEvents: "none",
      });
      document.body.appendChild(el);
      hmrPillEl = el;
    }
    const isBuilding = tone === "building";
    const isErr = tone === "error";
    hmrPillEl.textContent = text;
    hmrPillEl.style.background = isErr ? "#221518" : (isBuilding ? "#18191C" : "#0F291A");
    hmrPillEl.style.color = isErr ? "#FCA5A5" : (isBuilding ? "#E4E4E7" : "#86EFAC");
    hmrPillEl.style.border = `1px solid ${isErr ? "#DC2626" : (isBuilding ? "#4E5360" : "#15803D")}`;
    hmrPillEl.style.display = "block";
    if (!isBuilding) {
      hmrPillTimer = setTimeout(() => {
        if (hmrPillEl) hmrPillEl.style.display = "none";
      }, 1800);
    }
  };

  addEvt(window, "keydown", (ev) => {
    if (ev.key === "Escape" && hmrOverlayEl) {
      hideHmrOverlay();
    }
  });

  const saveState = () => {
    if (!api || typeof api.carafe_hmr_save !== "function") return "";
    try { return String(api.carafe_hmr_save() || ""); } catch (_) { return ""; }
  };

  const hotReload = async (nextGlueUrl) => {
    if (hmrInFlight) {
      hmrPendingReload = nextGlueUrl || glueUrl;
      return false;
    }
    hmrInFlight = true;
    const t0 = performance.now();
    try {
      const targetGlue = nextGlueUrl || glueUrl;
      const bust = `${Date.now()}-${++reloadSeq}`;
      const glueBustUrl = withCacheBust(resolveUrl(targetGlue), bust);
      const wasmBustUrl = withCacheBust(deriveWasmUrl(targetGlue), bust);

      // Step 1: Fetch & compile fresh WasmGC module while old app stays live & interactive
      const [wasmRes, freshGlue] = await Promise.all([
        fetch(wasmBustUrl, { cache: "no-store" }),
        import(glueBustUrl),
      ]);
      if (!wasmRes.ok) {
        throw new Error(`Failed to fetch updated Wasm module (${wasmRes.status}): ${wasmBustUrl}`);
      }
      const wasmBytes = await wasmRes.arrayBuffer();
      const compiledMod = await WebAssembly.compile(wasmBytes);

      // Step 2: Atomic swap (< 3ms) on the SAME live WebGL2 context + 4K Glyph Atlas + Image cache
      flushCompScroll(false);
      const snapshot = saveState();
      const prevApi = api;
      instanceGen += 1;
      const nextGen = instanceGen;
      clearAsyncResources();
      if (prevApi && typeof prevApi.carafe_hmr_dispose === "function") {
        try { prevApi.carafe_hmr_dispose(); } catch (_) {}
      }

      await freshGlue.instantiate(compiledMod, { env: makeEnv(nextGen) });
      api = freshGlue;
      if (snapshot && typeof api.carafe_hmr_restore === "function") {
        try { api.carafe_hmr_restore(snapshot); } catch (_) {}
      }
      refreshMetrics();
      api.carafe_init(curW, curH);
      if (typeof api.carafe_on_image_loaded === "function") {
        for (const [imgUrl, entry] of renderer.imgCache.entries()) {
          if (entry && entry.tex && entry.width > 0 && entry.height > 0) {
            api.carafe_on_image_loaded(imgUrl, entry.width, entry.height);
          }
        }
      }
      redraw();
      syncNativeFilePicker();

      hideHmrOverlay();
      hmrCount += 1;
      const elapsed = Math.max(1, Math.round(performance.now() - t0));
      showHmrPill(`HMR #${hmrCount} · ${elapsed}ms`, "ok");
      return true;
    } catch (err) {
      showHmrOverlay("Carafe HMR Swap Error", String(err && err.stack ? err.stack : err));
      showHmrPill("HMR swap failed", "error");
      return false;
    } finally {
      hmrInFlight = false;
      if (hmrPendingReload !== null) {
        const queued = hmrPendingReload;
        hmrPendingReload = null;
        hotReload(queued);
      }
    }
  };

  // Resolve HMR endpoint: explicit opts.hmr OR <meta name="carafe-hmr" content="/__hmr">
  let hmrEndpoint = null;
  if (opts && opts.hmr === false) {
    hmrEndpoint = null;
  } else if (opts && typeof opts.hmr === "string" && opts.hmr.length > 0) {
    hmrEndpoint = opts.hmr;
  } else if (opts && opts.hmr === true) {
    hmrEndpoint = "/__hmr";
  } else if (typeof document !== "undefined" && document.querySelector) {
    const meta = document.querySelector('meta[name="carafe-hmr"]');
    if (meta && meta.getAttribute("content")) {
      hmrEndpoint = meta.getAttribute("content");
    }
  }

  const connectHmr = () => {
    if (!hmrEndpoint || hmrClosed) return;
    if (hmrStream) { try { hmrStream.close(); } catch (_) {} }
    hmrStream = openSseStream(hmrEndpoint, {
      onEvent: (evType, payload) => {
        let info = {};
        try { if (payload) info = JSON.parse(payload); } catch (_) {}
        if (evType === "connected") {
          if (info.status === "error" && info.error) {
            showHmrOverlay("Sidra Compile Error", info.error);
          } else {
            hideHmrOverlay();
          }
        } else if (evType === "building") {
          showHmrPill("HMR · rebuilding…", "building");
        } else if (evType === "reload") {
          hotReload(info.glueUrl || glueUrl);
        } else if (evType === "full-reload") {
          window.location.reload();
        } else if (evType === "error") {
          showHmrOverlay(
            info.durationMs ? `Sidra Compile Error (${info.durationMs}ms)` : "Sidra Compile Error",
            info.message || info.error || payload
          );
          showHmrPill("HMR · build error", "error");
        }
      },
      onError: () => {
        if (hmrClosed) return;
        if (hmrReconnectTimer) clearTimeout(hmrReconnectTimer);
        hmrReconnectTimer = setTimeout(connectHmr, 1200);
      },
    });
  };

  if (hmrEndpoint) {
    connectHmr();
  }

  const disconnectHmr = () => {
    hmrClosed = true;
    if (hmrReconnectTimer) { clearTimeout(hmrReconnectTimer); hmrReconnectTimer = null; }
    if (hmrStream) { try { hmrStream.close(); } catch (_) {} hmrStream = null; }
    if (hmrPillTimer) { clearTimeout(hmrPillTimer); hmrPillTimer = null; }
    hideHmrOverlay();
    if (hmrPillEl && hmrPillEl.parentNode) {
      hmrPillEl.parentNode.removeChild(hmrPillEl);
    }
    hmrPillEl = null;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    instanceGen += 1;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    rafScheduled = false;
    cancelLongPress();
    stopEdgeAutoScroll();
    clearWheelSettleTimer();
    stopScrollLoop();
    cancelEdgeSwipeRaf();
    detachEdgeSwipeListeners();
    edgeSwipe = null;
    if (momentumRaf) { cancelAnimationFrame(momentumRaf); momentumRaf = 0; }
    comp = null;
    carriedVbo = null;
    pendingTouch = null;
    disconnectHmr();
    clearAsyncResources();
    if (resizeObserver) {
      try { resizeObserver.disconnect(); } catch (_) {}
      resizeObserver = null;
    }
    for (let i = 0; i < cleanups.length; i++) {
      cleanups[i]();
    }
    cleanups.length = 0;
    const prevApi = api;
    api = null;
    if (prevApi && typeof prevApi.carafe_hmr_dispose === "function") {
      try { prevApi.carafe_hmr_dispose(); } catch (_) {}
    }
    if (imeInput && imeInput.parentNode) {
      imeInput.parentNode.removeChild(imeInput);
    }
    if (fileInput && fileInput.parentNode) {
      fileInput.parentNode.removeChild(fileInput);
    }
    if (triggerFileInput && triggerFileInput.parentNode) {
      triggerFileInput.parentNode.removeChild(triggerFileInput);
    }
    if (shellStyleEl && shellStyleEl.parentNode) {
      shellStyleEl.parentNode.removeChild(shellStyleEl);
    }
    shellStyleEl = null;
    if (renderer && typeof renderer.dispose === "function") {
      renderer.dispose();
    }
  };

  return {
    get api() { return api; },
    renderer,
    redraw,
    saveState,
    hotReload,
    get hmrCount() { return hmrCount; },
    disconnectHmr,
    dispose,
  };
}
