// Carafe Web GPU Host (`host/web/carafe.js`)
//
// Zero-dependency ES Module executing Carafe's unified 4-primitive GPU DisplayList
// (`OP_QUAD` SDF rounded rects + independent 4-side borders, `OP_TEXT` Canvas2D RGBA8
// GPU Glyph Atlas with dual-page LRU eviction, `OP_LINE` crisp strokes, `OP_IMAGE` async
// GPU textures with rounded SDF clip) directly on WebGL2, driven by Sidra `wasm-gc` with
// pointer drag, touch pan scrolling, clipboard, `fetch`, `EventSource` SSE, timers, and CJK IME.

const FONT_FAMILIES = {
  0: 'system-ui, -apple-system, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Segoe UI", sans-serif',
  1: 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace',
};

const QUAD_VS = `#version 300 es
precision highp float;

uniform vec2 u_viewport;

layout(location = 0) in vec4 a_bounds;
layout(location = 1) in vec4 a_fill;
layout(location = 2) in vec4 a_borderColor;
layout(location = 3) in vec4 a_borders;
layout(location = 4) in vec2 a_extra;
layout(location = 5) in vec4 a_clip;

out vec2 v_localPos;
out vec2 v_screenPos;
out vec4 v_bounds;
out vec4 v_fill;
out vec4 v_borderColor;
out vec4 v_borders;
out float v_radius;
out vec4 v_clip;

void main() {
  int vid = gl_VertexID;
  vec2 corner = vec2(
    (vid == 1 || vid == 4 || vid == 5) ? 1.0 : 0.0,
    (vid == 2 || vid == 3 || vid == 5) ? 1.0 : 0.0
  );
  vec2 pad = vec2(1.0, 1.0);
  vec2 p = (a_bounds.xy - pad) + corner * (a_bounds.zw + pad * 2.0);
  vec2 ndc = vec2((p.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (p.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_localPos = p - a_bounds.xy;
  v_screenPos = p;
  v_bounds = a_bounds;
  v_fill = a_fill;
  v_borderColor = a_borderColor;
  v_borders = a_borders;
  v_radius = a_extra.x;
  v_clip = a_clip;
}
`;

const QUAD_FS = `#version 300 es
precision highp float;

uniform float u_dpr;

in vec2 v_localPos;
in vec2 v_screenPos;
in vec4 v_bounds;
in vec4 v_fill;
in vec4 v_borderColor;
in vec4 v_borders;
in float v_radius;
in vec4 v_clip;

out vec4 fragColor;

float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  float cr = clamp(r, 0.0, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + cr;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
}

void main() {
  if (v_screenPos.x < v_clip.x || v_screenPos.x > v_clip.x + v_clip.z ||
      v_screenPos.y < v_clip.y || v_screenPos.y > v_clip.y + v_clip.w) {
    discard;
  }
  float aa = 0.65 / max(1.0, u_dpr);
  vec2 halfSz = v_bounds.zw * 0.5;
  float outerD = sdRoundedBox(v_localPos - halfSz, halfSz, v_radius);
  float outerAlpha = 1.0 - smoothstep(-aa, aa, outerD);
  if (outerAlpha <= 0.001) discard;

  vec4 col = v_fill;
  float bT = v_borders.x, bR = v_borders.y, bB = v_borders.z, bL = v_borders.w;
  if (v_borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {
    vec2 innerMin = vec2(bL, bT);
    vec2 innerMax = v_bounds.zw - vec2(bR, bB);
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
}
`;

const GLYPH_VS = `#version 300 es
precision highp float;

uniform vec2 u_viewport;

layout(location = 0) in vec4 a_dst;
layout(location = 1) in vec4 a_uv;
layout(location = 2) in vec4 a_clip;
layout(location = 3) in float a_radius;

out vec2 v_uv;
out vec2 v_localPos;
out vec2 v_size;
out float v_radius;
out vec2 v_screenPos;
out vec4 v_clip;

void main() {
  int vid = gl_VertexID;
  vec2 corner = vec2(
    (vid == 1 || vid == 4 || vid == 5) ? 1.0 : 0.0,
    (vid == 2 || vid == 3 || vid == 5) ? 1.0 : 0.0
  );
  vec2 p = a_dst.xy + corner * a_dst.zw;
  vec2 ndc = vec2((p.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (p.y / u_viewport.y) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = mix(a_uv.xy, a_uv.zw, corner);
  v_localPos = p - a_dst.xy;
  v_size = a_dst.zw;
  v_radius = a_radius;
  v_screenPos = p;
  v_clip = a_clip;
}
`;

