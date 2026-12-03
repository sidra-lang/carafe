// Carafe Web GPU Host (`host/web/carafe.js`)
//
// Zero-dependency ES Module executing Carafe's unified 4-primitive GPU DisplayList
// (`OP_QUAD` SDF rounded rects + independent 4-side borders, `OP_TEXT` Canvas2D RGBA8
// GPU Glyph Atlas, `OP_LINE` crisp strokes, hardware clip discard) directly on WebGL2,
// driven by Geisha's native WebAssembly GC (`wasm-gc`) module with CJK IME proxy.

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

out vec2 v_uv;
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
  v_screenPos = p;
  v_clip = a_clip;
}
`;

const GLYPH_FS = `#version 300 es
precision highp float;

uniform sampler2D u_atlas;

in vec2 v_uv;
in vec2 v_screenPos;
in vec4 v_clip;

out vec4 fragColor;

void main() {
  if (v_screenPos.x < v_clip.x || v_screenPos.x > v_clip.x + v_clip.z ||
      v_screenPos.y < v_clip.y || v_screenPos.y > v_clip.y + v_clip.w) {
    discard;
  }
  fragColor = texture(u_atlas, v_uv);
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
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error("carafe: WebGL2 not available");
    this.gl = gl;

    this.quadProg = compileProgram(gl, QUAD_VS, QUAD_FS);
    this.quadUViewport = gl.getUniformLocation(this.quadProg, "u_viewport");
    this.quadUDpr = gl.getUniformLocation(this.quadProg, "u_dpr");

    this.glyphProg = compileProgram(gl, GLYPH_VS, GLYPH_FS);
    this.glyphUViewport = gl.getUniformLocation(this.glyphProg, "u_viewport");
    this.glyphUAtlas = gl.getUniformLocation(this.glyphProg, "u_atlas");

    // Quad VAO + dynamic instance buffer (22 floats per quad)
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

    // Glyph VAO + dynamic instance buffer (12 floats per glyph quad)
    this.glyphVao = gl.createVertexArray();
    this.glyphBuf = gl.createBuffer();
    gl.bindVertexArray(this.glyphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf);
    const gStride = 12 * 4;
    const setGAttr = (loc, size, offFloats) => {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, gStride, offFloats * 4);
      gl.vertexAttribDivisor(loc, 1);
    };
    setGAttr(0, 4, 0);
    setGAttr(1, 4, 4);
    setGAttr(2, 4, 8);
    gl.bindVertexArray(null);

    // Dynamic 2048x2048 RGBA8 Glyph Atlas texture
    this.atlasSize = 2048;
    this.atlasTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    this.scratchCanvas = document.createElement("canvas");
    this.scratchCtx = this.scratchCanvas.getContext("2d", { willReadFrequently: false });
    this.measureCtx = document.createElement("canvas").getContext("2d");

    this.textCache = new Map();
    this.shelfX = 2;
    this.shelfY = 2;
    this.shelfH = 0;
    this.cachedDpr = 0;
    this.lastFrame = null;
  }

  resetAtlas(dpr) {
    this.shelfX = 2;
    this.shelfY = 2;
    this.shelfH = 0;
    this.cachedDpr = dpr;
    this.textCache.clear();
  }

  measureText(text, familyId, sizePx, weight) {
    if (!text) return 0;
    this.measureCtx.font = cssFont(familyId, sizePx, weight);
    return this.measureCtx.measureText(text).width;
  }

  getAtlasEntry(str, fid, sizePx, weight, r, g, b, a, dpr) {
    if (!str) return null;
    if (Math.abs(dpr - this.cachedDpr) > 0.01) this.resetAtlas(dpr);
    const ri = Math.round(r * 255), gi = Math.round(g * 255), bi = Math.round(b * 255), ai = Math.round(a * 255);
    const key = `${fid}:${sizePx.toFixed(1)}:${weight}:${ri},${gi},${bi},${ai}:${str}`;
    const hit = this.textCache.get(key);
    if (hit) return hit;

    const font = cssFont(fid, sizePx, weight);
    this.measureCtx.font = font;
    const adv = this.measureCtx.measureText(str).width;
    const logicalW = Math.ceil(adv + 2);
    const logicalH = Math.ceil(sizePx * 1.42 + 2);
    const pxW = Math.max(1, Math.ceil(logicalW * dpr));
    const pxH = Math.max(1, Math.ceil(logicalH * dpr));
    if (pxW > this.atlasSize - 4 || pxH > this.atlasSize - 4) return null;

    if (this.shelfX + pxW + 2 >= this.atlasSize) {
      this.shelfX = 2;
      this.shelfY += this.shelfH + 2;
      this.shelfH = 0;
    }
    if (this.shelfY + pxH + 2 >= this.atlasSize) {
      this.resetAtlas(dpr);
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

    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    // Extract exact sub-canvas bitmap via ImageData for portable sub-rect upload
    const img = ctx.getImageData(0, 0, pxW, pxH);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, this.shelfX, this.shelfY, pxW, pxH, gl.RGBA, gl.UNSIGNED_BYTE, img.data);

    const entry = {
      u0: this.shelfX / this.atlasSize,
      v0: this.shelfY / this.atlasSize,
      u1: (this.shelfX + pxW) / this.atlasSize,
      v1: (this.shelfY + pxH) / this.atlasSize,
      logicalW,
      logicalH,
    };
    this.shelfX += pxW + 2;
    if (pxH > this.shelfH) this.shelfH = pxH;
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

    const qBatch = [];
    const gBatch = [];

    const flushQuads = () => {
      if (qBatch.length === 0) return;
      const count = qBatch.length / 22;
      gl.useProgram(this.quadProg);
      gl.uniform2f(this.quadUViewport, w, h);
      gl.uniform1f(this.quadUDpr, dpr);
      gl.bindVertexArray(this.quadVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(qBatch), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      qBatch.length = 0;
    };

    const flushGlyphs = () => {
      if (gBatch.length === 0) return;
      const count = gBatch.length / 12;
      gl.useProgram(this.glyphProg);
      gl.uniform2f(this.glyphUViewport, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1i(this.glyphUAtlas, 0);
      gl.bindVertexArray(this.glyphVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.glyphBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(gBatch), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gBatch.length = 0;
    };

    let fi = 0, ii = 0;
    for (let oi = 0; oi < opCount; oi++) {
      const op = ops[oi];
      if (op === 1 && fi + 22 <= f32Count) {
        flushGlyphs();
        for (let k = 0; k < 22; k++) qBatch.push(f32s[fi + k]);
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
            gBatch.push(tx, ty, e.logicalW, e.logicalH, e.u0, e.v0, e.u1, e.v1, cx, cy, cw, ch);
          }
        }
      } else if (op === 3 && fi + 13 <= f32Count) {
        flushGlyphs();
        const x1 = f32s[fi + 0], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
        const bx = Math.min(x1, x2), by = Math.min(y1, y2) - th * 0.5;
        const bw = Math.max(Math.abs(x2 - x1), th), bh = Math.max(Math.abs(y2 - y1), th);
        qBatch.push(
          bx, by, bw, bh,
          f32s[fi + 5], f32s[fi + 6], f32s[fi + 7], f32s[fi + 8],
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
          f32s[fi + 9], f32s[fi + 10], f32s[fi + 11], f32s[fi + 12]
        );
        fi += 13;
      }
    }
    flushQuads();
    flushGlyphs();
  }
}

