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
                     proximityToWill, axisMeasured, nearestNeighbours, scoreProbe };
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
  function proximityBlock(levels, excludeHandle) {
    const pw = proximityToWill(levels);
    const nn = nearestNeighbours(MEMBERS, levels, excludeHandle, 3);
    let h = "<p>Proximity to Will (@wbic16): <strong>" + pw.pct +
            "%</strong> — distance " + pw.distance + " of 27 across the nine axes.</p>";
    h += "<p>Nearest Wavefront 1 neighbours:</p><ul>";
    nn.forEach(m => { h += "<li>" + esc(m.handle) + " (" + esc(m.name) +
      ") — distance " + m.distance + ", cell " + esc(m.cell) + "</li>"; });
    return h + "</ul>";
  }
  function showMember(m) {
    $("lookup-result").innerHTML =
      "<h3>" + esc(m.name) + " <span class='handle'>" + esc(m.handle) + "</span></h3>" +
      "<p class='cell'>" + esc(m.cell) + "</p>" +
      "<p>Cell index " + m.cell_index.toLocaleString() + " of 262,144 · class " +
      esc(m.class_) + "</p>" + axisTable(m.levels, m) +
      proximityBlock(m.levels, m.handle) +
      "<p class='note'>Axes marked <em>default — unmeasured</em> carry the original " +
      "derivation's flat defaults: the archive holds Will's side of the conversation " +
      "only, so there was nothing first-person to measure. They are shown as defaults, " +
      "never as measurements.</p>";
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
      axisTable(levels, null) + proximityBlock(levels, null) +
      "<p class='note'>Placement into Wavefront 2 is <strong>permanent</strong> and " +
      "binds to your phext.tech SSO identity — one identity, one placement. Your " +
      "<em>position</em> is not frozen: you may reposition during Wavefront 2's era, " +
      "as a move recorded on top of this placement, never a reset. Wavefront 2 " +
      "closes: <strong>" + close + "</strong>.</p>" +
      "<p class='note'><strong>Computed, not yet recorded.</strong> Recording opens " +
      "when phext.tech SSO for aura is switched on — that is an operator step in " +
      "flight, and nothing about this result has been stored anywhere.</p>";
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
