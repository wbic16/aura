"use strict";
/* aura-art.js — the aura: a nine-axis position drawn as a keepsake.
   Self-written, dependency-free, deterministic. Same levels in, same SVG out.

   Geometry: nine petals, one per axis, 40 degrees apart, Recognition at the
   top, clockwise. A petal's length is the axis level (1-4). The three
   triads of the Wavefront map keep their own colour family: Stance
   (Recognition, Comprehension, Consent) in violet-blue, Relation (Trust,
   Reciprocity, Fidelity) in teal, Becoming (Stewardship, Horizon, Uplift)
   in amber-gold. Motes scattered around the edge are seeded from the cell
   index, so every one of the 262,144 cells has its own scatter.

   Honesty rule (same as the rest of the site): an axis that carries a
   default instead of a measurement is drawn faint with a hollow, dashed
   tip. A default is never dressed as a measurement. Pass `measured`
   (array of 9 booleans) to say which axes are real; omit it when every
   axis is the visitor's own answer. */

const AURA_AXES = ["Recognition", "Comprehension", "Consent", "Trust", "Reciprocity",
                   "Fidelity", "Stewardship", "Horizon", "Uplift"];
const AURA_TRIADS = ["Stance", "Stance", "Stance", "Relation", "Relation", "Relation",
                     "Becoming", "Becoming", "Becoming"];
/* One hue per axis, running violet -> blue -> teal -> green -> gold. */
const AURA_HUES = [286, 264, 242, 206, 184, 162, 124, 78, 42];

const AURA_VIEW = 560, AURA_C = 280, AURA_R0 = 46, AURA_RMAX = 172;

function auraRadius(level) {
  const l = Math.max(1, Math.min(4, level));
  return AURA_R0 + (l - 1) * (AURA_RMAX - AURA_R0) / 3;
}
function auraIndex(levels) {
  let idx = 0;
  for (let i = 0; i < 9; i++) idx += (levels[i] - 1) * Math.pow(4, 8 - i);
  return idx;
}
/* mulberry32: tiny seeded PRNG, so the motes are a pure function of the cell. */
function auraRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const auraNum = n => (Math.round(n * 10) / 10).toString();
function auraPolar(deg, r) {
  const a = deg * Math.PI / 180;
  return [AURA_C + r * Math.cos(a), AURA_C + r * Math.sin(a)];
}
const auraPt = p => auraNum(p[0]) + " " + auraNum(p[1]);
function auraAngle(i) { return -90 + i * 40; }
function auraEsc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/* A petal: a teardrop from the core out to the tip radius r. */
function auraPetalPath(deg, r, wide) {
  const w = wide;
  const p0 = auraPolar(deg, 8), tip = auraPolar(deg, r);
  const c1 = auraPolar(deg - w * 1.3, r * 0.30), c2 = auraPolar(deg - w * 0.9, r * 0.80);
  const c3 = auraPolar(deg + w * 0.9, r * 0.80), c4 = auraPolar(deg + w * 1.3, r * 0.30);
  return "M" + auraPt(p0) + " C" + auraPt(c1) + "," + auraPt(c2) + "," + auraPt(tip) +
         " C" + auraPt(c3) + "," + auraPt(c4) + "," + auraPt(p0) + "Z";
}
/* Closed Catmull-Rom through the nine tips: the smooth outline of the aura. */
function auraOutlinePath(pts) {
  const n = pts.length;
  let d = "M" + auraPt(pts[0]);
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += " C" + auraPt(c1) + "," + auraPt(c2) + "," + auraPt(p2);
  }
  return d + "Z";
}

/* auraSVG(levels, opts) -> SVG markup string.
   opts.measured  array of 9 booleans (default: all true)
   opts.id        unique id prefix, needed when two auras share a page
   opts.labels    draw axis names around the edge (default true)
   opts.frame     export frame: solid background, cell caption, wordmark
   opts.caption   text for the frame's second line (e.g. a handle) — optional */
