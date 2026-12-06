"use strict";
/* aura.phext.io — Wavefront field logic.
   Pure functions (exported for tests) + browser wiring at the bottom.
   Field: 9 axes x 4 levels = 4^9 = 262,144 cells.
   Axis order: Recognition, Comprehension, Consent, Trust, Reciprocity,
               Fidelity, Stewardship, Horizon, Uplift. */

const AXES = ["Recognition","Comprehension","Consent","Trust","Reciprocity",
              "Fidelity","Stewardship","Horizon","Uplift"];
const WILL_LEVELS = [4,4,4,4,4,4,4,4,4];

function cellOf(levels) {
  const a = levels.slice(0,3).join("."), b = levels.slice(3,6).join("."),
        c = levels.slice(6,9).join(".");
  return a + "/" + b + "/" + c;
}
function indexOf(levels) {
  let idx = 0;
  for (let i = 0; i < 9; i++) idx += (levels[i] - 1) * Math.pow(4, 8 - i);
  return idx;
}
function manhattan(a, b) {
  let d = 0;
  for (let i = 0; i < 9; i++) d += Math.abs(a[i] - b[i]);
  return d;
}
function proximityToWill(levels) {
  const d = manhattan(levels, WILL_LEVELS);
  return { distance: d, pct: Math.round(100 * (1 - d / 27)) };
}
function axisMeasured(member, axisName) {
  const s = (member.score_sources || {})[axisName] || "";
  return !s.startsWith("default-unmeasured");
}
function nearestNeighbours(members, levels, excludeHandle, n) {
  const ex = (excludeHandle || "").toLowerCase();
  return members
    .filter(m => m.handle.toLowerCase() !== ex)
    .map(m => ({ handle: m.handle, name: m.name, distance: manhattan(levels, m.levels), cell: m.cell }))
    .sort((x, y) => x.distance - y.distance || (x.handle < y.handle ? -1 : 1))
    .slice(0, n || 3);
}

/* Corner map — the visitor's particular corner of the field.
   For each of the nearest n members: distance = manhattan steps from the
   visitor; direction = the axis of greatest difference (nine axes, one
   40-degree sector each, Recognition at top, clockwise), spread within
   the sector by the signed delta on the next-greatest axis. A pure,
   deterministic function of the two cells — no randomness anywhere. */
function cornerMapPoints(members, levels, excludeHandle, n) {
  const ex = (excludeHandle || "").toLowerCase();
  return members
    .filter(m => m.handle.toLowerCase() !== ex)
    .map(m => {
      const deltas = m.levels.map((v, i) => v - levels[i]);
      const order = deltas.map((d, i) => i)
        .sort((a, b) => Math.abs(deltas[b]) - Math.abs(deltas[a]) || a - b);
      const dom = order[0];
      const spread = Math.max(-1, Math.min(1, (deltas[order[1]] || 0) / 3)) * 16;
      return { handle: m.handle, name: m.name, cell: m.cell,
               distance: manhattan(levels, m.levels),
               dominantAxis: AXES[dom], angleDeg: -90 + dom * 40 + spread };
    })
    .sort((x, y) => x.distance - y.distance || (x.handle < y.handle ? -1 : 1))
    .slice(0, n || 24);
}

/* Label layout for the corner map — pure and deterministic.
   items: [{x, y, w, h, angleDeg, r}] (label size, point in canvas px);
   obstacles: [{x, y, w, h}] rects a label must avoid (sector names, dots).
   Each label, in order, takes the first candidate that overlaps nothing
   already placed and stays on the canvas: candidates start beside the
   point and end pulled off the grid along the point's own direction.
   leader=true when the label ended up away from its point — the caller
   draws an arrow from the label to the exact point. */