const GLYPH_FS = `#version 300 es
precision highp float;

uniform sampler2D u_atlas;
uniform float u_dpr;

in vec2 v_uv;
in vec2 v_localPos;
in vec2 v_size;
in float v_radius;
in vec2 v_screenPos;
in vec4 v_clip;

out vec4 fragColor;

float sdRoundedBox(vec2 p, vec2 halfSize, float r) {
  float cr = clamp(r, 0.0, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - halfSize + cr;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
}

void main() {
  if (v_screenPos.x < v_clip.x || v_screenPos.x > v_clip.x + v_clip.z ||
      v_screenPos.y < v_clip.y || v_screenPos.y > v_clip.y + v_clip.w) {
    discard;
  }
  vec4 c = texture(u_atlas, v_uv);
  if (v_radius > 0.0) {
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

function cssFont(familyId, sizePx, weight) {
  const fam = FONT_FAMILIES[familyId] || FONT_FAMILIES[0];
  const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
  return `${w} ${sizePx}px ${fam}`;
}

class CarafeWebGLRenderer {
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
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("carafe: WebGL2 not available");
    this.gl = gl;

    this.quadProg = compileProgram(gl, QUAD_VS, QUAD_FS);
    this.quadUViewport = gl.getUniformLocation(this.quadProg, "u_viewport");
    this.quadUDpr = gl.getUniformLocation(this.quadProg, "u_dpr");

    this.glyphProg = compileProgram(gl, GLYPH_VS, GLYPH_FS);
    this.glyphUViewport = gl.getUniformLocation(this.glyphProg, "u_viewport");
    this.glyphUAtlas = gl.getUniformLocation(this.glyphProg, "u_atlas");
    this.glyphUDpr = gl.getUniformLocation(this.glyphProg, "u_dpr");

    this.quadVao = gl.createVertexArray();
    this.quadBuf = gl.createBuffer();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    const qStride = 22 * 4;
    const setAttr = (loc, size, offFloats) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, qStride, offFloats * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    setAttr(0, 4, 0);
    setAttr(1, 4, 4);
    setAttr(2, 4, 8);
    setAttr(3, 4, 12);
    setAttr(4, 2, 16);
    setAttr(5, 4, 18);

    // Glyph / Image VAO (13 floats per instance: dst4, uv4, clip4, radius1)
    this.glyphVao = gl.createVertexArray();
    this.glyphBuf = gl.createBuffer();
    gl.bindVertexArray(this.glyphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf);
    const gStride = 13 * 4;
    const setGAttr = (loc, size, offFloats) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, gStride, offFloats * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    setGAttr(0, 4, 0);
    setGAttr(1, 4, 4);
    setGAttr(2, 4, 8);
    setGAttr(3, 1, 12);
    gl.bindVertexArray(null);

    // Dual-page 2048x2048 RGBA8 Glyph Atlas (prevents jarring full clears on long chats)
    this.atlasSize = 2048;
    this.pages = [this.makeAtlasPage(), this.makeAtlasPage()];
    this.activePage = 0;

    this.scratchCanvas = document.createElement("canvas");
    this.scratchCtx = this.scratchCanvas.getContext("2d");
    this.measureCtx = document.createElement("canvas").getContext("2d");
    this.lastMeasureFont = "";

    // Reusable typed batch buffers (zero per-frame JS array / Float32Array churn)
    this.qBuf = new Float32Array(22 * 512);
    this.gBuf = new Float32Array(13 * 512);

    this.textCache = new Map();
    this.imgCache = new Map();
    this.cachedDpr = 0;
  }

  ensureQCapacity(needed) {
    if (needed <= this.qBuf.length) return;
    let cap = this.qBuf.length;
    while (cap < needed) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.qBuf);
    this.qBuf = next;
  }

  ensureGCapacity(needed) {
    if (needed <= this.gBuf.length) return;
    let cap = this.gBuf.length;
    while (cap < needed) cap *= 2;
    const next = new Float32Array(cap);
    next.set(this.gBuf);
    this.gBuf = next;
  }

  makeAtlasPage() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return { tex, shelfX: 2, shelfY: 2, shelfH: 0 };
  }

  resetAllPages(dpr) {
    for (const p of this.pages) {
      p.shelfX = 2; p.shelfY = 2; p.shelfH = 0;
    }
    this.activePage = 0;
    this.cachedDpr = dpr;
    this.textCache.clear();
  }

  rotatePage() {
    const nextIdx = (this.activePage + 1) % this.pages.length;
    const p = this.pages[nextIdx];
    p.shelfX = 2; p.shelfY = 2; p.shelfH = 0;
    for (const [k, v] of this.textCache.entries()) {
      if (v.page === nextIdx) this.textCache.delete(k);
    }
    this.activePage = nextIdx;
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
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      entry.tex = tex;
      entry.width = img.naturalWidth || img.width;
      entry.height = img.naturalHeight || img.height;
      entry.loading = false;
      if (this.onImageLoaded) this.onImageLoaded(url, entry.width, entry.height);
    };
    img.onerror = () => { entry.loading = false; };
    img.src = url;
    return entry;
  }

  getAtlasEntry(str, fid, sizePx, weight, r, g, b, a, dpr) {
    if (!str) return null;
    if (Math.abs(dpr - this.cachedDpr) > 0.01) this.resetAllPages(dpr);
    const ri = Math.round(r * 255), gi = Math.round(g * 255), bi = Math.round(b * 255), ai = Math.round(a * 255);
    const key = `${fid}:${sizePx.toFixed(1)}:${weight}:${ri},${gi},${bi},${ai}:${str}`;
    const hit = this.textCache.get(key);
    if (hit) return hit;

    const font = cssFont(fid, sizePx, weight);
    if (this.lastMeasureFont !== font) {
      this.measureCtx.font = font;
      this.lastMeasureFont = font;
    }
    const adv = this.measureCtx.measureText(str).width;
    const logicalW = Math.ceil(adv + 2);
    const logicalH = Math.ceil(sizePx * 1.42 + 2);
    const pxW = Math.max(1, Math.ceil(logicalW * dpr));
    const pxH = Math.max(1, Math.ceil(logicalH * dpr));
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

    const sc = this.scratchCanvas;
    if (sc.width < pxW) sc.width = pxW;
    if (sc.height < pxH) sc.height = pxH;
    const ctx = this.scratchCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, pxW, pxH);
    ctx.scale(dpr, dpr);
    ctx.font = font;
    ctx.fillStyle = `rgba(${ri},${gi},${bi},${(ai / 255).toFixed(3)})`;
    ctx.textBaseline = "middle";
    ctx.fillText(str, 0.5, logicalH * 0.5);

    // Direct WebGL2 Canvas2D -> Texture sub-rect upload (zero getImageData GPU->CPU readback stall!)
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, p.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, p.shelfX, p.shelfY, pxW, pxH, gl.RGBA, gl.UNSIGNED_BYTE, sc);

    const entry = {
      page: this.activePage,
      u0: p.shelfX / this.atlasSize,
      v0: p.shelfY / this.atlasSize,
      u1: (p.shelfX + pxW) / this.atlasSize,
      v1: (p.shelfY + pxH) / this.atlasSize,
      logicalW,
      logicalH,
    };
    p.shelfX += pxW + 2;
    if (pxH > p.shelfH) p.shelfH = pxH;
    this.textCache.set(key, entry);
    return entry;
  }

  present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr) {
    const gl = this.gl;
    const pxW = Math.max(1, Math.round(w * dpr));
    const pxH = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW;
      this.canvas.height = pxH;
    }
    gl.viewport(0, 0, pxW, pxH);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = bgColor >>> 0;
    gl.clearColor(((u >>> 24) & 255) / 255, ((u >>> 16) & 255) / 255, ((u >>> 8) & 255) / 255, (u & 255) / 255);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let qLen = 0;
    let gLen = 0;
    let gBatchPage = 0;

    const flushQuads = () => {
      if (qLen === 0) return;
      const count = qLen / 22;
      gl.useProgram(this.quadProg);
      gl.uniform2f(this.quadUViewport, w, h);
      gl.uniform1f(this.quadUDpr, dpr);
      gl.bindVertexArray(this.quadVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.qBuf.subarray(0, qLen), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      qLen = 0;
    };

    const flushGlyphs = () => {
      if (gLen === 0) return;
      const count = gLen / 13;
      gl.useProgram(this.glyphProg);
      gl.uniform2f(this.glyphUViewport, w, h);
      gl.uniform1f(this.glyphUDpr, dpr);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.pages[gBatchPage].tex);
      gl.uniform1i(this.glyphUAtlas, 0);
      gl.bindVertexArray(this.glyphVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.gBuf.subarray(0, gLen), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gLen = 0;
    };

    let fi = 0, ii = 0;
    for (let oi = 0; oi < opCount; oi++) {
      const op = ops[oi];
      if (op === 1 && fi + 22 <= f32Count) {
        flushGlyphs();
        this.ensureQCapacity(qLen + 22);
        const qb = this.qBuf;
        for (let k = 0; k < 22; k++) qb[qLen + k] = f32s[fi + k];
        qLen += 22;
        fi += 22;
      } else if (op === 2 && fi + 12 <= f32Count && ii + 3 <= i32Count) {
        flushQuads();
        const tx = f32s[fi + 0], ty = f32s[fi + 1], sz = f32s[fi + 3];
        const r = f32s[fi + 4], g = f32s[fi + 5], b = f32s[fi + 6], a = f32s[fi + 7];
        const cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
        const sid = i32s[ii + 0], fid = i32s[ii + 1], wt = i32s[ii + 2];
        fi += 12;
        ii += 3;
        if (sid >= 0 && sid < strCount) {
          const e = this.getAtlasEntry(strs[sid], fid, sz, wt, r, g, b, a, dpr);
          if (e) {
            if (gLen > 0 && e.page !== gBatchPage) flushGlyphs();
            gBatchPage = e.page;
            this.ensureGCapacity(gLen + 13);
            const gb = this.gBuf;
            gb[gLen + 0] = tx; gb[gLen + 1] = ty; gb[gLen + 2] = e.logicalW; gb[gLen + 3] = e.logicalH;
            gb[gLen + 4] = e.u0; gb[gLen + 5] = e.v0; gb[gLen + 6] = e.u1; gb[gLen + 7] = e.v1;
            gb[gLen + 8] = cx; gb[gLen + 9] = cy; gb[gLen + 10] = cw; gb[gLen + 11] = ch;
            gb[gLen + 12] = 0.0;
            gLen += 13;
          }
        }
      } else if (op === 3 && fi + 13 <= f32Count) {
        flushGlyphs();
        const x1 = f32s[fi + 0], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
        const bx = Math.min(x1, x2), by = Math.min(y1, y2) - th * 0.5;
        const bw = Math.max(Math.abs(x2 - x1), th), bh = Math.max(Math.abs(y2 - y1), th);
        this.ensureQCapacity(qLen + 22);
        const qb = this.qBuf;
        qb[qLen + 0] = bx; qb[qLen + 1] = by; qb[qLen + 2] = bw; qb[qLen + 3] = bh;
        qb[qLen + 4] = f32s[fi + 5]; qb[qLen + 5] = f32s[fi + 6]; qb[qLen + 6] = f32s[fi + 7]; qb[qLen + 7] = f32s[fi + 8];
        for (let z = 8; z < 18; z++) qb[qLen + z] = 0;
        qb[qLen + 18] = f32s[fi + 9]; qb[qLen + 19] = f32s[fi + 10]; qb[qLen + 20] = f32s[fi + 11]; qb[qLen + 21] = f32s[fi + 12];
        qLen += 22;
        fi += 13;
      } else if (op === 4 && fi + 9 <= f32Count && ii + 2 <= i32Count) {
        flushQuads();
        flushGlyphs();
        const ix = f32s[fi + 0], iy = f32s[fi + 1], iw = f32s[fi + 2], ih = f32s[fi + 3], rad = f32s[fi + 4];
        const cx = f32s[fi + 5], cy = f32s[fi + 6], cw = f32s[fi + 7], ch = f32s[fi + 8];
        const uid = i32s[ii + 0], fit = i32s[ii + 1];
        fi += 9;
        ii += 2;
        if (uid >= 0 && uid < strCount) {
          const ie = this.getImageEntry(strs[uid]);
          if (ie && ie.tex && ie.width > 0 && ie.height > 0) {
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
            gl.useProgram(this.glyphProg);
            gl.uniform2f(this.glyphUViewport, w, h);
            gl.uniform1f(this.glyphUDpr, dpr);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, ie.tex);
            gl.uniform1i(this.glyphUAtlas, 0);
            gl.bindVertexArray(this.glyphVao);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([dx, dy, dw, dh, u0, v0, u1, v1, cx, cy, cw, ch, rad]), gl.STREAM_DRAW);
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, 1);
          }
        }
      }
    }
    flushQuads();
    flushGlyphs();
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
  // Prevent native browser DOM selection / iOS callout on the canvas itself
  Object.assign(canvas.style, {
    userSelect: "none",
    webkitUserSelect: "none",
    webkitTouchCallout: "none",
    touchAction: "none",
  });
  canvas.addEventListener("selectstart", (ev) => ev.preventDefault());
  canvas.addEventListener("mousedown", (ev) => ev.preventDefault());
  canvas.addEventListener("contextmenu", (ev) => ev.preventDefault());

  let api = null;
  let rafScheduled = false;
  let curW = canvas.clientWidth || window.innerWidth;
  let curH = canvas.clientHeight || window.innerHeight;
  let curDpr = window.devicePixelRatio || 1;
  let composing = false;
  let pointerDown = false;

  const scheduleRedraw = () => {
    if (rafScheduled || !api) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      redraw();
    });
  };

  const renderer = new CarafeWebGLRenderer(canvas, (url, w, h) => {
    if (api && typeof api.carafe_on_image_loaded === "function") {
      api.carafe_on_image_loaded(url, w, h);
      scheduleRedraw();
    }
  }, opts);
  const glue = await import(glueUrl);

  // Transparent hidden <input> for browser native CJK IME composition
  const imeInput = document.createElement("input");
  imeInput.type = "text";
  imeInput.autocomplete = "off";
  imeInput.spellcheck = false;
  Object.assign(imeInput.style, {
    position: "fixed",
    opacity: "0",
    pointerEvents: "none",
    left: "-9999px",
    top: "-9999px",
    width: "1px",
    height: "1px",
    fontSize: "16px",
  });
  document.body.appendChild(imeInput);

  const sseMap = new Map();
  const timerMap = new Map();

  const env = {
    carafe_host_measure_text: (text, fid, sizePx, weight) =>
      Math.fround(renderer.measureText(text, fid, sizePx, weight)),
    carafe_host_present: (ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor) => {
      renderer.present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, curW, curH, curDpr);
    },
    carafe_host_set_cursor: (cursor) => {
      canvas.style.cursor = cursor || "default";
    },
    carafe_host_focus_ime: (_id, _text, x, y, w, h) => {
      const rect = canvas.getBoundingClientRect();
      imeInput.style.left = `${rect.left + x}px`;
      imeInput.style.top = `${rect.top + y}px`;
      imeInput.style.width = `${Math.max(20, w)}px`;
      imeInput.style.height = `${Math.max(20, h)}px`;
      imeInput.value = "";
      imeInput.focus({ preventScroll: true });
    },
    carafe_host_blur_ime: () => {
      if (document.activeElement === imeInput) imeInput.blur();
    },
    carafe_host_http_send: (reqId, method, url, headersJson, body) => {
      let headers = {};
      try { if (headersJson) headers = JSON.parse(headersJson); } catch (_) {}
      const init = { method: method || "GET", headers, cache: "no-store" };
      if (body && method !== "GET" && method !== "HEAD") init.body = body;
      fetch(url, init)
        .then(async (res) => {
          const text = await res.text();
          api.carafe_on_http_response(reqId, res.status | 0, text);
          scheduleRedraw();
        })
        .catch((err) => {
          api.carafe_on_http_response(reqId, 0, String(err || "network error"));
          scheduleRedraw();
        });
    },
    carafe_host_sse_open: (subId, url) => {
      const prev = sseMap.get(subId);
      if (prev) prev.close();
      const stream = openSseStream(url, {
        onEvent: (evType, payload) => {
          api.carafe_on_sse_event(subId, evType, payload);
          scheduleRedraw();
        },
        onError: (errMsg) => {
          sseMap.delete(subId);
          api.carafe_on_sse_error(subId, errMsg);
          scheduleRedraw();
        },
      });
      sseMap.set(subId, stream);
    },
    carafe_host_sse_close: (subId) => {
      const stream = sseMap.get(subId);
      if (stream) { stream.close(); sseMap.delete(subId); }
    },
    carafe_host_timer_start: (timerId, delayMs, repeat) => {
      const ms = Math.max(1, delayMs | 0);
      const handle = repeat
        ? setInterval(() => { api.carafe_on_timer(timerId); scheduleRedraw(); }, ms)
        : setTimeout(() => { timerMap.delete(timerId); api.carafe_on_timer(timerId); scheduleRedraw(); }, ms);
      timerMap.set(timerId, { handle, repeat: !!repeat });
    },
    carafe_host_timer_stop: (timerId) => {
      const t = timerMap.get(timerId);
      if (t) {
        if (t.repeat) clearInterval(t.handle);
        else clearTimeout(t.handle);
        timerMap.delete(timerId);
      }
    },
    carafe_host_clipboard_write: (text) => {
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
      if (navigator.clipboard && navigator.clipboard.readText) {
        navigator.clipboard.readText().then((txt) => {
          api.carafe_on_clipboard(txt || "");
          scheduleRedraw();
        }).catch(() => {});
      }
    },
    carafe_host_open_url: (url) => {
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    },
    carafe_host_request_redraw: () => {
      scheduleRedraw();
    },
  };

  await glue.instantiate(null, { env });
  api = glue;

  const redraw = () => {
    curW = canvas.clientWidth || window.innerWidth;
    curH = canvas.clientHeight || window.innerHeight;
    curDpr = window.devicePixelRatio || 1;
    api.carafe_step_frame(curW, curH);
  };

  api.carafe_init(curW, curH);
  redraw();

  const localXY = (clientX, clientY) => {
    const r = canvas.getBoundingClientRect();
    return [clientX - r.left, clientY - r.top];
  };

  // All high-frequency input handlers coalesce via `scheduleRedraw()` (max 1 frame per vsync)
  canvas.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch") return;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    if (pointerDown) api.carafe_pointer_drag(x, y);
    else api.carafe_pointer_move(x, y);
    scheduleRedraw();
  });
  canvas.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "touch") return;
    pointerDown = true;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_down(x, y);
    scheduleRedraw();
  });
  window.addEventListener("pointerup", (ev) => {
    if (ev.pointerType === "touch") return;
    pointerDown = false;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_up(x, y);
    scheduleRedraw();
  });
  canvas.addEventListener("dblclick", (ev) => {
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_pointer_down(x, y);
    api.carafe_key_down("a", false, true);
    api.carafe_pointer_up(x, y);
    scheduleRedraw();
  });

  // Mobile touch: rAF-coalesced pan scrolling + momentum deceleration + 420ms long-press text selection
  let touchStartX = 0, touchStartY = 0;
  let touchLastX = 0, touchLastY = 0, touchLastTs = 0;
  let touchVx = 0, touchVy = 0;
  let touchPanned = false;
  let longPressTimer = null;
  let longPressFired = false;
  let momentumRaf = 0;

  const stopMomentum = () => {
    if (momentumRaf) {
      cancelAnimationFrame(momentumRaf);
      momentumRaf = 0;
    }
  };
  const cancelLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  };

  canvas.addEventListener("touchstart", (ev) => {
    stopMomentum();
    cancelLongPress();
    if (ev.touches.length !== 1) return;
    const t = ev.touches[0];
    const [x, y] = localXY(t.clientX, t.clientY);
    touchStartX = touchLastX = x;
    touchStartY = touchLastY = y;
    touchLastTs = performance.now();
    touchVx = 0;
    touchVy = 0;
    touchPanned = false;
    longPressFired = false;
    api.carafe_touch_start(x, y);
    scheduleRedraw();

    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!touchPanned) {
        longPressFired = true;
        api.carafe_pointer_down(touchStartX, touchStartY);
        api.carafe_key_down("a", false, true);
        api.carafe_pointer_up(touchStartX, touchStartY);
        scheduleRedraw();
      }
    }, 420);
  }, { passive: true });

  canvas.addEventListener("touchmove", (ev) => {
    if (ev.touches.length !== 1) return;
    ev.preventDefault();
    const t = ev.touches[0];
    const [x, y] = localXY(t.clientX, t.clientY);
    if (!touchPanned && (Math.abs(x - touchStartX) > 6 || Math.abs(y - touchStartY) > 6)) {
      touchPanned = true;
      cancelLongPress();
    }
    if (longPressFired) return;
    const now = performance.now();
    const dt = Math.max(4, now - touchLastTs);
    const instVx = ((x - touchLastX) / dt) * 16.67;
    const instVy = ((y - touchLastY) / dt) * 16.67;
    touchVx = touchVx * 0.55 + instVx * 0.45;
    touchVy = touchVy * 0.55 + instVy * 0.45;
    touchLastX = x;
    touchLastY = y;
    touchLastTs = now;
    api.carafe_touch_move(x, y);
    scheduleRedraw();
  }, { passive: false });

  canvas.addEventListener("touchend", (ev) => {
    cancelLongPress();
    const t = ev.changedTouches[0];
    if (!t) return;
    const [x, y] = localXY(t.clientX, t.clientY);
    if (longPressFired) {
      longPressFired = false;
      return;
    }
    api.carafe_touch_end(x, y);
    scheduleRedraw();

    // Smooth inertia deceleration when flicking a scrollable container
    if (touchPanned && Math.hypot(touchVx, touchVy) > 1.8) {
      let vx = touchVx;
      let vy = touchVy;
      const anchorX = x;
      const anchorY = y;
      const stepInertia = () => {
        vx *= 0.92;
        vy *= 0.92;
        if (Math.hypot(vx, vy) < 0.35) {
          momentumRaf = 0;
          return;
        }
        api.carafe_scroll_wheel(anchorX, anchorY, -vx, -vy);
        redraw();
        momentumRaf = requestAnimationFrame(stepInertia);
      };
      momentumRaf = requestAnimationFrame(stepInertia);
    }
  });

  canvas.addEventListener("touchcancel", () => {
    cancelLongPress();
    stopMomentum();
    longPressFired = false;
  });

  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const [x, y] = localXY(ev.clientX, ev.clientY);
    api.carafe_scroll_wheel(x, y, ev.deltaX, ev.deltaY);
    scheduleRedraw();
  }, { passive: false });

  imeInput.addEventListener("compositionstart", () => { composing = true; });
  imeInput.addEventListener("compositionupdate", (ev) => {
    api.carafe_ime_preedit(ev.data || "");
    scheduleRedraw();
  });
  imeInput.addEventListener("compositionend", (ev) => {
    composing = false;
    api.carafe_ime_commit(ev.data || "");
    imeInput.value = "";
    scheduleRedraw();
  });
  imeInput.addEventListener("input", () => {
    if (composing) return;
    if (imeInput.value) {
      api.carafe_text_input(imeInput.value);
      imeInput.value = "";
      scheduleRedraw();
    }
  });
  window.addEventListener("paste", (ev) => {
    const txt = ev.clipboardData && ev.clipboardData.getData("text");
    if (txt) {
      ev.preventDefault();
      api.carafe_text_input(txt);
      scheduleRedraw();
    }
  });

  window.addEventListener("keydown", (ev) => {
    if (composing) return;
    const special = ["Tab", "Backspace", "Delete", "Enter", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    const cmd = ev.metaKey || ev.ctrlKey;
    const cmdKey = cmd && ["a", "A", "c", "C", "x", "X", "v", "V", "z", "Z"].includes(ev.key);
    if (special.includes(ev.key) || cmdKey) {
      if (!(cmd && (ev.key === "v" || ev.key === "V"))) ev.preventDefault();
      api.carafe_key_down(ev.key, ev.shiftKey, cmd);
      scheduleRedraw();
    } else if (ev.key.length === 1 && !cmd && !ev.altKey && document.activeElement !== imeInput) {
      api.carafe_text_input(ev.key);
      scheduleRedraw();
    }
  });

  window.addEventListener("resize", scheduleRedraw);
  window.addEventListener("blur", () => { api.carafe_blur(); scheduleRedraw(); });

  return { api, redraw };
}
