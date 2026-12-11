"use strict";
/* aura.phext.io — the Wavefront map.
   Loaded only by map.html. Pure core (exported for tests) + browser wiring.

   Layout: the 4^9 = 262,144 cells of the field sit on a 512 x 512 grid as a
   quadtree. Axis i (Recognition first) contributes one base-4 digit, which
   picks a quadrant at depth i+1: level 1 top-left, 2 top-right, 3 bottom-left,
   4 bottom-right. Zooming in is therefore walking the axes in order. Nothing
   here is random and nothing is baked: people are read from /api/placements
   each time the page opens (and on Reload, and whenever someone approves or
   withdraws).

   Opt-in: /api/placements returns only people who signed in and approved
   being shown (handle, name, class, region, nine levels, evidence flags).
   The map never counts, hints at or draws anyone else. SHOW_REGIONS can
   switch region display off. */

const MAP_AXES = ["Recognition", "Comprehension", "Consent", "Trust", "Reciprocity",
                  "Fidelity", "Stewardship", "Horizon", "Uplift"];
const FIELD = 512;
const SHOW_REGIONS = true;
const REGION_HUE = { open_water: 200, hearth: 42, shoals: 330, mixed: 270 };
const REGION_NAME = { open_water: "Open water", hearth: "Hearth", shoals: "Shoals", mixed: "Mixed" };

/* ── pure core ─────────────────────────────────────────────────── */
function levelsToXY(levels) {
  let x = 0, y = 0;
  for (let i = 0; i < 9; i++) {
    const d = levels[i] - 1, bit = 8 - i;
    x |= (d & 1) << bit; y |= (d >> 1) << bit;
  }
  return { x, y };
}
function xyToLevels(x, y) {
  const out = [];
  for (let i = 0; i < 9; i++) {
    const bit = 8 - i;
    out.push((((x >> bit) & 1) | (((y >> bit) & 1) << 1)) + 1);
  }
  return out;
}
function cellStr(l) {
  return l.slice(0, 3).join(".") + "/" + l.slice(3, 6).join(".") + "/" + l.slice(6, 9).join(".");
}
function cellIndex(l) {
  let idx = 0;
  for (let i = 0; i < 9; i++) idx += (l[i] - 1) * Math.pow(4, 8 - i);
  return idx;
}
/* "3.3.3/3.3.3/2.2.2" or "333333222" -> [3,3,3,3,3,3,2,2,2], else null */
function parseCell(s) {
  const t = String(s || "").trim().replace(/[^0-9]/g, "");
  if (t.length !== 9) return null;
  const l = t.split("").map(Number);
  return l.every(v => v >= 1 && v <= 4) ? l : null;
}
function groupByCell(members) {
  const g = new Map();
  members.forEach(m => {
    let e = g.get(m.cell);
    if (!e) { e = { cell: m.cell, levels: m.levels.slice(), members: [] }; g.set(m.cell, e); }
    e.members.push(m);
  });
  g.forEach(e => {
    const regs = new Set(e.members.map(m => m.region_original));
    e.region = regs.size === 1 ? [...regs][0] : "mixed";
    e.count = e.members.length;
  });
  return g;
}
/* levels the member evidenced vs defaulted, per axis (true = measured) */
function measuredFlags(m) {
  return MAP_AXES.map(a => !String((m.score_sources || {})[a] || "").startsWith("default-unmeasured"));
}
/* filter: { axes: [0|1..4 x9], regions: {open_water:true,...} } */
function groupMatches(group, filter) {
  if (!filter) return true;
  if (filter.axes && !filter.axes.every((v, i) => !v || group.levels[i] === v)) return false;
  if (filter.regions && filter.regions[group.region] === false) return false;
  return true;
}
function searchMembers(members, q, limit) {
  const t = String(q || "").trim().toLowerCase().replace(/^@+/, "");
  if (!t) return [];
  const out = [];
  for (const m of members) {
    const h = m.handle.toLowerCase().replace(/^@/, ""), n = String(m.name || "").toLowerCase();
    const score = h === t ? 0 : h.startsWith(t) ? 1 : n.startsWith(t) ? 2 : (h.includes(t) || n.includes(t)) ? 3 : -1;
    if (score >= 0) out.push({ m, score });
  }
  out.sort((a, b) => a.score - b.score || (a.m.handle < b.m.handle ? -1 : 1));
  return out.slice(0, limit || 8).map(o => o.m);
}
function parseHash(h) {
  const out = {};
  String(h || "").replace(/^#/, "").split("&").forEach(p => {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1));
  });
  return out;
}
/* view: { s: px per cell, ox, oy: field coords (cells) at the canvas' top-left } */
function clampView(v, w, h) {
  const min = Math.min(w, h) / FIELD * 0.92, max = 96;
  v.s = Math.max(min, Math.min(max, v.s));
  const vw = w / v.s, vh = h / v.s, pad = 0.15;
  v.ox = vw >= FIELD * (1 + pad) ? (FIELD - vw) / 2 : Math.max(-vw * pad, Math.min(FIELD - vw * (1 - pad), v.ox));
  v.oy = vh >= FIELD * (1 + pad) ? (FIELD - vh) / 2 : Math.max(-vh * pad, Math.min(FIELD - vh * (1 - pad), v.oy));
  return v;
}
function zoomAt(v, px, py, factor, w, h) {
  const wx = v.ox + px / v.s, wy = v.oy + py / v.s;
  v.s *= factor; clampView(v, w, h);
  v.ox = wx - px / v.s; v.oy = wy - py / v.s;
  return clampView(v, w, h);
}
function centerOn(v, cx, cy, s, w, h) {
  v.s = s; v.ox = cx - w / s / 2; v.oy = cy - h / s / 2;
  return clampView(v, w, h);
}
function fitBox(v, x0, y0, x1, y1, w, h, pad) {
  const bw = Math.max(1, x1 - x0 + 1), bh = Math.max(1, y1 - y0 + 1);
  const s = Math.min(w / (bw * (1 + (pad || 0.3))), h / (bh * (1 + (pad || 0.3))));
  return centerOn(v, (x0 + x1 + 1) / 2, (y0 + y1 + 1) / 2, s, w, h);
}
/* which axis is being split at this zoom: the smallest quadrant block that is
   still at least 90 px wide (null when zoomed out past the first split) */