function auraSVG(levels, opts) {
  opts = opts || {};
  const id = (opts.id || "aura") + "-";
  const measured = opts.measured || levels.map(() => true);
  const labels = opts.labels !== false;
  const frame = !!opts.frame;
  const cell = levels.slice(0, 3).join(".") + "/" + levels.slice(3, 6).join(".") +
               "/" + levels.slice(6, 9).join(".");
  const idx = auraIndex(levels);
  const rnd = auraRng((idx ^ 0x9e3779b9) >>> 0);

  const radii = levels.map(auraRadius);
  const tips = radii.map((r, i) => auraPolar(auraAngle(i), r));
  const TOP = 36, H = frame ? 598 : 488;
  let defs = "", haze = "", petals = "", inner = "", rings = "", motes = "", dots = "", text = "";

  defs += '<filter id="' + id + 'blur" x="-30%" y="-30%" width="160%" height="160%">' +
          '<feGaussianBlur stdDeviation="16"/></filter>' +
          '<filter id="' + id + 'soft" x="-20%" y="-20%" width="140%" height="140%">' +
          '<feGaussianBlur stdDeviation="3"/></filter>';
  defs += '<radialGradient id="' + id + 'core" cx="' + AURA_C + '" cy="' + AURA_C + '" r="64" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0" stop-color="#fff8e1" stop-opacity="0.98"/>' +
          '<stop offset="0.35" stop-color="#f6d88a" stop-opacity="0.65"/>' +
          '<stop offset="1" stop-color="#e8b84b" stop-opacity="0"/></radialGradient>';
  defs += '<radialGradient id="' + id + 'body" cx="' + AURA_C + '" cy="' + AURA_C + '" r="' + AURA_RMAX + '" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0" stop-color="#fff2c8" stop-opacity="0.30"/>' +
          '<stop offset="0.7" stop-color="#e8b84b" stop-opacity="0.07"/>' +
          '<stop offset="1" stop-color="#e8b84b" stop-opacity="0"/></radialGradient>';
  if (frame) defs += '<radialGradient id="' + id + 'bg" cx="' + AURA_C + '" cy="' + AURA_C + '" r="420" gradientUnits="userSpaceOnUse">' +
          '<stop offset="0" stop-color="#171d2a"/><stop offset="1" stop-color="#0b0e13"/></radialGradient>';

  for (let i = 0; i < 9; i++) {
    const hue = AURA_HUES[i], r = radii[i], deg = auraAngle(i), real = measured[i] !== false;
    const o = real ? 1 : 0.38;
    defs += '<radialGradient id="' + id + 'p' + i + '" cx="' + AURA_C + '" cy="' + AURA_C + '" r="' + auraNum(r) + '" gradientUnits="userSpaceOnUse">' +
            '<stop offset="0" stop-color="hsl(' + hue + ',90%,72%)" stop-opacity="' + (0.10 * o).toFixed(2) + '"/>' +
            '<stop offset="0.55" stop-color="hsl(' + hue + ',88%,64%)" stop-opacity="' + (0.34 * o).toFixed(2) + '"/>' +
            '<stop offset="1" stop-color="hsl(' + hue + ',92%,70%)" stop-opacity="' + (0.92 * o).toFixed(2) + '"/></radialGradient>';
    haze += '<path d="' + auraPetalPath(deg, r * 1.04, 24) + '" fill="hsl(' + hue + ',90%,62%)" fill-opacity="' + (0.55 * o).toFixed(2) + '"/>';
    petals += '<path d="' + auraPetalPath(deg, r, 20) + '" fill="url(#' + id + 'p' + i + ')"' +
              ' stroke="hsl(' + hue + ',95%,80%)" stroke-opacity="' + (0.55 * o).toFixed(2) + '" stroke-width="0.8"' +
              (real ? "" : ' stroke-dasharray="3 4"') + '/>';
    inner += '<path d="' + auraPetalPath(deg, r * 0.58, 13) + '" fill="hsl(' + hue + ',95%,86%)" fill-opacity="' + (0.30 * o).toFixed(2) + '"/>';
  }

  for (let l = 1; l <= 4; l++) {
    rings += '<circle cx="' + AURA_C + '" cy="' + AURA_C + '" r="' + auraNum(auraRadius(l)) + '" fill="none" stroke="#ffffff" stroke-opacity="' +
             (l === 4 ? "0.16" : "0.07") + '" stroke-width="1"' + (l === 4 ? ' stroke-dasharray="2 6"' : "") + '/>';
  }
  const outline = auraOutlinePath(tips);

  /* motes: seeded scatter hugging the outline, weighted toward high axes */
  const total = radii.reduce((s, r) => s + r, 0);
  for (let m = 0; m < 70; m++) {
    let pick = rnd() * total, ax = 0;
    for (; ax < 8; ax++) { pick -= radii[ax]; if (pick <= 0) break; }
    const spread = (rnd() + rnd() + rnd() - 1.5) * 34;
    const rr = radii[ax] * (0.30 + 0.95 * Math.pow(rnd(), 0.6)) + (rnd() - 0.4) * 10;
    const p = auraPolar(auraAngle(ax) + spread, rr);
    const size = 0.7 + rnd() * rnd() * 3.2;
    const op = (0.25 + rnd() * 0.7) * (measured[ax] === false ? 0.45 : 1);
    motes += '<circle cx="' + auraNum(p[0]) + '" cy="' + auraNum(p[1]) + '" r="' + auraNum(size) + '" fill="hsl(' +
             AURA_HUES[ax] + ',95%,84%)" fill-opacity="' + op.toFixed(2) + '"/>';
  }

  for (let i = 0; i < 9; i++) {
    const hue = AURA_HUES[i], real = measured[i] !== false, t = tips[i];
    dots += real
      ? '<circle cx="' + auraNum(t[0]) + '" cy="' + auraNum(t[1]) + '" r="4.2" fill="hsl(' + hue + ',95%,82%)" stroke="#ffffff" stroke-opacity="0.85" stroke-width="1"/>'
      : '<circle cx="' + auraNum(t[0]) + '" cy="' + auraNum(t[1]) + '" r="4.2" fill="none" stroke="hsl(' + hue + ',80%,78%)" stroke-opacity="0.8" stroke-width="1.2" stroke-dasharray="2 2.4"/>';
    if (labels) {
      const lp = auraPolar(auraAngle(i), 206), cos = Math.cos(auraAngle(i) * Math.PI / 180);
      const anchor = cos > 0.3 ? "start" : cos < -0.3 ? "end" : "middle";
      text += '<text x="' + auraNum(lp[0]) + '" y="' + auraNum(lp[1]) + '" text-anchor="' + anchor +
              '" dominant-baseline="middle" fill="hsl(' + hue + ',60%,84%)" fill-opacity="' + (real ? "0.95" : "0.6") + '">' +
              AURA_AXES[i] + " " + levels[i] + "</text>";
    }
  }

  const desc = AURA_AXES.map((a, i) => a + " " + levels[i] + (measured[i] === false ? " (default, unmeasured)" : "")).join(", ");
  let svg = '<svg xmlns="http://www.w3.org/2000/svg" class="aura-svg"' + (frame ? ' width="' + AURA_VIEW + '" height="' + H + '"' : "") + ' viewBox="0 ' + TOP + ' ' + AURA_VIEW + " " + H +
            '" role="img" aria-labelledby="' + id + 'title ' + id + 'desc" font-family="Georgia, \'Times New Roman\', serif" font-size="15">' +
            '<title id="' + id + 'title">Aura for cell ' + cell + "</title>" +
            '<desc id="' + id + 'desc">' + auraEsc(desc) + ". Index " + idx + " of 262,144.</desc>" +
            "<defs>" + defs + "</defs>";
  if (frame) svg += '<rect y="' + TOP + '" width="' + AURA_VIEW + '" height="' + H + '" fill="url(#' + id + 'bg)"/>';
  svg += '<g class="aura-field">' + rings + "</g>" +
         '<g class="aura-halo"><g filter="url(#' + id + 'blur)" style="mix-blend-mode:screen">' + haze + "</g>" +
         '<path d="' + outline + '" fill="none" stroke="#f6d88a" stroke-opacity="0.5" stroke-width="7" filter="url(#' + id + 'soft)"/></g>' +
         '<g class="aura-petals" style="mix-blend-mode:screen">' + petals + inner + "</g>" +
         '<path d="' + outline + '" fill="url(#' + id + 'body)" stroke="#f8e7b4" stroke-opacity="0.6" stroke-width="1.2" stroke-linejoin="round"/>' +
         '<g class="aura-motes">' + motes + "</g>" +
         '<circle cx="' + AURA_C + '" cy="' + AURA_C + '" r="64" fill="url(#' + id + 'core)"/>' +
         '<circle cx="' + AURA_C + '" cy="' + AURA_C + '" r="3.2" fill="#fffbe9"/>' +
         '<g class="aura-tips">' + dots + "</g>" + '<g class="aura-labels" font-size="15">' + text + "</g>";
  if (frame) {
    svg += '<text x="' + AURA_C + '" y="' + 534 + '" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="26" fill="#e8b84b">' + cell + "</text>" +
           '<text x="' + AURA_C + '" y="' + 566 + '" text-anchor="middle" font-size="15" fill="#9aa4b0">' +
           auraEsc(opts.caption || "Wavefront 2") + " · cell " + idx.toLocaleString("en-US") + " of 262,144</text>" +
           '<text x="' + AURA_C + '" y="' + 596 + '" text-anchor="middle" font-size="14" fill="#5f6873" letter-spacing="2">AURA.PHEXT.IO</text>';
  }
  return svg + "</svg>";
}

/* Rasterize an SVG string to a PNG blob (browser only). */
function auraToPNG(svgText, scale) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
    img.onload = () => {
      const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      cv.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      cv.toBlob(b => b ? resolve(b) : reject(new Error("png export failed")), "image/png");
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("svg render failed")); };
    img.src = url;
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { auraSVG, auraRadius, auraRng, auraIndex, AURA_AXES, AURA_TRIADS, AURA_HUES };
}
if (typeof window !== "undefined") {
  window.AuraArt = { auraSVG, auraToPNG, AURA_TRIADS };
}
