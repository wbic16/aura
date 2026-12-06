// aura scoring tests — run: node tests/scoring.test.mjs
import { createRequire } from "module";
import { readFileSync } from "fs";
const require = createRequire(import.meta.url);
const { cellOf, indexOf, manhattan, proximityToWill, scoreProbe, cornerMapPoints } = require("../app.js");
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

process.exit(fail ? 1 : 0);
