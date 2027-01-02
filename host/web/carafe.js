// Carafe Thin Web GPU Host (`host/web/carafe.js`)
//
// Thin browser IO + WebGL2 execution adapter for Carafe (`wasm-gc`).
// All UI layout, hit-testing, gesture recognition (long-press, double-tap, axis lock,
// velocity sampling, edge-swipe), and 120Hz scroll physics (rubber-band, spring bounce,
// inertia, flick stacking, thumb geometry, overscan refill) live in pure Sidra (`src/`).
//
// This module strictly implements:
//   1. `CarafeWebGLRenderer`: 4-primitive instanced WebGL2 Uber Shader (`OP_QUAD`, `OP_TEXT`
//      dual-page 4K RGBA8 glyph atlas, `OP_LINE`, `OP_IMAGE`), dual-layer triple-buffered VBOs,
//      and zero-upload GPU uniform scroll (`presentCompScroll`).
//   2. `openSseStream`: fetch-based streaming SSE parser.
//   3. `mountCarafe`: thin DOM/event/IME/file-picker/HMR bridge for `carafe_host_*` externs.

const FONT_FAMILIES = {
  0: '"Inter Variable", "Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif',
  1: '"JetBrains Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "PingFang SC", monospace',
};

const SPECIAL_KEYS = new Set([
  "Tab", "Backspace", "Delete", "Enter", "Escape",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End",
]);
const CMD_KEYS = new Set(["a", "A", "c", "C", "x", "X", "v", "V", "z", "Z"]);
const DELETE_BACKWARD_TYPES = new Set([
  "deleteContentBackward", "deleteCompositionText", "deleteByComposition",
  "deleteWordBackward", "deleteSoftLineBackward", "deleteHardLineBackward",
]);

const UBER_VS = `#version 300 es
precision highp float;

uniform vec2 u_viewport;
uniform float u_dpr;
uniform vec4 u_scrollClip;
uniform vec2 u_scrollShift;
uniform float u_scrollChild;
uniform int u_elasticCount;
uniform vec4 u_elasticCuts[16];
uniform vec4 u_elasticDys[16];
uniform float u_elasticTailDy;
uniform vec4 u_layerXf;
uniform vec4 u_layerClip;
uniform vec4 u_blitRect;
uniform vec4 u_blitColor;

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
  vec4 fill = a_fill;
  vec4 borderCol = a_borderColor;
  vec4 borders = a_borders;
  float rad = a_extra.x;
  float mode = a_extra.y;
  if (u_blitRect.z > 0.0) {
    b = u_blitRect;
    if (mode < -1.5 && mode > -2.5) { fill = u_blitColor; }
    else { borderCol.a = u_blitColor.a; }
  }
  // Classify using retained clips. Scroll and overlay slide run in viewport space after local scale.
  bool scrollContent = false;
  if (u_scrollClip.z > 0.0) {
    float scR = u_scrollClip.x + u_scrollClip.z;
    float scB = u_scrollClip.y + u_scrollClip.w;
    // A scroll child can retain horizontal geometry wider than the viewport.
    bool inScroll = u_scrollChild > 0.5 || ((c.x >= u_scrollClip.x - 0.5) && (c.y >= u_scrollClip.y - 0.5)
                 && (c.x + c.z <= scR + 0.5) && (c.y + c.w <= scB + 0.5));
    // Only the active scroll container's own scrollbar thumb tracks u_scrollShift.y;
    // nested child scrollbars scroll with their enclosing container and stay inside their clip.
    bool isOwnThumb = (mode < -0.5 && mode > -1.5) && (u_scrollChild < 0.5)
                   && abs(c.x - u_scrollClip.x) <= 0.5 && abs(c.y - u_scrollClip.y) <= 0.5
                   && abs(c.z - u_scrollClip.z) <= 0.5 && abs(c.w - u_scrollClip.w) <= 0.5;
    if (inScroll) {
      if (isOwnThumb) { b.y = u_scrollShift.y; }
      else { scrollContent = true; }
    }
  }
  if (u_layerXf.z != 1.0 || u_layerXf.x != 0.0 || u_layerXf.y != 0.0 || u_layerXf.w < 0.999 || u_layerClip.z > 0.0) {
    float ls = u_layerXf.z;
    b.xy = b.xy * ls + u_layerXf.xy; b.zw *= ls;
    c.xy = c.xy * ls + u_layerXf.xy; c.zw *= ls;
    rad *= ls;
    if (mode < -2.5) borderCol.x *= ls;
    if (mode < 0.5 || (mode > 3.5 && mode < 4.5)) { borders *= ls; fill.a *= u_layerXf.w; borderCol.a *= u_layerXf.w; }
    else { borderCol.a *= u_layerXf.w; }
  }
  if (u_scrollClip.z < -0.5) {
    if (mode == -2.0) { fill.a *= clamp(u_scrollShift.y, 0.0, 1.0); }
    else {
      b.x += u_scrollShift.x; c.x += u_scrollShift.x;
      if (mode < -2.5) { fill.a *= clamp(u_scrollShift.y, 0.0, 1.0); }
    }
  }
  if (scrollContent) {
    float totalShift = u_scrollShift.x;
    if (u_elasticCount >= 0) {
      float cy = b.y + 0.5 * b.w + u_scrollShift.x;
      float eDy = u_elasticTailDy;
      for (int grp = 0; grp < 16; grp++) {
        int baseIdx = grp << 2;
        if (baseIdx >= u_elasticCount) break;
        vec4 cv = u_elasticCuts[grp];
        int lastInGrp = u_elasticCount - baseIdx - 1;
        if (lastInGrp >= 3 && cy >= cv.w) continue;
        vec4 dv = u_elasticDys[grp];
        if (cy < cv.x) { eDy = dv.x; break; }
        if (lastInGrp >= 1 && cy < cv.y) { eDy = dv.y; break; }
        if (lastInGrp >= 2 && cy < cv.z) { eDy = dv.z; break; }
        if (lastInGrp >= 3 && cy < cv.w) { eDy = dv.w; break; }
        break;
      }
      totalShift += eDy;
      if (u_dpr > 0.0) { totalShift = floor(totalShift * u_dpr + 0.5) / u_dpr; }
    }
    b.y += totalShift;
    // Viewport clip stays fixed; tighter or overscan clips travel with their primitive
    // and are unconditionally hard-clamped inside u_scrollClip [scX, scY, scW, scH].
    float scR = u_scrollClip.x + u_scrollClip.z;
    float scB = u_scrollClip.y + u_scrollClip.w;
    if (abs(c.y - u_scrollClip.y) > 0.5 || abs((c.y + c.w) - scB) > 0.5) {
      float ny0 = max(u_scrollClip.y, c.y + totalShift);
      float ny1 = min(scB, c.y + c.w + totalShift);
      c.y = ny0; c.w = max(0.0, ny1 - ny0);
    } else {
      c.y = u_scrollClip.y; c.w = u_scrollClip.w;
    }
    vec2 sc0 = max(c.xy, u_scrollClip.xy);
    vec2 sc1 = min(c.xy + c.zw, vec2(scR, scB));
    c = vec4(sc0, max(vec2(0.0), sc1 - sc0));
  }
  if (u_layerClip.z > 0.0) {
    bool shiftLayerClip = (u_scrollClip.z < -0.5) && (mode > -1.5)
      && (u_layerClip.x > 0.5 || u_layerClip.z < u_viewport.x - 0.5);
    float lcx = u_layerClip.x + (shiftLayerClip ? u_scrollShift.x : 0.0);
    vec2 c0 = max(c.xy, vec2(lcx, u_layerClip.y));
    vec2 c1 = min(c.xy + c.zw, vec2(lcx + u_layerClip.z, u_layerClip.y + u_layerClip.w));
    c = vec4(c0, max(vec2(0.0), c1 - c0));
  }
  float pad = (mode > -2.5 && mode < 0.5 && (rad > 0.001 || borderCol.a > 0.001)) ? 1.0 : 0.0;
  vec2 visMin = max(b.xy - pad, c.xy);
  vec2 visMax = min(b.xy + b.zw + pad, c.xy + c.zw);
  if (c.z <= 0.0 || c.w <= 0.0 || visMin.x >= visMax.x || visMin.y >= visMax.y) {
    gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
    v_localPos = v_size = v_uv = vec2(0.0); v_fill = v_borderColor = v_borders = vec4(0.0); v_radius = v_mode = 0.0;
    return;
  }
  vec2 p = mix(visMin, visMax, corner);
  gl_Position = vec4((p.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (p.y / u_viewport.y) * 2.0, 0.0, 1.0);
  v_localPos = p - b.xy; v_size = b.zw; v_fill = fill; v_borderColor = borderCol; v_borders = borders; v_radius = rad; v_mode = mode;
  v_uv = mix(a_fill.xy, a_fill.zw, (p - b.xy) / max(b.zw, vec2(0.00001)));
}
`;