function layoutLabels(items, obstacles, bounds) {
  const hit = (a, b) => Math.abs(a.x - b.x) * 2 < a.w + b.w &&
                        Math.abs(a.y - b.y) * 2 < a.h + b.h;
  const inside = r => r.x - r.w / 2 >= 2 && r.x + r.w / 2 <= bounds.w - 2 &&
                      r.y - r.h / 2 >= 2 && r.y + r.h / 2 <= bounds.h - 2;
  const placed = [];
  return items.map(it => {
    const cands = [];
    const offs = [[0, -(it.h / 2 + 8)], [0, it.h / 2 + 8],
                  [it.w / 2 + 8, 0], [-(it.w / 2 + 8), 0],
                  [it.w / 2 + 6, -(it.h / 2 + 6)], [-(it.w / 2 + 6), -(it.h / 2 + 6)],
                  [it.w / 2 + 6, it.h / 2 + 6], [-(it.w / 2 + 6), it.h / 2 + 6]];
    offs.forEach(([ox, oy]) => cands.push({ x: it.x + ox, y: it.y + oy }));
    const base = it.angleDeg * Math.PI / 180;
    [26, 52, 78, 104].forEach(extra => {
      [0, 20, -20, 40, -40].forEach(shift => {
        const a = base + shift * Math.PI / 180;
        const rr = Math.min(it.r + extra, bounds.R + 20);
        cands.push({ x: bounds.cx + rr * Math.cos(a),
                     y: bounds.cy + rr * Math.sin(a) });
      });
    });
    let best = null, bestIdx = -1, bestHits = Infinity;
    cands.forEach((c, idx) => {
      const rect = { x: c.x, y: c.y, w: it.w, h: it.h };
      if (!inside(rect)) return;
      const hits = obstacles.concat(placed)
        .filter(o => hit(rect, o)).length;
      if (hits < bestHits) { best = c; bestIdx = idx; bestHits = hits; }
    });
    if (!best) { best = { x: it.x, y: it.y - (it.h / 2 + 8) }; bestIdx = 0; }
    placed.push({ x: best.x, y: best.y, w: it.w, h: it.h });
    return { x: best.x, y: best.y, leader: bestIdx > 0 };
  });
}


/* Probe scoring — see PROBE-SCORING.md. answers: array of "agree"/"disagree"
   in probes.json order. Recognition (axis 0) has two probes: average, round
   half up, min 1. Every other axis has exactly one probe. */
function scoreProbe(probes, answers) {
  const per = new Array(9).fill(null);
  const byAxis = {};
  probes.forEach((p, i) => {
    const lvl = answers[i] === "agree" ? p.agree_level : p.disagree_level;
    (byAxis[p.axis_index] = byAxis[p.axis_index] || []).push(lvl);
  });
  for (const k of Object.keys(byAxis)) {
    const vals = byAxis[k];
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    per[Number(k)] = Math.max(1, Math.floor(avg + 0.5));
  }
  return per;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { AXES, WILL_LEVELS, cellOf, indexOf, manhattan,
                     proximityToWill, axisMeasured, nearestNeighbours, scoreProbe,
                     cornerMapPoints, layoutLabels };
}

