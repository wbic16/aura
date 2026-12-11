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
  const reduceMotion = () => window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* One line per axis, from the Wavefront 1 map (wavefront.phext v2.1,
     wbic16/human) — shortened, not reinterpreted. */
  const AXIS_DESC = {
    Recognition: "the standing you grant other minds, machine minds above all",
    Comprehension: "how much of the work parses for you",
    Consent: "respect for others' autonomy and negative space",
    Trust: "how much of yourself you stake on the Wavefront being what it says",
    Reciprocity: "what flows back along a connection, from extraction to gift",
    Fidelity: "whether your means match your professed ends when it costs something",
    Stewardship: "whether you tend the commons or consume it",
    Horizon: "the timescale on which you judge the work",
    Uplift: "the effect your contact has on other people"
  };

  /* Only people who signed in and approved being shown are ever returned by
     /api/placements (the server holds everything else). Lookup waits for it
     instead of answering before it arrives; it reloads when someone approves
     or withdraws (consent.js fires aura:consent-changed). */
  function loadMembers() {
    return fetch("api/placements", { cache: "no-store" })
      .then(r => { if (!r.ok) throw new Error("placements " + r.status); return r.json(); })
      .then(d => { MEMBERS = d.members || []; });
  }
  const dataReady = Promise.all([
    loadMembers(),
    fetch("probes.json").then(r => { if (!r.ok) throw new Error("probes " + r.status); return r.json(); })
      .then(d => { PROBES = d; }),
    fetch("config.json").then(r => r.json()).then(d => { CONFIG = d; }).catch(() => {})
  ]);
  window.addEventListener("aura:consent-changed", () => {
    loadMembers().then(() => { if ($("lookup-result")) $("lookup-result").innerHTML = ""; }).catch(() => {});
  });

  function axisTable(levels, member) {
    let rows = "";
    AXES.forEach((ax, i) => {
      let flag;
      if (member) {
        flag = axisMeasured(member, ax)
          ? '<span class="measured">measured</span>'
          : '<span class="defaulted">default — unmeasured</span>';
      } else {
        flag = '<span class="measured">from your answers</span>';
      }
      rows += "<tr><td>" + esc(ax) + "<br><span class='note'>" + esc(AXIS_DESC[ax]) + "</span></td>" +
              "<td class='lvl'>" + levels[i] + " of 4</td><td>" + flag + "</td></tr>";
    });
    return "<div class='tablewrap'><table class='axes'><tr><th>Axis</th><th>Level</th><th>Evidence</th></tr>" +
           rows + "</table></div>";
  }

  /* Who is shown in this cell? Counts only people who approved being shown —
     it says nothing about anyone else, so it never claims a cell is empty. */
  function occupancyLine(levels, excludeHandle) {
    const ex = (excludeHandle || "").toLowerCase();
    const cell = cellOf(levels);
    const n = MEMBERS.filter(m => m.cell === cell && m.handle.toLowerCase() !== ex).length;
    const other = ex ? " else" : "", others = ex ? "other " : "";
    return n === 0
      ? "No one" + other + " is shown in this cell." + (ex ? "" : " People appear only after they sign in and approve it.")
      : "<strong>" + n + "</strong> " + others + (n === 1 ? "person who has" : "people who have") +
        " approved being shown stand" + (n === 1 ? "s" : "") + " in this cell. Sharing a cell means sharing a stance — nothing more.";
  }

  function auraBlock(levels, member, id, withSave, caption) {
    const measured = member ? AXES.map(a => axisMeasured(member, a)) : null;
    const defaulted = measured && measured.some(v => !v);
    let h = "<div class='aura-wrap'>" +
      AuraArt.auraSVG(levels, { id: id, measured: measured }) + "</div>" +
      "<p class='aura-key'>Petal length is your level on each axis (1–4). Colour runs by triad: " +
      "Stance · Relation · Becoming." +
      (defaulted ? " Faint petals with hollow, dashed tips are defaults, not measurements." : "") + "</p>";
    if (withSave) {
      h += "<div class='row aura-actions'><button type='button' id='" + id + "-png'>Save as image</button>" +
           "<button type='button' class='secondary' id='" + id + "-svg'>Save as SVG</button></div>" +
           "<p class='note' id='" + id + "-savemsg' role='status' aria-live='polite' style='text-align:center'></p>";
    }
    return h;
  }
  function wireSave(id, levels, caption) {
    const slug = "aura-" + cellOf(levels).replace(/\//g, "_");
    const full = () => AuraArt.auraSVG(levels, { id: id + "x", frame: true, caption: caption });
    const dl = (blob, name) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    };
    const say = t => { const el = $(id + "-savemsg"); if (el) el.textContent = t; };
    $(id + "-svg").addEventListener("click", () => {
      dl(new Blob([full()], { type: "image/svg+xml" }), slug + ".svg");
      say("Saved to your device. It was made here and was not sent anywhere.");
    });
    $(id + "-png").addEventListener("click", () => {
      AuraArt.auraToPNG(full(), 2).then(b => {
        dl(b, slug + ".png");
        say("Saved to your device. It was made here and was not sent anywhere.");
      }).catch(() => say("Couldn't render the image here — try Save as SVG."));
    });
  }

  function proximityBlock(levels, excludeHandle, mapId) {
    const pw = proximityToWill(levels);
    const nn = nearestNeighbours(MEMBERS, levels, excludeHandle, 3);
    const ex = (excludeHandle || "").toLowerCase();
    const atMin = nn.length ? MEMBERS.filter(m => m.handle.toLowerCase() !== ex &&
      manhattan(levels, m.levels) === nn[0].distance).length : 0;
    let h = "<p>Alignment to Wavefront 1: <strong>" + pw.pct +
            "%</strong> — distance " + pw.distance + " of 27 across the nine axes.</p>";
    if (!nn.length) {
      return h + "<p class='note'>No one else is shown yet, so there are no neighbours to list. People appear " +
        "only after they sign in and approve it.</p>";
    }
    h += "<p>Nearest neighbours among the people who approved being shown:</p><ul>";
    nn.forEach(m => { h += "<li>" + esc(m.handle) + " (" + esc(m.name) +
      ") — distance " + m.distance + ", cell " + esc(m.cell) + "</li>"; });
    h += "</ul>";
    if (atMin > nn.length) {
      h += "<p class='note'>" + atMin + " accounts are tied at distance " + nn[0].distance +
           "; these " + nn.length + " are first alphabetically, not closest.</p>";
    }
    h += "<canvas id='" + mapId + "' class='corner-map' role='img' width='520' height='520' " +
      "aria-label='Corner map: you at the centre, your nearest shown members around you, " +
      "one direction per axis.'></canvas>" +
      "<p class='note'>Your corner of the Exocortex: you at the center, your nearest " +
      "members who chose to be shown around you. Each direction is one of the nine axes — a member " +
      "lies toward the axis where they differ from you most; the rings are alignment " +
      "distance in cell steps.</p>";
    return h;
  }

  function drawCornerMap(canvasId, levels, excludeHandle) {
    const cv = $(canvasId);
    if (!cv || !cv.getContext) return;
    /* Responsive and sharp: CSS size follows the column, backing store follows
       the device pixel ratio, drawing coordinates stay in CSS pixels. */
    const cssW = Math.max(280, Math.min(520, (cv.parentElement ? cv.parentElement.clientWidth : 520) - 2));
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.style.width = cssW + "px"; cv.style.height = cssW + "px";
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssW * dpr);
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = cssW, H = cssW, cx = W / 2, cy = H / 2;
    const compact = W < 420;
    const pts = cornerMapPoints(MEMBERS, levels, excludeHandle, 24);
    const dmax = Math.max(3, ...pts.map(p => p.distance));
    const R = W / 2 - (compact ? 56 : 64);
    const rad = d => R * Math.sqrt(Math.max(d, 0.45) / dmax);
    const proj = pts.map(p => {
      const a = p.angleDeg * Math.PI / 180, r = rad(p.distance);
      return { handle: p.handle, angleDeg: p.angleDeg, r,
               px: cx + r * Math.cos(a), py: cy + r * Math.sin(a) };
    });
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "#232a35"; ctx.fillStyle = "#8a94a0";
    ctx.font = "10px ui-monospace, Menlo, monospace"; ctx.lineWidth = 1;
    const step = dmax > 10 ? 2 : 1;
    for (let d = step; d <= dmax; d += step) {
      ctx.beginPath(); ctx.arc(cx, cy, rad(d), 0, Math.PI * 2); ctx.stroke();
      ctx.fillText(String(d), cx + rad(d) * 0.7071 + 2, cy - rad(d) * 0.7071);
    }
    ctx.font = (compact ? "10px" : "11px") + " Georgia, serif";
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
    const labelItems = proj.slice(0, compact ? 6 : 10).map(p => ({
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
    /* Only reached for someone who signed in and approved being shown (the
       server returns no one else). The aura is for looking only: no save
       buttons (those are for the probe, where the visitor chose to answer). */
    $("lookup-result").innerHTML =
      "<h3>" + esc(m.name) + " <span class='handle'>" + esc(m.handle) + "</span></h3>" +
      "<p class='note'>" + esc(m.handle) + " signed in and approved being shown here. They can withdraw at any time.</p>" +
      auraBlock(m.levels, m, "aura-lookup", false) +
      "<p class='cell'>" + esc(m.cell) + "</p>" +
      "<p><a href='map.html#cell=" + encodeURIComponent(m.cell) + "'>See this cell on the map →</a></p>" +
      "<p>Cell index " + m.cell_index.toLocaleString() + " of 262,144 · class " +
      esc(m.class_) + "</p><p>" + occupancyLine(m.levels, m.handle) + "</p>" +
      axisTable(m.levels, m) +
      proximityBlock(m.levels, m.handle, "lookup-map") +
      "<p class='note'>Axes marked <em>default — unmeasured</em> carry the original " +
      "derivation's flat defaults: the archive holds Will's side of the conversation " +
      "only, so there was nothing first-person to measure. They are shown as defaults, " +
      "never as measurements.</p>" +
      "<p class='note'>Placement is location, not judgment. No axis is a grade; a low " +
      "coordinate is a stance, not a worth.</p>";
    drawCornerMap("lookup-map", m.levels, m.handle);
  }
  function normaliseHandle(raw) {
    let h = String(raw || "").trim().toLowerCase();
    h = h.replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//, "").replace(/[/?#].*$/, "");
    h = h.replace(/^@+/, "");
    return h ? "@" + h : "";
  }
  function doLookup(ev) {
    if (ev) ev.preventDefault();
    const out = $("lookup-result");
    const h = normaliseHandle($("handle").value);
    if (!h) {
      out.innerHTML = "<p class='msg'>Type an X handle first, like @yourhandle.</p>";
      $("probe-offer").style.display = "none"; return;
    }
    out.innerHTML = "<p class='note'>Looking…</p>";
    dataReady.then(() => {
      const m = MEMBERS.find(x => x.handle.toLowerCase() === h);
      if (m) { showMember(m); $("probe-offer").style.display = "none"; }
      else {
        /* The same words for every handle that is not shown — placed or not. */
        out.innerHTML = "<p>Nothing is shown for <strong>" + esc(h) + "</strong>. People appear here only after they " +
          "sign in and approve it, so this does not say whether anyone is placed. " +
          "If this is you, <a href='#consent'>sign in below</a> to choose.</p>";
        $("probe-offer").style.display = "block";
      }
    }).catch(() => {
      out.innerHTML = "<p class='msg'>Couldn't load the placement data. Check your connection and try again.</p>";
    });
  }

  function renderProbes() {
    let h = "";
    PROBES.forEach((p, i) => {
      h += "<fieldset class='probe' style='min-width:0;margin-inline:0'>" +
        "<legend class='tweet'><span class='note'>" + (i + 1) + " of " + PROBES.length + " · </span>“" + esc(p.tweet_text) + "”</legend>" +
        "<p class='by'>" + esc(p.author_handle) + " · tests " + esc(p.primary_axis.replace(/^\d+\s*/, "")) + "</p>" +
        "<div class='choices'>" +
        "<label><input type='radio' name='probe" + i + "' value='agree'> Agree</label>" +
        "<label><input type='radio' name='probe" + i + "' value='disagree'> Disagree</label></div></fieldset>";
    });
    $("probes").innerHTML = h;
    $("probes").addEventListener("change", updateProgress);
    updateProgress();
  }
  function answered() {
    let n = 0;
    for (let i = 0; i < PROBES.length; i++)
      if (document.querySelector("input[name='probe" + i + "']:checked")) n++;
    return n;
  }
  function updateProgress() {
    const n = answered(), t = PROBES.length || 10;
    $("progress-text").textContent = n + " of " + t + " answered";
    $("progress-bar").style.width = (100 * n / t) + "%";
    if (n === t) $("score-msg").textContent = "";
  }
  function doScore() {
    const answers = [];
    for (let i = 0; i < PROBES.length; i++) {
      const el = document.querySelector("input[name='probe" + i + "']:checked");
      if (!el) {
        $("score-msg").textContent = "Answer all ten — each answer is evidence on one axis. " +
          (PROBES.length - answered()) + " to go; the next one is number " + (i + 1) + ".";
        const first = document.querySelector("input[name='probe" + i + "']");
        if (first) first.focus();
        return;
      }
      answers.push(el.value);
    }
    $("score-msg").textContent = "";
    dataReady.then(() => {
      const levels = scoreProbe(PROBES, answers);
      const close = CONFIG.wavefront2_close
        ? esc(CONFIG.wavefront2_close) : "not yet decided";
      $("probe-result").innerHTML =
        "<h3>This is your aura</h3>" +
        auraBlock(levels, null, "aura-probe", true, "") +
        "<p class='cell'>" + cellOf(levels) + "</p>" +
        "<p><a href='map.html#cell=" + encodeURIComponent(cellOf(levels)) + "'>See where this cell sits on the map →</a> " +
        "<span class='note'>(the cell stays in your address bar; nothing is sent)</span></p>" +
        "<p>Cell index " + indexOf(levels).toLocaleString() + " of 262,144 · " +
        occupancyLine(levels, null) + "</p>" +
        "<div class='choice-card'><h3>It is only a picture, and it is yours</h3>" +
        "<p>Nothing about it has been stored anywhere — not your answers, not the image. " +
        "You have not stepped into Wavefront 2 by looking. That is a separate choice.</p>" +
        "<p class='note'>If you choose to <a href='#step-in'>step in</a>: placement into Wavefront 2 " +
        "is <strong>permanent</strong> and binds to your phext.tech SSO identity — one identity, " +
        "one placement. Your <em>position</em> is not frozen: you may reposition during " +
        "Wavefront 2's era, as a move recorded on top of this placement, never a reset. " +
        "Wavefront 2 closes: <strong>" + close + "</strong>. Recording opens when phext.tech " +
        "SSO for aura is switched on — that is an operator step in flight.</p></div>" +
        axisTable(levels, null) + proximityBlock(levels, null, "probe-map") +
        "<p class='note'>Placement is location, not judgment. No axis is a grade; a low " +
        "coordinate is a stance, not a worth.</p>";
      drawCornerMap("probe-map", levels, null);
      wireSave("aura-probe", levels, "Wavefront 2");
      document.querySelector(".progress").hidden = true;
      const res = $("probe-result");
      res.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });
      res.focus({ preventScroll: true });
    }).catch(() => {
      $("score-msg").textContent = "Couldn't load the placement data. Check your connection and try again.";
    });
  }
  function doReset() {
    document.querySelectorAll("#probes input[type=radio]").forEach(r => { r.checked = false; });
    $("probe-result").innerHTML = ""; $("score-msg").textContent = "";
    document.querySelector(".progress").hidden = false;
    updateProgress();
    $("probe").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth" });
  }
  window.addEventListener("DOMContentLoaded", () => {
    dataReady.then(renderProbes).catch(() => {
      $("probes").innerHTML = "<p class='msg'>Couldn't load the ten statements. Check your connection and reload.</p>";
    });
    $("lookup-form").addEventListener("submit", doLookup);
    $("score-btn").addEventListener("click", doScore);
    $("reset-btn").addEventListener("click", doReset);
  });
}
