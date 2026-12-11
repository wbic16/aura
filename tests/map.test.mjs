// map.js pure-core tests — run: node tests/map.test.mjs
import { createRequire } from "module";
import { readFileSync } from "fs";
const require = createRequire(import.meta.url);
const M = require("../map.js");
const placement = JSON.parse(readFileSync(new URL("../data/placement.json", import.meta.url)));

let fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? "PASS" : "FAIL") + " " + name + (ok ? "" : " -> " + JSON.stringify(got) + " want " + JSON.stringify(want)));
  if (!ok) fail++;
};

// 1. the layout is a bijection over all 4^9 cells, indices agree with app.js's base-4 index
let bij = true, seen = new Uint8Array(512 * 512);
for (let i = 0; i < 262144; i++) {
  const l = []; let n = i;
  for (let k = 8; k >= 0; k--) { l[k] = (n & 3) + 1; n >>= 2; }
  const { x, y } = M.levelsToXY(l);
  if (x < 0 || x > 511 || y < 0 || y > 511 || seen[y * 512 + x]) { bij = false; break; }
  seen[y * 512 + x] = 1;
  if (M.xyToLevels(x, y).join("") !== l.join("") || M.cellIndex(l) !== i) { bij = false; break; }
}
eq("layout is a bijection of 262,144 cells", bij, true);
eq("corners", [M.levelsToXY([1,1,1,1,1,1,1,1,1]), M.levelsToXY([4,4,4,4,4,4,4,4,4])], [{ x: 0, y: 0 }, { x: 511, y: 511 }]);
eq("axis 1 picks the top-level quadrant", [M.levelsToXY([2,1,1,1,1,1,1,1,1]).x, M.levelsToXY([3,1,1,1,1,1,1,1,1]).y], [256, 256]);

// 2. parsing
eq("parseCell dotted", M.parseCell("3.3.3/3.3.3/2.2.2"), [3,3,3,3,3,3,2,2,2]);
eq("parseCell digits", M.parseCell(" 333333222 "), [3,3,3,3,3,3,2,2,2]);
eq("parseCell rejects 5", M.parseCell("5.3.3/3.3.3/2.2.2"), null);
eq("parseCell rejects short", M.parseCell("3.3.3"), null);
eq("parseCell rejects text", M.parseCell("vgr"), null);
eq("cellStr roundtrip", M.cellStr(M.parseCell("1.2.3/4.1.2/3.4.1")), "1.2.3/4.1.2/3.4.1");
eq("parseHash", M.parseHash("#cell=3.3.3%2F3.3.3%2F2.2.2&q=vgr"), { cell: "3.3.3/3.3.3/2.2.2", q: "vgr" });

// 3. grouping the real data: nothing lost, nothing invented
const members = placement.members, groups = M.groupByCell(members);
eq("all 522 placements grouped", [...groups.values()].reduce((s, g) => s + g.count, 0), 522);
eq("25 occupied cells", groups.size, 25);
eq("will is the lone Hearth cell", [...groups.values()].filter(g => g.region === "hearth").map(g => g.cell), ["4.4.4/4.4.4/4.4.4"]);
eq("two Shoals cells (one account each)", [...groups.values()].filter(g => g.region === "shoals").map(g => g.count), [1, 1]);
eq("every group's levels match its cell string", [...groups.values()].every(g => M.cellStr(g.levels) === g.cell), true);
eq("occupied cells have distinct map positions", new Set([...groups.values()].map(g => { const p = M.levelsToXY(g.levels); return p.x + "," + p.y; })).size, 25);

// 4. filters
const all = [...groups.values()];
eq("no filter matches all", all.every(g => M.groupMatches(g, null)), true);
const f1 = { axes: [0,0,0,0,0,0,0,0,4], regions: { open_water: true, hearth: true, shoals: true, mixed: true } };
eq("axis filter Uplift=4", all.filter(g => M.groupMatches(g, f1)).map(g => g.cell).sort(), ["4.4.4/2.4.4/4.4.4", "4.4.4/4.4.4/4.4.4"]);
eq("region filter hides hearth", M.groupMatches(groups.get("4.4.4/4.4.4/4.4.4"), { axes: new Array(9).fill(0), regions: { hearth: false } }), false);

// 5. search: handle, prefix, name, and bounded
eq("exact handle first", M.searchMembers(members, "@vgr", 3)[0].handle, "@vgr");
eq("search ignores @ and case", M.searchMembers(members, "VGR", 1)[0].handle, "@vgr");
eq("search limit", M.searchMembers(members, "a", 5).length, 5);
eq("empty search is empty", M.searchMembers(members, "  ", 5), []);

// 6. view maths: zoom keeps the point under the cursor fixed; clamp keeps the field reachable
const v = { s: 1, ox: 0, oy: 0 };
M.centerOn(v, 256, 256, 1, 600, 600);
const before = { wx: v.ox + 300 / v.s, wy: v.oy + 200 / v.s };
M.zoomAt(v, 300, 200, 4, 600, 600);
const r2 = n => Math.round(n * 100) / 100;
eq("zoom anchors the cursor", [r2(v.ox + 300 / v.s), r2(v.oy + 200 / v.s)], [r2(before.wx), r2(before.wy)]);
M.centerOn(v, 256, 256, 1000, 600, 600);
eq("scale is capped", v.s <= 96, true);
M.centerOn(v, 256, 256, 0.0001, 600, 600);
eq("scale has a floor (whole field fits)", v.s >= 600 / 512 * 0.92 - 1e-9, true);
const far = { s: 20, ox: 5000, oy: -5000 }; M.clampView(far, 600, 600);
eq("pan is clamped to the field", [far.ox < 512, far.oy > -600 / 20], [true, true]);
eq("splitAxis: far out none, s=1 splits Comprehension, deep zoom Uplift", [M.splitAxis(0.2), M.splitAxis(1), M.splitAxis(90)], [null, 1, 8]);
eq("splitAxis: 90px blocks at s=0.35 is Recognition's 256-cell halves", M.splitAxis(0.36), 0);

process.exit(fail ? 1 : 0);