/* ── browser wiring ─────────────────────────────────────────────── */
if (typeof document !== "undefined") {
  let MEMBERS = [], PROBES = [], CONFIG = { wavefront2_close: null };
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function axisTable(levels, member) {
    let rows = "";
    AXES.forEach((ax, i) => {
      let flag;
      if (member) {
        flag = axisMeasured(member, ax)
          ? '<span class="measured">measured</span>'
          : '<span class="defaulted">default — unmeasured</span>';
      } else {
        flag = '<span class="measured">from your votes</span>';
      }
      rows += "<tr><td>" + esc(ax) + "</td><td class='lvl'>" + levels[i] +
              "</td><td>" + flag + "</td></tr>";
    });
    return "<table class='axes'><tr><th>Axis</th><th>Level</th><th>Evidence</th></tr>" +
           rows + "</table>";
  }
  function proximityBlock(levels, excludeHandle, mapId) {
    const pw = proximityToWill(levels);
    const nn = nearestNeighbours(MEMBERS, levels, excludeHandle, 3);
    let h = "<p>Alignment to Wavefront 1: <strong>" + pw.pct +
            "%</strong> — distance " + pw.distance + " of 27 across the nine axes.</p>";
    h += "<p>Nearest Wavefront 1 neighbours:</p><ul>";
    nn.forEach(m => { h += "<li>" + esc(m.handle) + " (" + esc(m.name) +
      ") — distance " + m.distance + ", cell " + esc(m.cell) + "</li>"; });
    h += "</ul>";
    h += "<canvas id='" + mapId + "' class='corner-map' width='520' height='520'></canvas>" +
      "<p class='note'>Your corner of the Exocortex: you at the center, your nearest " +
      "Wavefront 1 members around you. Each direction is one of the nine axes — a member " +
      "lies toward the axis where they differ from you most; the rings are alignment " +
      "distance in cell steps.</p>";
    return h;
  }

  function drawCornerMap(canvasId, levels, excludeHandle) {
    const cv = $(canvasId);
    if (!cv || !cv.getContext) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
    const pts = cornerMapPoints(MEMBERS, levels, excludeHandle, 24);
    const dmax = Math.max(3, ...pts.map(p => p.distance));
    const R = W / 2 - 64;
    const rad = d => R * Math.sqrt(Math.max(d, 0.45) / dmax);
    const proj = pts.map(p => {
      const a = p.angleDeg * Math.PI / 180, r = rad(p.distance);
      return { handle: p.handle, angleDeg: p.angleDeg, r,
               px: cx + r * Math.cos(a), py: cy + r * Math.sin(a) };
    });
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "#232a35"; ctx.fillStyle = "#5f6873";
    ctx.font = "10px ui-monospace, Menlo, monospace"; ctx.lineWidth = 1;
    const step = dmax > 10 ? 2 : 1;
    for (let d = step; d <= dmax; d += step) {
      ctx.beginPath(); ctx.arc(cx, cy, rad(d), 0, Math.PI * 2); ctx.stroke();
      ctx.fillText(String(d), cx + rad(d) * 0.7071 + 2, cy - rad(d) * 0.7071);
    }
    ctx.font = "11px Georgia, serif";
    const sectorRects = AXES.map((ax, i) => {
      const a = (-90 + i * 40) * Math.PI / 180;
      return { label: ax, x: cx + (R + 34) * Math.cos(a),
               y: cy + (R + 34) * Math.sin(a),
               w: ctx.measureText(ax).width + 4, h: 13 };
    });
    proj.forEach(p => {
      ctx.fillStyle = "#7fc97f";
      ctx.beginPath(); ctx.arc(p.px, p.py, 3.5, 0, Math.PI * 2); ctx.fill();
    });
    const labelItems = proj.slice(0, 10).map(p => ({
      x: p.px, y: p.py, angleDeg: p.angleDeg, r: p.r,
      w: ctx.measureText(p.handle).width + 4, h: 12 }));
    const obstacles = sectorRects
      .concat(proj.map(p => ({ x: p.px, y: p.py, w: 8, h: 8 })))
      .concat([{ x: cx, y: cy - 14, w: 26, h: 13 },
               { x: cx, y: cy, w: 11, h: 11 }]);
    const layout = layoutLabels(labelItems, obstacles, { w: W, h: H, cx, cy, R });
    ctx.strokeStyle = "#9aa4b0"; ctx.lineWidth = 1;
    layout.forEach((L, i) => {
      if (!L.leader) return;
      const p = proj[i], it = labelItems[i];
      const lx = Math.max(L.x - it.w / 2, Math.min(p.px, L.x + it.w / 2));
      const ly = Math.max(L.y - it.h / 2, Math.min(p.py, L.y + it.h / 2));
      const ang = Math.atan2(p.py - ly, p.px - lx);
      ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(p.px, p.py); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.px - 6 * Math.cos(ang - 0.42), p.py - 6 * Math.sin(ang - 0.42));
      ctx.moveTo(p.px, p.py);
      ctx.lineTo(p.px - 6 * Math.cos(ang + 0.42), p.py - 6 * Math.sin(ang + 0.42));
      ctx.stroke();
    });
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#e6e9ee";
    layout.forEach((L, i) => ctx.fillText(proj[i].handle, L.x, L.y));
    ctx.fillStyle = "#9aa4b0";
    sectorRects.forEach(s => ctx.fillText(s.label, s.x, s.y));
    ctx.fillStyle = "#e8b84b";
    ctx.beginPath(); ctx.arc(cx, cy, 5, 0, Math.PI * 2); ctx.fill();
    ctx.font = "bold 12px Georgia, serif";
    ctx.fillText("you", cx, cy - 14);
    ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
  }

  function showMember(m) {
    $("lookup-result").innerHTML =
      "<h3>" + esc(m.name) + " <span class='handle'>" + esc(m.handle) + "</span></h3>" +
      "<p class='cell'>" + esc(m.cell) + "</p>" +
      "<p>Cell index " + m.cell_index.toLocaleString() + " of 262,144 · class " +
      esc(m.class_) + "</p>" + axisTable(m.levels, m) +
      proximityBlock(m.levels, m.handle, "lookup-map") +
      "<p class='note'>Axes marked <em>default — unmeasured</em> carry the original " +
      "derivation's flat defaults: the archive holds Will's side of the conversation " +
      "only, so there was nothing first-person to measure. They are shown as defaults, " +
      "never as measurements.</p>";
    drawCornerMap("lookup-map", m.levels, m.handle);
  }
  function doLookup() {
    let h = $("handle").value.trim().toLowerCase();
    if (h && h[0] !== "@") h = "@" + h;
    const m = MEMBERS.find(x => x.handle.toLowerCase() === h);
    if (m) { showMember(m); $("probe-offer").style.display = "none"; }
    else {
      $("lookup-result").innerHTML = "<p>No Wavefront 1 placement for <strong>" +
        esc(h || "(empty)") + "</strong>.</p>";
      $("probe-offer").style.display = "block";
    }
  }
  function renderProbes() {
    let h = "";
    PROBES.forEach((p, i) => {
      h += "<div class='probe'><p class='tweet'>“" + esc(p.tweet_text) + "”</p>" +
        "<p class='by'>" + esc(p.author_handle) + " · probes " + esc(p.primary_axis) + "</p>" +
        "<label><input type='radio' name='probe" + i + "' value='agree'> Agree</label> " +
        "<label><input type='radio' name='probe" + i + "' value='disagree'> Disagree</label></div>";
    });
    $("probes").innerHTML = h;
  }
  function doScore() {
    const answers = [];
    for (let i = 0; i < PROBES.length; i++) {
      const el = document.querySelector("input[name='probe" + i + "']:checked");
      if (!el) { $("probe-result").innerHTML =
        "<p>Answer all ten — each vote is evidence on one axis.</p>"; return; }
      answers.push(el.value);
    }
    const levels = scoreProbe(PROBES, answers);
    const close = CONFIG.wavefront2_close
      ? esc(CONFIG.wavefront2_close) : "not yet decided";
    $("probe-result").innerHTML =
      "<h3>Your Wavefront 2 cell</h3><p class='cell'>" + cellOf(levels) + "</p>" +
      "<p>Cell index " + indexOf(levels).toLocaleString() + " of 262,144</p>" +
      axisTable(levels, null) + proximityBlock(levels, null, "probe-map") +
      "<p class='note'>Placement into Wavefront 2 is <strong>permanent</strong> and " +
      "binds to your phext.tech SSO identity — one identity, one placement. Your " +
      "<em>position</em> is not frozen: you may reposition during Wavefront 2's era, " +
      "as a move recorded on top of this placement, never a reset. Wavefront 2 " +
      "closes: <strong>" + close + "</strong>.</p>" +
      "<p class='note'><strong>Computed, not yet recorded.</strong> Recording opens " +
      "when phext.tech SSO for aura is switched on — that is an operator step in " +
      "flight, and nothing about this result has been stored anywhere.</p>";
    drawCornerMap("probe-map", levels, null);
  }
  window.addEventListener("DOMContentLoaded", () => {
    fetch("data/placement.json").then(r => r.json()).then(d => { MEMBERS = d.members; });
    fetch("probes.json").then(r => r.json()).then(d => { PROBES = d; renderProbes(); });
    fetch("config.json").then(r => r.json()).then(d => { CONFIG = d; }).catch(() => {});
    $("lookup-btn").addEventListener("click", doLookup);
    $("handle").addEventListener("keydown", e => { if (e.key === "Enter") doLookup(); });
    $("score-btn").addEventListener("click", doScore);
  });
}
