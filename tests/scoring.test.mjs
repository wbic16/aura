// aura scoring tests — run: node tests/scoring.test.mjs
import { createRequire } from "module";
import { readFileSync } from "fs";
const require = createRequire(import.meta.url);
const { cellOf, indexOf, manhattan, proximityToWill, scoreProbe, cornerMapPoints, layoutLabels } = require("../app.js");
const placement = JSON.parse(readFileSync(new URL("../data/placement.json", import.meta.url)));
const probes = JSON.parse(readFileSync(new URL("../probes.json", import.meta.url)));

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? "PASS" : "FAIL") + " " + name + " -> " + JSON.stringify(got));
  if (!ok) { console.log("  want " + JSON.stringify(want)); fail++; }
};

// 1. Will's lookup values, from the placement data itself
const will = placement.members.find(m => m.handle === "@wbic16");
eq("will cell", will.cell, "4.4.4/4.4.4/4.4.4");
eq("will index", will.cell_index, 262143);
eq("will cellOf(levels)", cellOf(will.levels), "4.4.4/4.4.4/4.4.4");
eq("will indexOf(levels)", indexOf(will.levels), 262143);
eq("will proximity", proximityToWill(will.levels), { distance: 0, pct: 100 });

// 2. all-Agree -> every axis 4 -> Will's cell
const agree = scoreProbe(probes, probes.map(() => "agree"));
eq("all-agree levels", agree, [4,4,4,4,4,4,4,4,4]);
eq("all-agree cell", cellOf(agree), "4.4.4/4.4.4/4.4.4");
eq("all-agree index", indexOf(agree), 262143);

// 3. all-Disagree -> Recognition avg(1,1)=1, Trust 2, rest 1
const dis = scoreProbe(probes, probes.map(() => "disagree"));
eq("all-disagree levels", dis, [1,1,1,2,1,1,1,1,1]);
eq("all-disagree cell", cellOf(dis), "1.1.1/2.1.1/1.1.1");
eq("all-disagree index", indexOf(dis), 1024); // Trust axis 4: (2-1)*4^5


// 4. corner map — deterministic geometry from the real cells
const pts = cornerMapPoints(placement.members, will.levels, "@wbic16", 24);
eq("corner count", pts.length, 24);
eq("corner excludes self", pts.some(p => p.handle === "@wbic16"), false);
eq("corner sorted by distance",
   pts.every((p, i) => i === 0 || pts[i - 1].distance <= p.distance), true);
const others = placement.members.filter(m => m.handle !== "@wbic16");
eq("corner nearest distance", pts[0].distance,
   Math.min(...others.map(m => manhattan(m.levels, will.levels))));
const synth = [{ handle: "@synth", name: "Synth", cell: "4.4.4/1.4.4/4.4.4",
                 levels: [4,4,4,1,4,4,4,4,4] }];
const sp = cornerMapPoints(synth, will.levels, null, 24);
eq("synth distance", sp[0].distance, 3);
eq("synth dominant axis", sp[0].dominantAxis, "Trust");
eq("synth angle", sp[0].angleDeg, 30); // -90 + 3*40, spread 0
eq("corner deterministic",
   JSON.stringify(cornerMapPoints(placement.members, will.levels, "@wbic16", 24)),
   JSON.stringify(pts));


// 5. label layout — a crowded sector stays legible
const bounds = { w: 520, h: 520, cx: 260, cy: 260, R: 196 };
const overlap = (a, b) => Math.abs(a.x - b.x) * 2 < a.w + b.w &&
                          Math.abs(a.y - b.y) * 2 < a.h + b.h;
const crowd = [
  { x: 300, y: 300, w: 92, h: 12, angleDeg: 150, r: 60 },
  { x: 306, y: 303, w: 88, h: 12, angleDeg: 155, r: 64 },
];
const lay = layoutLabels(crowd, [], bounds);
eq("crowd labels do not overlap",
   overlap({ ...lay[0], w: 92, h: 12 }, { ...lay[1], w: 88, h: 12 }), false);
eq("crowd second label displaced, leader drawn", lay[1].leader, true);
eq("layout deterministic",
   JSON.stringify(layoutLabels(crowd, [], bounds)), JSON.stringify(lay));
const wall = [{ x: 300, y: 286, w: 110, h: 16 }];
const lay2 = layoutLabels([crowd[0]], wall, bounds);
eq("label avoids obstacle",
   overlap({ ...lay2[0], w: 92, h: 12 }, wall[0]), false);
const edge = [{ x: 505, y: 260, w: 92, h: 12, angleDeg: 0, r: 245 }];
const lay3 = layoutLabels(edge, [], bounds);
eq("label stays on canvas",
   lay3[0].x + 46 <= 520 && lay3[0].x - 46 >= 0, true);


// 9. aura-art: the aura is a pure function of the levels, and honest about defaults
const { auraSVG, auraRadius } = require("../aura-art.js");
const lv = [3,4,2,1,4,3,2,1,4];
eq("aura deterministic", auraSVG(lv, { id: "t" }) === auraSVG(lv, { id: "t" }), true);
eq("aura differs by cell", auraSVG(lv, { id: "t" }) === auraSVG([3,4,2,1,4,3,2,1,3], { id: "t" }), false);
eq("aura radius level 1..4", [1,2,3,4].map(auraRadius), [46, 88, 130, 172]);
const svgAll = auraSVG(lv, { id: "t" });
eq("aura measured: nine solid tips", (svgAll.match(/stroke-dasharray="2 2.4"/g) || []).length, 0);
const mixed = auraSVG(lv, { id: "t", measured: [true,true,true,true,false,true,true,false,true] });
eq("aura default axes drawn hollow (2)", (mixed.match(/stroke-dasharray="2 2.4"/g) || []).length, 2);
eq("aura is accessible (title+desc)", /<title id="t-title">Aura for cell 3\.4\.2\/1\.4\.3\/2\.1\.4<\/title>/.test(svgAll) && /<desc id="t-desc">/.test(svgAll), true);
eq("aura frame carries cell caption", /AURA\.PHEXT\.IO/.test(auraSVG(lv, { id: "t", frame: true })), true);
eq("aura caption is escaped", auraSVG(lv, { frame: true, caption: "<b>" }).includes("<b>"), false);
process.exit(fail ? 1 : 0);