export async function mountCarafe(canvas, glueUrl) {
  const renderer = new CarafeWebGLRenderer(canvas);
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

  let curW = canvas.clientWidth || window.innerWidth;
  let curH = canvas.clientHeight || window.innerHeight;
  let curDpr = window.devicePixelRatio || 1;
  let composing = false;
  let api = null;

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
  };

  // Load WasmGC module via Geisha's generated companion `.mjs` glue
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

  const localXY = (ev) => {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };

  canvas.addEventListener("pointermove", (ev) => {
    const [x, y] = localXY(ev);
    api.carafe_pointer_move(x, y);
    redraw();
  });
  canvas.addEventListener("pointerdown", (ev) => {
    const [x, y] = localXY(ev);
    api.carafe_pointer_down(x, y);
    redraw();
  });
  window.addEventListener("pointerup", (ev) => {
    const [x, y] = localXY(ev);
    api.carafe_pointer_up(x, y);
    redraw();
  });
  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const [x, y] = localXY(ev);
    api.carafe_scroll_wheel(x, y, ev.deltaX, ev.deltaY);
    redraw();
  }, { passive: false });

  imeInput.addEventListener("compositionstart", () => { composing = true; });
  imeInput.addEventListener("compositionupdate", (ev) => {
    api.carafe_ime_preedit(ev.data || "");
    redraw();
  });
  imeInput.addEventListener("compositionend", (ev) => {
    composing = false;
    api.carafe_ime_commit(ev.data || "");
    imeInput.value = "";
    redraw();
  });
  imeInput.addEventListener("input", () => {
    if (composing) return;
    if (imeInput.value) {
      api.carafe_text_input(imeInput.value);
      imeInput.value = "";
      redraw();
    }
  });

  window.addEventListener("keydown", (ev) => {
    if (composing) return;
    const special = ["Tab", "Backspace", "Delete", "Enter", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    const cmd = ev.metaKey || ev.ctrlKey;
    if (special.includes(ev.key) || (cmd && (ev.key === "a" || ev.key === "A"))) {
      ev.preventDefault();
      api.carafe_key_down(ev.key, ev.shiftKey, cmd);
      redraw();
    } else if (ev.key.length === 1 && !cmd && !ev.altKey && document.activeElement !== imeInput) {
      api.carafe_text_input(ev.key);
      redraw();
    }
  });

  window.addEventListener("resize", redraw);
  window.addEventListener("blur", () => { api.carafe_blur(); redraw(); });

  return { api, redraw };
}