function splitAxis(s) {
  for (let i = 8; i >= 0; i--) if (Math.pow(2, 8 - i) * s >= 90) return i;
  return null;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { MAP_AXES, FIELD, levelsToXY, xyToLevels, cellStr, cellIndex, parseCell, groupByCell,
                     measuredFlags, groupMatches, searchMembers, parseHash, clampView, zoomAt,
                     centerOn, fitBox, splitAxis };
}

/* ── browser wiring ─────────────────────────────────────────────── */
if (typeof document !== "undefined") {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const reduceMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let MEMBERS = [], GROUPS = new Map(), META = {};
  const state = { view: { s: 1, ox: 0, oy: 0 }, sel: null, hover: null, q: "", shown: 40,
                  filter: { axes: new Array(9).fill(0), regions: { open_water: true, hearth: true, shoals: true, mixed: true } },
                  hits: null };
  const cv = $("map"), ctx = cv.getContext("2d");
  let W = 0, H = 0, dpr = 1, raf = 0;

  const hsl = (h, s, l, a) => "hsla(" + h + "," + s + "%," + l + "%," + (a == null ? 1 : a) + ")";
  const regionHue = r => REGION_HUE[SHOW_REGIONS ? r : "open_water"] || 200;

  function resize() {
    const r = cv.getBoundingClientRect();
    dpr = Math.min(3, window.devicePixelRatio || 1);
    W = Math.max(200, r.width); H = Math.max(200, r.height);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    clampView(state.view, W, H); schedule();
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }

  /* The whole-field view is the starting point and the Fit button's target. */
  function fitField() { centerOn(state.view, FIELD / 2, FIELD / 2, Math.min(W, H) / FIELD * 0.96, W, H); }
  function fitWavefront1() {
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    GROUPS.forEach(g => { const p = levelsToXY(g.levels); x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); });
    if (x1 < 0) return fitField();
    fitBox(state.view, x0, y0, x1, y1, W, H, 0.35);
  }
  function animateTo(target) {
    if (reduceMotion()) { Object.assign(state.view, target); clampView(state.view, W, H); schedule(); return; }
    const from = Object.assign({}, state.view), t0 = performance.now(), dur = 420;
    (function step(t) {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      /* interpolate scale in log space so zoom feels even */
      state.view.s = Math.exp(Math.log(from.s) + (Math.log(target.s) - Math.log(from.s)) * e);
      state.view.ox = from.ox + (target.ox - from.ox) * e; state.view.oy = from.oy + (target.oy - from.oy) * e;
      clampView(state.view, W, H); schedule();
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }
  function flyToCell(levels, minScale) {
    const p = levelsToXY(levels), v = { s: 1, ox: 0, oy: 0 };
    centerOn(v, p.x + 0.5, p.y + 0.5, Math.max(state.view.s, minScale || 28), W, H);
    animateTo(v);
  }

  /* ── drawing ── */
  function draw() {
    const v = state.view, s = v.s;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const fx0 = -v.ox * s, fy0 = -v.oy * s, fw = FIELD * s;
    const g = ctx.createLinearGradient(fx0, fy0, fx0 + fw, fy0 + fw);
    g.addColorStop(0, "#0d121a"); g.addColorStop(1, "#10151f");
    ctx.fillStyle = g; ctx.fillRect(fx0, fy0, fw, fw);
    ctx.strokeStyle = "#2a3342"; ctx.lineWidth = 1; ctx.strokeRect(fx0 + .5, fy0 + .5, fw, fw);

    /* quadrant grid: a block level is drawn once its blocks are >= 16 px */
    const wx0 = Math.max(0, Math.floor(v.ox)), wy0 = Math.max(0, Math.floor(v.oy));
    const wx1 = Math.min(FIELD, Math.ceil(v.ox + W / s)), wy1 = Math.min(FIELD, Math.ceil(v.oy + H / s));
    for (let i = 0; i < 9; i++) {
      const B = Math.pow(2, 8 - i), px = B * s;
      if (px < 16) continue;
      const a = Math.min(0.34, 0.05 + px / 1400) * (i === 0 ? 1.6 : 1);
      ctx.strokeStyle = "rgba(150,170,205," + a.toFixed(3) + ")"; ctx.lineWidth = i < 2 ? 1.4 : 1;
      ctx.beginPath();
      for (let x = Math.ceil(wx0 / B) * B; x <= wx1; x += B) { const sx = Math.round((x - v.ox) * s) + .5; ctx.moveTo(sx, Math.max(0, fy0)); ctx.lineTo(sx, Math.min(H, fy0 + fw)); }
      for (let y = Math.ceil(wy0 / B) * B; y <= wy1; y += B) { const sy = Math.round((y - v.oy) * s) + .5; ctx.moveTo(Math.max(0, fx0), sy); ctx.lineTo(Math.min(W, fx0 + fw), sy); }
      ctx.stroke();
    }
    /* the axis being split right now, labelled at each quadrant's centre */
    const ax = splitAxis(s);
    if (ax !== null) {
      const B = Math.pow(2, 8 - ax);
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const bpx = B * s, fs = Math.max(10, Math.min(24, bpx / 12));
      ctx.font = fs + "px Georgia, serif";
      const nm = bpx < 170 ? MAP_AXES[ax].slice(0, 4) + "." : MAP_AXES[ax];
      for (let by = Math.floor(wy0 / B); by * B < wy1; by++) for (let bx = Math.floor(wx0 / B); bx * B < wx1; bx++) {
        const lvl = 1 + (((bx & 1)) | ((by & 1) << 1));
        const sx = (bx * B + B / 2 - v.ox) * s, sy = (by * B + B / 2 - v.oy) * s;
        if (sx < -80 || sy < -30 || sx > W + 80 || sy > H + 30) continue;
        ctx.fillStyle = "rgba(190,205,230,0.16)";
        ctx.fillText(nm + " " + lvl, sx, sy);
      }
      ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
    }

    /* occupied cells */
    const f = state.filter, hits = state.hits;
    GROUPS.forEach(gr => {
      const p = levelsToXY(gr.levels), cx = (p.x + .5 - v.ox) * s, cy = (p.y + .5 - v.oy) * s;
      const r = Math.max(s * 0.46, Math.min(s * 0.46 + 3, 3.2 + Math.log2(gr.count + 1) * 1.5));
      if (cx < -r - 20 || cy < -r - 20 || cx > W + r + 20 || cy > H + r + 20) return;
      const on = groupMatches(gr, f) && (!hits || hits.has(gr.cell));
      const hue = regionHue(gr.region), al = on ? 1 : 0.14;
      const og = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 2.4);
      og.addColorStop(0, hsl(hue, 90, 78, 0.95 * al)); og.addColorStop(0.35, hsl(hue, 85, 62, 0.55 * al)); og.addColorStop(1, hsl(hue, 80, 55, 0));
      ctx.fillStyle = og; ctx.beginPath(); ctx.arc(cx, cy, r * 2.4, 0, 6.2832); ctx.fill();
      ctx.fillStyle = hsl(hue, 95, 88, al); ctx.beginPath(); ctx.arc(cx, cy, Math.max(1.6, r * 0.38), 0, 6.2832); ctx.fill();
      if (s >= 30 && on) {                       /* nine-spoke glyph: the aura in miniature */
        for (let i = 0; i < 9; i++) {
          const a = (-90 + i * 40) * Math.PI / 180, len = s * (0.1 + 0.075 * gr.levels[i]);
          ctx.strokeStyle = "hsla(" + (286 - i * 30) + ",90%,75%,.85)"; ctx.lineWidth = Math.max(1, s / 22);
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + len * Math.cos(a), cy + len * Math.sin(a)); ctx.stroke();
        }
      }
      if (s >= 22 && gr.count > 1 && on) {
        ctx.fillStyle = "#e6e9ee"; ctx.font = "bold " + Math.min(16, s / 3) + "px ui-monospace, Menlo, monospace";
        ctx.textAlign = "center"; ctx.fillText(String(gr.count), cx, cy + s * 0.46 + Math.min(16, s / 3) + 2); ctx.textAlign = "start";
      }
    });

    /* hover + selection */
    const ring = (c, col, w) => {
      const p = levelsToXY(c), x = (p.x - v.ox) * s, y = (p.y - v.oy) * s, z = Math.max(s, 9), d = (z - s) / 2;
      ctx.strokeStyle = col; ctx.lineWidth = w; ctx.strokeRect(x - d, y - d, z, z);
    };
    if (state.hover && !(state.sel && cellStr(state.sel) === cellStr(state.hover))) ring(state.hover, "rgba(255,255,255,.55)", 1.2);
    if (state.sel) { ring(state.sel, "#f2cd72", 2); }

    /* HUD */
    const hud = $("hud");
    hud.textContent = ax === null ? "Whole field · zoom in to split by axis"
      : "Splitting by " + MAP_AXES[ax] + " (axis " + (ax + 1) + " of 9) · " + (s >= 10 ? s.toFixed(0) : s.toFixed(1)) + " px per cell";
  }

  /* ── pointer / keyboard ── */
  const pts = new Map(); let drag = null, pinch = 0, moved = 0;
  const local = e => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const cellAt = (px, py) => {
    const wx = Math.floor(state.view.ox + px / state.view.s), wy = Math.floor(state.view.oy + py / state.view.s);
    return (wx < 0 || wy < 0 || wx >= FIELD || wy >= FIELD) ? null : xyToLevels(wx, wy);
  };
  cv.addEventListener("pointerdown", e => {
    cv.setPointerCapture(e.pointerId); const p = local(e); pts.set(e.pointerId, p);
    drag = { x: p.x, y: p.y, ox: state.view.ox, oy: state.view.oy }; moved = 0;
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
    cv.classList.add("dragging");
  });
  cv.addEventListener("pointermove", e => {
    const p = local(e);
    if (!pts.has(e.pointerId)) { state.hover = cellAt(p.x, p.y); schedule(); return; }
    pts.set(e.pointerId, p);
    if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0) zoomAt(state.view, (a.x + b.x) / 2, (a.y + b.y) / 2, d / pinch, W, H);
      pinch = d; moved = 99; schedule(); return;
    }
    if (!drag) return;
    const dx = p.x - drag.x, dy = p.y - drag.y; moved = Math.max(moved, Math.hypot(dx, dy));
    if (moved > 5) { state.view.ox = drag.ox - dx / state.view.s; state.view.oy = drag.oy - dy / state.view.s; clampView(state.view, W, H); schedule(); }
  });
  const endPointer = e => {
    const p = local(e), wasTap = pts.size === 1 && moved <= 5;
    pts.delete(e.pointerId); if (pts.size < 2) pinch = 0;
    if (pts.size === 0) { cv.classList.remove("dragging"); drag = null; }
    if (wasTap && e.type === "pointerup") { const c = cellAt(p.x, p.y); if (c) selectCell(c, false); }
  };
  cv.addEventListener("pointerup", endPointer); cv.addEventListener("pointercancel", endPointer);
  cv.addEventListener("pointerleave", () => { state.hover = null; schedule(); });
  cv.addEventListener("wheel", e => {
    e.preventDefault(); const p = local(e);
    zoomAt(state.view, p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), W, H); schedule();
  }, { passive: false });
  cv.addEventListener("dblclick", e => { const p = local(e); zoomAt(state.view, p.x, p.y, 2, W, H); schedule(); });
  cv.addEventListener("keydown", e => {
    const v = state.view, k = e.key, step = 60 / v.s;
    if (k === "ArrowLeft") v.ox -= step; else if (k === "ArrowRight") v.ox += step;
    else if (k === "ArrowUp") v.oy -= step; else if (k === "ArrowDown") v.oy += step;
    else if (k === "+" || k === "=") zoomAt(v, W / 2, H / 2, 1.5, W, H);
    else if (k === "-" || k === "_") zoomAt(v, W / 2, H / 2, 1 / 1.5, W, H);
    else if (k === "0") fitField();
    else if (k === "Enter" || k === " ") { const c = cellAt(W / 2, H / 2); if (c) selectCell(c, false); }
    else return;
    e.preventDefault(); clampView(v, W, H); schedule();
  });
  $("zin").addEventListener("click", () => { zoomAt(state.view, W / 2, H / 2, 1.8, W, H); schedule(); });
  $("zout").addEventListener("click", () => { zoomAt(state.view, W / 2, H / 2, 1 / 1.8, W, H); schedule(); });
  $("zfit").addEventListener("click", () => { const v = { s: 1, ox: 0, oy: 0 }; centerOn(v, FIELD / 2, FIELD / 2, Math.min(W, H) / FIELD * 0.96, W, H); animateTo(v); });
  $("zw1").addEventListener("click", () => { const v = Object.assign({}, state.view); const save = Object.assign({}, state.view); fitWavefront1(); const t = Object.assign({}, state.view); Object.assign(state.view, save); animateTo(t); });

  /* ── selection and detail panel ── */
  function selectCell(levels, fly) {
    state.sel = levels.slice(); state.shown = 40;
    if (fly) flyToCell(levels);
    try { history.replaceState(null, "", "#cell=" + encodeURIComponent(cellStr(levels))); } catch (e) { /* file:// etc. */ }
    renderDetail(); schedule();
    document.querySelectorAll("#cells button").forEach(b => { b.setAttribute("aria-current", b.dataset.cell === cellStr(levels) ? "true" : "false"); });
  }
  function renderDetail() {
    const l = state.sel; if (!l) return;
    const cell = cellStr(l), gr = GROUPS.get(cell), idx = cellIndex(l);
    const members = gr ? gr.members : [];
    const measured = members.length
      ? MAP_AXES.map((a, i) => members.some(m => measuredFlags(m)[i])) : null;
    let h = "<h2 id='detail-h'>" + (gr ? "A Wavefront 1 cell" : "Frontier") + "</h2>" +
      "<p class='cell'>" + cell + "</p>" +
      "<p class='note'>Cell index " + idx.toLocaleString() + " of 262,144" +
      (gr && SHOW_REGIONS ? " · <span class='tag " + gr.region + "'>" + REGION_NAME[gr.region] + "</span>" : "") + "</p>";
    h += "<div class='aura-wrap' style='max-width:22rem'>" + AuraArt.auraSVG(l, { id: "aura-map", measured: measured }) + "</div>";
    if (measured && measured.some(v => !v)) h += "<p class='aura-key'>Faint petals with hollow, dashed tips: no account here has a measured value on that axis — a default, never a measurement.</p>";
    h += gr
      ? "<p><strong>" + gr.count + "</strong> " + (gr.count === 1 ? "person who has" : "people who have") + " approved being shown " + (gr.count === 1 ? "stands" : "stand") + " here. Sharing a cell means sharing a stance — nothing more, and nothing less.</p>"
      : "<p><strong>Frontier.</strong> No one is shown in this cell. People appear on the map only after they sign in and approve it. Wavefront 2 chooses: <a href='./#probe'>see your own aura</a>, and step in only if you want to.</p>";
    h += "<div class='row'><button type='button' class='secondary' id='d-zoom'>Zoom to cell</button>" +
         "<button type='button' class='secondary' id='d-copy'>Copy link to this cell</button></div><p class='note' id='d-msg' role='status'></p>";
    h += "<h3>Walk the field</h3><div class='stepper'>";
    MAP_AXES.forEach((a, i) => {
      h += "<div><span>" + a + "</span><span><button type='button' class='secondary' data-step='" + i + ":-1' aria-label='" + a + " down'" + (l[i] <= 1 ? " disabled" : "") + ">−</button> <b>" + l[i] +
           "</b> <button type='button' class='secondary' data-step='" + i + ":1' aria-label='" + a + " up'" + (l[i] >= 4 ? " disabled" : "") + ">+</button></span></div>";
    });
    h += "</div>";
    if (gr) {
      h += "<h3>Placed here</h3><ul class='members'>";
      gr.members.slice(0, state.shown).forEach(m => {
        h += "<li><span class='h'>" + esc(m.handle) + "</span><span class='m'>" + esc(m.name) + " · " + esc(m.class_) + "</span>" +
             (SHOW_REGIONS ? "<span class='tag " + esc(m.region_original) + "'>" + esc(REGION_NAME[m.region_original] || m.region_original) + "</span>" : "") + "</li>";
      });
      h += "</ul>";
      if (gr.count > state.shown) h += "<button type='button' class='secondary' id='d-more'>Show " + Math.min(40, gr.count - state.shown) + " more of " + (gr.count - state.shown) + "</button>";
      h += "<p class='note'>Shown because each person signed in and approved it. They can withdraw at any time.</p>";
    }
    h += "<h3>Cells with people shown</h3><div class='cells' id='cells'>" + cellButtons() + "</div>";
    $("detail").innerHTML = h;
    $("d-zoom").addEventListener("click", () => flyToCell(l, 40));
    $("d-copy").addEventListener("click", () => {
      const url = location.href.split("#")[0] + "#cell=" + encodeURIComponent(cell);
      const done = ok => { $("d-msg").textContent = ok ? "Link copied." : "Copy failed — the address bar has the link."; };
      (navigator.clipboard ? navigator.clipboard.writeText(url).then(() => done(true), () => done(false)) : done(false));
    });
    $("detail").querySelectorAll("[data-step]").forEach(b => b.addEventListener("click", () => {
      const [i, d] = b.dataset.step.split(":").map(Number), n = state.sel.slice();
      n[i] = Math.max(1, Math.min(4, n[i] + d)); selectCell(n, true);
    }));
    const more = $("d-more"); if (more) more.addEventListener("click", () => { state.shown += 40; renderDetail(); });
    wireCellButtons();
  }
  function cellButtons() {
    const cur = state.sel ? cellStr(state.sel) : "";
    return [...GROUPS.values()].sort((a, b) => b.count - a.count || (a.cell < b.cell ? -1 : 1)).map(g =>
      "<button type='button' data-cell='" + g.cell + "' aria-current='" + (g.cell === cur) + "'>" + g.cell + "<small>" + g.count + "</small></button>").join("");
  }
  function wireCellButtons() {
    document.querySelectorAll("#cells button").forEach(b => b.addEventListener("click", () => selectCell(parseCell(b.dataset.cell), true)));
  }

  /* ── search, filters ── */
  function runSearch(ev) {
    if (ev) ev.preventDefault();
    const q = $("q").value, out = $("search-out"); state.q = q;
    const c = parseCell(q);
    if (c && /[0-9]/.test(q) && q.replace(/[^0-9]/g, "").length === 9) { selectCell(c, true); out.innerHTML = ""; state.hits = null; schedule(); return; }
    const res = searchMembers(MEMBERS, q, 8);
    state.hits = res.length ? new Set(res.map(m => m.cell)) : (q.trim() ? new Set() : null);
    if (!q.trim()) { out.innerHTML = ""; schedule(); return; }
    out.innerHTML = res.length
      ? res.map(m => "<li><button type='button' data-cell='" + esc(m.cell) + "'>" + esc(m.handle) + " <span class='m'>" + esc(m.cell) + "</span></button></li>").join("")
      : "<li class='note'>No one shown matches “" + esc(q.trim()) + "”.</li>";
    out.querySelectorAll("button").forEach(b => b.addEventListener("click", () => selectCell(parseCell(b.dataset.cell), true)));
    schedule();
  }
  $("search-form").addEventListener("submit", runSearch);
  $("q").addEventListener("input", () => { if (!$("q").value.trim()) { state.hits = null; $("search-out").innerHTML = ""; schedule(); } });

  ["open_water", "hearth", "shoals"].forEach(r => {
    const b = $("chip-" + r);
    if (!SHOW_REGIONS) { b.hidden = true; return; }
    b.addEventListener("click", () => {
      const on = b.getAttribute("aria-pressed") !== "true";
      b.setAttribute("aria-pressed", String(on)); state.filter.regions[r] = on; if (r === "open_water") state.filter.regions.mixed = on; schedule(); updateStatus();
    });
  });
  const axg = $("axgrid");
  axg.innerHTML = MAP_AXES.map((a, i) => "<label>" + a + "<select data-ax='" + i + "'><option value='0'>Any</option>" +
    [1, 2, 3, 4].map(n => "<option value='" + n + "'>Level " + n + "</option>").join("") + "</select></label>").join("");
  axg.querySelectorAll("select").forEach(sel => sel.addEventListener("change", () => { state.filter.axes[Number(sel.dataset.ax)] = Number(sel.value); schedule(); updateStatus(); }));
  $("axclear").addEventListener("click", () => { state.filter.axes.fill(0); axg.querySelectorAll("select").forEach(s => { s.value = "0"; }); schedule(); updateStatus(); });

  $("wander").addEventListener("click", () => {
    for (let t = 0; t < 2000; t++) {
      const l = xyToLevels(Math.floor(Math.random() * FIELD), Math.floor(Math.random() * FIELD));
      if (!GROUPS.has(cellStr(l))) { selectCell(l, true); return; }
    }
  });

  function updateStatus() {
    const f = state.filter, anyAxis = f.axes.some(Boolean);
    let n = 0, c = 0;
    GROUPS.forEach(g => { if (groupMatches(g, f)) { n += g.count; c++; } });
    const t = META.loaded ? META.loaded.toLocaleTimeString() : "";
    $("status").innerHTML = "<strong>" + MEMBERS.length + "</strong> " + (MEMBERS.length === 1 ? "person has" : "people have") +
      " approved being shown, read live from <code>/api/placements</code> at " + esc(t) + ". " +
      (anyAxis || Object.values(f.regions).some(v => !v) ? "<strong>" + n + "</strong> shown in " + c + " cell" + (c === 1 ? "" : "s") + " match your filters. " : "") +
      "<button type='button' class='secondary' id='reload' style='min-height:32px;padding:0 .7rem;font-size:.85rem'>Reload data</button>";
    $("reload").addEventListener("click", load);
  }

  /* ── data (live: fetched when the page opens, revalidated on Reload) ── */
  function load() {
    $("status").textContent = "Loading the map…";
    return fetch("api/placements", { cache: "no-store" })
      .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(d => {
        MEMBERS = d.members || []; GROUPS = groupByCell(MEMBERS);
        META = { loaded: new Date(), field: d.field, generated_by: d.generated_by };
        updateStatus(); $("cells").innerHTML = cellButtons(); wireCellButtons();
        if (state.sel) renderDetail();
        schedule();
      })
      .catch(err => { $("status").innerHTML = "<span class='msg'>Couldn't load the map data (" + esc(err.message) +
        "). Check your connection and <button type='button' class='secondary' id='retry' style='min-height:32px;padding:0 .7rem'>try again</button>.</span>";
        $("retry").addEventListener("click", load); });
  }

  function applyHash() {
    const h = parseHash(location.hash), c = parseCell(h.cell);
    if (c) selectCell(c, true);
    else if (h.q) { $("q").value = h.q; runSearch(); const m = searchMembers(MEMBERS, h.q, 1)[0]; if (m) selectCell(m.levels, true); }
  }
  window.addEventListener("hashchange", applyHash);
  window.addEventListener("aura:consent-changed", () => { load(); });
  window.addEventListener("resize", resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe(cv);

  window.addEventListener("DOMContentLoaded", () => {
    resize(); fitField(); schedule();
    load().then(() => { applyHash(); if (!state.sel) { const v = { s: 1, ox: 0, oy: 0 }; fitWavefront1(); const t = Object.assign({}, state.view); fitField(); animateTo(t); } });
  });
}