const UBER_FS = `#version 300 es
precision highp float;

uniform sampler2D u_atlas0;
uniform sampler2D u_atlas1;
uniform sampler2D u_atlas2;
uniform sampler2D u_atlas3;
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
  float minHalf = max(0.0, min(halfSize.x, halfSize.y));
  float cr = clamp(r, 0.0, minHalf);
  // G2 Apple-matched continuous corner (Scheme A1: piecewise cubic clothoid + 53deg circular arc).
  // Automatically attenuates by shoulder room so circles & full pills take the exact G1 circle fast path.
  float room = (cr > 0.001) ? clamp((minHalf / cr - 1.0) * 1.90342921, 0.0, 1.0) : 0.0;
  if (room < 0.02) {
    vec2 q = abs(p) - halfSize + cr;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
  }
  vec2 inP = (halfSize - abs(p)) / cr;
  float u = max(inP.x, inP.y);
  float v = min(inP.x, inP.y);
  if (u >= 1.52536758) {
    return -v * cr;
  }
  float c = 0.94204524, Ra = 0.92, sp = 0.31730466, cp = 0.94832366;
  float p3x = 0.65012495, p3y = 0.06958748, L = 1.52536758;
  float ax = -1.26039433, bx = 0.51898590, cx = -0.13383420;
  if (room < 0.9999) {
    float s = room, s2 = s * s;
    float phi = 0.32288591 * s;
    float dRa = 0.08 * s2;
    Ra = 1.0 - dRa;
    float cMinusRa = dRa * 0.29289322 - 0.00138622 * s2;
    c = Ra + cMinusRa;
    sp = sin(phi);
    cp = cos(phi);
    float sh = sin(phi * 0.5);
    p3y = cMinusRa + 2.0 * Ra * sh * sh;
    p3x = c - Ra * sp;
    float h = p3y / sp;
    float x2 = p3x + h * cp;
    float b = 1.5 * h * h / (Ra * sp);
    float x1 = x2 + b;
    L = x1 + 1.70 * b;
    ax = 3.0 * (x1 - L);
    bx = 3.0 * (x2 - 2.0 * x1 + L);
    cx = p3x - 3.0 * x2 + 3.0 * x1 - L;
  }
  if (u >= L) {
    return -v * cr;
  }
  if ((p3x - u) * cp + (v - p3y) * sp >= 0.0) {
    return (length(vec2(u - c, v - c)) - Ra) * cr;
  }
  float dx03 = p3x - L;
  float t = clamp(((u - L) * dx03 + v * p3y) / max(dx03 * dx03 + p3y * p3y, 1e-10), 0.0, 1.0);
  for (int i = 0; i < 3; i++) {
    float t2 = t * t;
    float xt = L + t * (ax + t * (bx + t * cx));
    float yt = p3y * t2 * t;
    float dxt = ax + t * (2.0 * bx + 3.0 * cx * t);
    float dyt = 3.0 * p3y * t2;
    float ddxt = 2.0 * bx + 6.0 * cx * t;
    float ddyt = 6.0 * p3y * t;
    float rx = xt - u, ry = yt - v;
    float f = rx * dxt + ry * dyt;
    float spd2 = dxt * dxt + dyt * dyt;
    float df = spd2 + rx * ddxt + ry * ddyt;
    t = clamp(t - f / max(df, spd2 * 0.1), 0.0, 1.0);
  }
  float t2 = t * t;
  float xt = L + t * (ax + t * (bx + t * cx));
  float yt = p3y * t2 * t;
  float dxt = ax + t * (2.0 * bx + 3.0 * cx * t);
  float dyt = 3.0 * p3y * t2;
  float rx = u - xt, ry = v - yt;
  float sgn = ((-rx * dyt + ry * dxt) >= 0.0) ? 1.0 : -1.0;
  return sgn * length(vec2(rx, ry)) * cr;
}

float sdRoundedBoxG1(vec2 p, vec2 halfSize, float r) {
  float cr = clamp(r, 0.0, max(0.0, min(halfSize.x, halfSize.y)));
  vec2 q = abs(p) - halfSize + cr;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - cr;
}

float aaCov(float d, float dpr) {
  return clamp(0.5 - d * dpr, 0.0, 1.0);
}

void main() {
  if (v_mode < -2.5) {
    // Outer shadow. Discard the covered interior before evaluating the Gaussian.
    // Blurred shadows use fast G1 SDF (visually indistinguishable under sigma blur, 5x cheaper on mobile TBDR).
    vec2 pos = v_localPos - v_size * 0.5;
    vec2 extent = v_size * 0.5 - v_borderColor.x;
    float spread = v_borders.z, sigma = v_borders.w;
    float aa = 0.65 / max(1.0, u_dpr);
    float caster = sdRoundedBoxG1(pos + v_borders.xy, extent - spread, v_radius);
    if (caster <= -aa) discard;
    // Broaden tight corners as sigma grows. Approximate the normal survival
    // function along the SDF normal with the cubic tanh approximation.
    float r = max(0.0, v_radius + spread);
    float d = sdRoundedBoxG1(pos, extent, sqrt(r * r + 1.5 * sigma * sigma));
    float z = clamp(d / max(sigma, aa * 0.5), -4.0, 4.0);
    float coverage = 0.5 - 0.5 * tanh(0.79788456 * z * (1.0 + 0.044715 * z * z));
    float al = v_fill.a * coverage * smoothstep(-aa, aa, caster);
    fragColor = vec4(v_fill.rgb * al, al);
    return;
  }
  if (v_mode > 3.5 && v_mode < 4.5) {
    vec2 a = v_borders.xy, ba = v_borders.zw - a, pa = v_localPos - a;
    float d = length(pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 0.00001), 0.0, 1.0)) - v_radius;
    float al = v_fill.a * aaCov(d, max(0.001, u_dpr));
    if (al <= 0.001) discard;
    fragColor = vec4(v_fill.rgb * al, al);
    return;
  }
  if (v_mode < 0.5) {
    if (v_radius <= 0.001 && v_borderColor.a <= 0.001) {
      float a = v_fill.a;
      fragColor = vec4(v_fill.rgb * a, a);
      return;
    }
    float dpr = max(0.001, u_dpr);
    vec2 halfSz = v_size * 0.5;
    float outerR = clamp(v_radius, 0.0, min(halfSz.x, halfSz.y));
    float outerD = sdRoundedBox(v_localPos - halfSz, halfSz, outerR);
    float outerCov = aaCov(outerD, dpr);
    if (outerCov <= 0.001) discard;

    vec4 fillPm = vec4(v_fill.rgb * v_fill.a, v_fill.a);
    float bT = v_borders.x, bR = v_borders.y, bB = v_borders.z, bL = v_borders.w;
    if (v_borderColor.a > 0.001 && (bT > 0.0 || bR > 0.0 || bB > 0.0 || bL > 0.0)) {
      float innerCov = 0.0;
      bool uniformB = (abs(bT - bR) < 0.0005 && abs(bT - bB) < 0.0005 && abs(bT - bL) < 0.0005);
      if (uniformB && outerR >= bT && bT < min(halfSz.x, halfSz.y)) {
        innerCov = min(outerCov, aaCov(outerD + bT, dpr));
      } else {
        vec2 innerMin = vec2(bL > 0.0 ? bL : -2.0, bT > 0.0 ? bT : -2.0);
        vec2 innerMax = v_size - vec2(bR > 0.0 ? bR : -2.0, bB > 0.0 ? bB : -2.0);
        if (innerMax.x > innerMin.x && innerMax.y > innerMin.y) {
          vec2 innerHalf = (innerMax - innerMin) * 0.5;
          vec2 innerCenter = innerMin + innerHalf;
          float maxB = max(max(bT, bB), max(bL, bR));
          float innerR = max(0.0, outerR - maxB);
          float innerD = sdRoundedBox(v_localPos - innerCenter, innerHalf, innerR);
          innerCov = min(outerCov, aaCov(innerD, dpr));
        }
      }
      float borderCov = max(0.0, outerCov - innerCov);
      vec4 borderPm = vec4(v_borderColor.rgb * v_borderColor.a, v_borderColor.a);
      vec4 ringPm = borderPm + fillPm * (1.0 - borderPm.a);
      fragColor = fillPm * innerCov + ringPm * borderCov;
      return;
    }
    fragColor = fillPm * outerCov;
    return;
  }

  bool isImage = (v_mode > 2.5 && v_mode < 3.5);
  vec4 c = isImage ? texture(u_image, v_uv)
         : (v_mode < 1.5) ? texture(u_atlas0, v_uv)
         : (v_mode < 2.5) ? texture(u_atlas1, v_uv)
         : (v_mode < 5.5) ? texture(u_atlas2, v_uv)
         : texture(u_atlas3, v_uv);
  if (!isImage) {
    if (v_borders.x > 0.5 && v_borders.y > 0.5 && u_textGamma > 1.01) {
      float aW = clamp(c.a, 0.0, 1.0);
      if (aW > 0.001 && aW < 0.999) {
        float fgLum = dot(v_borderColor.rgb, vec3(0.299, 0.587, 0.114));
        float lightTheme = smoothstep(0.35, 0.65, u_bgLum);
        float darkWeight = mix(
          1.0 - smoothstep(0.08, 0.32, fgLum),
          1.0 - smoothstep(0.10, 0.92, fgLum),
          lightTheme
        );
        float cov = pow(aW, u_textGamma);
        float aB = 1.0 - pow(max(0.0, 1.0 - cov), 1.0 / u_textGamma);
        c = vec4(mix(aW, aB, darkWeight));
      }
    }
    c *= vec4(v_borderColor.rgb * v_borderColor.a, v_borderColor.a);
  } else {
    c *= v_borderColor.a;
  }
  if (c.a <= 0.001) discard;

  if (v_radius > 0.001) {
    vec2 halfSz = v_size * 0.5;
    float mask = aaCov(sdRoundedBox(v_localPos - halfSz, halfSz, v_radius), max(0.001, u_dpr));
    if (mask <= 0.001) discard;
    c *= mask;
  }
  fragColor = c;
}
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error("carafe shader compile error: " + gl.getShaderInfoLog(sh));
    return sh;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("carafe shader link error: " + gl.getProgramInfoLog(prog));
  return prog;
}

function normalizeCssWeight(w) {
  const clamped = Math.max(100, Math.min(900, Math.round(w / 100) * 100));
  return clamped || 400;
}

const GENERIC_CSS_FAMILIES = new Set([
  "sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui",
  "-apple-system", "blinkmacsystemfont", "ui-sans-serif", "ui-serif", "ui-monospace", "ui-rounded",
]);

function fontSlotOf(fid) {
  return (fid & 3) | ((fid & 16) >> 2);
}

function isDefaultSlotCfg(slot) {
  return !slot || (!slot.familyName && slot.scale === 1.0 && slot.weightOffset === 0 && slot.boldWeight === 0);
}

function resolveFontSlot(slotIdx, fontSlots) {
  if (!fontSlots) return null;
  const s = fontSlots[slotIdx];
  if (slotIdx === 6) {
    if (s && s.familyName) return s;
    const prose = fontSlots[4];
    if (prose && prose.familyName) {
      return isDefaultSlotCfg(s) ? prose : { ...prose, scale: s.scale, weightOffset: s.weightOffset, boldWeight: s.boldWeight };
    }
    const si = fontSlots[2];
    if (si && si.familyName) return si;
    return fontSlots[0] || s;
  }
  if (slotIdx === 4 || slotIdx === 2) {
    if (s && s.familyName) return s;
    const base = fontSlots[0];
    if (base && base.familyName) {
      return isDefaultSlotCfg(s) ? base : { ...base, scale: s.scale, weightOffset: s.weightOffset, boldWeight: s.boldWeight };
    }
    return s;
  }
  if (slotIdx === 7) {
    if (s && s.familyName) return s;
    const cjk = fontSlots[3];
    if (cjk && cjk.familyName) {
      return isDefaultSlotCfg(s) ? cjk : { ...cjk, scale: s.scale, weightOffset: s.weightOffset, boldWeight: s.boldWeight };
    }
    return s;
  }
  return s;
}

function formatCssFont(familyId, sizePx, weight, fontSlots) {
  const slotIdx = fontSlotOf(familyId);
  const slot = resolveFontSlot(slotIdx, fontSlots);
  const scale = (slot && slot.scale > 0 && Number.isFinite(slot.scale)) ? slot.scale : 1.0;
  const effSize = sizePx * scale;
  const rawW = (slot && weight >= 600 && slot.boldWeight > 0)
    ? slot.boldWeight
    : (weight + ((slot && slot.weightOffset) || 0));
  const effW = normalizeCssWeight(rawW);
  const isMono = slotIdx === 1;
  const isItalic = slotIdx === 2 || slotIdx === 6;
  const baseStack = FONT_FAMILIES[isMono ? 1 : 0] || FONT_FAMILIES[0];
  const stack = (slot && slot.familyName) ? `${slot.familyName}, ${baseStack}` : baseStack;
  return `${isItalic ? "italic " : ""}${effW} ${effSize}px ${stack}`;
}

function hasAsciiDigit(str) {
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); if (c >= 48 && c <= 57) return true; }
  return false;
}

function scanTextFlags(str) {
  let flags = 0; // bit 1 = nonAscii (>=0x80), bit 2 = cjkOrFullwidth (>=0x2018), bit 4 = complexShaping, bit 8 = surrogate
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) continue;
    flags |= 1;
    if (c >= 0x2018) flags |= 2;
    if (c >= 0xD800 && c <= 0xDFFF) flags |= 8;
    else if ((c >= 0x0300 && c <= 0x036F) || (c >= 0x0590 && c <= 0x0EFF) || (c >= 0x1000 && c <= 0x109F)
      || (c >= 0x1100 && c <= 0x11FF) || (c >= 0x1780 && c <= 0x17FF)
      || c === 0x200D || (c >= 0xFE00 && c <= 0xFE0F)) flags |= 4;
  }
  return flags;
}
function hasSurrogatePair(str) { for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); if (c >= 0xD800 && c <= 0xDFFF) return true; } return false; }
function isAutospaceWideCp(c) {
  return (c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xF900 && c <= 0xFAFF)
    || (c >= 0x20000 && c <= 0x323AF) || (c >= 0x3041 && c <= 0x3096) || (c >= 0x30A1 && c <= 0x30FA) || c === 0x30FC;
}
function isAutospaceNarrowCp(c) { return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122); }
function isAutospacePair(a, b) { return (isAutospaceWideCp(a) && isAutospaceNarrowCp(b)) || (isAutospaceNarrowCp(a) && isAutospaceWideCp(b)); }
function cjkPunctClass(c) {
  if (c === 0xFF09 || c === 0x300D || c === 0x300F || c === 0x3011 || c === 0x300B || c === 0x3009
    || c === 0x3015 || c === 0x3017 || c === 0xFF3D || c === 0xFF5D || c === 0x201D || c === 0x2019) return 1;
  if (c === 0xFF08 || c === 0x300C || c === 0x300E || c === 0x3010 || c === 0x300A || c === 0x3008
    || c === 0x3014 || c === 0x3016 || c === 0xFF3B || c === 0xFF5B || c === 0x201C || c === 0x2018) return 2;
  if (c === 0xFF0C || c === 0x3002 || c === 0x3001 || c === 0xFF1A || c === 0xFF1B) return 3;
  return 0;
}
function cjkStopIndex(c) { return c === 0xFF0C ? 0 : c === 0x3002 ? 1 : c === 0x3001 ? 2 : c === 0xFF1A ? 3 : c === 0xFF1B ? 4 : -1; }
function isAsciiStopCp(c) { return c === 0x2C || c === 0x2E || c === 0x3A || c === 0x3B || c === 0x21 || c === 0x3F; }
function normFontFamily(name) {
  return typeof name === "string" ? name.replace(/^["']+|["']+$/g, "").trim().toLowerCase() : "";
}
function cjkPunctIsFull(caps, c, cls) {
  if (c === 0x201C) return (caps.quoteMask & 1) !== 0;
  if (c === 0x2018) return (caps.quoteMask & 2) !== 0;
  if (c === 0x201D) return (caps.quoteMask & 4) !== 0;
  if (c === 0x2019) return (caps.quoteMask & 8) !== 0;
  if (cls === 1) return caps.closeFull;
  if (cls === 2) return caps.openFull;
  if (cls === 3) {
    const idx = cjkStopIndex(c);
    return idx >= 0 && caps.stopFull[idx];
  }
  return false;
}
function cjkPairDelta(prevCp, cp, gap, half, caps) {
  if (!caps.nativeAutospace && isAutospacePair(prevCp, cp)) return gap;
  const ma = cjkPunctClass(prevCp);
  if (ma === 1 && isAsciiStopCp(cp)) {
    return (!caps.nativeAsciiStopClose && cjkPunctIsFull(caps, prevCp, 1)) ? -half : 0;
  }
  if (!caps.nativeChws && ma !== 0) {
    const mb = cjkPunctClass(cp);
    if (ma === 2 && mb === 2) return (cjkPunctIsFull(caps, prevCp, 2) && cjkPunctIsFull(caps, cp, 2)) ? -half : 0;
    if (mb !== 0) {
      const openAfter = ma === 1 ? cjkPunctIsFull(caps, prevCp, 1) : (ma === 3 && caps.stopLeft[cjkStopIndex(prevCp)]);
      const nextFull = cjkPunctIsFull(caps, cp, mb);
      if (openAfter && nextFull) return -half;
    }
  }
  return 0;
}
function hasCjkOrFullwidth(str) {
  for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) >= 0x2018) return true;
  return false;
}
function isCjkPunct(c) {
  return (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFF65)
    || c === 0x2013 || c === 0x2014 || c === 0x2018 || c === 0x2019
    || c === 0x201C || c === 0x201D || c === 0x2026 || c === 0x00B7 || c === 0x30FB;
}
function isCjkCode(c) { return (c >= 0x3000 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF) || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFF00 && c <= 0xFFEF); }
function isCjkSingleChar(c) { return !isCjkPunct(c) && ((c >= 0x3040 && c <= 0x9FFF) || (c >= 0xAC00 && c <= 0xD7AF) || (c >= 0xF900 && c <= 0xFAFF) || (c >= 0xFF66 && c <= 0xFFEF)); }
function isTokenBreakChar(c) {
  return c === 47 || c === 46 || c === 58 || c === 45 || c === 95 || c === 44 || c === 59
    || c === 40 || c === 41 || c === 91 || c === 93 || c === 123 || c === 125;
}
function atlasPageTexUnit(gl, pageIdx) { return gl.TEXTURE0 + (pageIdx >= 2 ? pageIdx + 1 : pageIdx); }
function atlasPageMode(pageIdx) { return pageIdx === 0 ? 1.0 : pageIdx === 1 ? 2.0 : pageIdx === 2 ? 5.0 : 6.0; }
const sliceArr = (a, s, e) => (a.subarray && (e - s) * 2 >= a.length) ? a.subarray(s, e) : a.slice(s, e);
function sliceLayerRaw(ops, startOi, endOi, f32s, startFi, endFi, i32s, startIi, endIi, strs, strCount) {
  const rOps = sliceArr(ops, startOi, endOi);
  const rF32 = sliceArr(f32s, startFi, endFi);
  const iLen = Math.max(0, endIi - startIi);
  const rI32 = iLen > 0 ? new Int32Array(iLen) : new Int32Array(0);
  for (let k = 0; k < iLen; k++) rI32[k] = i32s[startIi + k];
  const rStrs = [], sidMap = new Map();
  let ii = 0;
  for (let oi = 0; oi < rOps.length; oi++) {
    const op = rOps[oi];
    const stride = op === 2 ? 3 : op === 4 ? 1 : op === 7 ? 2 : 0;
    if (stride > 0 && ii + stride <= iLen) {
      const gSid = rI32[ii];
      if (gSid >= 0 && gSid < strCount) {
        let lSid = sidMap.get(gSid);
        if (lSid === undefined) { lSid = rStrs.length; rStrs.push(strs[gSid]); sidMap.set(gSid, lSid); }
        rI32[ii] = lSid;
      }
      ii += stride;
    }
  }
  return { ops: rOps, f32s: rF32, i32s: rI32, strs: rStrs };
}

export class CarafeWebGLRenderer {
  constructor(canvas, onImageLoaded, opts) {
    this.canvas = canvas;
    this.onImageLoaded = onImageLoaded;
    this.loadImage = opts?.loadImage;
    const gl = canvas.getContext("webgl2", {
      alpha: false, antialias: false, depth: false, stencil: false,
      preserveDrawingBuffer: !!(opts && opts.preserveDrawingBuffer),
      powerPreference: (opts && opts.powerPreference) || "default",
    });
    if (!gl) throw new Error("carafe: WebGL2 not available");
    this.gl = gl;

    this.makeLayerVbo = (initFloats, usage) => {
      const vao = gl.createVertexArray(), vbo = gl.createBuffer(), stride = 22 * 4;
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, initFloats * 4, usage);
      const setAttr = (loc, size, off) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off * 4); gl.vertexAttribDivisor(loc, 1); };
      setAttr(0, 4, 0); setAttr(1, 4, 4); setAttr(2, 4, 8); setAttr(3, 4, 12); setAttr(4, 2, 16); setAttr(5, 4, 18);
      gl.bindVertexArray(null);
      return { vao, vbo, capFloats: initFloats, attrOffset: 0 };
    };
    this.buf = new Float32Array(22 * 2048); this.ovBuf = new Float32Array(22 * 256); this.quadBuf = new Float32Array(22);
    this.batches = []; this.lastCount = 0; this.ovBatches = []; this.ovCount = 0; this.lastOvSlot = null;
    this.nextTexId = 1; this.lastBgColor = 0; this.lastW = 0; this.lastH = 0; this.lastDpr = 1;
    const isWin = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent || "");
    this.textGamma = isWin ? 1.6 : 1.0;
    this.baseCacheHits = 0; this.baseUploads = 0; this.ovUploads = 0; this.layerCacheHits = 0; this.layerUploads = 0;
    this.atlasRasterizations = 0; this.atlasHits = 0; this.culledBatches = 0; this.frameSeq = 0; this.atlasGen = 0; this.atlasInvalidationGen = 0; this.atlasEvictions = 0;
    this.fboBakes = 0; this.fboSlideBlits = 0; this.fboLayerBlits = 0;
    this.layers = new Map(); this.activeFrameLayers = []; this.fboPool = [];
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    const plat = (typeof navigator !== "undefined" && navigator.platform) || "";
    const isWk = /iPhone|iPad|iPod/i.test(ua) || (/AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Android/i.test(ua));
    const isGecko = /Firefox\//i.test(ua) || /\bGecko\/\d/i.test(ua);
    this.isMobileGpu = /iPhone|iPad|iPod|Android|Mobile/i.test(ua)
      || (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches);
    // macOS/iOS CoreGraphics applies stem-dilation font smoothing to detached 2D canvases on WebKit, Gecko, and Blink alike;
    // attaching scratchCanvas with `-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale` keeps glyphs pixel-identical.
    this.needsAttachedScratch = isWk || /Mac|iPhone|iPad|iPod/i.test(`${plat} ${ua}`);
    this.scratchCanvas = document.createElement("canvas"); this.scratchCanvas.width = 1024; this.scratchCanvas.height = 128;
    this.scratchAttached = false;
    if (this.needsAttachedScratch) this.ensureScratchAttached();
    // Both WebKit and Gecko pay a steep GPU-to-CPU sync stall on texSubImage2D from an attached default-mode 2D canvas.
    this.scratchCtx = this.scratchCanvas.getContext("2d", (isWk || isGecko) ? { willReadFrequently: true } : undefined);
    this.lastScratchFont = ""; this.lastScratchFill = ""; this.scratchBaselineSet = false;
    this.measureCtx = document.createElement("canvas").getContext("2d"); this.lastMeasureFont = "";
    this.fontSlots = Array.from({ length: 8 }, () => ({ familyName: "", scale: 1.0, weightOffset: 0, boldWeight: 0 }));
    this.usedFontSlotsMask = 0;
    this.cssFontCache = new Map(); this.requestedFontGlyphs = new Map();
    this.mtHot = new Map(); this.mtWarm = new Map(); this.mtN = 0; this.atlasBatch = []; this.bandTextTmp = []; this.batchingAtlas = false;
    this.fontMetricsCache = new Map(); this.tabDigitCache = new Map(); this.cjkCapsCache = new Map(); this.spaceWCache = new Map();
    this.monoStyleCache = new Map(); this.emojiStyleCache = new Map(); this.iconCache = new Map(); this.imgCache = new Map();
    this.initGl();
  }

  initGl() {
    const gl = this.gl;
    this.uberProg = compileProgram(gl, UBER_VS, UBER_FS);
    const uLoc = (n) => gl.getUniformLocation(this.uberProg, n);
    this.uViewport = uLoc("u_viewport"); this.uScrollClip = uLoc("u_scrollClip"); this.uScrollShift = uLoc("u_scrollShift");
    this.uScrollChild = uLoc("u_scrollChild");
    this.uElasticCount = uLoc("u_elasticCount"); this.uElasticCuts = uLoc("u_elasticCuts");
    this.uElasticDys = uLoc("u_elasticDys"); this.uElasticTailDy = uLoc("u_elasticTailDy");
    this.elasticCutsBuf = new Float32Array(64); this.elasticDysBuf = new Float32Array(64);
    this.glElasticActive = false;
    this.uLayerXf = uLoc("u_layerXf"); this.uLayerClip = uLoc("u_layerClip");
    this.uBlitRect = uLoc("u_blitRect"); this.uBlitColor = uLoc("u_blitColor");
    this.glBlitActive = false;
    this.uDpr = uLoc("u_dpr"); this.uTextGamma = uLoc("u_textGamma"); this.uBgLum = uLoc("u_bgLum");
    this.uAtlas0 = uLoc("u_atlas0"); this.uAtlas1 = uLoc("u_atlas1"); this.uAtlas2 = uLoc("u_atlas2"); this.uAtlas3 = uLoc("u_atlas3"); this.uImage = uLoc("u_image");
    this.baseRing = [this.makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW), this.makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW), this.makeLayerVbo(22 * 2048, gl.DYNAMIC_DRAW)];
    this.baseRingIdx = 0; this.baseSlot = this.baseRing[0]; this.vao = this.baseSlot.vao; this.vbo = this.baseSlot.vbo; this.vboCapFloats = this.baseSlot.capFloats;
    this.ovRing = [this.makeLayerVbo(22 * 256, gl.STREAM_DRAW), this.makeLayerVbo(22 * 256, gl.STREAM_DRAW), this.makeLayerVbo(22 * 256, gl.STREAM_DRAW)];
    this.ovRingIdx = 0;
    this.quadRing = [this.makeLayerVbo(22, gl.STREAM_DRAW), this.makeLayerVbo(22, gl.STREAM_DRAW), this.makeLayerVbo(22, gl.STREAM_DRAW)];
    this.quadRingIdx = 0; this.quadSlot = this.quadRing[0];
    this.staticQuadSlot = this.makeLayerVbo(44, gl.STATIC_DRAW);
    const sq = new Float32Array(44);
    // Instance 0: unit textured FBO quad (uv=[0,1,1,0], mode=3.0); Instance 1: unit solid scrim quad (mode=-2.0)
    sq[2] = 1; sq[3] = 1; sq[5] = 1; sq[6] = 1; sq[11] = 1; sq[17] = 3.0; sq[20] = 1e6; sq[21] = 1e6;
    sq[24] = 1; sq[25] = 1; sq[26] = 1; sq[27] = 1; sq[28] = 1; sq[29] = 1; sq[39] = -2.0; sq[42] = 1e6; sq[43] = 1e6;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.staticQuadSlot.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, sq);
    this.fboPool.length = 0;
    this.glViewportW = -1; this.glViewportH = -1; this.glUniformW = -1; this.glUniformH = -1; this.glUniformDpr = -1; this.glClearBg = -1; this.glUniformBgLum = -1;
    this.glScrollActive = true; this.glLayerXfActive = false; this.boundAtlas = [null, null, null, null]; this.boundImg = null;
    this.dummyTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.dummyTex); this.boundImg = this.dummyTex;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;
    // Cap mobile/iOS atlas pages to 2048x2048 (16 MB vs 64 MB) with 4 lazy pages for fast cold start & low VRAM pressure.
    this.atlasSize = Math.min(this.isMobileGpu ? 2048 : 4096, maxTex);
    const numPages = this.atlasSize <= 2048 ? 4 : 2;
    this.pages = new Array(numPages).fill(null);
    this.pages[0] = this.makeAtlasPage(0); this.activePage = 0;
    this.atlasGen += 1; this.atlasInvalidationGen += 1; this.cachedDpr = 0; this.monoStyleCache.clear(); this.emojiStyleCache.clear(); this.iconCache.clear();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.useProgram(this.uberProg);
    gl.uniform1i(this.uAtlas0, 0); gl.uniform1i(this.uAtlas1, 1); gl.uniform1i(this.uImage, 2); gl.uniform1i(this.uAtlas2, 3); gl.uniform1i(this.uAtlas3, 4);
    gl.uniform1f(this.uTextGamma, this.textGamma); gl.uniform1f(this.uBgLum, 1.0);
    gl.uniform4f(this.uLayerXf, 0.0, 0.0, 1.0, 1.0); gl.uniform4f(this.uLayerClip, 0.0, 0.0, 0.0, 0.0);
    if (this.uBlitRect !== null) gl.uniform4f(this.uBlitRect, 0.0, 0.0, 0.0, 0.0);
    if (this.uBlitColor !== null) gl.uniform4f(this.uBlitColor, 0.0, 0.0, 0.0, 1.0);
    if (this.uElasticCount !== null) gl.uniform1i(this.uElasticCount, -1);
  }

  restoreContext() {
    this.initGl();
    const gl = this.gl;
    for (const [u, e] of this.imgCache.entries()) { if (e && e.img) this.bindImgTex(e.img, e, e.isSvg); else this.imgCache.delete(u); }
    for (const e of this.layers.values()) {
      e.ring = e.id === 0 ? this.baseRing : e.id === 1 ? this.ovRing : [this.makeLayerVbo(22 * 32, gl.DYNAMIC_DRAW), this.makeLayerVbo(22 * 32, gl.DYNAMIC_DRAW)];
      e.ringIdx = 0; e.slot = e.ring[0]; e.fbo = null; e.atlasGen = -1; e.contentGen = -1;
      e.lastCompVboVer = -1; e.lastCompBg = -1; e.consecutiveDirty = 0; e.staticFrames = 0; e.wasDirtyPrev = false;
    }
    if (this.activeFrameLayers.length > 0 && this.lastW > 0 && this.lastH > 0) {
      for (let i = 0; i < this.activeFrameLayers.length; i++) if (this.activeFrameLayers[i].ent.raw) this.repackLayerRaw(this.activeFrameLayers[i].ent, this.lastDpr, this.lastH);
      this.compositeUnifiedFrame(this.displayedLayers, this.lastBgColor, this.lastW, this.lastH, this.lastDpr);
    }
  }

  ensureCapacity(needed, isOverlay = false) {
    const cur = isOverlay ? this.ovBuf : this.buf;
    if (needed <= cur.length) return cur;
    let cap = cur.length; while (cap < needed) cap *= 2;
    const next = new Float32Array(cap); next.set(cur);
    if (isOverlay) this.ovBuf = next; else this.buf = next;
    return next;
  }

  setSlotAttrBase(slot, baseInst) {
    if (slot.attrOffset === baseInst) return;
    slot.attrOffset = baseInst;
    const gl = this.gl, stride = 22 * 4, b = baseInst * stride;
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, b); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, b + 16);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, stride, b + 32); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, b + 48);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, stride, b + 64); gl.vertexAttribPointer(5, 4, gl.FLOAT, false, stride, b + 72);
  }

  bindAtlasTextures() {
    const gl = this.gl;
    for (let i = 0; i < 4; i++) {
      const tex = (i < this.pages.length && this.pages[i]) ? this.pages[i].tex : this.dummyTex;
      if (this.boundAtlas[i] !== tex) {
        gl.activeTexture(atlasPageTexUnit(gl, i));
        gl.bindTexture(gl.TEXTURE_2D, tex);
        this.boundAtlas[i] = tex;
      }
    }
    if (this.boundImg === null) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.dummyTex); this.boundImg = this.dummyTex; }
  }

  drawLayerBatches(slot, batches, scX = 0, scY = 0, scW = 0, scH = 0, shiftY = 0, baseChild = false, lTx = 0, lTy = 0, lSc = 1, lOp = 1, lCx = 0, lCy = 0, lCw = 0, lCh = 0, hasBaseXf = false) {
    if (batches.length === 0) return;
    const gl = this.gl, cullScroll = scW > 0 && scH > 0, scR = scX + scW, scB = scY + scH;
    const cullPad = this.glElasticActive ? 200.0 : 2.0;
    const mode = gl.TRIANGLE_STRIP !== undefined ? gl.TRIANGLE_STRIP : gl.TRIANGLES, verts = gl.TRIANGLE_STRIP !== undefined ? 4 : 6;
    let curChild = !!baseChild, ocLayerClipOverridden = false;
    gl.bindVertexArray(slot.vao); gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    for (let bi = 0; bi < batches.length; bi++) {
      const bt = batches[bi];
      if (bt.count <= 0) continue;
      const hasOc = bt.ocW > 0 && bt.ocH > 0;
      const matchesSc = cullScroll && hasOc && Math.abs(bt.ocX - scX) <= 0.5 && Math.abs(bt.ocY - scY) <= 0.5
        && Math.abs(bt.ocW - scW) <= 0.5 && Math.abs(bt.ocH - scH) <= 0.5;
      if (cullScroll && !bt.hasThumb
        && (matchesSc || (bt.minClipX >= scX - 0.5 && bt.minClipY >= scY - 0.5 && bt.maxClipR <= scR + 0.5 && bt.maxClipB <= scB + 0.5))
        && (bt.maxY + shiftY < scY - cullPad || bt.minY + shiftY > scB + cullPad)) { this.culledBatches += 1; continue; }
      const ocOut = hasOc && (bt.minClipY < bt.ocY - 0.5 || bt.maxClipB > bt.ocY + bt.ocH + 0.5);
      const wantChild = (matchesSc && ocOut) ? true : !!baseChild;
      if (wantChild !== curChild) { gl.uniform1f(this.uScrollChild, wantChild ? 1 : 0); curChild = wantChild; }
      if (!matchesSc && ocOut) {
        let ox0 = bt.ocX * lSc + lTx, oy0 = bt.ocY * lSc + lTy, ox1 = ox0 + bt.ocW * lSc, oy1 = oy0 + bt.ocH * lSc;
        if (lCw > 0 && lCh > 0) {
          ox0 = Math.max(ox0, lCx); oy0 = Math.max(oy0, lCy);
          ox1 = Math.min(ox1, lCx + lCw); oy1 = Math.min(oy1, lCy + lCh);
        }
        if (ox1 <= ox0 || oy1 <= oy0) { this.culledBatches += 1; continue; }
        this.setLayerUniform(true, lTx, lTy, lSc, lOp, ox0, oy0, ox1 - ox0, oy1 - oy0);
        ocLayerClipOverridden = true;
      } else if (ocLayerClipOverridden) {
        this.setLayerUniform(hasBaseXf, lTx, lTy, lSc, lOp, lCx, lCy, lCw, lCh);
        ocLayerClipOverridden = false;
      }
      const wantImg = bt.imgTex || this.dummyTex;
      if (wantImg !== this.boundImg) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, wantImg); this.boundImg = wantImg; }
      this.setSlotAttrBase(slot, bt.start);
      gl.drawArraysInstanced(mode, 0, verts, bt.count);
    }
    if (curChild !== !!baseChild) gl.uniform1f(this.uScrollChild, baseChild ? 1 : 0);
    if (ocLayerClipOverridden) this.setLayerUniform(hasBaseXf, lTx, lTy, lSc, lOp, lCx, lCy, lCw, lCh);
  }

  makeAtlasPage(pageIdx = 0) {
    const gl = this.gl, tex = gl.createTexture();
    gl.activeTexture(atlasPageTexUnit(gl, pageIdx)); gl.bindTexture(gl.TEXTURE_2D, tex);
    this.boundAtlas[pageIdx] = tex;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return { tex, colX: 0, colW: Math.min(1024, this.atlasSize), shelfX: 2, shelfY: 2, shelfH: 0 };
  }

  clearAtlasPage(pageIdx, p) {
    if (!p) return;
    const gl = this.gl;
    gl.activeTexture(atlasPageTexUnit(gl, pageIdx)); gl.bindTexture(gl.TEXTURE_2D, p.tex);
    this.boundAtlas[pageIdx] = p.tex;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, this.atlasSize, this.atlasSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    p.colX = 0; p.shelfX = 2; p.shelfY = 2; p.shelfH = 0;
  }

  allocAtlasRect(pxW, pxH) {
    let p = this.pages[this.activePage];
    const colW = p.colW;
    if (pxW + 4 <= colW) {
      if (p.shelfX + pxW + 2 >= p.colX + colW) { p.shelfX = p.colX + 2; p.shelfY += p.shelfH + 2; p.shelfH = 0; }
      if (p.shelfY + pxH + 2 >= this.atlasSize) {
        if (p.colX + colW * 2 <= this.atlasSize) { p.colX += colW; p.shelfX = p.colX + 2; p.shelfY = 2; p.shelfH = 0; }
        else p = this.rotatePage();
      }
      return { p, x: p.shelfX, y: p.shelfY, colX: p.colX };
    }
    if (p.colX > 0) p = this.rotatePage();
    else if (p.shelfX + pxW + 2 >= this.atlasSize) { p.shelfX = 2; p.shelfY += p.shelfH + 2; p.shelfH = 0; }
    if (p.shelfY + pxH + 2 >= this.atlasSize) p = this.rotatePage();
    return { p, x: p.shelfX, y: p.shelfY, colX: -1 };
  }

  resetAllPages(dpr) {
    this.atlasBatch.length = 0;
    for (let i = 0; i < this.pages.length; i++) if (this.pages[i]) this.clearAtlasPage(i, this.pages[i]);
    this.activePage = 0; this.cachedDpr = dpr; this.monoStyleCache.clear(); this.emojiStyleCache.clear(); this.iconCache.clear();
    this.atlasGen += 1; this.atlasInvalidationGen += 1;
    for (const ent of this.layers.values()) { ent.contentGen = -1; ent.atlasGen = -1; ent.vboVer += 1; }
  }

  rotatePage() {
    this.flushAtlas();
    const nextIdx = (this.activePage + 1) % this.pages.length;
    let evicted = false;
    if (!this.pages[nextIdx]) this.pages[nextIdx] = this.makeAtlasPage(nextIdx);
    else { this.clearAtlasPage(nextIdx, this.pages[nextIdx]); this.atlasEvictions += 1; evicted = true; }
    for (const outer of [this.monoStyleCache, this.emojiStyleCache]) {
      for (const [sk, sub] of outer.entries()) {
        for (const [k, v] of sub.entries()) if (v.page === nextIdx) sub.delete(k);
        if (sub.size === 0) outer.delete(sk);
      }
    }
    for (const [k, v] of this.iconCache.entries()) if (v.page === nextIdx) this.iconCache.delete(k);
    this.activePage = nextIdx; this.atlasGen += 1;
    if (evicted) this.atlasInvalidationGen += 1;
    return this.pages[nextIdx];
  }

  cssFont(familyId, sizePx, weight) {
    const slotIdx = fontSlotOf(familyId);
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const key = ((slotIdx & 7) << 21) | ((w & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    let cached = this.cssFontCache.get(key);
    if (cached) return cached;
    cached = formatCssFont(familyId, sizePx, w, this.fontSlots);
    if (this.cssFontCache.size < 512) this.cssFontCache.set(key, cached);
    return cached;
  }

  invalidateFontCaches(clearRequestedGlyphs = false) {
    this.cssFontCache.clear();
    if (clearRequestedGlyphs) this.requestedFontGlyphs.clear();
    this.lastMeasureFont = "";
    this.lastScratchFont = "";
    this.mtHot.clear(); this.mtWarm.clear(); this.mtN = 0;
    this.fontMetricsCache.clear(); this.tabDigitCache.clear(); this.cjkCapsCache.clear(); this.spaceWCache.clear();
    if (this.cachedDpr > 0) this.resetAllPages(this.cachedDpr);
  }

  affectedFontSlotsMask(fontfaces) {
    if (!fontfaces || fontfaces.length === 0) return 0;
    const loaded = new Set();
    for (let i = 0; i < fontfaces.length; i++) {
      const f = fontfaces[i];
      const name = normFontFamily(f && f.family);
      if (!name) return 0xFF;
      loaded.add(name);
    }
    let mask = 0;
    for (let slotIdx = 0; slotIdx < 8; slotIdx++) {
      const slot = resolveFontSlot(slotIdx, this.fontSlots);
      const baseStack = FONT_FAMILIES[slotIdx === 1 ? 1 : 0] || FONT_FAMILIES[0];
      const stack = (slot && slot.familyName) ? `${slot.familyName}, ${baseStack}` : baseStack;
      const parts = stack.split(",");
      for (let j = 0; j < parts.length; j++) {
        const fam = normFontFamily(parts[j]);
        if (fam && !GENERIC_CSS_FAMILIES.has(fam) && loaded.has(fam)) {
          mask |= (1 << slotIdx);
          break;
        }
      }
    }
    return mask;
  }

  invalidateFontSlots(slotMask) {
    const mask = slotMask & 0xFF;
    if (mask === 0) return false;
    this.lastMeasureFont = "";
    this.lastScratchFont = "";
    const fmMask = mask | ((mask & 1) ? ((1 << 2) | (1 << 3)) : 0) | ((mask & 16) ? ((1 << 6) | (1 << 7)) : 0);
    for (const k of this.cssFontCache.keys()) if (mask & (1 << ((k >>> 21) & 7))) this.cssFontCache.delete(k);
    for (const k of this.tabDigitCache.keys()) if (mask & (1 << ((k >>> 21) & 7))) this.tabDigitCache.delete(k);
    for (const k of this.fontMetricsCache.keys()) if (fmMask & (1 << ((k >>> 21) & 7))) this.fontMetricsCache.delete(k);
    for (const k of this.cjkCapsCache.keys()) if (mask & (1 << ((k >>> 11) & 7))) this.cjkCapsCache.delete(k);
    for (const k of this.spaceWCache.keys()) if (mask & (1 << ((k >>> 21) & 7))) this.spaceWCache.delete(k);
    for (const [k, sub] of this.mtHot.entries()) {
      if (mask & (1 << fontSlotOf((k >>> 21) & 31))) {
        this.mtN = Math.max(0, this.mtN - sub.size);
        this.mtHot.delete(k);
      }
    }
    for (const k of this.mtWarm.keys()) {
      if (mask & (1 << fontSlotOf((k >>> 21) & 31))) this.mtWarm.delete(k);
    }
    for (const k of this.monoStyleCache.keys()) {
      if (mask & (1 << ((k >>> 24) & 7))) this.monoStyleCache.delete(k);
    }
    for (const k of this.emojiStyleCache.keys()) {
      const colon = k.indexOf(":");
      const sk = colon > 0 ? Number(k.slice(0, colon)) : Number(k);
      if (mask & (1 << ((sk >>> 24) & 7))) this.emojiStyleCache.delete(k);
    }
    this.atlasInvalidationGen += 1;
    for (const ent of this.layers.values()) { ent.contentGen = -1; ent.atlasGen = -1; ent.vboVer += 1; }
    return true;
  }

  configureFontSlot(familyId, familyName, scale, weightOffset, boldWeight) {
    const slot = fontSlotOf(familyId);
    this.fontSlots[slot] = {
      familyName: typeof familyName === "string" ? familyName.trim() : "",
      scale: (typeof scale === "number" && Number.isFinite(scale) && scale > 0) ? scale : 1.0,
      weightOffset: weightOffset | 0,
      boldWeight: boldWeight | 0,
    };
    this.invalidateFontCaches(true);
  }

  ensureSlotFontLoaded(familyId, font, text, weight = 400) {
    const slotIdx = fontSlotOf(familyId);
    const slot = resolveFontSlot(slotIdx, this.fontSlots);
    if (!slot || !slot.familyName || !text) return;
    if (typeof document === "undefined" || !document.fonts || typeof document.fonts.load !== "function") return;
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const reqKey = ((slotIdx & 7) << 11) | (w & 1023);
    let seen = this.requestedFontGlyphs.get(reqKey);
    if (!seen) {
      seen = new Set(); this.requestedFontGlyphs.set(reqKey, seen);
    }
    let missing = "";
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i);
      if (cp > 0xFFFF) i++;
      if (!seen.has(cp)) {
        seen.add(cp);
        missing += String.fromCodePoint(cp);
      }
    }
    if (missing.length > 0) {
      const loadFace = (spec) => {
        try { const p = document.fonts.load(spec, missing); if (p && typeof p.catch === "function") p.catch(() => {}); } catch (_) {}
      };
      loadFace(font);
      if (slot.familyName.indexOf(",") >= 0) {
        const pxIdx = font.indexOf("px ");
        if (pxIdx > 0) {
          const prefix = font.slice(0, pxIdx + 3);
          const parts = slot.familyName.split(",");
          for (let i = 0; i < parts.length; i++) {
            const raw = parts[i].trim();
            const unquoted = raw.replace(/^["']|["']$/g, "").trim();
            if (!unquoted || GENERIC_CSS_FAMILIES.has(unquoted.toLowerCase())) continue;
            loadFace(`${prefix}${raw}`);
          }
        }
      }
    }
  }

  getFontMetrics(fid, sizePx, weight) {
    const slotIdx = fontSlotOf(fid);
    this.usedFontSlotsMask |= (1 << slotIdx);
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const key = ((slotIdx & 7) << 21) | ((w & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    let m = this.fontMetricsCache.get(key);
    if (m) return m;
    const ctx = this.measureCtx, font = this.cssFont(fid, sizePx, w);
    if (this.lastMeasureFont !== font) { ctx.font = font; this.lastMeasureFont = font; }
    ctx.textBaseline = "alphabetic";
    const mCap = ctx.measureText("H"), mLat = ctx.measureText("Hg"), mCjk = ctx.measureText("国");
    const hasFontBox = typeof mLat.fontBoundingBoxAscent === "number" && Number.isFinite(mLat.fontBoundingBoxAscent)
      && typeof mLat.fontBoundingBoxDescent === "number" && Number.isFinite(mLat.fontBoundingBoxDescent);
    const fontAsc = hasFontBox ? mLat.fontBoundingBoxAscent : (sizePx * 0.88);
    const fontDesc = hasFontBox ? mLat.fontBoundingBoxDescent : (sizePx * 0.24);
    const capH = (typeof mCap.actualBoundingBoxAscent === "number" && mCap.actualBoundingBoxAscent > sizePx * 0.25 && mCap.actualBoundingBoxAscent < sizePx * 1.1)
      ? mCap.actualBoundingBoxAscent : 0;
    // Lock italic & CJK-emphasis companion baselines to their primary upright slot (Sans=0, Prose=16) so mixed runs never jitter vertically.
    const primaryM = (slotIdx === 2 || slotIdx === 3) ? this.getFontMetrics(0, sizePx, w)
      : (slotIdx === 6 || slotIdx === 7) ? this.getFontMetrics(16, sizePx, w)
      : null;
    const nominalH = primaryM ? primaryM.nominalH : (sizePx * 1.44 + 2.0);
    const baselineOff = primaryM ? primaryM.baselineOff
      : (capH > 0 ? (nominalH * 0.5 + capH * 0.5) : ((nominalH - (fontAsc + fontDesc)) * 0.5 + fontAsc));
    const maxAsc = Math.max(
      baselineOff,
      primaryM ? primaryM.maxAsc : 0,
      hasFontBox ? (fontAsc + 1.0) : baselineOff,
      (typeof mLat.actualBoundingBoxAscent === "number" ? mLat.actualBoundingBoxAscent + 1.5 : 0),
      (typeof mCjk.actualBoundingBoxAscent === "number" ? mCjk.actualBoundingBoxAscent + 1.5 : 0)
    );
    const maxDesc = Math.max(
      nominalH - baselineOff,
      primaryM ? primaryM.maxDesc : 0,
      hasFontBox ? (fontDesc + 1.0) : (nominalH - baselineOff),
      (typeof mLat.actualBoundingBoxDescent === "number" ? mLat.actualBoundingBoxDescent + 1.5 : 0),
      (typeof mCjk.actualBoundingBoxDescent === "number" ? mCjk.actualBoundingBoxDescent + 1.5 : 0)
    );
    m = { nominalH, baselineOff, maxAsc, maxDesc };
    if (this.fontMetricsCache.size < 256) this.fontMetricsCache.set(key, m);
    return m;
  }

  getTabularDigitMetrics(fid, sizePx, weight) {
    const baseFid = fid & 19;
    const slotIdx = fontSlotOf(fid);
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const key = ((slotIdx & 7) << 21) | ((w & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    let td = this.tabDigitCache.get(key);
    if (td) return td;
    const widths = new Float64Array(10);
    let digitW = 0;
    for (let d = 0; d < 10; d++) {
      const dw = this.measureText(String(d), baseFid, sizePx, w);
      widths[d] = dw;
      if (dw > digitW) digitW = dw;
    }
    td = { digitW, widths };
    if (this.tabDigitCache.size < 256) this.tabDigitCache.set(key, td);
    return td;
  }

  getCjkShaperCaps(fid, weight) {
    const slotIdx = fontSlotOf(fid);
    this.usedFontSlotsMask |= (1 << slotIdx);
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const key = ((slotIdx & 7) << 11) | (w & 1023);
    let caps = this.cjkCapsCache.get(key);
    if (caps) return caps;
    const probeSz = 16.0;
    const ctx = this.measureCtx, font = this.cssFont(fid, probeSz, w);
    if (this.lastMeasureFont !== font) { ctx.font = font; this.lastMeasureFont = font; }
    const wHan = ctx.measureText("国").width || probeSz;
    const wLat = ctx.measureText("a").width;
    const wPair = ctx.measureText("国a").width;
    const nativeAutospace = (wPair - wHan - wLat) > probeSz * 0.0625;
    const wClose = ctx.measureText("）").width;
    const wOpen = ctx.measureText("（").width;
    const wComma = ctx.measureText("，").width;
    const nativeChws = ctx.measureText("），").width < (wClose + wComma - wHan * 0.25);
    const wAsciiComma = ctx.measureText(",").width;
    const nativeAsciiStopClose = ctx.measureText("）,").width < (wClose + wAsciiComma - wHan * 0.25);
    const wPeriod = ctx.measureText("。").width;
    const nativeStopTrim = ctx.measureText("。国").width > (wPeriod + wHan + wHan * 0.15);
    const stops = ["，", "。", "、", "：", "；"];
    const stopFull = [false, false, false, false, false];
    const stopLeft = [false, false, false, false, false];
    let hasInkMetrics = false;
    for (let k = 0; k < 5; k++) {
      const m = ctx.measureText(stops[k]);
      stopFull[k] = m.width >= wHan * 0.85;
      const hasInk = typeof m.actualBoundingBoxRight === "number" && Number.isFinite(m.actualBoundingBoxRight);
      if (hasInk) {
        hasInkMetrics = true;
        const left = -(m.actualBoundingBoxLeft || 0);
        const right = m.actualBoundingBoxRight;
        const inkW = Math.max(0, right - left);
        stopLeft[k] = stopFull[k] && ((inkW === 0) || ((left + inkW) <= wHan * 0.45));
      }
    }
    const quotes = ["“", "‘", "”", "’"];
    let quoteMask = 0;
    for (let k = 0; k < 4; k++) {
      const m = ctx.measureText(quotes[k]);
      if (m.width >= wHan * 0.85) {
        const hasInk = typeof m.actualBoundingBoxRight === "number" && Number.isFinite(m.actualBoundingBoxRight);
        if (hasInk) {
          const left = -(m.actualBoundingBoxLeft || 0);
          const right = m.actualBoundingBoxRight;
          const inkW = Math.max(0, right - left);
          const halfAligned = inkW === 0 || (k < 2 ? (left >= wHan * 0.45) : ((left + inkW) <= wHan * 0.55));
          if (halfAligned) quoteMask |= (1 << k);
        } else {
          quoteMask |= (1 << k);
        }
      }
    }
    caps = {
      nativeAutospace, nativeChws, nativeAsciiStopClose, nativeStopTrim,
      hasNativeBoundaryCtx: nativeAutospace || nativeAsciiStopClose || nativeStopTrim,
      hasInkMetrics, stopFull, stopLeft, quoteMask,
      emRatio: wHan / probeSz,
      closeFull: wClose >= wHan * 0.85,
      openFull: wOpen >= wHan * 0.85,
    };
    if (this.cjkCapsCache.size < 64) this.cjkCapsCache.set(key, caps);
    return caps;
  }

  cjkSpacingDelta(text, fid, sizePx, weight) {
    const caps = this.getCjkShaperCaps(fid, weight);
    if (caps.nativeAutospace && caps.nativeChws && caps.nativeAsciiStopClose) return 0;
    const gap = sizePx * 0.125;
    const half = sizePx * caps.emRatio * 0.5;
    let delta = 0, prevCp = 0;
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i);
      if (cp > 0xFFFF) i++;
      if (prevCp !== 0) delta += cjkPairDelta(prevCp, cp, gap, half, caps);
      prevCp = cp;
    }
    return delta;
  }

  measureText(text, familyId, sizePx, weight) {
    if (!text) return 0;
    const w = weight >= 700 ? 700 : weight >= 600 ? 600 : weight >= 500 ? 500 : 400;
    const sk = ((familyId & 31) << 21) | ((w & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    let b = this.mtHot.get(sk), hit = b && b.get(text);
    if (hit !== undefined) return hit;
    const wb = this.mtWarm.get(sk); hit = wb && wb.get(text);
    if (hit !== undefined) { if (!b) { b = new Map(); this.mtHot.set(sk, b); } b.set(text, hit); this.mtN++; return hit; }
    const baseFid = familyId & 19, slotIdx = fontSlotOf(familyId), noAsp = (familyId & 8) !== 0, isTab = (familyId & 4) !== 0 && slotIdx !== 1;
    this.usedFontSlotsMask |= (1 << slotIdx);
    let adv = 0;
    if (isTab && hasAsciiDigit(text)) {
      const td = this.getTabularDigitMetrics(baseFid, sizePx, w);
      const caps = !noAsp ? this.getCjkShaperCaps(baseFid, w) : null;
      const addGap = !!(caps && !caps.nativeAutospace);
      const subFid = baseFid | (noAsp ? 8 : 0);
      let pos = 0, n = text.length, prevIsDigit = false, prevLastCp = 0;
      while (pos < n) {
        const c = text.charCodeAt(pos);
        if (c >= 48 && c <= 57) {
          if (addGap && !prevIsDigit && prevLastCp !== 0 && isAutospaceWideCp(prevLastCp)) adv += sizePx * 0.125;
          adv += td.digitW;
          prevIsDigit = true; prevLastCp = c; pos++;
        } else {
          let end = pos + 1;
          while (end < n) { const cc = text.charCodeAt(end); if (cc >= 48 && cc <= 57) break; end++; }
          const firstCp = text.codePointAt(pos);
          if (addGap && prevIsDigit && isAutospaceWideCp(firstCp)) adv += sizePx * 0.125;
          adv += this.measureText(text.slice(pos, end), subFid, sizePx, w);
          prevIsDigit = false;
          const lc = text.charCodeAt(end - 1);
          prevLastCp = (lc >= 0xDC00 && lc <= 0xDFFF && end - 2 >= pos) ? text.codePointAt(end - 2) : lc;
          pos = end;
        }
      }
    } else {
      const font = this.cssFont(baseFid, sizePx, w);
      this.ensureSlotFontLoaded(baseFid, font, text, w);
      if (this.lastMeasureFont !== font) { this.measureCtx.font = font; this.lastMeasureFont = font; }
      adv = this.measureCtx.measureText(text).width;
      if (slotIdx !== 1 && !noAsp && text.length > 1 && hasCjkOrFullwidth(text)) {
        adv += this.cjkSpacingDelta(text, baseFid, sizePx, w);
      }
    }
    if (text.length <= 512) {
      if (this.mtN >= 4096) { this.mtWarm = this.mtHot; this.mtHot = new Map(); this.mtN = 0; b = null; }
      if (!b) { b = new Map(); this.mtHot.set(sk, b); }
      b.set(text, adv); this.mtN++;
    }
    return adv;
  }

  bindImgTex(img, entry, isSvg) {
    const w = img.naturalWidth || img.width || 0, h = img.naturalHeight || img.height || 0;
    if (w <= 0 || h <= 0) { entry.tex = null; entry.loading = false; return false; }
    let src = img;
    if (isSvg && typeof document !== "undefined" && typeof document.createElement === "function") {
      const dpr = Math.min(3, Math.max(2, Math.round((typeof window !== "undefined" && window.devicePixelRatio) || 2)));
      const maxD = Math.min(2048, this.atlasSize || 2048);
      let pw = Math.ceil(w * dpr), ph = Math.ceil(h * dpr);
      if (pw > maxD || ph > maxD) { const k = maxD / Math.max(pw, ph); pw = Math.max(1, Math.floor(pw * k)); ph = Math.max(1, Math.floor(ph * k)); }
      const c = document.createElement("canvas");
      c.width = pw; c.height = ph;
      const ctx = c.getContext && c.getContext("2d");
      if (ctx && typeof ctx.drawImage === "function") { ctx.clearRect(0, 0, pw, ph); ctx.drawImage(img, 0, 0, pw, ph); src = c; }
    }
    const gl = this.gl, tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex); this.boundImg = tex;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); }
    catch (_) {
      if (typeof gl.deleteTexture === "function") gl.deleteTexture(tex);
      this.boundImg = this.dummyTex; gl.bindTexture(gl.TEXTURE_2D, this.dummyTex);
      entry.tex = null; entry.loading = false; return false;
    }
    entry.tex = tex; entry.img = img; entry.isSvg = !!isSvg; entry.texId = this.nextTexId++;
    entry.width = w; entry.height = h; entry.loading = false;
    for (const ent of this.layers.values()) if (ent.hasPendingImages) { ent.contentGen = -1; ent.vboVer += 1; }
    return true;
  }

  uploadImage(url, dataBase64) {
    if (!url) return;
    let entry = this.imgCache.get(url);
    if (!entry) { entry = { tex: null, width: 0, height: 0, loading: true }; this.imgCache.set(url, entry); }
    if (!dataBase64) { entry.tex = null; entry.loading = false; if (this.onImageLoaded) this.onImageLoaded(url, -1, -1); return; }
    let srcUrl = dataBase64;
    if (!dataBase64.startsWith("data:")) {
      const mime = (dataBase64.startsWith("PHN2") || dataBase64.startsWith("PD94") || dataBase64.startsWith("77u/PHN2") || dataBase64.startsWith("PCEt")) ? "image/svg+xml"
        : dataBase64.startsWith("/9j/") ? "image/jpeg"
        : dataBase64.startsWith("R0lG") ? "image/gif"
        : dataBase64.startsWith("UklG") ? "image/webp" : "image/png";
      srcUrl = `data:${mime};base64,${dataBase64}`;
    }
    const isSvg = srcUrl.startsWith("data:image/svg+xml") || /\.svg(?:[?#]|$)/i.test(url);
    const img = new Image();
    img.onload = () => { const ok = this.bindImgTex(img, entry, isSvg); if (this.onImageLoaded) this.onImageLoaded(url, ok ? entry.width : -1, ok ? entry.height : -1); };
    img.onerror = () => { entry.tex = null; entry.loading = false; if (this.onImageLoaded) this.onImageLoaded(url, -1, -1); };
    img.src = srcUrl;
  }

  getImageEntry(url) {
    if (!url) return null;
    let entry = this.imgCache.get(url);
    if (entry) return entry;
    entry = { tex: null, width: 0, height: 0, loading: true }; this.imgCache.set(url, entry);
    const isSvg = url.startsWith("data:image/svg+xml") || /\.svg(?:[?#]|$)/i.test(url);
    const img = new Image();
    if (!url.startsWith("data:")) img.crossOrigin = "anonymous";
    img.onload = () => { const ok = this.bindImgTex(img, entry, isSvg); if (this.onImageLoaded) this.onImageLoaded(url, ok ? entry.width : -1, ok ? entry.height : -1); };
    img.onerror = () => { entry.tex = null; entry.loading = false; if (this.onImageLoaded) this.onImageLoaded(url, -1, -1); };
    if (this.loadImage) {
      try { Promise.resolve(this.loadImage(img, url)).catch(() => img.onerror()); }
      catch (_) { img.onerror(); }
    } else img.src = url;
    return entry;
  }

  ensureScratchAttached() {
    if (this.scratchAttached || typeof document === "undefined" || !document.body || typeof document.body.appendChild !== "function") return;
    const sc = this.scratchCanvas;
    if (!sc) return;
    if (typeof sc.setAttribute === "function") sc.setAttribute("aria-hidden", "true");
    if (sc.style) {
      sc.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;visibility:hidden;pointer-events:none;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;";
    }
    if (!sc.parentNode) document.body.appendChild(sc);
    this.scratchAttached = true;
  }

  flushAtlas() {
    const batch = this.atlasBatch; if (batch.length === 0) return;
    if (this.needsAttachedScratch) this.ensureScratchAttached();
    const gl = this.gl, sc = this.scratchCanvas, ctx = this.scratchCtx;
    const maxBandW = Math.min(1024, this.atlasSize);
    const maxBandH = Math.min(256, this.atlasSize);
    const textTmp = this.bandTextTmp;
    const drawIconItem = (it, lx, ly) => {
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath(); ctx.rect(lx, ly, it.pxW, it.pxH); ctx.clip();
      ctx.translate(lx + it.padPx, ly + it.padPx);
      const scI = it.iconPx / it.viewBox;
      ctx.scale(scI, scI);
      ctx.strokeStyle = "#FFFFFF"; ctx.fillStyle = "#FFFFFF";
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.lineWidth = (it.strokePx * it.dpr) / scI;
      if (typeof Path2D === "function") {
        const p2d = new Path2D(it.str);
        if (it.flags === 1 || it.flags === 2) ctx.fill(p2d);
        if (it.flags !== 1 && it.strokePx > 0.001) ctx.stroke(p2d);
      } else {
        if (it.flags === 1 || it.flags === 2) { if (typeof ctx.fill === "function") ctx.fill(); }
        if (it.flags !== 1 && it.strokePx > 0.001) { if (typeof ctx.stroke === "function") ctx.stroke(); }
      }
      ctx.restore();
      this.lastScratchFill = "";
    };
    const drawTextItem = (it, bx, by) => {
      ctx.setTransform(it.dpr, 0, 0, it.dpr, it.x - bx, it.y - by);
      if (this.lastScratchFont !== it.font) { ctx.font = it.font; this.lastScratchFont = it.font; }
      if (!this.scratchBaselineSet) { ctx.textBaseline = "alphabetic"; this.scratchBaselineSet = true; }
      if (this.lastScratchFill !== it.colorStr) { ctx.fillStyle = it.colorStr; this.lastScratchFill = it.colorStr; }
      ctx.fillText(it.str, (it.padLPx + it.subOff) * it.invDpr, it.pxTop * it.invDpr);
    };
    const flushBand = (start, end, pageIdx, bx, by, bw, bh) => {
      const p = this.pages[pageIdx]; if (!p) return;
      let resized = false;
      if (sc.width < bw) { sc.width = Math.min(this.atlasSize, bw); resized = true; }
      if (sc.height < bh) { sc.height = Math.min(this.atlasSize, bh); resized = true; }
      if (resized) { this.lastScratchFont = ""; this.lastScratchFill = ""; this.scratchBaselineSet = false; }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, bw, bh);
      const count = end - start;
      if (count <= 2) {
        for (let i = start; i < end; i++) {
          const it = batch[i];
          if (it.kind === 1) drawIconItem(it, it.x - bx, it.y - by);
          else drawTextItem(it, bx, by);
        }
      } else {
        textTmp.length = 0;
        let hasIcons = false;
        let needSort = false, prevFont = null;
        for (let i = start; i < end; i++) {
          const it = batch[i];
          if (it.kind === 1) { hasIcons = true; continue; }
          if (prevFont !== null && it.font !== prevFont) needSort = true;
          prevFont = it.font;
          textTmp.push(it);
        }
        if (needSort) {
          textTmp.sort((a, b) => (a.font < b.font ? -1 : a.font > b.font ? 1 : 0));
        }
        for (let j = 0; j < textTmp.length; j++) drawTextItem(textTmp[j], bx, by);
        textTmp.length = 0;
        if (hasIcons) {
          for (let i = start; i < end; i++) {
            const it = batch[i];
            if (it.kind === 1) drawIconItem(it, it.x - bx, it.y - by);
          }
        }
      }
      gl.activeTexture(atlasPageTexUnit(gl, pageIdx)); gl.bindTexture(gl.TEXTURE_2D, p.tex);
      this.boundAtlas[pageIdx] = p.tex;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, bx, by, bw, bh, gl.RGBA, gl.UNSIGNED_BYTE, sc);
    };
    let i = 0;
    while (i < batch.length) {
      const s = i, first = batch[i], pg = first.page, colX = first.colX;
      const freshRow = colX >= 0 && first.x === colX + 2;
      let curRowY = first.y;
      let bx = first.x - 1, by = curRowY - 1;
      let maxX = first.x + first.pxW + 1, maxY = curRowY + first.pxH + 1;
      i++;
      while (i < batch.length) {
        const it = batch[i];
        if (it.page !== pg || it.colX !== colX) break;
        const sameRow = it.y === curRowY;
        const nextFreshRow = freshRow && it.y > curRowY && it.x === colX + 2;
        if (!sameRow && !nextFreshRow) break;
        const nextBx = Math.min(bx, it.x - 1), nextMaxX = Math.max(maxX, it.x + it.pxW + 1);
        const nextMaxY = Math.max(maxY, it.y + it.pxH + 1);
        if (nextMaxX - nextBx > maxBandW || nextMaxY - by > maxBandH) break;
        bx = nextBx; maxX = nextMaxX; maxY = nextMaxY;
        if (nextFreshRow) curRowY = it.y;
        i++;
      }
      flushBand(s, i, pg, bx, by, maxX - bx, maxY - by);
    }
    batch.length = 0;
  }

  getAtlasEntry(str, fid, sizePx, weight, r, g, b, dpr, subPhase = 0, subSteps = 1) {
    if (!str) return null;
    if (this.cachedDpr === 0) this.cachedDpr = dpr;
    else if (Math.abs(dpr - this.cachedDpr) > 0.01) this.resetAllPages(dpr);
    const baseFid = fid & 19, slotIdx = fontSlotOf(fid), isColorEmoji = hasSurrogatePair(str);
    this.usedFontSlotsMask |= (1 << slotIdx);
    const ph = (subSteps > 1 && subPhase > 0) ? (subPhase & 3) : 0;
    const styleKey = ((slotIdx & 7) << 24) | (ph << 21) | ((weight & 1023) << 11) | (Math.round(sizePx * 10) & 2047);
    const outer = isColorEmoji ? this.emojiStyleCache : this.monoStyleCache;
    const subKey = isColorEmoji ? `${styleKey}:${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}` : styleKey;
    let sub = outer.get(subKey); if (!sub) { sub = new Map(); outer.set(subKey, sub); }
    const hit = sub.get(str); if (hit) { this.atlasHits += 1; return hit; }

    const font = this.cssFont(baseFid, sizePx, weight), invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
    this.ensureSlotFontLoaded(baseFid, font, str, weight);
    const fm = this.getFontMetrics(baseFid, sizePx, weight);
    const adv = this.measureText(str, baseFid, sizePx, weight), padExtra = (slotIdx === 2 || slotIdx === 6) ? Math.ceil(sizePx * 0.25) : 0;
    const padLPx = Math.max(2, Math.ceil(1.0 * dpr)), subOff = ph > 0 ? (ph / subSteps) : 0;
    const pxW = padLPx + Math.max(1, Math.ceil((adv + 2 + padExtra) * dpr)) + (ph > 0 ? 1 : 0);
    const pxTop = Math.max(1, Math.ceil(fm.maxAsc * dpr)), pxBot = Math.max(1, Math.ceil(fm.maxDesc * dpr));
    const pxH = pxTop + pxBot;
    if (pxW > this.atlasSize - 4 || pxH > this.atlasSize - 4) return null;
    const { p, x, y, colX } = this.allocAtlasRect(pxW, pxH);

    const colorStr = isColorEmoji ? `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})` : "#FFFFFF";
    this.atlasBatch.push({ kind: 0, page: this.activePage, colX, x, y, pxW, pxH, pxTop, padLPx, subOff, str, font, colorStr, dpr, invDpr });
    this.atlasRasterizations += 1;
    const entry = {
      page: this.activePage, u0: x / this.atlasSize, v0: y / this.atlasSize,
      u1: (x + pxW) / this.atlasSize, v1: (y + pxH) / this.atlasSize,
      logicalW: pxW * invDpr, logicalH: pxH * invDpr, pxTop, padLPx, baselineOff: fm.baselineOff, adv, tinted: !isColorEmoji,
    };
    p.shelfX += pxW + 2; if (pxH > p.shelfH) p.shelfH = pxH;
    sub.set(str, entry);
    if (!this.batchingAtlas) this.flushAtlas();
    return entry;
  }

  getIconAtlasEntry(pathD, sizePx, strokePx, viewBox, flags, dpr) {
    if (!pathD || sizePx <= 0) return null;
    if (this.cachedDpr === 0) this.cachedDpr = dpr;
    else if (Math.abs(dpr - this.cachedDpr) > 0.01) this.resetAllPages(dpr);
    const vb = viewBox > 0 ? viewBox : 24.0;
    const iconPx = Math.max(1, Math.round(sizePx * dpr));
    const stKey = Math.round(Math.max(0, strokePx) * 20);
    const key = `${iconPx}:${stKey}:${Math.round(vb * 4)}:${flags}:${pathD}`;
    const hit = this.iconCache.get(key);
    if (hit) return hit;

    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
    const padPx = Math.max(1, Math.ceil(Math.max(1.0, strokePx * 0.5) * dpr));
    const pxW = iconPx + padPx * 2, pxH = iconPx + padPx * 2;
    if (pxW > this.atlasSize - 4 || pxH > this.atlasSize - 4) return null;
    const { p, x, y, colX } = this.allocAtlasRect(pxW, pxH);

    this.atlasBatch.push({ kind: 1, page: this.activePage, colX, x, y, pxW, pxH, iconPx, padPx, str: pathD, strokePx, viewBox: vb, flags, dpr, invDpr });
    this.atlasRasterizations += 1;
    const entry = {
      page: this.activePage, u0: x / this.atlasSize, v0: y / this.atlasSize,
      u1: (x + pxW) / this.atlasSize, v1: (y + pxH) / this.atlasSize,
      logicalW: pxW * invDpr, logicalH: pxH * invDpr, padPx,
    };
    p.shelfX += pxW + 2; if (pxH > p.shelfH) p.shelfH = pxH;
    this.iconCache.set(key, entry);
    if (!this.batchingAtlas) this.flushAtlas();
    return entry;
  }

  packOpRange(ops, startOi, endOi, f32s, f32Count, startFi, i32s, i32Count, startIi, strs, strCount, dpr, isOverlay) {
    let b = this.ensureCapacity(Math.max(0, endOi - startOi) * 22, isOverlay);
    let len = 0;
    const batches = [];
    let curBatch = null;
    let hasAnyImage = false, hasPendingImages = false;
    let curOcX = 0, curOcY = 0, curOcW = 0, curOcH = 0;

    const pushBatchInst = (imgTex, imgTexId) => {
      const instIdx = len / 22;
      const iy = b[len + 1], ih = b[len + 3], mode = b[len + 17];
      const cx = b[len + 18], cy = b[len + 19], cr = cx + b[len + 20], cb = cy + b[len + 21];
      const isThumb = (mode < -0.5 && mode > -1.5);
      // Isolate scrollbar thumbs, outer scroll-clip scope transitions, chrome->scroll-viewport clip
      // transitions (without fragmenting nested inner clips), and ~512px vertical spatial strips.
      const ocChanged = curBatch && (curBatch.ocX !== curOcX || curBatch.ocY !== curOcY || curBatch.ocW !== curOcW || curBatch.ocH !== curOcH);
      const clipWidens = curBatch && (cx < curBatch.minClipX - 0.5 || cy < curBatch.minClipY - 0.5
        || cr > curBatch.maxClipR + 0.5 || cb > curBatch.maxClipB + 0.5);
      const chromeToScroll = curBatch && curBatch.minClipY <= 0.5 && cy > curBatch.minClipY + 1.0 && curBatch.count <= 32;
      const bandOverflow = curBatch && curBatch.count >= 96
        && (Math.max(curBatch.maxY, iy + ih) - Math.min(curBatch.minY, iy)) > 512;
      if (!curBatch || (imgTex && curBatch.imgTex && curBatch.imgTex !== imgTex)
          || isThumb !== curBatch.hasThumb || ocChanged || clipWidens || chromeToScroll || bandOverflow) {
        curBatch = {
          start: instIdx, count: 1, imgTex: imgTex || null, imgTexId: imgTexId || 0,
          minY: iy, maxY: iy + ih, minClipX: cx, minClipY: cy, maxClipR: cr, maxClipB: cb, hasThumb: isThumb,
          ocX: curOcX, ocY: curOcY, ocW: curOcW, ocH: curOcH,
        };
        batches.push(curBatch);
      } else {
        if (imgTex && !curBatch.imgTex) { curBatch.imgTex = imgTex; curBatch.imgTexId = imgTexId || 0; }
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
    this.batchingAtlas = true;
    try {
    for (let oi = startOi; oi < endOi; oi++) {
      const op = ops[oi];
      if (op === 1 && fi + 22 <= f32Count) {
        if (len + 22 > b.length) b = this.ensureCapacity(len + 22, isOverlay);
        for (let k = 0; k < 22; k++) b[len + k] = f32s[fi + k];
        const qf = f32s[fi + 17];
        b[len + 17] = qf === -3 ? -3 : qf < -1.5 ? -2.0 : (qf < -0.5 ? -1.0 : 0.0);
        pushBatchInst(null, 0);
        len += 22; fi += 22;
      } else if (op === 2 && fi + 13 <= f32Count && ii + 3 <= i32Count) {
        const tx = f32s[fi], ty = f32s[fi + 1], tScale = f32s[fi + 2] > 0.001 ? f32s[fi + 2] : 1.0;
        const sz = f32s[fi + 3], r = f32s[fi + 4], g = f32s[fi + 5], bl = f32s[fi + 6], a = f32s[fi + 7];
        const cx = f32s[fi + 8], cy = f32s[fi + 9], cw = f32s[fi + 10], ch = f32s[fi + 11];
        const ls = f32s[fi + 12];
        const sid = i32s[ii], fid = i32s[ii + 1], wt = i32s[ii + 2];
        fi += 13; ii += 3;
        const hasLs = Math.abs(ls) > 0.0005;
        if (sid >= 0 && sid < strCount && a > 0.001) {
          const fullStr = strs[sid];
          const strFlags = scanTextFlags(fullStr);
          const hasSurr = (strFlags & 8) !== 0, hasComplex = (strFlags & 4) !== 0;
          const baseFid = fid & 19, slotIdx = fontSlotOf(fid), noAspFlag = fid & 8, runFid = baseFid | noAspFlag, isTab = (fid & 4) !== 0 && slotIdx !== 1;
          const runHasCjk = slotIdx !== 1 && noAspFlag === 0 && (strFlags & 2) !== 0;
          const runCaps = runHasCjk ? this.getCjkShaperCaps(baseFid, wt) : null;
          const splitPunct = !!(runCaps && runCaps.hasInkMetrics && !runCaps.nativeChws);
          const fastCjkPair = !!(runCaps && runCaps.hasInkMetrics && !runCaps.hasNativeBoundaryCtx);
          const cjkGap = sz * 0.125;
          const cjkHalf = runCaps ? sz * runCaps.emRatio * 0.5 : 0;
          const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
          const subSteps = tScale === 1.0 ? (dpr < 1.99 ? 2 : 1) : 1;
          const fastMonoSub = (!hasSurr && subSteps === 1 && this.cachedDpr > 0 && Math.abs(dpr - this.cachedDpr) <= 0.01)
            ? this.monoStyleCache.get(((slotIdx & 7) << 24) | ((wt & 1023) << 11) | (Math.round(sz * 10) & 2047))
            : null;
          const spaceKey = ((slotIdx & 7) << 21) | ((wt & 1023) << 11) | (Math.round(sz * 10) & 2047);
          const emitChunk = (chunk, drawX) => {
            let subPhase = 0, snapX = drawX;
            if (tScale === 1.0) {
              if (subSteps === 1) {
                snapX = Math.round(drawX * dpr) * invDpr;
              } else {
                const q = Math.round(drawX * dpr * subSteps);
                const basePx = Math.floor(q / subSteps);
                subPhase = q - basePx * subSteps;
                snapX = basePx * invDpr;
              }
            }
            let e = fastMonoSub ? fastMonoSub.get(chunk) : undefined;
            if (e) { this.atlasHits += 1; }
            else { e = this.getAtlasEntry(chunk, baseFid, sz, wt, r, g, bl, dpr, subPhase, subSteps); }
            if (!e) return 0;
            if (len + 22 > b.length) b = this.ensureCapacity(len + 22, isOverlay);
            const finalX = tScale === 1.0 ? (snapX - e.padLPx * invDpr) : (drawX - e.padLPx * invDpr * tScale);
            const finalY = tScale === 1.0
              ? ((Math.round((ty + e.baselineOff) * dpr) - e.pxTop) * invDpr)
              : (ty + (e.baselineOff - e.pxTop * invDpr) * tScale);
            b[len + 0] = finalX; b[len + 1] = finalY; b[len + 2] = e.logicalW * tScale; b[len + 3] = e.logicalH * tScale;
            b[len + 4] = e.u0; b[len + 5] = e.v0; b[len + 6] = e.u1; b[len + 7] = e.v1;
            b[len + 8] = e.tinted ? r : 1.0; b[len + 9] = e.tinted ? g : 1.0; b[len + 10] = e.tinted ? bl : 1.0; b[len + 11] = a;
            b[len + 12] = e.tinted ? 1.0 : 0.0; b[len + 13] = 1.0; b[len + 14] = 0; b[len + 15] = 0;
            b[len + 16] = 0.0; b[len + 17] = atlasPageMode(e.page);
            b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
            pushBatchInst(null, 0);
            len += 22;
            return e.adv;
          };
          const maxChunkPx = Math.min(1000, Math.max(512, this.atlasSize - 16));
          const maxChunkW = maxChunkPx * invDpr;
          const emitWholeRun = (seg, startX) => {
            if (!seg) return startX;
            if (seg.length <= 160 && this.measureText(seg, baseFid, sz, wt) <= maxChunkW) {
              return startX + emitChunk(seg, startX) * tScale;
            }
            let pos = 0, curX = startX;
            const flen = seg.length;
            const approxChars = Math.max(16, Math.floor(maxChunkW / Math.max(4, sz * 0.62)));
            while (pos < flen) {
              if (flen - pos <= approxChars && this.measureText(seg.slice(pos), baseFid, sz, wt) <= maxChunkW) {
                curX += emitChunk(seg.slice(pos), curX) * tScale;
                break;
              }
              let lo = pos + 1, hi = Math.min(flen, pos + approxChars * 2), best = pos + 1;
              while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (this.measureText(seg.slice(pos, mid), baseFid, sz, wt) <= maxChunkW) {
                  best = mid; lo = mid + 1;
                } else {
                  hi = mid - 1;
                }
              }
              let end = best;
              if (end < flen) {
                const prevC = seg.charCodeAt(end - 1);
                if (prevC >= 0xD800 && prevC <= 0xDBFF && end > pos + 1) end--;
                const minBack = pos + Math.max(1, ((end - pos) * 0.65) | 0);
                let chosen = end;
                for (let k = end; k > minBack; k--) {
                  const cPrev = seg.charCodeAt(k - 1), cNext = seg.charCodeAt(k);
                  if (cPrev === 32) { chosen = k; break; }
                  if (isCjkCode(cPrev) && !isCjkPunct(cPrev) && !isCjkPunct(cNext)) { chosen = k; break; }
                }
                end = chosen;
              }
              if (end <= pos) end = Math.min(flen, pos + 1);
              curX += emitChunk(seg.slice(pos, end), curX) * tScale;
              pos = end;
            }
            return curX;
          };
          // Hybrid atlas segmentation: CJK single-char reuse + CJK punctuation-compression clusters
          // + Latin/code word tokens. Uses O(1) `cjkPairDelta` on non-native shapers (Gecko/Blink)
          // and anchors only genuine CJK script/punctuation boundaries on native shapers (CoreText/WebKit).
          const emitRun = (seg, startX, needEndX = false) => {
            if (!seg) return startX;
            if (hasComplex) return emitWholeRun(seg, startX);
            const segHasCjk = runHasCjk && (seg === fullStr || hasCjkOrFullwidth(seg));
            let pos = 0, curX = startX, prevKind = 0, prevLastCp = 0; // 0=start, 1=cjkIdeograph, 2=other, 3=cjkPunct
            let spaceW = -1;
            const flen = seg.length;
            const emitTok = (tok, end, kind, firstCp, lastCp) => {
              let drawX = curX;
              if (pos > 0 && segHasCjk && !(prevKind === 1 && kind === 1)) {
                if (fastCjkPair && !(runCaps.nativeChws && prevKind === 3 && kind === 3)) {
                  const d = cjkPairDelta(prevLastCp, firstCp, cjkGap, cjkHalf, runCaps);
                  if (d !== 0) drawX += d * tScale;
                } else if (prevKind === 3 || kind === 3 || isAutospacePair(prevLastCp, firstCp)) {
                  const prefW = this.measureText(seg.slice(0, end), runFid, sz, wt);
                  const tokW = this.measureText(tok, runFid, sz, wt);
                  drawX = startX + (prefW - tokW) * tScale;
                }
              }
              let adv = emitChunk(tok, drawX);
              if (noAspFlag !== 0 && tok.length > 1 && (strFlags & 2) !== 0 && hasCjkOrFullwidth(tok)) {
                adv = this.measureText(tok, runFid, sz, wt);
              }
              curX = drawX + adv * tScale;
              prevKind = kind;
              prevLastCp = lastCp;
            };
            while (pos < flen) {
              const c = seg.charCodeAt(pos);
              if (c === 32) {
                let end = pos + 1;
                while (end < flen && seg.charCodeAt(end) === 32) end++;
                if (spaceW < 0) {
                  let sw = this.spaceWCache.get(spaceKey);
                  if (sw === undefined) {
                    sw = this.measureText(" ", baseFid, sz, wt);
                    if (this.spaceWCache.size < 256) this.spaceWCache.set(spaceKey, sw);
                  }
                  spaceW = sw;
                }
                curX += spaceW * (end - pos) * tScale;
                prevKind = 2;
                prevLastCp = 32;
                pos = end;
              } else if (c >= 0xD800 && c <= 0xDBFF && pos + 1 < flen) {
                const end = pos + 2;
                const cp = seg.codePointAt(pos);
                emitTok(seg.slice(pos, end), end, 2, cp, cp);
                pos = end;
              } else if (isCjkPunct(c)) {
                let end = pos + 1;
                if (!splitPunct) {
                  const lim = Math.min(flen, pos + 8);
                  while (end < lim && isCjkPunct(seg.charCodeAt(end))) end++;
                }
                emitTok(end === pos + 1 ? seg[pos] : seg.slice(pos, end), end, 3, c, seg.charCodeAt(end - 1));
                pos = end;
              } else if (isCjkSingleChar(c)) {
                const end = pos + 1;
                emitTok(seg[pos], end, 1, c, c);
                pos = end;
              } else {
                let end = pos + 1;
                const lim = Math.min(flen, pos + 20);
                while (end < lim) {
                  const cc = seg.charCodeAt(end);
                  if (cc === 32 || (cc >= 0xD800 && cc <= 0xDFFF) || isCjkPunct(cc) || isCjkSingleChar(cc)) break;
                  end++;
                  if (end - pos >= 4 && isTokenBreakChar(cc)) {
                    while (end < lim && isTokenBreakChar(seg.charCodeAt(end)) && end - pos < 10) end++;
                    break;
                  }
                }
                const tok = seg.slice(pos, end);
                if ((end - pos) * sz * 1.25 > maxChunkW && this.measureText(tok, baseFid, sz, wt) > maxChunkW) {
                  if (pos > 0 && segHasCjk && !fastCjkPair) curX = startX + this.measureText(seg.slice(0, pos), runFid, sz, wt) * tScale;
                  else if (pos > 0 && fastCjkPair) curX += cjkPairDelta(prevLastCp, c, cjkGap, cjkHalf, runCaps) * tScale;
                  curX = emitWholeRun(tok, curX);
                  prevKind = 2;
                  prevLastCp = seg.charCodeAt(end - 1);
                } else {
                  emitTok(tok, end, 2, c, seg.charCodeAt(end - 1));
                }
                pos = end;
              }
            }
            return (needEndX && segHasCjk && !fastCjkPair && prevKind !== 1)
              ? (startX + this.measureText(seg, runFid, sz, wt) * tScale)
              : curX;
          };
          const emitTrackedRun = (seg, startX, trailingLs = false) => {
            if (!seg) return startX;
            let pos = 0, cpIdx = 0;
            const flen = seg.length;
            while (pos < flen) {
              const c = seg.charCodeAt(pos);
              const end = (c >= 0xD800 && c <= 0xDBFF && pos + 1 < flen) ? pos + 2 : pos + 1;
              if (c !== 32) {
                const ch = seg.slice(pos, end);
                const prefW = this.measureText(seg.slice(0, end), runFid, sz, wt);
                const chW = this.measureText(ch, baseFid, sz, wt);
                const drawX = startX + (prefW - chW + cpIdx * ls) * tScale;
                emitChunk(ch, drawX);
              }
              cpIdx++;
              pos = end;
            }
            const segW = this.measureText(seg, runFid, sz, wt);
            const gaps = trailingLs ? cpIdx : Math.max(0, cpIdx - 1);
            return startX + (segW + gaps * ls) * tScale;
          };
          if (fullStr && isTab && hasAsciiDigit(fullStr)) {
            const td = this.getTabularDigitMetrics(baseFid, sz, wt);
            const addTabGap = !!(runCaps && !runCaps.nativeAutospace);
            let pos = 0, curX = tx, flen = fullStr.length, prevIsDigit = false, prevLastCp = 0;
            while (pos < flen) {
              const c = fullStr.charCodeAt(pos);
              if (c >= 48 && c <= 57) {
                if (addTabGap && !prevIsDigit && prevLastCp !== 0 && isAutospaceWideCp(prevLastCp)) curX += sz * 0.125 * tScale;
                const d = c - 48;
                emitChunk(fullStr[pos], curX + (td.digitW - td.widths[d]) * 0.5 * tScale);
                curX += (td.digitW + (hasLs && pos + 1 < flen ? ls : 0)) * tScale;
                prevIsDigit = true; prevLastCp = c; pos++;
              } else {
                let end = pos + 1;
                while (end < flen) { const cc = fullStr.charCodeAt(end); if (cc >= 48 && cc <= 57) break; end++; }
                if (addTabGap && prevIsDigit && isAutospaceWideCp(fullStr.codePointAt(pos))) curX += sz * 0.125 * tScale;
                curX = hasLs
                  ? emitTrackedRun(fullStr.slice(pos, end), curX, end < flen)
                  : emitRun(fullStr.slice(pos, end), curX, end < flen);
                prevIsDigit = false;
                const lc = fullStr.charCodeAt(end - 1);
                prevLastCp = (lc >= 0xDC00 && lc <= 0xDFFF && end - 2 >= pos) ? fullStr.codePointAt(end - 2) : lc;
                pos = end;
              }
            }
          } else if (fullStr) {
            if (hasLs) emitTrackedRun(fullStr, tx, false);
            else emitRun(fullStr, tx, false);
          }
        }
      } else if (op === 3 && fi + 13 <= f32Count) {
        if (len + 22 > b.length) b = this.ensureCapacity(len + 22, isOverlay);
        const x1 = f32s[fi], y1 = f32s[fi + 1], x2 = f32s[fi + 2], y2 = f32s[fi + 3], th = f32s[fi + 4];
        const dxL = Math.abs(x2 - x1), dyL = Math.abs(y2 - y1);
        b[len + 4] = f32s[fi + 5]; b[len + 5] = f32s[fi + 6]; b[len + 6] = f32s[fi + 7]; b[len + 7] = f32s[fi + 8];
        b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = 0;
        b[len + 18] = f32s[fi + 9]; b[len + 19] = f32s[fi + 10]; b[len + 20] = f32s[fi + 11]; b[len + 21] = f32s[fi + 12];
        if (dxL >= 0.01 && dyL >= 0.01) {
          const lp = th * 0.5 + 1.5, bx = Math.min(x1, x2) - lp, by = Math.min(y1, y2) - lp;
          b[len + 0] = bx; b[len + 1] = by; b[len + 2] = dxL + lp * 2; b[len + 3] = dyL + lp * 2;
          b[len + 12] = x1 - bx; b[len + 13] = y1 - by; b[len + 14] = x2 - bx; b[len + 15] = y2 - by;
          b[len + 16] = th * 0.5; b[len + 17] = 4.0;
        } else {
          b[len + 0] = dxL < 0.01 ? (x1 - th * 0.5) : Math.min(x1, x2);
          b[len + 1] = dyL < 0.01 ? (y1 - th * 0.5) : Math.min(y1, y2);
          b[len + 2] = Math.max(dxL, th); b[len + 3] = Math.max(dyL, th);
          b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0; b[len + 16] = 0; b[len + 17] = 0;
        }
        pushBatchInst(null, 0);
        len += 22; fi += 13;
      } else if (op === 4 && fi + 14 <= f32Count && ii + 1 <= i32Count) {
        if (len + 22 > b.length) b = this.ensureCapacity(len + 22, isOverlay);
        const rad = f32s[fi + 8], alpha = f32s[fi + 9], uid = i32s[ii];
        if (uid >= 0 && uid < strCount && alpha > 0.001) {
          const ie = this.getImageEntry(strs[uid]);
          if (ie && ie.tex && ie.width > 0 && ie.height > 0) {
            hasAnyImage = true;
            b[len + 0] = f32s[fi]; b[len + 1] = f32s[fi + 1]; b[len + 2] = f32s[fi + 2]; b[len + 3] = f32s[fi + 3];
            b[len + 4] = f32s[fi + 4]; b[len + 5] = f32s[fi + 5]; b[len + 6] = f32s[fi + 6]; b[len + 7] = f32s[fi + 7];
            b[len + 8] = 0; b[len + 9] = 0; b[len + 10] = 0; b[len + 11] = alpha;
            b[len + 12] = 0; b[len + 13] = 0; b[len + 14] = 0; b[len + 15] = 0;
            b[len + 16] = rad; b[len + 17] = 3.0;
            b[len + 18] = f32s[fi + 10]; b[len + 19] = f32s[fi + 11]; b[len + 20] = f32s[fi + 12]; b[len + 21] = f32s[fi + 13];
            pushBatchInst(ie.tex, ie.texId || 0);
            len += 22;
          } else if (ie && ie.loading) {
            hasPendingImages = true;
          }
        }
        fi += 14; ii += 1;
      } else if (op === 7 && fi + 13 <= f32Count && ii + 2 <= i32Count) {
        const ix = f32s[fi], iy = f32s[fi + 1], sz = f32s[fi + 2], sw = f32s[fi + 3];
        const r = f32s[fi + 4], g = f32s[fi + 5], bl = f32s[fi + 6], a = f32s[fi + 7], vb = f32s[fi + 8];
        const cx = f32s[fi + 9], cy = f32s[fi + 10], cw = f32s[fi + 11], ch = f32s[fi + 12];
        const sid = i32s[ii], flags = i32s[ii + 1];
        fi += 13; ii += 2;
        if (sid >= 0 && sid < strCount && a > 0.001 && sz > 0) {
          const e = this.getIconAtlasEntry(strs[sid], sz, sw, vb, flags, dpr);
          if (e) {
            if (len + 22 > b.length) b = this.ensureCapacity(len + 22, isOverlay);
            const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0;
            b[len + 0] = (Math.round(ix * dpr) - e.padPx) * invDpr;
            b[len + 1] = (Math.round(iy * dpr) - e.padPx) * invDpr;
            b[len + 2] = e.logicalW; b[len + 3] = e.logicalH;
            b[len + 4] = e.u0; b[len + 5] = e.v0; b[len + 6] = e.u1; b[len + 7] = e.v1;
            b[len + 8] = r; b[len + 9] = g; b[len + 10] = bl; b[len + 11] = a;
            b[len + 12] = 1.0; b[len + 13] = 0.0; b[len + 14] = 0; b[len + 15] = 0;
            b[len + 16] = 0.0; b[len + 17] = atlasPageMode(e.page);
            b[len + 18] = cx; b[len + 19] = cy; b[len + 20] = cw; b[len + 21] = ch;
            pushBatchInst(null, 0);
            len += 22;
          }
        }
      } else if (op === 8 && fi + 4 <= f32Count) {
        curOcX = f32s[fi]; curOcY = f32s[fi + 1]; curOcW = f32s[fi + 2]; curOcH = f32s[fi + 3];
        fi += 4;
      }
    }
    } finally { this.flushAtlas(); this.batchingAtlas = false; }
    return { len, batches, hasAnyImage, hasPendingImages, fi, ii };
  }

  uploadSlot(slot, srcBuf, len, usage) {
    if (len <= 0) return;
    const gl = this.gl; gl.bindBuffer(gl.ARRAY_BUFFER, slot.vbo);
    if (len > slot.capFloats) { slot.capFloats = srcBuf.length; gl.bufferData(gl.ARRAY_BUFFER, srcBuf.byteLength, usage); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, srcBuf, 0, len);
  }

  beginFrame(bgColor, w, h, dpr) {
    const gl = this.gl, pxW = Math.max(1, Math.round(w * dpr)), pxH = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== pxW) this.canvas.width = pxW;
    if (this.canvas.height !== pxH) this.canvas.height = pxH;
    if (this.glViewportW !== pxW || this.glViewportH !== pxH) { gl.viewport(0, 0, pxW, pxH); this.glViewportW = pxW; this.glViewportH = pxH; }
    const u = bgColor >>> 0;
    if (this.glClearBg !== u) {
      const br = ((u >>> 24) & 255) / 255, bg = ((u >>> 16) & 255) / 255, bb = ((u >>> 8) & 255) / 255;
      gl.clearColor(br, bg, bb, (u & 255) / 255); this.glClearBg = u;
      const bgLum = br * 0.299 + bg * 0.587 + bb * 0.114;
      if (Math.abs(this.glUniformBgLum - bgLum) > 0.001) { gl.uniform1f(this.uBgLum, bgLum); this.glUniformBgLum = bgLum; }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0, vpW = pxW * invDpr, vpH = pxH * invDpr;
    if (this.glUniformW !== vpW || this.glUniformH !== vpH) { gl.uniform2f(this.uViewport, vpW, vpH); this.glUniformW = vpW; this.glUniformH = vpH; }
    if (this.glUniformDpr !== dpr) { gl.uniform1f(this.uDpr, dpr); this.glUniformDpr = dpr; }
  }

  setScrollUniform(active, x = 0, y = 0, w = 0, h = 0, dy = 0, ty = 0, child = false) {
    const gl = this.gl;
    if (!active) { if (!this.glScrollActive) return; gl.uniform4f(this.uScrollClip, 0, 0, 0, 0); gl.uniform2f(this.uScrollShift, 0, 0); this.glScrollActive = false; return; }
    gl.uniform4f(this.uScrollClip, x, y, w, h); gl.uniform2f(this.uScrollShift, dy, ty); gl.uniform1f(this.uScrollChild, child ? 1 : 0); this.glScrollActive = true;
  }

  setElasticUniform(elastic) {
    const gl = this.gl;
    if (this.uElasticCount === null) return;
    if (!elastic) {
      if (!this.glElasticActive) return;
      gl.uniform1i(this.uElasticCount, -1);
      this.glElasticActive = false;
      return;
    }
    const n = Math.max(0, Math.min(64, elastic.count | 0));
    const cb = this.elasticCutsBuf, db = this.elasticDysBuf;
    for (let i = 0; i < n; i++) { cb[i] = elastic.bands[i * 2]; db[i] = elastic.bands[i * 2 + 1]; }
    gl.uniform1i(this.uElasticCount, n);
    if (n > 0 && typeof gl.uniform4fv === "function") {
      if (this.uElasticCuts !== null) gl.uniform4fv(this.uElasticCuts, cb);
      if (this.uElasticDys !== null) gl.uniform4fv(this.uElasticDys, db);
    }
    if (this.uElasticTailDy !== null) gl.uniform1f(this.uElasticTailDy, elastic.tailDy);
    this.glElasticActive = true;
  }

  setLayerUniform(active, tx = 0, ty = 0, sc = 1, op = 1, cx = 0, cy = 0, cw = 0, ch = 0) {
    const gl = this.gl;
    if (!active) { if (!this.glLayerXfActive) return; gl.uniform4f(this.uLayerXf, 0, 0, 1, 1); gl.uniform4f(this.uLayerClip, 0, 0, 0, 0); this.glLayerXfActive = false; return; }
    gl.uniform4f(this.uLayerXf, tx, ty, sc, op); gl.uniform4f(this.uLayerClip, cx, cy, cw, ch); this.glLayerXfActive = true;
  }

  getOrCreateLayer(layerId) {
    let ent = this.layers.get(layerId);
    if (ent) return ent;
    const gl = this.gl;
    const ring = layerId === 0 ? this.baseRing : layerId === 1 ? this.ovRing
      : [this.makeLayerVbo(22 * 32, gl.DYNAMIC_DRAW), this.makeLayerVbo(22 * 32, gl.DYNAMIC_DRAW)];
    ent = { id: layerId, ring, ringIdx: 0, slot: ring[0], batches: [], count: 0, contentGen: -1, atlasGen: -1, vboVer: 0, lastCompVboVer: -1, lastCompBg: -1, lastCompOx: 0, lastCompOy: 0, lastCompW: 0, lastCompH: 0, consecutiveDirty: 0, staticFrames: 0, wasDirtyPrev: false, raw: null, fbo: null, lastFrame: 0, scrim: [0, 0, 0, 0], preShadows: null, postShadows: null, hasPendingImages: false };
    this.layers.set(layerId, ent);
    return ent;
  }

  uploadLayerEntry(ent, res, isOvBuf, contentGen, h) {
    const gl = this.gl, srcBuf = isOvBuf ? this.ovBuf : this.buf, usage = ent.id === 1 ? gl.STREAM_DRAW : gl.DYNAMIC_DRAW;
    ent.count = res.len / 22; ent.batches = res.batches; ent.hasPendingImages = !!res.hasPendingImages;
    if (res.len > 0) {
      ent.ringIdx = (ent.ringIdx + 1) % ent.ring.length; ent.slot = ent.ring[ent.ringIdx];
      this.uploadSlot(ent.slot, srcBuf, res.len, usage);
    }
    ent.contentGen = contentGen; ent.atlasGen = this.atlasInvalidationGen; ent.vboVer += 1;
    if (ent.id === 0) {
      this.baseSlot = ent.slot; this.vao = ent.slot.vao; this.vbo = ent.slot.vbo; this.vboCapFloats = ent.slot.capFloats;
      this.batches = ent.batches; this.lastCount = ent.count;
      this.baseUploads += 1;
    } else if (ent.id === 1) {
      this.lastOvSlot = res.len > 0 ? ent.slot : null; this.ovBatches = ent.batches; this.ovCount = ent.count;
      if (res.len > 0) this.ovUploads += 1;
      let sr = 0, sg = 0, sb = 0, sa = 0, seenBody = false;
      const preSh = [], postSh = [];
      for (let i = 0; i < ent.count; i++) {
        const o = i * 22, m = srcBuf[o + 17];
        if (m === -2) {
          if (sa === 0) { sr = srcBuf[o + 4]; sg = srcBuf[o + 5]; sb = srcBuf[o + 6]; sa = srcBuf[o + 7]; }
        } else if (m < -2.5) {
          (seenBody ? postSh : preSh).push(o);
        } else {
          seenBody = true;
        }
      }
      ent.scrim = [sr, sg, sb, sa];
      const packSh = (offs) => {
        if (offs.length === 0) return null;
        const out = new Float32Array(offs.length * 22);
        for (let k = 0; k < offs.length; k++) out.set(srcBuf.subarray(offs[k], offs[k] + 22), k * 22);
        return out;
      };
      ent.preShadows = packSh(preSh);
      ent.postShadows = packSh(postSh);
    } else { this.layerUploads += 1; }
  }

  releaseFbo(s) {
    if (!s) return;
    s.ver = -1;
    if (this.fboPool.length < 12) { this.fboPool.push(s); return; }
    const gl = this.gl;
    if (s.fbo && typeof gl.deleteFramebuffer === "function") gl.deleteFramebuffer(s.fbo);
    if (s.tex && typeof gl.deleteTexture === "function") gl.deleteTexture(s.tex);
  }

  ensureSnapFbo(cur, pxW, pxH) {
    const gl = this.gl;
    if (typeof gl.createFramebuffer !== "function" || typeof gl.framebufferTexture2D !== "function"
      || pxW <= 0 || pxH <= 0 || pxW > this.atlasSize || pxH > this.atlasSize) return null;
    const s = cur || { fbo: gl.createFramebuffer(), tex: gl.createTexture(), w: 0, h: 0, ver: -1, bg: -1, ox: 0, oy: 0 };
    if (s.w !== pxW || s.h !== pxH) {
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, s.tex); this.boundImg = s.tex;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pxW, pxH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, s.tex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      s.w = pxW; s.h = pxH; s.ver = -1;
    }
    return s;
  }

  acquireFbo(cur, pxW, pxH) {
    if (cur && cur.w === pxW && cur.h === pxH) return cur;
    if (cur) this.releaseFbo(cur);
    for (let i = 0; i < this.fboPool.length; i++) if (this.fboPool[i].w === pxW && this.fboPool[i].h === pxH) return this.fboPool.splice(i, 1)[0];
    return this.ensureSnapFbo(this.fboPool.length > 0 ? this.fboPool.pop() : null, pxW, pxH);
  }

  setBlitUniform(active, x = 0, y = 0, w = 0, h = 0, r = 0, g = 0, b = 0, a = 1) {
    const gl = this.gl;
    if (this.uBlitRect === null) return;
    if (!active) {
      if (!this.glBlitActive) return;
      gl.uniform4f(this.uBlitRect, 0, 0, 0, 0);
      this.glBlitActive = false;
      return;
    }
    gl.uniform4f(this.uBlitRect, x, y, w, h);
    if (this.uBlitColor !== null) gl.uniform4f(this.uBlitColor, r, g, b, a);
    this.glBlitActive = true;
  }

  blitQuad(tex, x, y, w, h, f0, f1, f2, f3, alpha, mode, cx, cy, cw, ch) {
    const gl = this.gl;
    const isUnitFbo = mode === 3.0 && f0 === 0 && f1 === 1 && f2 === 1 && f3 === 0;
    const isUnitScrim = mode === -2.0;
    if (this.staticQuadSlot && this.uBlitRect !== null && (isUnitFbo || isUnitScrim)) {
      this.setBlitUniform(true, x, y, w, h, isUnitScrim ? f0 : 0, isUnitScrim ? f1 : 0, isUnitScrim ? f2 : 0, isUnitScrim ? f3 : alpha);
      this.setLayerUniform(cw > 0 && ch > 0, 0, 0, 1, 1, cx, cy, cw, ch);
      gl.bindVertexArray(this.staticQuadSlot.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.staticQuadSlot.vbo);
      if (tex && tex !== this.boundImg) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex); this.boundImg = tex; }
      this.setSlotAttrBase(this.staticQuadSlot, isUnitScrim ? 1 : 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP !== undefined ? gl.TRIANGLE_STRIP : gl.TRIANGLES, 0, gl.TRIANGLE_STRIP !== undefined ? 4 : 6, 1);
      this.setBlitUniform(false);
      this.setLayerUniform(false);
      return;
    }
    const b = this.quadBuf;
    b[0] = x; b[1] = y; b[2] = w; b[3] = h; b[4] = f0; b[5] = f1; b[6] = f2; b[7] = f3;
    b[8] = 0; b[9] = 0; b[10] = 0; b[11] = alpha; b[12] = 0; b[13] = 0; b[14] = 0; b[15] = 0;
    b[16] = 0; b[17] = mode; b[18] = cx; b[19] = cy; b[20] = cw; b[21] = ch;
    this.quadRingIdx = (this.quadRingIdx + 1) % this.quadRing.length;
    const qs = this.quadRing[this.quadRingIdx];
    this.uploadSlot(qs, b, 22, gl.STREAM_DRAW);
    gl.bindVertexArray(qs.vao); gl.bindBuffer(gl.ARRAY_BUFFER, qs.vbo);
    if (tex && tex !== this.boundImg) { gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, tex); this.boundImg = tex; }
    this.setSlotAttrBase(qs, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP !== undefined ? gl.TRIANGLE_STRIP : gl.TRIANGLES, 0, gl.TRIANGLE_STRIP !== undefined ? 4 : 6, 1);
  }

  blitQuads(data) {
    if (!data || data.length === 0) return;
    const gl = this.gl;
    this.setBlitUniform(false);
    this.quadRingIdx = (this.quadRingIdx + 1) % this.quadRing.length;
    const qs = this.quadRing[this.quadRingIdx];
    this.uploadSlot(qs, data, data.length, gl.STREAM_DRAW);
    gl.bindVertexArray(qs.vao); gl.bindBuffer(gl.ARRAY_BUFFER, qs.vbo);
    this.setSlotAttrBase(qs, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP !== undefined ? gl.TRIANGLE_STRIP : gl.TRIANGLES, 0, gl.TRIANGLE_STRIP !== undefined ? 4 : 6, data.length / 22);
  }

  compositeUnifiedFrame(frameLayers, bgColor, w, h, dpr) {
    // Restore exactly what was displayed, without modifying the source
    // layer definitions used by independent, absolute uniform replays.
    this.displayedLayers = frameLayers;
    const gl = this.gl, pxW = Math.max(1, Math.round(w * dpr)), pxH = Math.max(1, Math.round(h * dpr));
    const invDpr = dpr > 0 ? (1.0 / dpr) : 1.0, vpW = pxW * invDpr, vpH = pxH * invDpr;
    const hasFbo = typeof gl.createFramebuffer === "function" && typeof gl.framebufferTexture2D === "function";
    let hasOtherAnim = false;
    for (let i = 0; i < frameLayers.length; i++) {
      const fl = frameLayers[i];
      if (fl.ent.id !== 0 && ((fl.flags & 24) !== 0 || fl.op < 0.999) && fl.op > 0.001 && fl.ent.count > 0) { hasOtherAnim = true; break; }
    }
    const baseEnt = (frameLayers.length > 0 && frameLayers[0].ent.id === 0) ? frameLayers[0].ent : null;
    let baseSkipFbo = false;
    if (baseEnt) {
      const baseChanged = baseEnt.lastCompVboVer !== -1 && (baseEnt.lastCompVboVer !== baseEnt.vboVer || baseEnt.lastCompBg !== bgColor);
      baseEnt.consecutiveDirty = baseChanged ? (baseEnt.consecutiveDirty + 1) : 0;
      baseEnt.staticFrames = (baseEnt.lastCompVboVer === -1 || baseChanged) ? 0 : Math.min(100, baseEnt.staticFrames + 1);
      baseEnt.lastCompVboVer = baseEnt.vboVer;
      baseEnt.lastCompBg = bgColor;
      // Avoid thrashing a full-viewport offscreen FBO on consecutive dirty Base frames,
      // and on high-res/mobile TBDR canvases skip Base FBO unless Base is genuinely heavy & settled.
      const hiResTbdr = (pxW * pxH > 1200000) || this.isMobileGpu;
      const baseHeavy = baseEnt.count >= 512 || baseEnt.batches.length >= 8;
      baseSkipFbo = baseEnt.consecutiveDirty >= 2 || (hiResTbdr && (!baseHeavy || baseEnt.staticFrames < 2));
    }
    if (this.canvas.width !== pxW) this.canvas.width = pxW;
    if (this.canvas.height !== pxH) this.canvas.height = pxH;
    const useFbo = new Array(frameLayers.length);
    if (hasFbo) {
      let boundFbo = false;
      for (let i = 0; i < frameLayers.length; i++) {
        const fl = frameLayers[i], ent = fl.ent;
        if (fl.op <= 0.001 || ent.count <= 0) continue;
        const isBase = ent.id === 0, isOvSlide = ent.id === 1 && (fl.flags & 8) !== 0, isPromSlide = (ent.id >= 16 || ent.id === 2) && (fl.flags & 8) !== 0, isScroll = (fl.flags & 2) !== 0;
        const needsGroupAlpha = !isBase && ent.id >= 16 && !isScroll && !isPromSlide && fl.op < 0.999 && ent.count >= 2;
        const complexOpaqueProm = !isBase && ent.id >= 16 && !isScroll && !isPromSlide && fl.op >= 0.999 && (fl.flags & 16) !== 0 && (ent.count >= 64 || ent.batches.length >= 3);
        const wantFbo = (isBase && hasOtherAnim && !isScroll && !baseSkipFbo && pxW <= this.atlasSize && pxH <= this.atlasSize)
          || (isOvSlide && pxW <= this.atlasSize && pxH <= this.atlasSize)
          || ((needsGroupAlpha || complexOpaqueProm) && fl.bw > 0 && fl.bh > 0);
        if (!wantFbo) continue;
        const ox = (isBase || isOvSlide) ? 0 : (Math.floor(fl.bx) - 1), oy = (isBase || isOvSlide) ? 0 : (Math.floor(fl.by) - 1);
        const fboW = (isBase || isOvSlide) ? pxW : Math.max(1, Math.ceil((fl.bx + fl.bw - ox + 1) * dpr));
        const fboH = (isBase || isOvSlide) ? pxH : Math.max(1, Math.ceil((fl.by + fl.bh - oy + 1) * dpr));
        if (fboW > Math.min(this.atlasSize, pxW + 64) || fboH > Math.min(this.atlasSize, pxH + 64)) continue;
        if (!isBase && !isOvSlide) {
          const entChanged = ent.lastCompVboVer !== -1 && (ent.lastCompVboVer !== ent.vboVer || ent.lastCompOx !== ox || ent.lastCompOy !== oy || ent.lastCompW !== fboW || ent.lastCompH !== fboH);
          const prevDirty = ent.wasDirtyPrev;
          ent.staticFrames = (ent.lastCompVboVer === -1 || entChanged) ? 0 : Math.min(100, ent.staticFrames + 1);
          ent.wasDirtyPrev = entChanged;
          ent.lastCompVboVer = ent.vboVer; ent.lastCompOx = ox; ent.lastCompOy = oy; ent.lastCompW = fboW; ent.lastCompH = fboH;
          // Opaque dynamic layers (e.g. 60Hz Spinners on 120Hz displays) never bake an FBO;
          // wait until truly static (>= 4 frames). Semi-transparent layers skip FBO during active repaints.
          if (complexOpaqueProm && ent.staticFrames < 4) continue;
          if (needsGroupAlpha && entChanged && prevDirty) continue;
        }
        const s = this.acquireFbo(ent.fbo, fboW, fboH);
        if (!s) continue;
        ent.fbo = s; useFbo[i] = s;
        if (s.ver !== ent.vboVer || (isBase && s.bg !== bgColor) || s.ox !== ox || s.oy !== oy) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo); boundFbo = true;
          if (this.glViewportW !== fboW || this.glViewportH !== fboH) { gl.viewport(0, 0, fboW, fboH); this.glViewportW = fboW; this.glViewportH = fboH; }
          const lvW = fboW * invDpr, lvH = fboH * invDpr;
          if (this.glUniformW !== lvW || this.glUniformH !== lvH) { gl.uniform2f(this.uViewport, lvW, lvH); this.glUniformW = lvW; this.glUniformH = lvH; }
          if (this.glUniformDpr !== dpr) { gl.uniform1f(this.uDpr, dpr); this.glUniformDpr = dpr; }
          if (isBase) { const u = bgColor >>> 0; gl.clearColor(((u >>> 24) & 255) / 255, ((u >>> 16) & 255) / 255, ((u >>> 8) & 255) / 255, (u & 255) / 255); this.glClearBg = u; }
          else { gl.clearColor(0, 0, 0, 0); this.glClearBg = -1; }
          gl.clear(gl.COLOR_BUFFER_BIT);
          this.setBlitUniform(false);
          this.setElasticUniform(null);
          this.setScrollUniform(isOvSlide, 0, 0, isOvSlide ? -1 : 0, isOvSlide ? h : 0, 0, 0);
          this.setLayerUniform(ox !== 0 || oy !== 0, -ox, -oy, 1.0, 1.0, 0, 0, 0, 0);
          this.bindAtlasTextures(); this.drawLayerBatches(ent.slot, ent.batches, 0, 0, 0, 0, 0, false, -ox, -oy, 1.0, 1.0, 0, 0, 0, 0, ox !== 0 || oy !== 0);
          s.ver = ent.vboVer; s.bg = bgColor; s.ox = ox; s.oy = oy; this.fboBakes += 1;
        }
      }
      if (boundFbo) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    const baseBlit = frameLayers.length > 0 && frameLayers[0].ent.id === 0 && !!useFbo[0];
    if (baseBlit) {
      if (this.glViewportW !== pxW || this.glViewportH !== pxH) { gl.viewport(0, 0, pxW, pxH); this.glViewportW = pxW; this.glViewportH = pxH; }
      if (this.glUniformW !== vpW || this.glUniformH !== vpH) { gl.uniform2f(this.uViewport, vpW, vpH); this.glUniformW = vpW; this.glUniformH = vpH; }
      if (this.glUniformDpr !== dpr) { gl.uniform1f(this.uDpr, dpr); this.glUniformDpr = dpr; }
    } else this.beginFrame(bgColor, w, h, dpr);
    this.bindAtlasTextures();
    for (let i = 0; i < frameLayers.length; i++) {
      const fl = frameLayers[i], ent = fl.ent;
      if (fl.op <= 0.001 || ent.count <= 0) continue;
      const isOvSlide = ent.id === 1 && (fl.flags & 8) !== 0, isPromotedSlide = (ent.id >= 16 || ent.id === 2) && (fl.flags & 8) !== 0;
      const isSlide = isOvSlide || isPromotedSlide;
      const isScroll = (fl.flags & 2) !== 0, s = useFbo[i];
      if (s) {
        this.setLayerUniform(false);
        if (ent.id === 0 && baseBlit) {
          this.setScrollUniform(false);
          if (typeof gl.disable === "function") gl.disable(gl.BLEND);
          this.blitQuad(s.tex, 0, 0, vpW, vpH, 0, 1, 1, 0, 1.0, 3.0, 0, 0, vpW, vpH);
          gl.enable(gl.BLEND); this.fboLayerBlits += 1;
        } else if (isOvSlide) {
          const [sr, sg, sb, sa] = ent.scrim, snapDx = Math.round(fl.shX * dpr) * invDpr;
          this.setScrollUniform(true, 0, 0, -1, vpH, snapDx, fl.shY);
          if (sa * fl.shY > 0.001) this.blitQuad(null, 0, 0, vpW, vpH, sr, sg, sb, sa, 0, -2.0, 0, 0, vpW, vpH);
          if (ent.preShadows && fl.shY > 0.001) this.blitQuads(ent.preShadows);
          this.blitQuad(s.tex, 0, 0, vpW, vpH, 0, 1, 1, 0, 1.0, 3.0, 0, 0, vpW, vpH);
          if (ent.postShadows && fl.shY > 0.001) this.blitQuads(ent.postShadows);
          this.fboSlideBlits += 1;
        } else {
          this.setScrollUniform(false);
          const dx0 = s.ox * fl.sc + fl.tx, dy0 = s.oy * fl.sc + fl.ty;
          const dx = fl.sc === 1.0 ? Math.round(dx0 * dpr) * invDpr : dx0;
          const dy = fl.sc === 1.0 ? Math.round(dy0 * dpr) * invDpr : dy0;
          this.blitQuad(s.tex, dx, dy, s.w * invDpr * fl.sc, s.h * invDpr * fl.sc, 0, 1, 1, 0, fl.op, 3.0, fl.cx, fl.cy, fl.cw, fl.ch);
          this.fboLayerBlits += 1;
        }
      } else {
        const scX = isSlide ? 0 : fl.scX, scY = isSlide ? 0 : fl.scY;
        const scW = isSlide ? -1 : fl.scW, scH = isSlide ? vpH : fl.scH;
        const snapShX = (isScroll || isSlide) ? Math.round(fl.shX * dpr) * invDpr : 0;
        const snapShY = (isScroll && scW >= 0 && fl.shY > -9000) ? Math.round(fl.shY * dpr) * invDpr : fl.shY;
        this.setBlitUniform(false);
        this.setElasticUniform(isScroll && fl.elastic ? fl.elastic : null);
        this.setScrollUniform(isScroll || isSlide, scX, scY, scW, scH, snapShX, snapShY, (fl.flags & 32) !== 0);
        const snapTx = fl.sc === 1.0 ? Math.round(fl.tx * dpr) * invDpr : fl.tx;
        const snapTy = fl.sc === 1.0 ? Math.round(fl.ty * dpr) * invDpr : fl.ty;
        const hasXf = snapTx !== 0 || snapTy !== 0 || fl.sc !== 1 || fl.op < 0.999 || (fl.cw > 0 && (ent.id >= 16 || ent.id === 2));
        const lCw = (fl.cw > 0 && (ent.id >= 16 || ent.id === 2)) ? fl.cw : 0;
        const lCh = lCw > 0 ? fl.ch : 0;
        this.setLayerUniform(hasXf, snapTx, snapTy, fl.sc, fl.op, lCw > 0 ? fl.cx : 0, lCw > 0 ? fl.cy : 0, lCw, lCh);
        this.drawLayerBatches(ent.slot, ent.batches, isScroll ? fl.scX : 0, isScroll ? fl.scY : 0, isScroll ? fl.scW : 0, isScroll ? fl.scH : 0, isScroll ? snapShX : 0, (fl.flags & 32) !== 0, snapTx, snapTy, fl.sc, fl.op, lCw > 0 ? fl.cx : 0, lCw > 0 ? fl.cy : 0, lCw, lCh, hasXf);
      }
    }
    this.setBlitUniform(false); this.setElasticUniform(null); this.setLayerUniform(false); this.setScrollUniform(false); gl.bindVertexArray(null);
  }

  repackLayerRaw(ent, dpr, h) {
    if (!ent.raw) { ent.atlasGen = this.atlasInvalidationGen; return; }
    const rw = ent.raw, isOv = ent.id !== 0;
    const preEv = this.atlasEvictions;
    let r2 = this.packOpRange(rw.ops, 0, rw.ops.length, rw.f32s, rw.f32s.length, 0, rw.i32s, rw.i32s.length, 0, rw.strs, rw.strs.length, dpr, isOv);
    if (this.atlasEvictions !== preEv) {
      r2 = this.packOpRange(rw.ops, 0, rw.ops.length, rw.f32s, rw.f32s.length, 0, rw.i32s, rw.i32s.length, 0, rw.strs, rw.strs.length, dpr, isOv);
    }
    this.uploadLayerEntry(ent, r2, isOv, ent.contentGen, h);
  }

  present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr) {
    this.frameSeq += 1;
    const sameVp = w === this.lastW && h === this.lastH && dpr === this.lastDpr, frameLayers = [];
    if (opCount > 0 && ops[0] === 6) {
      let oi = 0, fi = 0, ii = 0;
      while (oi < opCount && ops[oi] === 6 && fi + 20 <= f32Count && ii + 6 <= i32Count) {
        const bx = f32s[fi], by = f32s[fi + 1], bw = f32s[fi + 2], bh = f32s[fi + 3];
        const tx = f32s[fi + 4], ty = f32s[fi + 5], sc = f32s[fi + 6], op = f32s[fi + 7];
        const cx = f32s[fi + 10], cy = f32s[fi + 11], cw = f32s[fi + 12], ch = f32s[fi + 13];
        const scX = f32s[fi + 14], scY = f32s[fi + 15], scW = f32s[fi + 16], scH = f32s[fi + 17];
        const shX = f32s[fi + 18], shY = f32s[fi + 19];
        const layerId = i32s[ii], contentGen = i32s[ii + 1], pOpN = i32s[ii + 2], pF32N = i32s[ii + 3], pI32N = i32s[ii + 4], flags = i32s[ii + 5];
        oi += 1; fi += 20; ii += 6;
        const ent = this.getOrCreateLayer(layerId), isCached = (flags & 1) !== 0, isOv = layerId !== 0;
        ent.lastFrame = this.frameSeq;
        if (isCached || (sameVp && ent.contentGen === contentGen && ent.atlasGen === this.atlasInvalidationGen)) {
          if (layerId === 0) this.baseCacheHits += 1; else this.layerCacheHits += 1;
          if (ent.atlasGen !== this.atlasInvalidationGen) this.repackLayerRaw(ent, dpr, h);
          if (!isCached) { oi += pOpN; fi += pF32N; ii += pI32N; }
        } else {
          const endOi = Math.min(opCount, oi + pOpN), endFi = Math.min(f32Count, fi + pF32N), endIi = Math.min(i32Count, ii + pI32N);
          ent.raw = pOpN > 0 ? sliceLayerRaw(ops, oi, endOi, f32s, fi, endFi, i32s, ii, endIi, strs, strCount) : null;
          const preEv = this.atlasEvictions;
          let res = this.packOpRange(ops, oi, endOi, f32s, f32Count, fi, i32s, i32Count, ii, strs, strCount, dpr, isOv);
          if (this.atlasEvictions !== preEv) res = this.packOpRange(ops, oi, endOi, f32s, f32Count, fi, i32s, i32Count, ii, strs, strCount, dpr, isOv);
          this.uploadLayerEntry(ent, res, isOv, contentGen, h);
          oi = endOi; fi = endFi; ii = endIi;
        }
        frameLayers.push({ ent, bx, by, bw, bh, tx, ty, sc, op, cx, cy, cw, ch, scX, scY, scW, scH, shX, shY, flags });
      }
      for (let pass = 0; pass < 2; pass++) {
        let repacked = false;
        for (let i = 0; i < frameLayers.length; i++) {
          if (frameLayers[i].ent.atlasGen !== this.atlasInvalidationGen) {
            this.repackLayerRaw(frameLayers[i].ent, dpr, h);
            repacked = true;
          }
        }
        if (!repacked) break;
      }
      if ((this.frameSeq & 63) === 0) {
        const gl = this.gl;
        for (const [lid, ent] of this.layers.entries()) if (lid >= 16 && this.frameSeq - ent.lastFrame > 60) {
          this.releaseFbo(ent.fbo);
          for (const sl of ent.ring) { if (sl.vao && typeof gl.deleteVertexArray === "function") gl.deleteVertexArray(sl.vao); if (sl.vbo && typeof gl.deleteBuffer === "function") gl.deleteBuffer(sl.vbo); }
          this.layers.delete(lid);
        }
      }
    }
    this.activeFrameLayers = frameLayers; this.lastBgColor = bgColor; this.lastW = w; this.lastH = h; this.lastDpr = dpr;
    this.compositeUnifiedFrame(frameLayers, bgColor, w, h, dpr);
  }

  renderOffscreenPngDataUrl(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr) {
    const gl = this.gl;
    if (!gl || w <= 0 || h <= 0 || dpr <= 0 || typeof gl.createFramebuffer !== "function" || typeof gl.readPixels !== "function") return "";
    if (typeof document === "undefined" || typeof document.createElement !== "function") return "";
    const pxW = Math.max(1, Math.round(w * dpr)), pxH = Math.max(1, Math.round(h * dpr));
    if (pxW > this.atlasSize || pxH > this.atlasSize) return "";
    const fboObj = this.acquireFbo(null, pxW, pxH);
    if (!fboObj) return "";
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevVpW = this.glViewportW, prevVpH = this.glViewportH;
    const prevUW = this.glUniformW, prevUH = this.glUniformH, prevUDpr = this.glUniformDpr, prevBg = this.glClearBg;
    const tempSlots = [];
    try {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fboObj.fbo);
      gl.viewport(0, 0, pxW, pxH);
      const invDpr = 1.0 / dpr, vpW = pxW * invDpr, vpH = pxH * invDpr;
      gl.uniform2f(this.uViewport, vpW, vpH);
      gl.uniform1f(this.uDpr, dpr);
      const u = bgColor >>> 0;
      gl.clearColor(((u >>> 24) & 255) / 255, ((u >>> 16) & 255) / 255, ((u >>> 8) & 255) / 255, (u & 255) / 255);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.setBlitUniform(false);
      this.setElasticUniform(null);
      this.bindAtlasTextures();
      const drawRange = (startOi, endOi, fi, ii, isOv, tx, ty, sc, op, cx, cy, cw, ch) => {
        if (endOi <= startOi || op <= 0.001) return;
        const preEv = this.atlasEvictions;
        let res = this.packOpRange(ops, startOi, endOi, f32s, f32Count, fi, i32s, i32Count, ii, strs, strCount, dpr, isOv);
        if (this.atlasEvictions !== preEv) {
          this.bindAtlasTextures();
          res = this.packOpRange(ops, startOi, endOi, f32s, f32Count, fi, i32s, i32Count, ii, strs, strCount, dpr, isOv);
        }
        if (res.len <= 0) return;
        const slot = this.makeLayerVbo(res.len, gl.STREAM_DRAW);
        tempSlots.push(slot);
        this.uploadSlot(slot, isOv ? this.ovBuf : this.buf, res.len, gl.STREAM_DRAW);
        this.setScrollUniform(isOv, 0, 0, isOv ? -1 : 0, isOv ? h : 0, 0, 0);
        const hasLayerXform = tx !== 0 || ty !== 0 || Math.abs(sc - 1.0) > 0.0001 || cw > 0 || ch > 0;
        this.setLayerUniform(hasLayerXform, tx, ty, sc, op, cx, cy, cw, ch);
        this.drawLayerBatches(slot, res.batches, 0, 0, 0, 0, 0, false, tx, ty, sc, op, cx, cy, cw, ch, hasLayerXform);
      };
      if (opCount > 0 && ops[0] === 6) {
        let oi = 0, fi = 0, ii = 0;
        while (oi < opCount && ops[oi] === 6 && fi + 20 <= f32Count && ii + 6 <= i32Count) {
          const tx = f32s[fi + 4], ty = f32s[fi + 5], sc = f32s[fi + 6], op = f32s[fi + 7];
          const cx = f32s[fi + 10], cy = f32s[fi + 11], cw = f32s[fi + 12], ch = f32s[fi + 13];
          const layerId = i32s[ii], pOpN = i32s[ii + 2], pF32N = i32s[ii + 3], pI32N = i32s[ii + 4], flags = i32s[ii + 5];
          oi += 1; fi += 20; ii += 6;
          if ((flags & 1) === 0 && pOpN > 0) {
            const endOi = Math.min(opCount, oi + pOpN), endFi = Math.min(f32Count, fi + pF32N), endIi = Math.min(i32Count, ii + pI32N);
            drawRange(oi, endOi, fi, ii, layerId !== 0, tx, ty, sc, op, cx, cy, cw, ch);
            oi = endOi; fi = endFi; ii = endIi;
          }
        }
      } else {
        drawRange(0, opCount, 0, 0, false, 0, 0, 1.0, 1.0, 0, 0, 0, 0);
      }
      const pixels = new Uint8Array(pxW * pxH * 4);
      gl.readPixels(0, 0, pxW, pxH, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const out = document.createElement("canvas");
      out.width = pxW; out.height = pxH;
      const ctx = out.getContext("2d");
      if (!ctx) return "";
      const img = ctx.createImageData(pxW, pxH);
      const rowBytes = pxW * 4;
      for (let y = 0; y < pxH; y++) {
        img.data.set(pixels.subarray((pxH - 1 - y) * rowBytes, (pxH - y) * rowBytes), y * rowBytes);
      }
      ctx.putImageData(img, 0, 0);
      return out.toDataURL("image/png");
    } finally {
      for (const sl of tempSlots) {
        if (sl.vao && typeof gl.deleteVertexArray === "function") gl.deleteVertexArray(sl.vao);
        if (sl.vbo && typeof gl.deleteBuffer === "function") gl.deleteBuffer(sl.vbo);
      }
      this.releaseFbo(fboObj);
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo || null);
      if (prevVpW > 0 && prevVpH > 0) { gl.viewport(0, 0, prevVpW, prevVpH); this.glViewportW = prevVpW; this.glViewportH = prevVpH; }
      if (prevUW > 0 && prevUH > 0) { gl.uniform2f(this.uViewport, prevUW, prevUH); this.glUniformW = prevUW; this.glUniformH = prevUH; }
      if (prevUDpr > 0) { gl.uniform1f(this.uDpr, prevUDpr); this.glUniformDpr = prevUDpr; }
      this.glClearBg = prevBg;
    }
  }

  canCompScroll(inOverlay = false) {
    const baseOk = inOverlay ? !!(this.lastOvSlot && this.ovCount > 0 && this.ovBatches.length > 0) : (this.lastCount > 0 && this.batches.length > 0);
    if (baseOk) return true;
    return this.activeFrameLayers.some((fl) => {
      const id = fl.ent.id, layerInOv = (id === 1) || (id >= 16 && (fl.flags & 64) !== 0);
      return id >= 16 && layerInOv === inOverlay && ((fl.flags & 128) !== 0 || (inOverlay && (fl.flags & 8) !== 0)) && fl.ent.count > 0 && fl.ent.batches.length > 0;
    });
  }

  presentCompScroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay = false, elastic = null) {
    if (!this.canCompScroll(inOverlay) || this.activeFrameLayers.length === 0) return false;
    const isSlide = inOverlay && clipW < -0.5, scR = clipX + clipW, scB = clipY + clipH;
    const sampleElasticDy = (cy) => {
      if (!elastic) return 0;
      const n = elastic.count | 0, b = elastic.bands;
      for (let i = 0; i < n; i++) if (cy < b[i * 2]) return b[i * 2 + 1];
      return elastic.tailDy;
    };
    const matchPromOwner = (fl) => {
      const id = fl.ent.id, layerInOv = (id === 1) || (id >= 16 && (fl.flags & 64) !== 0);
      if (id < 16 || layerInOv !== inOverlay || (fl.flags & 128) === 0 || fl.op <= 0.001) return false;
      if (fl.bw <= 0 || fl.bh <= 0) return false;
      const lx0 = fl.bx * fl.sc + fl.tx, ly0 = fl.by * fl.sc + fl.ty;
      const lx1 = (fl.bx + fl.bw) * fl.sc + fl.tx, ly1 = (fl.by + fl.bh) * fl.sc + fl.ty;
      return lx0 <= clipX + 0.5 && lx1 >= scR - 0.5 && ly0 <= clipY + 0.5 && ly1 >= scB - 0.5;
    };
    const hasPromOwner = !isSlide && this.activeFrameLayers.some(matchPromOwner);
    const next = this.activeFrameLayers.map((fl) => {
      const id = fl.ent.id;
      const layerInOv = (id === 1) || ((id >= 16 || id === 2) && (fl.flags & 64) !== 0);
      if (layerInOv !== inOverlay) return fl;
      if (isSlide && id === 1) return { ...fl, flags: (fl.flags & ~2) | 8 | 16, scX: 0, scY: 0, scW: -1, scH: this.lastH, shX: deltaY, shY: thumbY, elastic: null };
      if (isSlide && (id >= 16 || id === 2)) return { ...fl, flags: (fl.flags & ~2) | 8, scX: 0, scY: 0, scW: -1, scH: this.lastH, shX: deltaY, shY: thumbY, elastic: null };
      if (!isSlide && !hasPromOwner && (id === 0 || id === 1)) return { ...fl, flags: (fl.flags & ~8) | 2, scX: clipX, scY: clipY, scW: clipW, scH: clipH, shX: deltaY, shY: thumbY, elastic };
      if (!isSlide && hasPromOwner && matchPromOwner(fl)) return { ...fl, flags: (fl.flags & ~8) | 2, scX: clipX, scY: clipY, scW: clipW, scH: clipH, shX: deltaY, shY: thumbY, elastic };
      if (!isSlide && (id >= 16 || id === 2) && (fl.flags & 32) !== 0 && fl.cx >= clipX - 0.5 && fl.cy >= clipY - 0.5 && fl.cx + fl.cw <= scR + 0.5 && fl.cy + fl.ch <= scB + 0.5) {
        const eDy = elastic ? sampleElasticDy((fl.by + fl.bh * 0.5) * fl.sc + fl.ty + deltaY) : 0;
        return { ...fl, flags: (fl.flags & ~8) | 2, scX: clipX, scY: clipY, scW: clipW, scH: clipH, shX: deltaY + eDy, shY: thumbY, elastic: null };
      }
      return { ...fl, flags: fl.flags & ~10, scX: 0, scY: 0, scW: 0, scH: 0, shX: 0, shY: 0, elastic: null };
    });
    this.compositeUnifiedFrame(next, this.lastBgColor, this.lastW, this.lastH, this.lastDpr);
    return true;
  }

  dispose() {
    const gl = this.gl; if (!gl) return;
    try {
      const delSlot = (sl) => { if (sl && sl.vao && gl.deleteVertexArray) gl.deleteVertexArray(sl.vao); if (sl && sl.vbo && gl.deleteBuffer) gl.deleteBuffer(sl.vbo); };
      for (const slot of [...this.baseRing, ...this.ovRing, ...this.quadRing, this.staticQuadSlot]) delSlot(slot);
      for (const ent of this.layers.values()) {
        if (ent.id >= 16) for (const sl of ent.ring) delSlot(sl);
        if (ent.fbo) { if (gl.deleteFramebuffer) gl.deleteFramebuffer(ent.fbo.fbo); if (gl.deleteTexture) gl.deleteTexture(ent.fbo.tex); }
      }
      this.layers.clear();
      for (const s of this.fboPool) { if (s.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(s.fbo); if (s.tex && gl.deleteTexture) gl.deleteTexture(s.tex); }
      this.fboPool.length = 0;
      for (const p of this.pages) if (p && p.tex && gl.deleteTexture) gl.deleteTexture(p.tex);
      if (this.dummyTex && gl.deleteTexture) gl.deleteTexture(this.dummyTex);
      for (const e of this.imgCache.values()) if (e && e.tex && gl.deleteTexture) gl.deleteTexture(e.tex);
      this.imgCache.clear();
      if (this.uberProg && gl.deleteProgram) gl.deleteProgram(this.uberProg);
      if (this.scratchCanvas && this.scratchCanvas.parentNode && typeof this.scratchCanvas.parentNode.removeChild === "function") {
        this.scratchCanvas.parentNode.removeChild(this.scratchCanvas);
      }
      this.scratchAttached = false;
    } catch (_) {}
  }
}

export function openSseStream(url, handlers, fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch, ctrl = new AbortController();
  let closed = false;
  const emitChunk = (chunk) => { if (!closed && chunk && handlers && typeof handlers.onChunk === "function") handlers.onChunk(chunk); };
  const emitError = (msg) => { if (!closed && handlers && typeof handlers.onError === "function") handlers.onError(msg); };
  const emitActivity = () => { if (!closed && handlers && typeof handlers.onActivity === "function") handlers.onActivity(); };
  (async () => {
    try {
      const res = await doFetch(url, { method: "GET", headers: { Accept: "text/event-stream" }, cache: "no-store", signal: ctrl.signal });
      if (closed) return;
      if (!res.ok) { emitError(`HTTP ${res.status}`); return; }
      if (!res.body || typeof res.body.getReader !== "function") { emitError("sse stream unavailable"); return; }
      const reader = res.body.getReader(), decoder = new TextDecoder("utf-8");
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        emitActivity();
        emitChunk(decoder.decode(value, { stream: true }));
      }
      if (!closed) { emitChunk(decoder.decode()); emitError("sse closed"); }
    } catch (err) { if (!closed && (!err || err.name !== "AbortError")) emitError(String(err || "sse error")); }
  })();
  return { close() { if (closed) return; closed = true; try { ctrl.abort(); } catch (_) {} } };
}

function makeHiddenFileInput(extraStyle) {
  const el = document.createElement("input"); el.type = "file"; el.tabIndex = -1;
  Object.assign(el.style, {
    position: "fixed", left: "-9999px", top: "-9999px", width: "1px", height: "1px", margin: "0", padding: "0", border: "0", outline: "0",
    opacity: "0", overflow: "hidden", background: "transparent", webkitAppearance: "none", appearance: "none", borderRadius: "8px", pointerEvents: "none", zIndex: "1",
    ...extraStyle,
  });
  document.body.appendChild(el);
  return el;
}

function diffMirrorChange(prev, next, prevStart, prevEnd) {
  const pStart = Math.max(0, Math.min(prev.length, prevStart | 0)), pEnd = Math.max(pStart, Math.min(prev.length, prevEnd | 0));
  const prefix = prev.slice(0, pStart), suffix = prev.slice(pEnd);
  if (next.startsWith(prefix) && next.endsWith(suffix) && next.length >= prefix.length + suffix.length) {
    return { delStart: pStart, delEnd: pEnd, inserted: next.slice(prefix.length, next.length - suffix.length) };
  }
  let p = 0, s = 0; const minLen = Math.min(prev.length, next.length);
  while (p < minLen && prev.charCodeAt(p) === next.charCodeAt(p)) p++;
  const maxS = Math.min(prev.length - p, next.length - p);
  while (s < maxS && prev.charCodeAt(prev.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s++;
  return { delStart: p, delEnd: prev.length - s, inserted: next.slice(p, next.length - s) };
}

// Optional per-mount IO hooks. fetchImpl covers requests, file slices and SSE,
// never glue/Wasm/HMR. loadImage(img, url) owns assigning src (reject to fail).
// openUrl(url) owns navigation. No implicit retry when a hook fails.
export async function mountCarafe(canvas, glueUrl, opts) {
  const baseHref = (typeof window !== "undefined" && window.location && window.location.href) ? window.location.href : "http://localhost/";
  const resolveUrl = (u) => { try { return new URL(u, baseHref).href; } catch (_) { return u; } };
  const deriveWasmUrl = (gUrl) => {
    if (opts && opts.wasmUrl) return resolveUrl(opts.wasmUrl);
    const abs = resolveUrl(gUrl), q = abs.indexOf("?"), base = q === -1 ? abs : abs.slice(0, q);
    if (base.endsWith(".mjs")) return base.slice(0, -4) + ".wasm";
    if (base.endsWith(".js")) return base.slice(0, -3) + ".wasm";
    return base + ".wasm";
  };
  // Overlap glue ESM import + streaming WasmGC compile with WebGL2 init & shader compilation.
  const gluePromise = import(glueUrl);
  const wasmSrcPromise = (async () => {
    if (opts && opts.wasmModule) return opts.wasmModule;
    if (opts && opts.wasmBytes) return opts.wasmBytes;
    if (typeof WebAssembly === "undefined" || typeof fetch !== "function") return null;
    if (!opts?.wasmResponse && /^(?:data|blob):/i.test(String(glueUrl || ""))) return null;
    try {
      const resp = await (opts?.wasmResponse || fetch(deriveWasmUrl(glueUrl)));
      if (!resp || !resp.ok) return null;
      const ct = (resp.headers && typeof resp.headers.get === "function") ? (resp.headers.get("content-type") || "") : "";
      if (typeof WebAssembly.compileStreaming === "function" && /application\/wasm/i.test(ct)) {
        return await WebAssembly.compileStreaming(Promise.resolve(resp));
      }
      return await WebAssembly.compile(await resp.arrayBuffer());
    } catch (_) {
      return null;
    }
  })();
  const request = opts?.fetchImpl || globalThis.fetch;
  const openUrl = opts?.openUrl || (url => window.open(url, "_blank", "noopener,noreferrer"));
  const cmdKeys = new Set(CMD_KEYS);
  if (Array.isArray(opts && opts.cmdKeys)) for (const k of opts.cmdKeys) if (k) { cmdKeys.add(String(k).toLowerCase()); cmdKeys.add(String(k).toUpperCase()); }
  const cleanups = [];
  const addEvt = (target, type, fn, evOpts) => {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, fn, evOpts);
    cleanups.push(() => { try { target.removeEventListener(type, fn, evOpts); } catch (_) {} });
  };
  let disposed = false;

  // Viewport & touch shell styles (auto-injected unless `opts.injectShellStyles === false`)
  let shellStyleEl = null;
  if (!(opts && opts.injectShellStyles === false)) {
    const isFullscreen = canvas.parentElement === document.body;
    if (isFullscreen && document.head && typeof document.createElement === "function") {
      if (!(typeof document.getElementById === "function" && document.getElementById("carafe-shell-styles"))) {
        const st = document.createElement("style");
        st.id = "carafe-shell-styles";
        st.textContent = [
          ":root{--carafe-sat:env(safe-area-inset-top,0px);--carafe-sar:env(safe-area-inset-right,0px);--carafe-sab:env(safe-area-inset-bottom,0px);--carafe-sal:env(safe-area-inset-left,0px);}",
          "html,body{margin:0;padding:0;width:100%;height:100%;height:100dvh;overflow:hidden;overscroll-behavior:none;overscroll-behavior-x:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;}",
          "input.carafe-file-trigger::-webkit-file-upload-button,input.carafe-file-trigger::file-selector-button{width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;cursor:pointer;}",
        ].join("\n");
        document.head.appendChild(st);
        shellStyleEl = st;
      }
    }
    if (isFullscreen) {
      Object.assign(canvas.style, { position: "fixed", inset: "0", display: "block", width: "100%", height: "100dvh" });
    } else {
      canvas.style.display = canvas.style.display || "block";
    }
  }
  Object.assign(canvas.style, {
    userSelect: "none", webkitUserSelect: "none", webkitTouchCallout: "none",
    webkitTapHighlightColor: "transparent", touchAction: "none",
    overscrollBehavior: "none", overscrollBehaviorX: "none",
  });
  addEvt(canvas, "selectstart", (ev) => ev.preventDefault());
  addEvt(canvas, "mousedown", (ev) => ev.preventDefault());
  addEvt(canvas, "contextmenu", (ev) => ev.preventDefault());

  let api = null, rafScheduled = false, rafId = 0, paceTimer = 0, paceStepMs = 0;
  let displayFrameMs = 16.67, lastRafTs = 0, inStepFrame = false;
  let isHidden = typeof document !== "undefined" && !!document.hidden;
  let metricsDirty = false, pendingDrag = null, pointerDown = false, touchActive = false, touchSeq = 0, inTouchEndGesture = false, imeFocusInTouch = false;
  let kbdDismissUntil = 0, pendingKbdDismiss = false, pendingKbdBlurWasm = false;
  let rectLeft = 0, rectTop = 0;
  let curW = canvas.clientWidth || window.innerWidth, curH = canvas.clientHeight || window.innerHeight;
  let baseViewportW = Math.round(window.innerWidth || curW || 0), baseViewportH = Math.round(window.innerHeight || curH || 0);
  let curDpr = window.devicePixelRatio || 1;
  let lastTouchEventTs = -1e9, lastSyncedBgColor = -1, fullPresentSinceStep = false;
  let lastVvW = -1, lastVvH = -1, lastVvTop = -1, lastVvLeft = -1, deferredViewportResize = false;
  const isCoarseTouch = (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches)
    || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0 && /iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || ""));

  const cssRgbaFromU32 = (c) => { const u = c >>> 0; return `rgba(${(u >>> 24) & 255},${(u >>> 16) & 255},${(u >>> 8) & 255},${((u & 255) / 255).toFixed(3)})`; };
  const isEditableEl = (el) => !!(el && (el.tagName === "TEXTAREA" || el.isContentEditable
    || (el.tagName === "INPUT" && !/^(button|submit|reset|checkbox|radio|file|range|color|image)$/i.test(el.type || ""))));
  const clearKbdDismiss = () => { kbdDismissUntil = 0; pendingKbdDismiss = false; pendingKbdBlurWasm = false; lastVvH = -1; };
  const effectiveFullH = () => {
    const w = Math.round(window.innerWidth || curW || 0);
    const ih = Math.round(window.innerHeight || 0);
    const vh = window.visualViewport ? Math.round(window.visualViewport.height || 0) : 0;
    const cand = Math.max(ih, vh);
    if (Math.abs(w - baseViewportW) > 100) { baseViewportW = w; baseViewportH = cand; }
    else if (cand > baseViewportH) baseViewportH = cand;
    return baseViewportH || ih;
  };
  const isSoftKbdClosed = () => { const vv = window.visualViewport, fullH = effectiveFullH(); return !!(vv && fullH > 0 && vv.height >= fullH - 80); };
  const isSoftKbdOpen = () => { const vv = window.visualViewport, fullH = effectiveFullH(); return !!(vv && fullH > 0 && vv.height < fullH - 80); };
  const readSafeAreaInsets = () => {
    if (typeof window.getComputedStyle !== "function" || !document.documentElement) return { top: 0, right: 0, bottom: 0, left: 0 };
    try {
      const cs = window.getComputedStyle(document.documentElement), px = (k) => Math.max(0, Math.round(parseFloat(cs.getPropertyValue(k)) || 0));
      return { top: px("--carafe-sat"), right: px("--carafe-sar"), bottom: px("--carafe-sab"), left: px("--carafe-sal") };
    } catch (_) { return { top: 0, right: 0, bottom: 0, left: 0 }; }
  };

  let cachedSafeArea = readSafeAreaInsets(), safeAreaDirty = false;
  const refreshMetrics = () => {
    const vv = window.visualViewport;
    if (safeAreaDirty) { safeAreaDirty = false; cachedSafeArea = readSafeAreaInsets(); }
    if (canvas.parentElement === document.body) {
      const sa = cachedSafeArea, fullH = Math.round(window.innerHeight || 0);
      const unzoomed = !vv || !vv.scale || Math.abs(vv.scale - 1) < 0.02;
      if (kbdDismissUntil > 0 && (isEditableEl(document.activeElement) || performance.now() >= kbdDismissUntil
          || !vv || !unzoomed || (fullH > 0 && vv.height >= fullH - 50 && Math.abs(vv.offsetTop || 0) <= 1))) kbdDismissUntil = 0;
      const dismissOpt = kbdDismissUntil > 0 && unzoomed && !isEditableEl(document.activeElement);
      const baseH = dismissOpt && fullH > 0 ? Math.max(Math.round(vv.height), fullH) : (vv ? Math.round(vv.height) : fullH);
      const baseW = vv ? Math.round(vv.width) : Math.round(window.innerWidth || 0);
      const vt = dismissOpt ? 0 : (vv ? Math.max(0, Math.round(vv.offsetTop)) : 0);
      const vl = dismissOpt ? 0 : (vv ? Math.max(0, Math.round(vv.offsetLeft || 0)) : 0);
      const prevW = canvas.clientWidth, prevH = canvas.clientHeight;
      if (sa.top || sa.right || sa.bottom || sa.left) {
        const kbOpen = !dismissOpt && !!(vv && fullH > 0 && vv.height < fullH - 100);
        const targetW = Math.max(1, baseW - sa.left - sa.right), targetH = Math.max(1, baseH - sa.top - (kbOpen ? 0 : sa.bottom));
        const wantTop = `${vt + sa.top}px`, wantLeft = `${vl + sa.left}px`;
        if (canvas.style.top !== wantTop) canvas.style.top = wantTop;
        if (canvas.style.left !== wantLeft) canvas.style.left = wantLeft;
        if (baseW > 0 && Math.abs(prevW - targetW) > 1) canvas.style.width = `${targetW}px`;
        if (baseH > 0 && Math.abs(prevH - targetH) > 1) canvas.style.height = `${targetH}px`;
      } else if (vv) {
        if (baseH > 0 && Math.abs(prevH - baseH) > 1) canvas.style.height = `${baseH}px`;
        const want = `${vt}px`;
        if (canvas.style.top !== want) canvas.style.top = want;
      }
    }
    const r = canvas.getBoundingClientRect();
    rectLeft = r.left; rectTop = r.top;
    curW = r.width || canvas.clientWidth || (vv ? vv.width : window.innerWidth);
    curH = r.height || canvas.clientHeight || (vv ? vv.height : window.innerHeight);
    curDpr = window.devicePixelRatio || 1;
  };
  refreshMetrics();

  const localXY = (clientX, clientY) => [clientX - rectLeft, clientY - rectTop];
  const armKbdDismiss = (blurWasm, deferRedraw) => {
    if (disposed || isEditableEl(document.activeElement)) { clearKbdDismiss(); return; }
    if (blurWasm && api && typeof api.carafe_blur === "function") api.carafe_blur();
    const vv = window.visualViewport, fullH = Math.round(window.innerHeight || 0);
    const unzoomed = !vv || !vv.scale || Math.abs(vv.scale - 1) < 0.02;
    const scrolled = (window.scrollY || 0) > 0 || (window.scrollX || 0) > 0;
    if (scrolled && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch (_) {} }
    if ((vv && unzoomed && ((fullH > 0 && vv.height < fullH - 50) || (vv.offsetTop || 0) > 1)) || scrolled) {
      kbdDismissUntil = performance.now() + 1200;
      metricsDirty = true;
      if (!deferRedraw) scheduleRedraw();
    } else if (blurWasm && !deferRedraw) scheduleRedraw();
  };
  const flushPendingKbdDismiss = (deferRedraw) => {
    if (!pendingKbdDismiss || touchActive || pointerDown) return;
    const blurW = pendingKbdBlurWasm;
    pendingKbdDismiss = false; pendingKbdBlurWasm = false;
    armKbdDismiss(blurW, deferRedraw);
  };

  let perfHudHook = null;
  const redraw = () => {
    if (!api) return false;
    if (metricsDirty) { metricsDirty = false; refreshMetrics(); }
    if (pendingDrag) { const pd = pendingDrag; pendingDrag = null; api.carafe_pointer_drag(pd.x, pd.y); }
    fullPresentSinceStep = false; inStepFrame = true;
    let painted = false;
    const t0 = perfHudHook ? performance.now() : 0;
    try { painted = !!api.carafe_step_frame(curW, curH); } finally { inStepFrame = false; }
    if (perfHudHook) perfHudHook(painted, performance.now() - t0);
    if (fullPresentSinceStep) { syncNativeFilePicker(); syncImeMirror(false); }
    return painted;
  };

  const cancelFrameWake = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (paceTimer) { clearTimeout(paceTimer); paceTimer = 0; paceStepMs = 0; }
    rafScheduled = false; lastRafTs = 0;
  };

  const scheduleRedraw = (allowPace = false) => {
    if (disposed || !api || isHidden) return;
    if (rafScheduled) return;
    const canPace = allowPace && typeof api.carafe_anim_step_ms === "function";
    if (!canPace) {
      if (paceTimer) { clearTimeout(paceTimer); paceTimer = 0; paceStepMs = 0; }
    } else {
      const stepMs = Number(api.carafe_anim_step_ms()) || 0;
      if (paceTimer) {
        if (stepMs > displayFrameMs * 1.2 && stepMs >= paceStepMs) return;
        clearTimeout(paceTimer); paceTimer = 0; paceStepMs = 0;
      }
      if (stepMs > displayFrameMs * 1.2) {
        const waitMs = Math.max(1, Math.round(stepMs - 0.55 * displayFrameMs));
        paceStepMs = stepMs;
        paceTimer = setTimeout(() => { paceTimer = 0; paceStepMs = 0; scheduleRedraw(false); }, waitMs);
        return;
      }
    }
    rafScheduled = true;
    rafId = requestAnimationFrame((rafTs) => {
      rafId = 0; rafScheduled = false;
      if (rafTs > 0 && lastRafTs > 0) { const dt = rafTs - lastRafTs; if (dt >= 3 && dt <= 25) displayFrameMs = displayFrameMs * 0.8 + dt * 0.2; }
      if (rafTs > 0) lastRafTs = rafTs;
      if (!disposed && !isHidden) redraw();
    });
  };
  const renderer = new CarafeWebGLRenderer(canvas, (url, w, h) => {
    if (api && typeof api.carafe_on_image_loaded === "function") { api.carafe_on_image_loaded(url, w, h); scheduleRedraw(); }
  }, opts);
  const [glue, precompiledWasm] = await Promise.all([gluePromise, wasmSrcPromise]);

  // ============================================================================
  // Mirrored Hidden `<textarea>` CJK IME & iOS Spacebar-Trackpad Adapter
  // ============================================================================
  const imeInput = document.createElement("textarea");
  imeInput.className = "carafe-ime";
  imeInput.autocomplete = "off"; imeInput.autocapitalize = "off"; imeInput.autocorrect = "off";
  imeInput.spellcheck = false; imeInput.rows = 1; imeInput.wrap = "soft";
  Object.assign(imeInput.style, {
    position: "fixed", opacity: "0", color: "transparent", webkitTextFillColor: "transparent",
    caretColor: "transparent", background: "transparent", border: "0", outline: "0",
    boxSizing: "border-box", padding: "0 4px", margin: "0", resize: "none", transformOrigin: "0 0",
    overflowX: "hidden", overflowY: "auto", pointerEvents: "none", zIndex: "-1",
    userSelect: "text", webkitUserSelect: "text", webkitTouchCallout: "none", touchAction: "none",
    left: "0px", top: "0px", width: "20px", height: "24px", fontSize: "16px", lineHeight: "normal",
    fontFamily: FONT_FAMILIES[0], whiteSpace: "pre-wrap", overflowWrap: "break-word",
  });
  document.body.appendChild(imeInput);

  let composing = false, syncingIme = false, lastImeStateGen = -1, imeHitActive = false;
  let lastImeBox = ["", "", "", "", "", "", "", "", "", "", -1], lastImeScale = 1, lastSelChangeTs = -1e9;
  let lastImeScrollY = -1, lastEnterKeyHint = null, lastCursor = "";
  let lastPreedit = "", lastNonEmptyPreedit = "", compositionClearedByDelete = false;
  let lastCompCommitText = "", lastCompCommitTs = -1e9;
  let lastInputCommitText = "", lastInputCommitTs = -1e9;
  let lastKeydownBackspaceTs = -1e9, lastBeforeInputBackspaceTs = -1e9;
  let lastKeydownDeleteTs = -1e9, lastBeforeInputDeleteTs = -1e9;
  let lastKeydownEnterTs = -1e9, lastBeforeInputEnterTs = -1e9;
  let lastComposingBackspaceTs = -1e9;
  let mirrorText = "", mirrorStart = 0, mirrorEnd = 0;
  let lastWasmText = "", lastWasmStart = 0, lastWasmEnd = 0;
  let compPrefix = "", compSuffix = "";

  const setImeHitActive = (on) => {
    const want = !!on;
    if (imeHitActive === want) return;
    imeHitActive = want;
    imeInput.style.pointerEvents = want ? "auto" : "none";
    imeInput.style.zIndex = want ? "2" : "-1";
  };

  const pxStr = (v) => `${Math.round(v * 100) / 100}px`;
  const placeImeBox = (x, y, w, h, multi, fs = 0, lh = 0, fam = 0, wt = 400, useInner = false) => {
    const cssFs = (isCoarseTouch && fs > 0 && fs < 16) ? 16 : (fs > 0 ? fs : 16);
    const sc = (useInner && fs > 0 && fs < cssFs) ? (fs / cssFs) : 1;
    lastImeScale = sc;
    const vx = Math.max(0, Math.min(curW - 20, useInner ? x - 4 : x));
    const vy = Math.max(0, Math.min(curH - 20, y));
    const cw = useInner ? (multi ? Math.max(24, w - 4) + 8 : Math.max(20, w) + 8) : Math.max(20, w);
    const vw = Math.max(20, Math.min(curW - vx, cw));
    const vh = Math.max(24, Math.min(curH - vy, h));
    const vals = [
      pxStr(rectLeft + vx), pxStr(rectTop + vy), pxStr(vw / sc), pxStr(vh / sc),
      useInner ? `0 ${pxStr(4 / sc)}` : "2px 6px", pxStr(cssFs),
      lh > 0 ? pxStr(lh / sc) : "normal", FONT_FAMILIES[fam] || FONT_FAMILIES[0],
      String(wt || 400), sc < 0.999 ? `scale(${sc.toFixed(4)})` : "", multi ? 1 : 0,
    ];
    const props = ["left", "top", "width", "height", "padding", "fontSize", "lineHeight", "fontFamily", "fontWeight", "transform"];
    for (let i = 0; i < 10; i++) if (vals[i] !== lastImeBox[i]) { lastImeBox[i] = vals[i]; imeInput.style[props[i]] = vals[i]; }
    if (vals[10] !== lastImeBox[10]) {
      lastImeBox[10] = vals[10];
      Object.assign(imeInput.style, {
        whiteSpace: multi ? "pre-wrap" : "pre", overflowWrap: multi ? "break-word" : "normal",
        overflowX: multi ? "hidden" : "auto", overflowY: multi ? "auto" : "hidden",
      });
    }
  };

  const extractCompDelta = (val) => {
    if (val.startsWith(compPrefix) && val.endsWith(compSuffix) && val.length >= compPrefix.length + compSuffix.length) {
      return val.slice(compPrefix.length, val.length - compSuffix.length);
    }
    let p = 0, s = 0;
    const maxP = Math.min(compPrefix.length, val.length);
    while (p < maxP && val.charCodeAt(p) === compPrefix.charCodeAt(p)) p++;
    const maxS = Math.min(compSuffix.length, val.length - p);
    while (s < maxS && val.charCodeAt(val.length - 1 - s) === compSuffix.charCodeAt(compSuffix.length - 1 - s)) s++;
    return val.slice(p, val.length - s);
  };

  const resetImeTransient = () => {
    composing = compositionClearedByDelete = false;
    lastPreedit = lastNonEmptyPreedit = lastCompCommitText = lastInputCommitText = "";
  };

  const syncImeMirror = (force) => {
    if (!api || composing || syncingIme) return;
    if (typeof api.carafe_ime_info !== "function" || typeof api.carafe_ime_text !== "function") return;
    if ((api.carafe_ime_info(0) | 0) !== 1) { setImeHitActive(false); return; }
    const isFocused = document.activeElement === imeInput;
    setImeHitActive(isFocused);
    if (!isFocused && !force) return;
    const multi = (api.carafe_ime_info(4) | 0) !== 0;
    const lh = (api.carafe_ime_info(7) | 0) / 10, iw = api.carafe_ime_info(16) | 0, ih = api.carafe_ime_info(17) | 0;
    if (iw > 0 && ih > 0) {
      const fw = api.carafe_ime_info(19) | 0;
      placeImeBox(api.carafe_ime_info(14) | 0, api.carafe_ime_info(15) | 0, iw, ih, multi, (api.carafe_ime_info(18) | 0) / 10, lh, fw & 3, fw >>> 2, true);
    } else {
      const rw = api.carafe_ime_info(11) | 0, rh = api.carafe_ime_info(12) | 0;
      if (rw > 0 && rh > 0) placeImeBox(api.carafe_ime_info(9) | 0, api.carafe_ime_info(10) | 0, rw, rh, multi, 0, lh, 0, 400, false);
    }
    const gen = api.carafe_ime_info(8) | 0;
    if (!force && gen > 0 && gen === lastImeStateGen) return;
    lastImeStateGen = gen;
    const wText = String(api.carafe_ime_text() || "");
    const wStart = Math.max(0, Math.min(wText.length, api.carafe_ime_info(2) | 0));
    const wEnd = Math.max(wStart, Math.min(wText.length, api.carafe_ime_info(3) | 0));
    if (!force && wText === lastWasmText && wStart === lastWasmStart && wEnd === lastWasmEnd && imeInput.value === wText) return;
    if (!force && (performance.now() - lastSelChangeTs) < 300 && imeInput.value === wText) {
      lastWasmText = mirrorText = wText; lastWasmStart = wStart; lastWasmEnd = wEnd; return;
    }
    lastWasmText = mirrorText = wText; lastWasmStart = mirrorStart = wStart; lastWasmEnd = mirrorEnd = wEnd;
    const curStart = typeof imeInput.selectionStart === "number" ? imeInput.selectionStart : -1;
    const curEnd = typeof imeInput.selectionEnd === "number" ? imeInput.selectionEnd : -1;
    const sy = Math.round(Math.max(0, api.carafe_ime_info(13) | 0) / lastImeScale);
    const valDiff = imeInput.value !== wText;
    const selDiff = curStart !== wStart || curEnd !== wEnd;
    const scrollDiff = sy !== lastImeScrollY;
    if (!valDiff && !selDiff && !scrollDiff) return;
    syncingIme = true;
    try {
      if (valDiff) imeInput.value = wText;
      if (valDiff || selDiff) { try { imeInput.setSelectionRange(wStart, wEnd); } catch (_) {} }
      if (scrollDiff) {
        lastImeScrollY = sy;
        if (Math.abs((imeInput.scrollTop || 0) - sy) > 2) imeInput.scrollTop = sy;
      }
    } finally { syncingIme = false; }
  };

  // ============================================================================
  // Native File Picker (`pickFiles` / `onFilePick`) & Drag-and-Drop Adapter
  // ============================================================================
  const DEFAULT_MAX_FILE_BYTES = 72 * 1024 * 1024;
  let lastPickX = NaN, lastPickY = NaN;
  const recordPickPoint = (x, y) => { if (Number.isFinite(x) && Number.isFinite(y)) { lastPickX = x; lastPickY = y; } };

  const fileInput = makeHiddenFileInput({ fontSize: "0" });
  if (typeof fileInput.setAttribute === "function") fileInput.setAttribute("aria-hidden", "true");
  const triggerFileInput = makeHiddenFileInput({
    fontSize: "16px", webkitTapHighlightColor: "transparent", touchAction: "manipulation", cursor: "pointer", zIndex: "3",
  });
  triggerFileInput.className = "carafe-file-trigger";
  if (typeof triggerFileInput.setAttribute === "function") triggerFileInput.setAttribute("aria-label", "Attach files");

  let activeFilePickReqId = 0, activeFilePickMaxBytes = DEFAULT_MAX_FILE_BYTES;
  let fileDropEnabled = false, fileDropMaxBytes = DEFAULT_MAX_FILE_BYTES, fileDragDepth = 0;
  let triggerFileNodeId = -1, triggerFileMaxBytes = DEFAULT_MAX_FILE_BYTES, triggerFileVisible = false;
  let lastTrig = ["", "", "", ""];
  let nextFileBatchId = 1, nextFileHandleId = 1, instanceGen = 0, reloadSeq = 0;
  const sseMap = new Map(), timerMap = new Map(), httpAbortMap = new Map(), fileHandleMap = new Map();

  const releaseFileFocus = (el) => {
    if ((el === triggerFileInput || el === fileInput) && document.activeElement === el && typeof el.blur === "function") {
      try { el.blur(); } catch (_) {}
    }
  };
  const blurImeSilently = (blurWasm) => {
    setImeHitActive(false);
    if ((composing || lastPreedit.length > 0) && api && typeof api.carafe_ime_preedit === "function") api.carafe_ime_preedit("");
    resetImeTransient();
    if (document.activeElement === imeInput) {
      syncingIme = true;
      try { imeInput.blur(); } catch (_) {} finally { syncingIme = false; }
    }
    if (blurWasm && api && typeof api.carafe_blur === "function") { api.carafe_blur(); scheduleRedraw(); }
  };
  const parkFileInput = () => { releaseFileFocus(fileInput); Object.assign(fileInput.style, { left: "-9999px", top: "-9999px", width: "1px", height: "1px" }); };
  const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg", "image/heic": "heic", "application/pdf": "pdf", "text/plain": "txt", "text/markdown": "md", "application/json": "json" };
  const normalizeFileName = (file, idx, total) => {
    const raw = (file && typeof file.name === "string") ? file.name.trim() : "";
    if (raw) return raw;
    const mime = String((file && file.type) || "").toLowerCase().split(";")[0].trim();
    const ext = MIME_EXT[mime] || (mime.startsWith("image/") ? (mime.slice(6).replace(/[^a-z0-9]/g, "") || "png") : "bin");
    return `${mime.startsWith("image/") ? "pasted-image" : "pasted-file"}${total > 1 ? `-${idx + 1}` : ""}.${ext}`;
  };
  const extractTransferFiles = (dt) => {
    if (!dt) return [];
    const out = Array.from(dt.files || []).filter(Boolean), counts = new Map();
    const keyOf = (f) => `${f.name || ""}\0${f.type || ""}\0${Number.isFinite(f.size) ? f.size : 0}`;
    for (const f of out) counts.set(keyOf(f), (counts.get(keyOf(f)) || 0) + 1);
    for (const it of Array.from(dt.items || [])) {
      if (!it || it.kind !== "file" || typeof it.getAsFile !== "function") continue;
      const f = it.getAsFile();
      if (!f) continue;
      const k = keyOf(f), c = counts.get(k) || 0;
      if (c > 0) counts.set(k, c - 1); else out.push(f);
    }
    return out;
  };
  const getFilePasteTarget = () => {
    if (!api || typeof api.carafe_file_paste_info !== "function" || (api.carafe_file_paste_info(0) | 0) <= 0) return null;
    const nid = api.carafe_file_paste_info(1) | 0, maxB = api.carafe_file_paste_info(2) | 0;
    return { nid, maxBytes: maxB > 0 ? maxB : DEFAULT_MAX_FILE_BYTES };
  };
  const readFileAsBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => { const res = String(reader.result || ""), idx = res.indexOf(","); resolve(idx >= 0 ? res.slice(idx + 1) : res); };
    reader.onerror = () => reject(new Error("failed to read file"));
    reader.onabort = () => reject(new Error("file read aborted"));
    reader.readAsDataURL(file);
  });
  const deliverBrowserFiles = async (fileList, maxBytes, expectedGen, deliverFn, sourceKind = "pick", sourceId = 0) => {
    const arr = Array.from(fileList || []);
    if (arr.length === 0 || disposed || expectedGen !== instanceGen || !api) return;
    const limit = maxBytes > 0 ? maxBytes : DEFAULT_MAX_FILE_BYTES;
    if (typeof api.carafe_on_file_handle === "function") {
      const hasBatch = typeof api.carafe_on_file_batch_start === "function";
      const batchId = hasBatch ? (nextFileBatchId++) : 0;
      if (hasBatch) { api.carafe_on_file_batch_start(batchId, arr.length); scheduleRedraw(); }
      const kind = hasBatch ? "batch" : sourceKind;
      const tid = hasBatch ? batchId : (sourceId | 0);
      for (let i = 0; i < arr.length; i++) {
        const file = arr[i];
        if (disposed || expectedGen !== instanceGen || !api) return;
        const fname = normalizeFileName(file, i, arr.length), fmime = (file && file.type) || "";
        const fsize = (file && Number.isFinite(file.size)) ? (file.size | 0) : 0;
        if (file && file.size > limit) {
          api.carafe_on_file_handle(kind, tid, 0, fname, fmime, fsize, `${fname} is too large (${(file.size / 1048576).toFixed(1)} MB; max ${Math.max(1, Math.round(limit / 1048576))} MB)`);
          scheduleRedraw(); continue;
        }
        const hid = nextFileHandleId++;
        fileHandleMap.set(hid, file);
        api.carafe_on_file_handle(kind, tid, hid, fname, fmime, fsize, "");
        scheduleRedraw();
      }
      return;
    }
    const hasBatch = typeof api.carafe_on_file_batch_start === "function" && typeof api.carafe_on_file_batch_item === "function";
    const batchId = hasBatch ? (nextFileBatchId++) : 0;
    if (hasBatch) { api.carafe_on_file_batch_start(batchId, arr.length); scheduleRedraw(); }
    const emit = hasBatch ? (n, m, s, b, e) => api.carafe_on_file_batch_item(batchId, n, m, s, b, e) : deliverFn;
    for (let i = 0; i < arr.length; i++) {
      const file = arr[i];
      if (disposed || expectedGen !== instanceGen || !api) return;
      const fname = normalizeFileName(file, i, arr.length), fmime = (file && file.type) || "";
      const fsize = (file && Number.isFinite(file.size)) ? (file.size | 0) : 0;
      if (file && file.size > limit) {
        emit(fname, fmime, fsize, "", `${fname} is too large (${(file.size / 1048576).toFixed(1)} MB; max ${Math.max(1, Math.round(limit / 1048576))} MB)`);
        scheduleRedraw(); continue;
      }
      try {
        const b64 = await readFileAsBase64(file);
        if (disposed || expectedGen !== instanceGen || !api) return;
        emit(fname, fmime, fsize, b64, ""); scheduleRedraw();
      } catch (err) {
        if (disposed || expectedGen !== instanceGen || !api) return;
        emit(fname, fmime, fsize, "", String((err && err.message) || err || "failed to read file")); scheduleRedraw();
      }
    }
  };

  addEvt(fileInput, "change", () => {
    parkFileInput();
    const files = fileInput.files, reqId = activeFilePickReqId, maxBytes = activeFilePickMaxBytes, gen = instanceGen;
    if (files && files.length > 0 && api && (typeof api.carafe_on_file_picked === "function" || typeof api.carafe_on_file_batch_item === "function" || typeof api.carafe_on_file_handle === "function")) {
      deliverBrowserFiles(files, maxBytes, gen, (n, m, s, b, e) => api.carafe_on_file_picked(reqId, n, m, s, b, e), "pick", reqId);
    }
  });
  addEvt(fileInput, "cancel", parkFileInput);

  const hideTriggerFileInput = () => {
    if (!triggerFileVisible && triggerFileNodeId < 0) return;
    triggerFileVisible = false; triggerFileNodeId = -1;
    lastTrig = ["-9999px", "-9999px", "1px", "1px"];
    Object.assign(triggerFileInput.style, { pointerEvents: "none", left: "-9999px", top: "-9999px", width: "1px", height: "1px" });
  };

  const normalizeFileAccept = (acc) => (!acc || String(acc).trim().toLowerCase() === "public.item") ? "" : String(acc);
  const syncNativeFilePicker = () => {
    if (!api || typeof api.carafe_file_picker_info !== "function" || api.carafe_file_picker_info(0) <= 0.5) { hideTriggerFileInput(); return; }
    const x = api.carafe_file_picker_info(1), y = api.carafe_file_picker_info(2);
    const w = api.carafe_file_picker_info(3), h = api.carafe_file_picker_info(4);
    if (w < 4 || h < 4) { hideTriggerFileInput(); return; }
    triggerFileNodeId = Math.round(api.carafe_file_picker_info(5));
    const mult = api.carafe_file_picker_info(6) > 0.5, maxB = Math.round(api.carafe_file_picker_info(7));
    triggerFileMaxBytes = maxB > 0 ? maxB : DEFAULT_MAX_FILE_BYTES;
    const acc = normalizeFileAccept(typeof api.carafe_file_picker_accept === "function" ? api.carafe_file_picker_accept() : "");
    if (triggerFileInput.accept !== acc) triggerFileInput.accept = acc;
    if (triggerFileInput.multiple !== mult) triggerFileInput.multiple = mult;
    const next = [`${rectLeft + x}px`, `${rectTop + y}px`, `${w}px`, `${h}px`], props = ["left", "top", "width", "height"];
    for (let i = 0; i < 4; i++) if (next[i] !== lastTrig[i]) { lastTrig[i] = next[i]; triggerFileInput.style[props[i]] = next[i]; }
    if (!triggerFileVisible) { triggerFileInput.style.pointerEvents = "auto"; triggerFileVisible = true; }
  };

  addEvt(triggerFileInput, "click", (ev) => {
    ev.stopPropagation(); triggerFileInput.value = "";
    touchActive = false; pointerDown = false;
    if (document.activeElement === imeInput) { blurImeSilently(true); armKbdDismiss(false, true); }
    else if (pendingKbdDismiss) flushPendingKbdDismiss(true);
    else if (kbdDismissUntil === 0 && isSoftKbdOpen()) armKbdDismiss(true, true);
    if (kbdDismissUntil > 0 && metricsDirty) { redraw(); syncNativeFilePicker(); void triggerFileInput.offsetWidth; }
  });
  addEvt(triggerFileInput, "pointerdown", (ev) => ev.stopPropagation());
  addEvt(triggerFileInput, "touchstart", (ev) => ev.stopPropagation(), { passive: true });
  addEvt(triggerFileInput, "touchend", (ev) => ev.stopPropagation(), { passive: true });
  addEvt(triggerFileInput, "pointermove", (ev) => { if (ev.pointerType !== "touch" && api) { const [lx, ly] = localXY(ev.clientX, ev.clientY); api.carafe_pointer_move(lx, ly); } }, { passive: true });
  addEvt(triggerFileInput, "pointerleave", (ev) => { if (ev.pointerType !== "touch" && api) api.carafe_pointer_move(-1, -1); }, { passive: true });
  addEvt(triggerFileInput, "cancel", () => { touchActive = false; pointerDown = false; releaseFileFocus(triggerFileInput); });
  addEvt(triggerFileInput, "change", () => {
    touchActive = false; pointerDown = false; releaseFileFocus(triggerFileInput);
    const files = triggerFileInput.files ? Array.from(triggerFileInput.files) : [], nid = triggerFileNodeId, maxBytes = triggerFileMaxBytes, gen = instanceGen;
    triggerFileInput.value = "";
    if (files.length > 0 && nid >= 0 && api && (typeof api.carafe_on_node_file_picked === "function" || typeof api.carafe_on_file_batch_item === "function" || typeof api.carafe_on_file_handle === "function")) {
      deliverBrowserFiles(files, maxBytes, gen, (n, m, s, b, e) => api.carafe_on_node_file_picked(nid, n, m, s, b, e), "node_pick", nid);
    }
  });
  const hasDragFiles = (ev) => !!(ev && ev.dataTransfer && Array.from(ev.dataTransfer.types || []).includes("Files"));
  addEvt(window, "dragenter", (ev) => {
    if (!fileDropEnabled || !hasDragFiles(ev)) return;
    ev.preventDefault();
    if (++fileDragDepth === 1 && api && typeof api.carafe_on_file_drop_state === "function") { api.carafe_on_file_drop_state(true); scheduleRedraw(); }
  });
  addEvt(window, "dragover", (ev) => { if (fileDropEnabled && hasDragFiles(ev)) ev.preventDefault(); });
  addEvt(window, "dragleave", () => {
    if (!fileDropEnabled || fileDragDepth <= 0) return;
    if (--fileDragDepth === 0 && api && typeof api.carafe_on_file_drop_state === "function") { api.carafe_on_file_drop_state(false); scheduleRedraw(); }
  });
  addEvt(window, "drop", (ev) => {
    if (!fileDropEnabled) return;
    ev.preventDefault();
    const wasActive = fileDragDepth > 0; fileDragDepth = 0;
    if (wasActive && api && typeof api.carafe_on_file_drop_state === "function") { api.carafe_on_file_drop_state(false); scheduleRedraw(); }
    const files = extractTransferFiles(ev && ev.dataTransfer), gen = instanceGen;
    if (files.length > 0 && api && (typeof api.carafe_on_file_dropped === "function" || typeof api.carafe_on_file_batch_item === "function" || typeof api.carafe_on_file_handle === "function")) {
      deliverBrowserFiles(files, fileDropMaxBytes, gen, (n, m, s, b, e) => api.carafe_on_file_dropped(n, m, s, b, e), "drop", 0);
    }
  });

  // ============================================================================
  // Wasm Host Extern Bridge (`src/host.sdr`)
  // ============================================================================
  const writeClipboard = (plain, html) => {
    const str = plain || "", h = html || "";
    const fb = () => {
      try {
        if (h && typeof document.addEventListener === "function") {
          const onCopy = (ev) => { if (!ev.clipboardData) return; ev.preventDefault(); ev.clipboardData.setData("text/html", h); ev.clipboardData.setData("text/plain", str); };
          document.addEventListener("copy", onCopy, { once: true });
          const ok = document.execCommand("copy");
          document.removeEventListener("copy", onCopy);
          if (ok) return;
        }
        const ta = document.createElement("textarea"); ta.value = str; ta.setAttribute("readonly", "");
        Object.assign(ta.style, { position: "fixed", left: "-9999px", top: "-9999px", opacity: "0" });
        document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, str.length);
        document.execCommand("copy"); document.body.removeChild(ta);
      } catch (_) {}
    };
    if (h && navigator.clipboard && typeof navigator.clipboard.write === "function" && typeof ClipboardItem === "function") {
      navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([h], { type: "text/html" }), "text/plain": new Blob([str], { type: "text/plain" }) })]).catch(fb);
    } else if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(str).catch(fb);
    else fb();
  };
  const withCacheBust = (url, token) => {
    try { const u = new URL(url, baseHref); u.searchParams.set("hmr", token); return u.href; }
    catch (_) { return url + (url.includes("?") ? "&" : "?") + "hmr=" + encodeURIComponent(token); }
  };
  const clearAsyncResources = () => {
    for (const s of sseMap.values()) { try { s.close(); } catch (_) {} }
    sseMap.clear();
    for (const t of timerMap.values()) { if (t.repeat) clearInterval(t.handle); else clearTimeout(t.handle); }
    timerMap.clear();
    for (const ac of httpAbortMap.values()) { try { ac.abort(); } catch (_) {} }
    httpAbortMap.clear();
  };
  const runFetch = (gen, reqId, method, url, headersJson, bodyPayload, ac) => {
    let headers = {};
    try { if (headersJson) headers = JSON.parse(headersJson); } catch (_) {}
    const m = method || "GET";
    const init = { method: m, headers, cache: "no-store" };
    if (ac) init.signal = ac.signal;
    if (bodyPayload != null && m !== "GET" && m !== "HEAD") init.body = bodyPayload;
    request(url, init)
      .then(async (res) => {
        const text = await res.text();
        httpAbortMap.delete(reqId);
        if (gen === instanceGen && api && !(ac && ac.signal.aborted)) api.carafe_on_http_response(reqId, res.status | 0, text);
      })
      .catch((err) => {
        httpAbortMap.delete(reqId);
        if (gen === instanceGen && api && !(ac && ac.signal.aborted)) api.carafe_on_http_response(reqId, 0, String(err || "network error"));
      });
  };

  const makeEnv = (gen) => ({
    carafe_host_measure_text: (text, fid, sizePx, weight) => Math.fround(renderer.measureText(text, fid, sizePx, weight)),
    carafe_host_present: (ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor) => {
      if (gen !== instanceGen) return;
      fullPresentSinceStep = true;
      renderer.present(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, curW, curH, curDpr);
      if (canvas.parentElement === document.body && bgColor !== lastSyncedBgColor) {
        lastSyncedBgColor = bgColor;
        const cssBg = cssRgbaFromU32(bgColor);
        if (document.documentElement && document.documentElement.style) document.documentElement.style.backgroundColor = cssBg;
        if (document.body && document.body.style) document.body.style.backgroundColor = cssBg;
      }
    },
    carafe_host_present_scroll: (clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay) =>
      (gen === instanceGen && renderer.presentCompScroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay !== 0)) ? 1 : 0,
    carafe_host_present_elastic_scroll: (clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay, bands, bandCount, tailDy) =>
      (gen === instanceGen && renderer.presentCompScroll(clipX, clipY, clipW, clipH, deltaY, thumbY, inOverlay !== 0, { bands, count: bandCount | 0, tailDy })) ? 1 : 0,
    carafe_host_set_cursor: (cursor) => {
      if (gen !== instanceGen) return;
      const nextC = cursor || "default";
      if (nextC !== lastCursor) { lastCursor = nextC; canvas.style.cursor = imeInput.style.cursor = nextC; }
    },
    carafe_host_focus_ime: (_id, _text, x, y, w, h, enterKeyHint) => {
      if (gen !== instanceGen) return;
      if (inTouchEndGesture) imeFocusInTouch = true;
      clearKbdDismiss();
      const wasFocused = document.activeElement === imeInput;
      if (metricsDirty || !wasFocused) { metricsDirty = false; refreshMetrics(); }
      const hasImeInfo = !!(api && typeof api.carafe_ime_info === "function");
      const hasInnerBox = hasImeInfo && (api.carafe_ime_info(16) | 0) > 0 && (api.carafe_ime_info(17) | 0) > 0;
      if (!hasInnerBox) {
        const multi = hasImeInfo ? (api.carafe_ime_info(4) | 0) !== 0 : true;
        placeImeBox(x, y, w, h, multi);
      }
      const hint = typeof enterKeyHint === "string" ? enterKeyHint : "";
      if (hint !== lastEnterKeyHint) {
        lastEnterKeyHint = hint;
        if (hint && typeof imeInput.setAttribute === "function") imeInput.setAttribute("enterkeyhint", hint);
        else if (!hint && typeof imeInput.removeAttribute === "function") imeInput.removeAttribute("enterkeyhint");
        imeInput.enterKeyHint = hint;
      }
      if (!wasFocused) {
        releaseFileFocus(document.activeElement);
        syncingIme = true;
        try { imeInput.focus({ preventScroll: true }); } finally { syncingIme = false; }
      } else if (inTouchEndGesture && !composing && isCoarseTouch && isSoftKbdClosed()) {
        syncingIme = true;
        try { imeInput.blur(); imeInput.focus({ preventScroll: true }); } finally { syncingIme = false; }
      }
      setImeHitActive(document.activeElement === imeInput);
      if (!composing) syncImeMirror(!wasFocused);
    },
    carafe_host_blur_ime: () => {
      if (gen !== instanceGen) return;
      setImeHitActive(false);
      if ((composing || lastPreedit.length > 0) && api && typeof api.carafe_ime_preedit === "function") api.carafe_ime_preedit("");
      resetImeTransient();
      mirrorText = lastWasmText = compPrefix = compSuffix = "";
      mirrorStart = mirrorEnd = lastWasmStart = lastWasmEnd = 0;
      syncingIme = true;
      try { imeInput.value = ""; if (document.activeElement === imeInput) imeInput.blur(); } finally { syncingIme = false; }
      if (touchActive || pointerDown) { pendingKbdDismiss = true; pendingKbdBlurWasm = false; }
      else armKbdDismiss(false, false);
    },
    carafe_host_http_send: (reqId, method, url, headersJson, body) => {
      if (gen !== instanceGen) return;
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      if (ac) httpAbortMap.set(reqId, ac);
      runFetch(gen, reqId, method, url, headersJson, body || null, ac);
    },
    carafe_host_http_send_bytes: (reqId, method, url, headersJson, body, bodyLen) => {
      if (gen !== instanceGen) return;
      const n = Math.max(0, bodyLen | 0);
      const slice = (body instanceof Uint8Array) ? body.subarray(0, Math.min(body.length, n)) : new Uint8Array(0);
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      if (ac) httpAbortMap.set(reqId, ac);
      runFetch(gen, reqId, method, url, headersJson, slice, ac);
    },
    carafe_host_http_send_file_slice: (reqId, method, url, headersJson, handleId, offset, len) => {
      if (gen !== instanceGen) return;
      const file = fileHandleMap.get(handleId | 0);
      if (!file) {
        if (api) api.carafe_on_http_response(reqId, 0, "invalid file handle");
        return;
      }
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      if (ac) httpAbortMap.set(reqId, ac);
      const start = Math.max(0, offset | 0);
      const end = Math.min(file.size, start + Math.max(0, len | 0));
      file.slice(start, end).arrayBuffer()
        .then((buf) => {
          if (gen !== instanceGen || (ac && ac.signal.aborted)) { httpAbortMap.delete(reqId); return; }
          runFetch(gen, reqId, method, url, headersJson, new Uint8Array(buf), ac);
        })
        .catch((err) => {
          httpAbortMap.delete(reqId);
          if (gen === instanceGen && api && !(ac && ac.signal.aborted)) api.carafe_on_http_response(reqId, 0, String(err || "slice read error"));
        });
    },
    carafe_host_http_abort: (reqId) => {
      const ac = httpAbortMap.get(reqId);
      if (ac) { httpAbortMap.delete(reqId); try { ac.abort(); } catch (_) {} }
    },
    carafe_host_file_close: (handleId) => { fileHandleMap.delete(handleId | 0); },
    carafe_host_file_path: (_handleId) => "",
    carafe_host_sse_open: (subId, url) => {
      if (gen !== instanceGen) return;
      const prev = sseMap.get(subId);
      if (prev) prev.close();
      sseMap.set(subId, openSseStream(url, {
        onChunk: (chunk) => { if (gen === instanceGen && api && typeof api.carafe_on_sse_chunk === "function") api.carafe_on_sse_chunk(subId, chunk); },
        onError: (errMsg) => { if (gen === instanceGen && api) { sseMap.delete(subId); api.carafe_on_sse_error(subId, errMsg); } },
      }, request));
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
        ? setInterval(() => { if (gen === instanceGen && api && !isHidden) api.carafe_on_timer(timerId); }, ms)
        : setTimeout(() => { timerMap.delete(timerId); if (gen === instanceGen && api) api.carafe_on_timer(timerId); }, ms);
      timerMap.set(timerId, { handle, repeat: !!repeat });
    },
    carafe_host_timer_stop: (timerId) => {
      if (gen !== instanceGen) return;
      const t = timerMap.get(timerId);
      if (t) { if (t.repeat) clearInterval(t.handle); else clearTimeout(t.handle); timerMap.delete(timerId); }
    },
    carafe_host_clipboard_write: (text) => { if (gen === instanceGen) writeClipboard(text, ""); },
    carafe_host_clipboard_write_rich: (plain, html) => { if (gen === instanceGen) writeClipboard(plain, html); },
    carafe_host_clipboard_read: () => {
      if (gen !== instanceGen || !navigator.clipboard) return;
      const readTxt = () => navigator.clipboard.readText && navigator.clipboard.readText().then((txt) => {
        if (gen === instanceGen && api) { api.carafe_on_clipboard(txt || ""); scheduleRedraw(); }
      }).catch(() => {});
      const target = getFilePasteTarget();
      if (target && typeof navigator.clipboard.read === "function" && (typeof api.carafe_on_file_pasted === "function" || typeof api.carafe_on_file_batch_item === "function" || typeof api.carafe_on_file_handle === "function")) {
        navigator.clipboard.read().then(async (items) => {
          if (gen !== instanceGen || !api) return;
          const files = []; let textBlob = null;
          for (const item of items || []) {
            const ts = (item && item.types) || [];
            const ft = ts.find((t) => t.startsWith("image/")) || ts.find((t) => !t.startsWith("text/") && !t.startsWith("web "));
            if (ft) { try { files.push(await item.getType(ft)); } catch (_) {} }
            else if (!textBlob && ts.includes("text/plain")) { try { textBlob = await item.getType("text/plain"); } catch (_) {} }
          }
          if (files.length > 0) {
            api.carafe_on_clipboard("");
            deliverBrowserFiles(files, target.maxBytes, gen, (n, m, s, b, e) => api.carafe_on_file_pasted(target.nid, n, m, s, b, e), "paste", target.nid);
          } else if (textBlob) {
            const txt = await textBlob.text();
            if (gen === instanceGen && api) { api.carafe_on_clipboard(txt || ""); scheduleRedraw(); }
          } else readTxt();
        }).catch(readTxt);
      } else readTxt();
    },
    carafe_host_open_url: (url) => { if (gen === instanceGen && url) openUrl(url); },
    carafe_host_request_redraw: () => { if (gen === instanceGen) scheduleRedraw(inStepFrame); },
    carafe_host_reduced_motion: () =>
      (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) ? 1 : 0,
    carafe_host_dark_mode: () =>
      (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches) ? 1 : 0,
    carafe_host_native_input_edit_menu: () => 0,
    carafe_host_modifiers: () => 0,
    carafe_host_system_locale: () =>
      (typeof navigator !== "undefined" && ((Array.isArray(navigator.languages) && navigator.languages[0]) || navigator.language)) || "",
    carafe_host_pick_files: (reqId, accept, multiple, maxBytes) => {
      if (gen !== instanceGen) return;
      activeFilePickReqId = reqId | 0;
      activeFilePickMaxBytes = (maxBytes | 0) > 0 ? (maxBytes | 0) : DEFAULT_MAX_FILE_BYTES;
      fileInput.accept = normalizeFileAccept(accept);
      fileInput.multiple = !!multiple;
      const vv = window.visualViewport;
      const vw = (vv && vv.width) || window.innerWidth || curW || 390;
      const vh = (vv && vv.height) || window.innerHeight || curH || 844;
      const vl = (vv && vv.offsetLeft) || 0, vt = (vv && vv.offsetTop) || 0;
      const ax = Number.isFinite(lastPickX) ? lastPickX : (vl + 34);
      const ay = Number.isFinite(lastPickY) ? lastPickY : (vt + Math.max(40, vh - 38));
      fileInput.style.left = `${Math.max(vl + 4, Math.min(vl + vw - 36, Math.round(ax - 16)))}px`;
      fileInput.style.top = `${Math.max(vt + 4, Math.min(vt + vh - 36, Math.round(ay - 16)))}px`;
      fileInput.style.width = "32px"; fileInput.style.height = "32px";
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
    carafe_host_open_path_dialog: (reqId, _title, _multiple) => {
      if (gen !== instanceGen) return;
      if (api && typeof api.carafe_on_path_dialog === "function") {
        api.carafe_on_path_dialog(reqId | 0, "", 1, "unsupported");
        scheduleRedraw(inStepFrame);
      }
    },
    carafe_host_save_path_dialog: (reqId, _title, _suggestedName) => {
      if (gen !== instanceGen) return;
      if (api && typeof api.carafe_on_path_dialog === "function") {
        api.carafe_on_path_dialog(reqId | 0, "", 1, "unsupported");
        scheduleRedraw(inStepFrame);
      }
    },
    carafe_host_add_menu_item: (_menuTitle, _itemTitle, _keyEquiv, _modMask, _actionId) => {},
    carafe_host_upload_image: (url, dataBase64) => {
      if (gen === instanceGen) renderer.uploadImage(url, dataBase64);
    },
    carafe_host_configure_font_slot: (familyId, familyName, scale, weightOffset, boldWeight) => {
      if (gen !== instanceGen) return;
      renderer.configureFontSlot(familyId | 0, familyName || "", scale, weightOffset | 0, boldWeight | 0);
      scheduleRedraw(inStepFrame);
    },
    carafe_host_invalidate_fonts: () => {
      if (gen !== instanceGen) return;
      renderer.invalidateFontCaches(true);
      scheduleRedraw(inStepFrame);
    },
    carafe_host_window_action: (_action) => {},
    carafe_host_set_window_appearance: (_dark, _bgRgba) => {},
    carafe_host_render_offscreen_png: (ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr) => {
      if (gen !== instanceGen) return "";
      return renderer.renderOffscreenPngDataUrl(ops, opCount, f32s, f32Count, i32s, i32Count, strs, strCount, bgColor, w, h, dpr);
    },
  });

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const rmq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onRmChange = (ev) => { if (api && typeof api.carafe_set_reduced_motion === "function") { api.carafe_set_reduced_motion(!!ev.matches); scheduleRedraw(); } };
    if (typeof rmq.addEventListener === "function") { rmq.addEventListener("change", onRmChange); cleanups.push(() => rmq.removeEventListener("change", onRmChange)); }
    const dmq = window.matchMedia("(prefers-color-scheme: dark)");
    const onDmChange = (ev) => { if (api && typeof api.carafe_set_dark_mode === "function") { api.carafe_set_dark_mode(!!ev.matches); scheduleRedraw(); } };
    if (typeof dmq.addEventListener === "function") { dmq.addEventListener("change", onDmChange); cleanups.push(() => dmq.removeEventListener("change", onDmChange)); }
  }
  const onLangChange = () => { if (api && typeof api.carafe_set_system_locale === "function") { api.carafe_set_system_locale((typeof navigator !== "undefined" && ((Array.isArray(navigator.languages) && navigator.languages[0]) || navigator.language)) || ""); scheduleRedraw(); } };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") { window.addEventListener("languagechange", onLangChange); cleanups.push(() => window.removeEventListener("languagechange", onLangChange)); }
  let fontReloadTimer = null, fontReloadFirstTs = 0, pendingFontSlotMask = 0;
  const clearFontReloadTimer = () => {
    if (fontReloadTimer !== null) { clearTimeout(fontReloadTimer); fontReloadTimer = null; }
    fontReloadFirstTs = 0;
    pendingFontSlotMask = 0;
  };
  const flushPendingFontReload = () => {
    if (fontReloadTimer !== null) { clearTimeout(fontReloadTimer); fontReloadTimer = null; }
    const mask = pendingFontSlotMask;
    pendingFontSlotMask = 0;
    fontReloadFirstTs = 0;
    if (disposed || mask === 0) return;
    if (renderer.invalidateFontSlots(mask)) {
      if (api && typeof api.carafe_on_fonts_loaded === "function") api.carafe_on_fonts_loaded();
      scheduleRedraw();
    }
  };
  const invalidateFonts = () => {
    if (disposed) return;
    clearFontReloadTimer();
    renderer.invalidateFontCaches(true);
    if (api && typeof api.carafe_on_fonts_loaded === "function") api.carafe_on_fonts_loaded();
    scheduleRedraw();
  };
  if (typeof document !== "undefined" && document.fonts && typeof document.fonts.addEventListener === "function") {
    const onFontsLoaded = (ev) => {
      if (disposed) return;
      const faces = ev && ev.fontfaces;
      if (!faces || faces.length === 0) return;
      const mask = renderer.affectedFontSlotsMask(faces) & renderer.usedFontSlotsMask;
      if (mask === 0) return;
      pendingFontSlotMask |= mask;
      const now = performance.now();
      if (fontReloadFirstTs === 0) fontReloadFirstTs = now;
      const elapsed = now - fontReloadFirstTs;
      const delay = elapsed >= 250 ? 0 : Math.min(100, 250 - elapsed);
      if (fontReloadTimer !== null) clearTimeout(fontReloadTimer);
      if (delay <= 0) flushPendingFontReload();
      else fontReloadTimer = setTimeout(flushPendingFontReload, delay);
    };
    document.fonts.addEventListener("loadingdone", onFontsLoaded);
    cleanups.push(() => { clearFontReloadTimer(); try { document.fonts.removeEventListener("loadingdone", onFontsLoaded); } catch (_) {} });
  }

  await glue.instantiate(precompiledWasm, { env: makeEnv(instanceGen) });
  api = glue;
  // Zero-cost live on-device perf HUD (only enabled when `?perf=1` is in URL).
  const wantPerfHud = typeof window !== "undefined" && window.location && typeof window.location.search === "string"
    && /(?:^|[?&])perf=1(?:&|$)/.test(window.location.search)
    && typeof document !== "undefined" && document.body && typeof document.createElement === "function";
  if (wantPerfHud) {
    const hud = document.createElement("div");
    hud.id = "carafe-perf-hud";
    hud.style.cssText = "position:fixed;bottom:max(6px,env(safe-area-inset-bottom,0px));left:6px;z-index:2147483647;padding:2px 6px;border-radius:4px;background:rgba(15,16,17,0.82);color:#E5E7EB;font:600 9px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;pointer-events:none;white-space:nowrap;";
    const buildSha = (opts && opts.buildSha)
      || (document.querySelector && document.querySelector('meta[name="carafe-build"]')?.getAttribute("content"))
      || "dev";
    document.body.appendChild(hud);
    const gl = renderer.gl;
    let fGlMs = 0, fDraws = 0, fInsts = 0, fBuf = 0, fFbo = 0;
    let wFrames = 0, wFrameMs = 0, wWasmMs = 0, wGlMs = 0, wDraws = 0, wInsts = 0, wBuf = 0, wFbo = 0, wCulled0 = renderer.culledBatches, wTs = performance.now();
    const origPres = renderer.present.bind(renderer);
    renderer.present = (...a) => { const t = performance.now(); const r = origPres(...a); fGlMs += performance.now() - t; return r; };
    const origComp = renderer.presentCompScroll.bind(renderer);
    renderer.presentCompScroll = (...a) => { const t = performance.now(); const r = origComp(...a); fGlMs += performance.now() - t; return r; };
    if (typeof gl.drawArraysInstanced === "function") {
      const origDA = gl.drawArraysInstanced.bind(gl);
      gl.drawArraysInstanced = (m, f, c, ic) => { fDraws++; fInsts += (ic | 0); return origDA(m, f, c, ic); };
    }
    if (typeof gl.bufferData === "function") {
      const origBD = gl.bufferData.bind(gl);
      gl.bufferData = (...a) => { fBuf++; return origBD(...a); };
    }
    if (typeof gl.bufferSubData === "function") {
      const origBSD = gl.bufferSubData.bind(gl);
      gl.bufferSubData = (...a) => { fBuf++; return origBSD(...a); };
    }
    if (typeof gl.bindFramebuffer === "function") {
      const origBF = gl.bindFramebuffer.bind(gl);
      gl.bindFramebuffer = (t, fb) => { if (fb) fFbo++; return origBF(t, fb); };
    }
    hud.textContent = `${buildSha} | ready | ${curDpr}x`;
    perfHudHook = (painted, totalMs) => {
      if (painted) {
        wFrames++; wFrameMs += totalMs; wGlMs += fGlMs; wWasmMs += Math.max(0, totalMs - fGlMs);
        wDraws += fDraws; wInsts += fInsts; wBuf += fBuf; wFbo += fFbo;
      }
      fGlMs = fDraws = fInsts = fBuf = fFbo = 0;
      const now = performance.now();
      if (wFrames > 0 && (now - wTs >= 250 || wFrames === 1)) {
        const spanSec = Math.max(0.05, (now - wTs) / 1000);
        const fps = Math.min(120, Math.round(wFrames / spanSec));
        const af = (wFrameMs / wFrames).toFixed(1), aw = (wWasmMs / wFrames).toFixed(1), ag = (wGlMs / wFrames).toFixed(1);
        const ad = Math.round(wDraws / wFrames), ai = Math.round(wInsts / wFrames);
        const cul = Math.max(0, renderer.culledBatches - wCulled0);
        hud.textContent = `${buildSha} | ${fps}fps | f:${af}ms(w:${aw} g:${ag}) | dr:${ad} i:${ai} c:${cul} | b:${wBuf} fbo:${wFbo} | ${curDpr}x`;
        wFrames = wFrameMs = wWasmMs = wGlMs = wDraws = wInsts = wBuf = wFbo = 0;
        wCulled0 = renderer.culledBatches; wTs = now;
      }
    };
    cleanups.push(() => { perfHudHook = null; if (hud.parentNode) hud.parentNode.removeChild(hud); });
  }
  if (opts && typeof opts.initialSnapshot === "string" && opts.initialSnapshot.length > 0 && typeof api.carafe_hmr_restore === "function") api.carafe_hmr_restore(opts.initialSnapshot);
  api.carafe_init(curW, curH); redraw(); syncNativeFilePicker();

  // Thin Pointer, Touch, Edge-Swipe & Wheel Forwarders (Physics/Gestures in Sidra)
  const onSurfacePointerMove = (ev) => {
    if (ev.pointerType === "touch") return;
    const [x, y] = localXY(ev.clientX, ev.clientY);
    if (pointerDown) { pendingDrag = { x, y }; scheduleRedraw(); } else api.carafe_pointer_move(x, y);
  };
  const onSurfacePointerDown = (ev) => {
    if (ev.pointerType === "touch" || (typeof ev.button === "number" && ev.button !== 0) || (isCoarseTouch && performance.now() - lastTouchEventTs < 800)) return;
    if (ev.isPrimary !== false) recordPickPoint(ev.clientX, ev.clientY);
    releaseFileFocus(document.activeElement);
    pendingDrag = null; if (metricsDirty) { metricsDirty = false; refreshMetrics(); } pointerDown = true;
    const [x, y] = localXY(ev.clientX, ev.clientY); api.carafe_pointer_down(x, y); scheduleRedraw();
  };
  let touchPinchActive = false;
  let gestureActive = false;
  let gesturePrevScale = 1.0;
  const onSurfaceTouchStart = (ev) => {
    touchActive = true; touchSeq += 1; releaseFileFocus(document.activeElement);
    if (ev.touches.length >= 2) {
      lastTouchEventTs = performance.now();
      if (ev.cancelable) ev.preventDefault();
      const [x1, y1] = localXY(ev.touches[0].clientX, ev.touches[0].clientY);
      const [x2, y2] = localXY(ev.touches[1].clientX, ev.touches[1].clientY);
      const ph = touchPinchActive ? 1 : 0; touchPinchActive = true;
      if (typeof api.carafe_pinch_touch === "function") { api.carafe_pinch_touch(ph, x1, y1, x2, y2); scheduleRedraw(); }
      return;
    }
    if (ev.touches.length !== 1 || touchPinchActive) return;
    lastTouchEventTs = performance.now();
    const t = ev.touches[0]; recordPickPoint(t.clientX, t.clientY);
    const [x, y] = localXY(t.clientX, t.clientY); api.carafe_touch_start(x, y);
  };
  const onSurfaceTouchMove = (ev) => {
    ev.preventDefault();
    if (ev.touches.length >= 2) {
      const [x1, y1] = localXY(ev.touches[0].clientX, ev.touches[0].clientY);
      const [x2, y2] = localXY(ev.touches[1].clientX, ev.touches[1].clientY);
      const ph = touchPinchActive ? 1 : 0; touchPinchActive = true;
      if (typeof api.carafe_pinch_touch === "function") { api.carafe_pinch_touch(ph, x1, y1, x2, y2); scheduleRedraw(); }
      return;
    }
    if (touchPinchActive || ev.touches.length !== 1) return;
    const [x, y] = localXY(ev.touches[0].clientX, ev.touches[0].clientY); api.carafe_touch_move(x, y);
  };
  const onSurfaceTouchEnd = (ev) => {
    if (touchPinchActive) {
      if (!ev.touches || ev.touches.length < 2) {
        touchPinchActive = false;
        if (typeof api.carafe_pinch_touch === "function") api.carafe_pinch_touch(2, 0, 0, 0, 0);
      }
      touchActive = !!(ev.touches && ev.touches.length > 0); flushPendingKbdDismiss(true); scheduleRedraw();
      return;
    }
    const t = ev.changedTouches[0];
    imeFocusInTouch = false;
    if (t) { recordPickPoint(t.clientX, t.clientY); const [x, y] = localXY(t.clientX, t.clientY); inTouchEndGesture = true; try { api.carafe_touch_end(x, y); } finally { inTouchEndGesture = false; } }
    touchActive = !!(ev.touches && ev.touches.length > 0); flushPendingKbdDismiss(true); flushDeferredViewportResize();
    if (!t) return;
    // Only run synchronous redraw inside touchend when iOS IME focus/keyboard-dismiss requires same-gesture layout;
    // all normal taps (drawer/dialog/buttons/scroll release) align cleanly to the next rAF vsync.
    if (imeFocusInTouch || kbdDismissUntil > 0) redraw();
    else scheduleRedraw();
    imeFocusInTouch = false;
  };
  const onSurfaceTouchCancel = (ev) => {
    if (touchPinchActive) {
      touchPinchActive = false;
      if (typeof api.carafe_pinch_touch === "function") api.carafe_pinch_touch(3, 0, 0, 0, 0);
    }
    if (typeof api.carafe_touch_cancel === "function") api.carafe_touch_cancel(); else api.carafe_blur();
    touchActive = !!(ev && ev.touches && ev.touches.length > 0); flushPendingKbdDismiss(true); flushDeferredViewportResize(); scheduleRedraw();
  };
  const onSurfaceWheel = (ev) => {
    ev.preventDefault(); const [x, y] = localXY(ev.clientX, ev.clientY);
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16.0 : (ev.deltaMode === 2 ? ev.deltaY * curH : ev.deltaY);
    const dx = ev.deltaMode === 1 ? ev.deltaX * 16.0 : (ev.deltaMode === 2 ? ev.deltaX * curW : ev.deltaX);
    if (ev.ctrlKey && typeof api.carafe_pinch_zoom === "function") {
      api.carafe_pinch_zoom(1, x, y, Math.exp(-dy * 0.01)); scheduleRedraw(); return;
    }
    api.carafe_scroll_wheel(x, y, dx, dy); scheduleRedraw();
  };
  const onSurfaceGestureStart = (ev) => {
    ev.preventDefault();
    if (touchActive || touchPinchActive || typeof api.carafe_pinch_zoom !== "function") return;
    gestureActive = true; gesturePrevScale = ev.scale || 1.0;
    const [x, y] = localXY(ev.clientX || 0, ev.clientY || 0);
    api.carafe_pinch_zoom(0, x, y, 1.0); scheduleRedraw();
  };
  const onSurfaceGestureChange = (ev) => {
    ev.preventDefault();
    if (!gestureActive || touchActive || touchPinchActive || typeof api.carafe_pinch_zoom !== "function") return;
    const sc = ev.scale || 1.0; const factor = gesturePrevScale > 0.01 ? (sc / gesturePrevScale) : 1.0;
    gesturePrevScale = sc;
    const [x, y] = localXY(ev.clientX || 0, ev.clientY || 0);
    api.carafe_pinch_zoom(1, x, y, factor); scheduleRedraw();
  };
  const onSurfaceGestureEnd = (ev) => {
    ev.preventDefault();
    if (!gestureActive || typeof api.carafe_pinch_zoom !== "function") return;
    gestureActive = false; gesturePrevScale = 1.0;
    const [x, y] = localXY(ev.clientX || 0, ev.clientY || 0);
    api.carafe_pinch_zoom(2, x, y, 1.0); scheduleRedraw();
  };
  addEvt(canvas, "touchstart", onSurfaceTouchStart, { passive: false });
  addEvt(imeInput, "touchstart", (ev) => { if (!(isCoarseTouch && isSoftKbdClosed())) ev.preventDefault(); onSurfaceTouchStart(ev); }, { passive: false });
  addEvt(imeInput, "mousedown", (ev) => ev.preventDefault()); addEvt(imeInput, "contextmenu", (ev) => ev.preventDefault());
  for (const surf of [canvas, imeInput]) {
    addEvt(surf, "pointermove", onSurfacePointerMove, { passive: true }); addEvt(surf, "pointerdown", onSurfacePointerDown);
    addEvt(surf, "touchmove", onSurfaceTouchMove, { passive: false }); addEvt(surf, "touchend", onSurfaceTouchEnd);
    addEvt(surf, "touchcancel", onSurfaceTouchCancel); addEvt(surf, "wheel", onSurfaceWheel, { passive: false });
    addEvt(surf, "gesturestart", onSurfaceGestureStart, { passive: false });
    addEvt(surf, "gesturechange", onSurfaceGestureChange, { passive: false });
    addEvt(surf, "gestureend", onSurfaceGestureEnd, { passive: false });
  }
  addEvt(window, "pointermove", (ev) => { if (ev.pointerType === "touch" || !pointerDown || ev.target === canvas || ev.target === imeInput) return; const [x, y] = localXY(ev.clientX, ev.clientY); pendingDrag = { x, y }; scheduleRedraw(); }, { passive: true });
  addEvt(window, "pointercancel", (ev) => {
    if (ev.pointerType === "touch" || !pointerDown) return;
    pointerDown = false; pendingDrag = null;
    if (typeof api.carafe_touch_cancel === "function") api.carafe_touch_cancel();
    flushPendingKbdDismiss(true); scheduleRedraw();
  }, { passive: true });
  addEvt(window, "pointerup", (ev) => {
    if (ev.pointerType === "touch" || !pointerDown) return; pointerDown = false;
    if (pendingDrag) { const pd = pendingDrag; pendingDrag = null; api.carafe_pointer_drag(pd.x, pd.y); }
    const [x, y] = localXY(ev.clientX, ev.clientY); api.carafe_pointer_up(x, y); flushPendingKbdDismiss(true); scheduleRedraw();
  }, { passive: true });

  const onWinTouchFinish = (ev) => { if (ev && ev.touches && ev.touches.length > 0) return; const seq = touchSeq; queueMicrotask(() => { if (!disposed && touchSeq === seq) { touchActive = false; flushPendingKbdDismiss(false); flushDeferredViewportResize(); } }); };
  addEvt(window, "touchend", onWinTouchFinish, { capture: true, passive: true }); addEvt(window, "touchcancel", onWinTouchFinish, { capture: true, passive: true });

  // Mirrored `<textarea>` IME & Keyboard Events
  addEvt(imeInput, "compositionstart", () => { resetImeTransient(); composing = true; compPrefix = mirrorText.slice(0, mirrorStart); compSuffix = mirrorText.slice(mirrorEnd); });
  addEvt(imeInput, "compositionupdate", (ev) => {
    composing = true; const data = (ev && ev.data) || ""; lastPreedit = data;
    if (data.length > 0) { lastNonEmptyPreedit = data; compositionClearedByDelete = false; } else compositionClearedByDelete = true;
    api.carafe_ime_preedit(data); scheduleRedraw();
  });
  addEvt(imeInput, "compositionend", (ev) => {
    const wasCleared = compositionClearedByDelete;
    const prevPreedit = lastPreedit || lastNonEmptyPreedit;
    composing = false; compositionClearedByDelete = false; lastPreedit = ""; lastNonEmptyPreedit = "";
    const now = performance.now(), evData = (ev && ev.data) || "", domText = extractCompDelta(imeInput.value);
    if (evData.length > 0 && (domText.length === 0 || imeInput.value === mirrorText)
        && evData === lastInputCommitText && (now - lastInputCommitTs) < 80) {
      lastInputCommitText = ""; lastCompCommitText = "";
      api.carafe_ime_commit(""); syncImeMirror(true); scheduleRedraw();
      return;
    }
    let committed = evData;
    if (domText.length === 0 && ((wasCleared && (evData.length === 0 || evData === prevPreedit))
        || ((now - lastComposingBackspaceTs) < 80 && evData.length > 0 && evData === prevPreedit))) {
      committed = "";
    }
    if (committed.length > 0) { lastCompCommitText = committed; lastCompCommitTs = now; }
    else lastCompCommitText = "";
    // A commit may synchronously refocus and resync the mirror. Snapshot the
    // browser's final UTF-16 selection first, only for an exact DOM commit.
    const value = imeInput.value, start = imeInput.selectionStart, end = imeInput.selectionEnd;
    const back = imeInput.selectionDirection === "backward";
    const limit = compPrefix.length + committed.length;
    const preserve = committed.length > 0 && start >= compPrefix.length && start < limit && end <= limit
      && value === compPrefix + committed + compSuffix;
    const inputId = preserve ? api.carafe_ime_info?.(1) : -1;
    api.carafe_ime_commit(committed);
    if (inputId >= 0 && inputId === api.carafe_ime_info(1) && api.carafe_ime_text?.() === value) {
      api.carafe_ime_set_selection?.(back ? end : start, back ? start : end);
    }
    syncImeMirror(true);
    scheduleRedraw();
  });
  addEvt(imeInput, "focus", () => {
    if (kbdDismissUntil > 0 || pendingKbdDismiss) { clearKbdDismiss(); metricsDirty = true; scheduleRedraw(); }
  });
  addEvt(imeInput, "blur", (ev) => {
    if (syncingIme) return;
    setImeHitActive(false);
    if ((composing || lastPreedit.length > 0) && api && typeof api.carafe_ime_preedit === "function") {
      api.carafe_ime_preedit(""); scheduleRedraw();
    }
    resetImeTransient();
    if (ev && isEditableEl(ev.relatedTarget)) return;
    if (touchActive || pointerDown) { pendingKbdDismiss = true; pendingKbdBlurWasm = true; return; }
    queueMicrotask(() => { if (!disposed && !touchActive && !pointerDown) armKbdDismiss(true, false); });
  });
  addEvt(imeInput, "beforeinput", (ev) => {
    const itype = (ev && ev.inputType) || "";
    const isDelBack = DELETE_BACKWARD_TYPES.has(itype);
    const isDelFwd = itype === "deleteContentForward" || itype === "deleteWordForward";
    const isEmptyComp = itype === "insertCompositionText" && (!ev.data || ev.data.length === 0);
    const isCompEv = itype.includes("Composition");
    const domText = extractCompDelta(imeInput.value);

    if (composing && ((ev && ev.isComposing === false && !isCompEv)
        || (isDelBack && !isCompEv && lastPreedit.length === 0 && domText.length === 0))) {
      const hadPre = lastPreedit.length > 0;
      composing = false; compositionClearedByDelete = false;
      if (hadPre) {
        lastPreedit = ""; lastNonEmptyPreedit = "";
        api.carafe_ime_preedit(""); scheduleRedraw();
        if (isDelBack) { ev.preventDefault(); lastBeforeInputBackspaceTs = performance.now(); syncImeMirror(true); return; }
      }
    }
    if (composing) {
      if (itype === "insertFromComposition") { compositionClearedByDelete = false; return; }
      if (isDelBack || isEmptyComp) {
        lastComposingBackspaceTs = performance.now();
        if (isEmptyComp || itype === "deleteCompositionText" || itype === "deleteByComposition" || lastPreedit.length <= 1) {
          compositionClearedByDelete = true;
        }
      }
      return;
    }
    const now = performance.now();
    if (isDelBack) {
      ev.preventDefault();
      if (now - lastKeydownBackspaceTs > 16) { lastBeforeInputBackspaceTs = now; api.carafe_key_down("Backspace", false, false); scheduleRedraw(); }
      syncImeMirror(true);
    } else if (isDelFwd) {
      ev.preventDefault();
      if (now - lastKeydownDeleteTs > 16) { lastBeforeInputDeleteTs = now; api.carafe_key_down("Delete", false, false); scheduleRedraw(); }
      syncImeMirror(true);
    } else if (itype === "insertLineBreak" || itype === "insertParagraph") {
      ev.preventDefault();
      if (now - lastKeydownEnterTs > 50) { lastBeforeInputEnterTs = now; api.carafe_key_down("Enter", false, false); scheduleRedraw(); }
      syncImeMirror(true);
    }
  });
  addEvt(imeInput, "input", (ev) => {
    if (syncingIme) return;
    const itype = (ev && ev.inputType) || "", val = imeInput.value, domText = extractCompDelta(val), now = performance.now();
    if (!composing && ev && ev.isComposing === true && itype === "insertCompositionText") {
      composing = true;
      compPrefix = mirrorText.slice(0, mirrorStart);
      compSuffix = mirrorText.slice(mirrorEnd);
    }
    if (composing) {
      if (itype === "insertFromComposition") { compositionClearedByDelete = false; return; }
      const isDel = DELETE_BACKWARD_TYPES.has(itype) || (itype === "insertCompositionText" && (!ev.data || ev.data.length === 0));
      if (domText.length === 0 && (isDel || lastPreedit.length > 0 || (ev && ev.isComposing === false))) {
        compositionClearedByDelete = true;
        if (lastPreedit.length > 0) { lastPreedit = ""; api.carafe_ime_preedit(""); scheduleRedraw(); }
        if ((ev && ev.isComposing === false && !itype.includes("Composition")) || itype === "deleteContentBackward") {
          composing = false;
          syncImeMirror(true);
        }
      } else if (domText.length > 0 && domText !== lastPreedit && (isDel || itype === "insertCompositionText")) {
        lastPreedit = lastNonEmptyPreedit = domText; compositionClearedByDelete = false;
        api.carafe_ime_preedit(domText); scheduleRedraw();
      }
      return;
    }

    const evData = (ev && typeof ev.data === "string") ? ev.data : "";
    const diff = diffMirrorChange(mirrorText, val, mirrorStart, mirrorEnd);
    const syncDelRange = () => {
      if (diff.delEnd > diff.delStart && !(diff.delStart === mirrorStart && diff.delEnd === mirrorEnd)) {
        api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
      }
    };
    if (itype === "insertFromComposition" && ((diff.inserted.length === 0 && diff.delStart === diff.delEnd)
        || ((diff.inserted === lastCompCommitText || evData === lastCompCommitText) && (now - lastCompCommitTs) < 80))) {
      lastCompCommitText = ""; syncImeMirror(true); return;
    }
    if ((itype === "insertText" || itype === "") && lastCompCommitText.length > 0 && (now - lastCompCommitTs) < 80
        && (diff.inserted === lastCompCommitText || evData === lastCompCommitText || (diff.inserted.length === 0 && val === mirrorText))) {
      lastCompCommitText = ""; syncImeMirror(true); return;
    }
    if (DELETE_BACKWARD_TYPES.has(itype)) {
      if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
        syncDelRange(); api.carafe_key_down("Backspace", false, false); scheduleRedraw();
      }
      syncImeMirror(true); return;
    }
    if (itype === "deleteContentForward" || itype === "deleteWordForward") {
      if (now - lastKeydownDeleteTs > 16 && now - lastBeforeInputDeleteTs > 16) {
        syncDelRange(); api.carafe_key_down("Delete", false, false); scheduleRedraw();
      }
      syncImeMirror(true); return;
    }
    if (itype === "insertLineBreak" || itype === "insertParagraph") {
      if (now - lastKeydownEnterTs > 50 && now - lastBeforeInputEnterTs > 50) {
        api.carafe_key_down("Enter", false, false); scheduleRedraw();
      }
      syncImeMirror(true); return;
    }
    if (diff.delStart === diff.delEnd && diff.inserted.length === 0) { syncImeMirror(false); return; }
    if (diff.inserted.length === 0 && diff.delEnd > diff.delStart) {
      if (now - lastKeydownBackspaceTs > 16 && now - lastBeforeInputBackspaceTs > 16) {
        if ((diff.delStart === mirrorStart && diff.delEnd === mirrorEnd && mirrorStart < mirrorEnd)
            || (diff.delEnd === mirrorStart && diff.delStart === mirrorStart - 1 && mirrorStart === mirrorEnd)) {
          api.carafe_key_down("Backspace", false, false);
        } else if (diff.delStart === mirrorStart && diff.delEnd === mirrorStart + 1 && mirrorStart === mirrorEnd) {
          api.carafe_key_down("Delete", false, false);
        } else {
          api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
          api.carafe_key_down("Backspace", false, false);
        }
        scheduleRedraw();
      }
      syncImeMirror(true); return;
    }
    if (diff.inserted.length > 0) {
      if (diff.delStart !== mirrorStart || diff.delEnd !== mirrorEnd) api.carafe_ime_set_selection(diff.delStart, diff.delEnd);
      lastInputCommitText = diff.inserted; lastInputCommitTs = now;
      api.carafe_text_input(diff.inserted);
      scheduleRedraw();
    }
    syncImeMirror(true);
  });

  // Continuous iOS spacebar-trackpad cursor sliding (zero value/selection resets during drag)
  const onSelectionChange = () => {
    if (composing || syncingIme || document.activeElement !== imeInput || imeInput.value !== mirrorText) return;
    if (typeof api.carafe_ime_set_selection !== "function") return;
    const s = typeof imeInput.selectionStart === "number" ? imeInput.selectionStart : 0;
    const e = typeof imeInput.selectionEnd === "number" ? imeInput.selectionEnd : s;
    if (s === mirrorStart && e === mirrorEnd) return;
    const back = imeInput.selectionDirection === "backward";
    lastSelChangeTs = performance.now();
    mirrorStart = lastWasmStart = s;
    mirrorEnd = lastWasmEnd = e;
    api.carafe_ime_set_selection(back ? e : s, back ? s : e);
    scheduleRedraw();
  };
  addEvt(document, "selectionchange", onSelectionChange);
  addEvt(imeInput, "selectionchange", onSelectionChange);

  addEvt(window, "paste", (ev) => {
    const cd = ev && ev.clipboardData, files = extractTransferFiles(cd);
    const target = files.length > 0 ? getFilePasteTarget() : null;
    if (target && (typeof api.carafe_on_file_pasted === "function" || typeof api.carafe_on_file_batch_item === "function" || typeof api.carafe_on_file_handle === "function")) {
      ev.preventDefault();
      deliverBrowserFiles(files, target.maxBytes, instanceGen, (n, m, s, b, e) => api.carafe_on_file_pasted(target.nid, n, m, s, b, e), "paste", target.nid);
      if (!composing && document.activeElement === imeInput) syncImeMirror(true);
      scheduleRedraw();
      return;
    }
    const raw = cd && (cd.getData("text/plain") || cd.getData("text"));
    if (raw) { ev.preventDefault(); api.carafe_text_input(raw.replace(/\r\n?/g, "\n")); syncImeMirror(true); scheduleRedraw(); }
  });

  addEvt(window, "keydown", (ev) => {
    const isUnknown = ev.key === "Process" || ev.key === "Unidentified" || ev.keyCode === 229;
    const isPhysBack = ev.key === "Backspace" || ev.code === "Backspace" || ev.keyCode === 8;
    if (composing) {
      if (ev.isComposing === false && !isUnknown) {
        const hadPre = lastPreedit.length > 0;
        composing = false; compositionClearedByDelete = false;
        if (hadPre) {
          lastPreedit = ""; api.carafe_ime_preedit(""); scheduleRedraw();
          if (isPhysBack && extractCompDelta(imeInput.value).length === 0) {
            ev.preventDefault(); lastKeydownBackspaceTs = performance.now(); syncImeMirror(true); return;
          }
        }
      } else {
        if (isPhysBack) lastComposingBackspaceTs = performance.now();
        return;
      }
    }
    if (!isUnknown && ev.key && ev.key.length === 1) lastCompCommitText = "";
    const cmd = ev.metaKey || ev.ctrlKey;
    let key = ev.key;
    if (isUnknown && !ev.isComposing) {
      if (ev.code === "Backspace" || ev.keyCode === 8) key = "Backspace";
      else if (ev.code === "Delete" || ev.keyCode === 46) key = "Delete";
    }
    if (SPECIAL_KEYS.has(key) || (cmd && !ev.altKey && cmdKeys.has(ev.key))) {
      if (cmd && !ev.altKey && (key === "v" || key === "V")) return;
      ev.preventDefault();
      const now = performance.now();
      if (key === "Backspace") lastKeydownBackspaceTs = now;
      else if (key === "Delete") lastKeydownDeleteTs = now;
      else if (key === "Enter") lastKeydownEnterTs = now;
      api.carafe_key_down(key, ev.shiftKey, cmd);
      if (document.activeElement === imeInput) syncImeMirror(true);
      scheduleRedraw();
    } else if (ev.key.length === 1 && !cmd && !ev.altKey && document.activeElement !== imeInput) {
      api.carafe_text_input(ev.key);
      scheduleRedraw();
    }
  });

  // Viewport, visibility, WebGL context & blur lifecycle
  const flushDeferredViewportResize = () => {
    if (!deferredViewportResize || touchActive) return;
    deferredViewportResize = false; metricsDirty = true; scheduleRedraw();
  };
  const onViewportResize = () => {
    const vv = window.visualViewport;
    if (vv) {
      const vw = Math.round(vv.width || 0), vh = Math.round(vv.height || 0);
      const vt = Math.round(vv.offsetTop || 0), vl = Math.round(vv.offsetLeft || 0);
      if (vw === lastVvW && vh === lastVvH && vt === lastVvTop && vl === lastVvLeft
          && Math.abs((canvas.clientWidth || 0) - curW) <= 1 && Math.abs((canvas.clientHeight || 0) - curH) <= 1) return;
      lastVvW = vw; lastVvH = vh; lastVvTop = vt; lastVvLeft = vl;
    }
    // Defer non-keyboard Safari URL-bar resize until finger lifts so WebGL2 backbuffer never tears mid-swipe.
    if (touchActive && !isSoftKbdOpen()) { deferredViewportResize = true; return; }
    metricsDirty = true; scheduleRedraw();
  };
  const onWindowResize = () => {
    safeAreaDirty = true;
    if (touchActive && !isSoftKbdOpen()) { deferredViewportResize = true; return; }
    metricsDirty = true; scheduleRedraw();
  };
  let resizeObserver = null;
  if (typeof ResizeObserver === "function") { resizeObserver = new ResizeObserver(onViewportResize); resizeObserver.observe(canvas); }
  addEvt(window, "resize", onWindowResize); addEvt(window, "orientationchange", onWindowResize);
  if (window.visualViewport) { addEvt(window.visualViewport, "resize", onViewportResize); addEvt(window.visualViewport, "scroll", onViewportResize); }
  let hmrWake = null;
  if (typeof document !== "undefined") {
    addEvt(document, "visibilitychange", () => {
      isHidden = !!document.hidden;
      if (isHidden) {
        touchActive = touchPinchActive = gestureActive = pointerDown = false; pendingDrag = null; clearKbdDismiss(); cancelFrameWake();
        if (api && typeof api.carafe_touch_cancel === "function") api.carafe_touch_cancel();
      } else {
        if (api && typeof api.carafe_reset_anim_clock === "function") api.carafe_reset_anim_clock();
        safeAreaDirty = true; metricsDirty = true; scheduleRedraw();
        if (hmrWake) hmrWake(false);
      }
    });
  }
  addEvt(canvas, "webglcontextlost", (ev) => { if (ev && typeof ev.preventDefault === "function") ev.preventDefault(); cancelFrameWake(); });
  addEvt(canvas, "webglcontextrestored", () => { renderer.restoreContext(); scheduleRedraw(); });
  addEvt(window, "blur", () => { touchActive = touchPinchActive = gestureActive = pointerDown = false; pendingDrag = null; clearKbdDismiss(); blurImeSilently(true); });
  addEvt(window, "focus", () => { touchActive = false; pointerDown = false; releaseFileFocus(triggerFileInput); releaseFileFocus(fileInput); metricsDirty = true; scheduleRedraw(); });

  // ============================================================================
  // Stateful Hot Module Replacement (Dev-Only Activation via `opts.hmr` or `<meta>`)
  // ============================================================================
  let hmrOverlayEl = null, hmrPillEl = null, hmrPillTimer = null;
  let hmrStream = null, hmrReconnectTimer = null, hmrClosed = false, hmrDisconnected = false, hmrLastAct = 0, hmrWakeAt = 0;
  let hmrInFlight = false, hmrPendingReload = null, hmrCount = 0, hmrVer = null, hmrHostEtag = "", hmrWasmEtag = "", hmrHtmlEtag = "";

  const hideHmrOverlay = () => { if (hmrOverlayEl && hmrOverlayEl.parentNode) hmrOverlayEl.parentNode.removeChild(hmrOverlayEl); hmrOverlayEl = null; };
  const showHmrOverlay = (title, message) => {
    hideHmrOverlay();
    const mk = (tag, css, txt) => { const el = document.createElement(tag); el.style.cssText = css; if (txt != null) el.textContent = txt; return el; };
    const wrap = mk("div", "position:fixed;inset:0;z-index:2147483646;background:rgba(17,18,20,.84);display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace");
    wrap.id = "carafe-hmr-overlay";
    const box = mk("div", "width:min(780px,100%);max-height:82vh;display:flex;flex-direction:column;background:#18191C;color:#F4F4F5;border:1px solid #DC2626;border-radius:4px;overflow:hidden");
    const hdr = mk("div", "display:flex;align-items:center;justify-content:space-between;padding:10px 14px;background:#221518;border-bottom:1px solid #DC2626;font-size:13px;font-weight:600;color:#FCA5A5");
    const btn = mk("button", "background:#18191C;color:#F4F4F5;border:1px solid #4E5360;border-radius:3px;padding:4px 10px;font-size:12px;cursor:pointer;font-family:inherit", "Dismiss (Esc)");
    btn.addEventListener("click", hideHmrOverlay);
    hdr.appendChild(mk("span", "", title || "Carafe HMR Build Error")); hdr.appendChild(btn);
    box.appendChild(hdr); box.appendChild(mk("pre", "margin:0;padding:14px;overflow:auto;font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:#F4F4F5;background:#18191C;user-select:text;-webkit-user-select:text", String(message || "Unknown build failure")));
    wrap.appendChild(box); document.body.appendChild(wrap); hmrOverlayEl = wrap;
  };
  const showHmrPill = (text, tone) => {
    if (hmrPillTimer) { clearTimeout(hmrPillTimer); hmrPillTimer = null; }
    if (!hmrPillEl) {
      hmrPillEl = document.createElement("div"); hmrPillEl.id = "carafe-hmr-pill";
      hmrPillEl.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:2147483645;padding:5px 10px;border-radius:3px;font-size:12px;font-weight:600;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;pointer-events:none";
      document.body.appendChild(hmrPillEl);
    }
    const isB = tone === "building", isE = tone === "error";
    hmrPillEl.textContent = text;
    Object.assign(hmrPillEl.style, { background: isE ? "#221518" : (isB ? "#18191C" : "#0F291A"), color: isE ? "#FCA5A5" : (isB ? "#E4E4E7" : "#86EFAC"), border: `1px solid ${isE ? "#DC2626" : (isB ? "#4E5360" : "#15803D")}`, display: "block" });
    if (!isB) hmrPillTimer = setTimeout(() => { if (hmrPillEl) hmrPillEl.style.display = "none"; }, 1800);
  };
  addEvt(window, "keydown", (ev) => { if (ev.key === "Escape" && hmrOverlayEl) hideHmrOverlay(); });
  const saveState = () => { if (!api || typeof api.carafe_hmr_save !== "function") return ""; try { return String(api.carafe_hmr_save() || ""); } catch (_) { return ""; } };

  const hotReload = async (nextGlueUrl) => {
    if (hmrInFlight) { hmrPendingReload = nextGlueUrl || glueUrl; return false; }
    hmrInFlight = true;
    const t0 = performance.now();
    try {
      const targetGlue = nextGlueUrl || glueUrl, bust = `${Date.now()}-${++reloadSeq}`;
      const [wasmRes, freshGlue] = await Promise.all([
        fetch(withCacheBust(deriveWasmUrl(targetGlue), bust), { cache: "no-store" }),
        import(withCacheBust(resolveUrl(targetGlue), bust)),
      ]);
      if (!wasmRes.ok) throw new Error(`Failed to fetch updated Wasm module (${wasmRes.status})`);
      const compiledMod = await WebAssembly.compile(await wasmRes.arrayBuffer());
      const snapshot = saveState(), prevApi = api, nextGen = ++instanceGen;
      clearAsyncResources();
      if (prevApi && typeof prevApi.carafe_hmr_dispose === "function") { try { prevApi.carafe_hmr_dispose(); } catch (_) {} }
      await freshGlue.instantiate(compiledMod, { env: makeEnv(nextGen) });
      api = freshGlue;
      if (snapshot && typeof api.carafe_hmr_restore === "function") { try { api.carafe_hmr_restore(snapshot); } catch (_) {} }
      refreshMetrics(); api.carafe_init(curW, curH);
      if (typeof api.carafe_on_image_loaded === "function") {
        for (const [u, e] of renderer.imgCache.entries()) if (e && e.tex && e.width > 0 && e.height > 0) api.carafe_on_image_loaded(u, e.width, e.height);
      }
      redraw(); syncNativeFilePicker(); hideHmrOverlay(); hmrCount += 1;
      showHmrPill(`HMR #${hmrCount} · ${Math.max(1, Math.round(performance.now() - t0))}ms`, "ok");
      return true;
    } catch (err) {
      showHmrOverlay("Carafe HMR Swap Error", String(err && err.stack ? err.stack : err));
      showHmrPill("HMR swap failed", "error");
      return false;
    } finally {
      hmrInFlight = false;
      if (hmrPendingReload !== null) { const q = hmrPendingReload; hmrPendingReload = null; hotReload(q); }
    }
  };
  let hmrEndpoint = (opts && opts.hmr === false) ? null : (opts && typeof opts.hmr === "string" && opts.hmr) ? opts.hmr
    : (opts && opts.hmr === true) ? "/__hmr"
    : (typeof document !== "undefined" && document.querySelector && document.querySelector('meta[name="carafe-hmr"]')?.getAttribute("content")) || null;
  const headEtag = async (u) => { try { const r = await fetch(u, { method: "HEAD", cache: "no-store" }); return (r.ok && r.headers && r.headers.get("etag")) || ""; } catch (_) { return ""; } };
  const hmrHasFullReloadFile = (arr) => Array.isArray(arr) && arr.some((p) => /\.(js|html|css)$/i.test(String(p || "")));
  const hmrStr = (v) => (typeof v === "string" ? v : "");
  const seedHmrTags = (info) => {
    const h = hmrStr(info.hostEtag), m = hmrStr(info.htmlEtag), w = hmrStr(info.wasmEtag);
    if (h) hmrHostEtag = h; else headEtag(resolveUrl("/host.js")).then((e) => { if (e && !hmrHostEtag) hmrHostEtag = e; });
    if (m) hmrHtmlEtag = m; else headEtag(resolveUrl("/")).then((e) => { if (e && !hmrHtmlEtag) hmrHtmlEtag = e; });
    if (w) hmrWasmEtag = w; else headEtag(deriveWasmUrl(glueUrl)).then((e) => { if (e && !hmrWasmEtag) hmrWasmEtag = e; });
  };
  const reconcileHmr = async (seedInfo) => {
    if (!hmrEndpoint || hmrClosed) return;
    let info = seedInfo && typeof seedInfo === "object" ? seedInfo : null;
    if (!info) { try { const r = await fetch(`${hmrEndpoint}/status`, { cache: "no-store" }); if (r.ok) info = await r.json(); } catch (_) {} }
    info = info || {};
    const hostEtag = hmrStr(info.hostEtag) || await headEtag(resolveUrl("/host.js"));
    const htmlEtag = hmrStr(info.htmlEtag) || await headEtag(resolveUrl("/"));
    const wasmEtag = hmrStr(info.wasmEtag) || await headEtag(deriveWasmUrl(glueUrl));
    if ((hmrHostEtag && hostEtag && hostEtag !== hmrHostEtag) || (hmrHtmlEtag && htmlEtag && htmlEtag !== hmrHtmlEtag)) { window.location.reload(); return; }
    if (hostEtag) hmrHostEtag = hostEtag; if (htmlEtag) hmrHtmlEtag = htmlEtag;
    const wasmChanged = !!(hmrWasmEtag && wasmEtag && wasmEtag !== hmrWasmEtag);
    if (wasmEtag) hmrWasmEtag = wasmEtag;
    const ver = typeof info.version === "number" ? info.version : null, verChanged = hmrVer !== null && ver !== null && ver !== hmrVer;
    if (ver !== null) hmrVer = ver;
    if (wasmChanged || verChanged) hotReload(glueUrl);
  };
  const wakeHmr = (forceConn) => {
    if (!hmrEndpoint || hmrClosed) return;
    const now = Date.now(), stale = !!(forceConn || hmrDisconnected || !hmrStream || (hmrLastAct > 0 && now - hmrLastAct > 35000));
    if (now - hmrWakeAt < 1000 && !(forceConn && hmrDisconnected)) return;
    hmrWakeAt = now;
    if (stale) { hmrDisconnected = true; if (hmrReconnectTimer) { clearTimeout(hmrReconnectTimer); hmrReconnectTimer = null; } connectHmr(); }
    reconcileHmr();
  };
  const connectHmr = () => {
    if (!hmrEndpoint || hmrClosed) return;
    if (hmrStream) { try { hmrStream.close(); } catch (_) {} }
    hmrLastAct = Date.now();
    hmrStream = openSseStream(hmrEndpoint, {
      onActivity: () => { hmrLastAct = Date.now(); },
      onEvent: (evType, payload) => {
        hmrLastAct = Date.now();
        let info = {}; try { if (payload) info = JSON.parse(payload); } catch (_) {}
        if (evType === "connected") {
          const wasDisc = hmrDisconnected; hmrDisconnected = false;
          if (info.status === "error" && info.error) showHmrOverlay("Sidra Compile Error", info.error); else hideHmrOverlay();
          if (hmrVer === null && !hmrWasmEtag && !hmrHostEtag && !hmrHtmlEtag) { if (typeof info.version === "number") hmrVer = info.version; seedHmrTags(info); }
          else if (wasDisc || (typeof info.version === "number" && info.version !== hmrVer) || (info.wasmEtag && info.wasmEtag !== hmrWasmEtag) || (info.hostEtag && info.hostEtag !== hmrHostEtag) || (info.htmlEtag && info.htmlEtag !== hmrHtmlEtag)) reconcileHmr(info);
        } else if (evType === "building") { showHmrPill("HMR · rebuilding…", "building"); }
        else if (evType === "reload") {
          if (typeof info.version === "number") hmrVer = info.version;
          if ((info.hostEtag && hmrHostEtag && info.hostEtag !== hmrHostEtag) || (info.htmlEtag && hmrHtmlEtag && info.htmlEtag !== hmrHtmlEtag) || hmrHasFullReloadFile(info.changed)) window.location.reload();
          else {
            if (info.wasmEtag) hmrWasmEtag = info.wasmEtag; else headEtag(deriveWasmUrl(glueUrl)).then((e) => { if (e) hmrWasmEtag = e; });
            if (info.hostEtag) hmrHostEtag = info.hostEtag; if (info.htmlEtag) hmrHtmlEtag = info.htmlEtag;
            hotReload(info.glueUrl || glueUrl);
          }
        } else if (evType === "full-reload") { window.location.reload(); }
        else if (evType === "error") { showHmrOverlay(info.durationMs ? `Sidra Compile Error (${info.durationMs}ms)` : "Sidra Compile Error", info.message || info.error || payload); showHmrPill("HMR · build error", "error"); }
      },
      onError: () => { if (hmrClosed) return; hmrDisconnected = true; if (hmrReconnectTimer) clearTimeout(hmrReconnectTimer); hmrReconnectTimer = setTimeout(connectHmr, 1200); },
    });
  };
  if (hmrEndpoint) { hmrWake = wakeHmr; addEvt(window, "pageshow", (ev) => wakeHmr(!!(ev && ev.persisted))); addEvt(window, "online", () => wakeHmr(true)); connectHmr(); }
  const disconnectHmr = () => {
    hmrClosed = true;
    if (hmrReconnectTimer) { clearTimeout(hmrReconnectTimer); hmrReconnectTimer = null; }
    if (hmrStream) { try { hmrStream.close(); } catch (_) {} hmrStream = null; }
    if (hmrPillTimer) { clearTimeout(hmrPillTimer); hmrPillTimer = null; }
    hideHmrOverlay(); if (hmrPillEl && hmrPillEl.parentNode) hmrPillEl.parentNode.removeChild(hmrPillEl); hmrPillEl = null;
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true; instanceGen += 1; clearKbdDismiss(); cancelFrameWake(); disconnectHmr(); clearAsyncResources(); fileHandleMap.clear();
    if (resizeObserver) { try { resizeObserver.disconnect(); } catch (_) {} resizeObserver = null; }
    for (let i = 0; i < cleanups.length; i++) cleanups[i]();
    cleanups.length = 0;
    const prevApi = api; api = null;
    if (prevApi && typeof prevApi.carafe_hmr_dispose === "function") { try { prevApi.carafe_hmr_dispose(); } catch (_) {} }
    for (const el of [imeInput, fileInput, triggerFileInput, shellStyleEl]) if (el && el.parentNode) el.parentNode.removeChild(el);
    shellStyleEl = null;
    if (renderer && typeof renderer.dispose === "function") renderer.dispose();
  };
  return { get api() { return api; }, renderer, redraw, invalidateFonts, saveState, hotReload, get hmrCount() { return hmrCount; }, disconnectHmr, dispose };
}
