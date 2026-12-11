"use strict";
/* Browser end-to-end test of the consent gate (optional: needs puppeteer-core + Chrome).
     NODE_PATH=/path/to/node_modules CHROME=/usr/bin/google-chrome node tests/e2e/consent-e2e.cjs [screenshot-dir]
   Starts the REAL app/aura.py on a free port with dummy secrets, the SYNTHETIC fixture people
   (tests/fixtures/placement-fixture.json) and a temp aura.phext. People sign in through the real SSO
   callback and approve through the real API; the browser then checks the lookup, the map and the consent
   panel, at 1280 and 390 px. Skips (exit 0) when puppeteer-core or Chrome is unavailable. */
const { spawn } = require("child_process"), crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
let puppeteer; try { puppeteer = require("puppeteer-core"); } catch (e) { console.log("SKIP: puppeteer-core not found"); process.exit(0); }
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
if (!fs.existsSync(CHROME)) { console.log("SKIP: no Chrome at " + CHROME); process.exit(0); }
const ROOT = path.resolve(__dirname, "..", ".."), OUT = process.argv[2] || null;
const FIX = path.join(ROOT, "tests", "fixtures", "placement-fixture.json"), PEOPLE = JSON.parse(fs.readFileSync(FIX, "utf8")).members;
const SSO = "e2e-sso-secret", SESS = "e2e-session-secret", PORT = 18000 + Math.floor(Math.random() * 1500), BASE = "http://127.0.0.1:" + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "aura-e2e-"));
let fail = 0; const ok = (name, cond, extra) => { console.log((cond ? "PASS " : "FAIL ") + name + (cond ? "" : "  " + (extra || ""))); if (!cond) fail++; };
const b64 = b => Buffer.from(b).toString("base64url"); let jti = 0;
const assertion = h => { const body = b64(JSON.stringify({ aud: "aura", who: "github:" + h, handle: h, name: "t", email: "t@x.invalid", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, jti: "e2e-" + process.pid + "-" + (++jti), ret: "/" }));
  return body + "." + b64(crypto.createHmac("sha256", SSO).update(body).digest()); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function rawReq(method, p, headers, body) { return new Promise((res, rej) => { const r = http.request(BASE + p, { method, headers: Object.assign({}, headers, body ? { "Content-Length": Buffer.byteLength(body) } : {}) }, m => { let d = ""; m.on("data", c => d += c); m.on("end", () => res({ status: m.statusCode, headers: m.headers, body: d })); }); r.on("error", rej); if (body) r.write(body); r.end(); }); }
async function cookieFor(handle) { const r = await rawReq("GET", "/api/auth/callback?assertion=" + assertion(handle)); return r.headers["set-cookie"][0].split(";")[0]; }
async function consent(handle, action) { const c = await cookieFor(handle); return rawReq("POST", "/api/consent", { Cookie: c, "Content-Type": "application/json", "X-Aura-Consent": "1" }, JSON.stringify({ action })); }
const APPROVED = ["@demo_aria", "@demo_dara", "@demo_ember", "@demo_fern", "@demo_gale", "@demo_hollis", "@demo_iris", "@demo_juno"];
const HIDDEN = PEOPLE.map(p => p.handle).filter(h => !APPROVED.includes(h));       // basil, cedar, hollis, kestrel, lark
const person = h => PEOPLE.find(p => p.handle === h);

(async () => {
  const srv = spawn("python3", ["-B", path.join(ROOT, "app", "aura.py")], { cwd: ROOT, stdio: "ignore",
    env: Object.assign({}, process.env, { AURA_SSO_SECRET: SSO, AURA_SESSION_SECRET: SESS, AURA_PORT: String(PORT), AURA_PLACEMENT_PATH: FIX,
      AURA_PHEXT_PATH: path.join(TMP, "aura.phext"), AURA_JTI_PATH: path.join(TMP, "jti") }) });
  const stop = () => { try { srv.kill(); } catch (e) { /* gone */ } };
  process.on("exit", stop);
  for (let i = 0; i < 40; i++) { try { await rawReq("GET", "/api/me"); break; } catch (e) { await sleep(150); } }
  for (const h of APPROVED) await consent(h, "approve");

  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const shot = async (page, name, opts) => { if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await page.screenshot(Object.assign({ path: path.join(OUT, name) }, opts || {})); } };
  const errs = [];
  for (const [vp, w, h, mob] of [["desktop", 1280, 900, false], ["mobile", 390, 844, true]]) {
    console.log("— " + vp);
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport({ width: w, height: h, deviceScaleFactor: mob ? 2 : 1, isMobile: mob, hasTouch: mob });
    page.on("pageerror", e => errs.push(vp + " pageerror: " + e.message));
    page.on("console", m => { if (m.type() === "error") errs.push(vp + " console: " + m.text()); });
    page.on("requestfailed", r => errs.push(vp + " requestfailed " + r.url()));
    const text = sel => page.$eval(sel, e => e.innerText);
    const html = sel => page.$eval(sel, e => e.innerHTML);
    const lookup = async handle => { await page.$eval("#handle", e => { e.value = ""; }); await page.type("#handle", handle); await page.click("#lookup-btn"); await sleep(500); return html("#lookup-result"); };

    // ── anonymous visitor: lookup ──
    await page.goto(BASE + "/", { waitUntil: "networkidle0" });
    ok(vp + ": anonymous panel offers sign-in and says nobody is shown", /Sign in with phext\.tech/.test(await text("#consent-body")) && /Nobody is shown/.test(await text("#consent-body")));
    const hiddenHandle = "@demo_basil", ghost = "@demo_nobody_here";
    const a = await lookup(hiddenHandle), b = await lookup(ghost);
    const norm = (s, h) => s.split(h).join("@H").split(h.slice(1)).join("H");
    ok(vp + ": unapproved handle: nothing shown", /Nothing is shown for/.test(a) && !/\d\.\d\.\d/.test(a) && !/Aura|aura-lookup|<svg/.test(a), a.slice(0, 200));
    ok(vp + ": unapproved placed handle and a handle nobody has give identical answers", norm(a, hiddenHandle) === norm(b, ghost));
    for (const h of HIDDEN) { const r = await lookup(h); ok(vp + ": " + h + " reveals nothing (cell " + person(h).cell + ")", !r.includes(person(h).cell) && /Nothing is shown/.test(r)); }
    await shot(page, `lookup-${vp}-1-unapproved.png`, { fullPage: false, clip: await clipOf(page, "#lookup") });
    const ap = await lookup("@demo_aria");
    ok(vp + ": approved handle is shown with its cell and says they approved", ap.includes(person("@demo_aria").cell) && /approved being shown/.test(ap));
    ok(vp + ": its cell says no one ELSE is shown (3 people stand there; only they approved)", /No one else is shown in this cell/.test(ap) && !/<strong>[12]<\/strong> other/.test(ap), ap.replace(/<[^>]+>/g, " ").slice(-700));
    const gl = await lookup("@demo_gale");
    ok(vp + ": a cell with two approved people counts exactly one other", /<strong>1<\/strong> other person who has approved/.test(gl));
    ok(vp + ": neighbours listed are only approved people", !HIDDEN.some(h => ap.includes(h)));
    await shot(page, `lookup-${vp}-2-approved.png`, { clip: await clipOf(page, "#lookup") });

    // ── anonymous visitor: map ──
    await page.goto(BASE + "/map.html", { waitUntil: "networkidle0" }); await sleep(1500);
    const st = await text("#status");
    ok(vp + ": map says 8 people approved, no unapproved count", /^8 people have approved being shown/.test(st) && !/522|placements in/.test(st), st);
    const cellBtns = await page.$$eval("#cells button", bs => bs.map(b => b.dataset.cell));
    ok(vp + ": the map lists exactly the approved cells", JSON.stringify(cellBtns.sort()) === JSON.stringify([...new Set(APPROVED.map(h => person(h).cell))].sort()), cellBtns.join(","));
    await shot(page, `map-${vp}-1-approved-only.png`, { fullPage: true });
    const ariaCell = person("@demo_aria").cell;                       // basil + cedar stand here too, unapproved
    await page.evaluate(c => { location.hash = "#cell=" + encodeURIComponent(c); }, ariaCell); await sleep(1100);
    const det = await text("#detail");
    ok(vp + ": cell detail counts 1 shown (not the 3 who stand here)", /1\s*person who has approved being shown/.test(det) && /Aria Demo/.test(det) && !/Basil|Cedar/.test(det), det.slice(0, 300));
    await shot(page, `map-${vp}-2-cell-detail.png`, { fullPage: mob });
    await page.evaluate(() => { location.hash = "#cell=" + encodeURIComponent("1.1.1/1.1.1/1.1.1"); }); await sleep(900);
    ok(vp + ": a cell no one shows says only that no one is shown", /No one is shown in this cell/.test(await text("#detail")) && !/stands in this cell|account stands/.test(await text("#detail")));
    await page.$eval("#q", e => { e.value = ""; }); await page.type("#q", "basil"); await page.keyboard.press("Enter"); await sleep(400);
    ok(vp + ": searching an unapproved name finds nothing", /No one shown matches/.test(await text("#search-out")));
    await page.$eval("#q", e => { e.value = ""; }); await page.type("#q", "demo_"); await page.keyboard.press("Enter"); await sleep(400);
    const found = await page.$$eval("#search-out button", bs => bs.map(b => b.innerText));
    ok(vp + ": searching shows only approved people", found.length === 8 && !HIDDEN.some(h => found.join(" ").includes(h)), found.join(" | "));
    await shot(page, `map-${vp}-3-search.png`, { fullPage: mob });

    // ── approve / withdraw flow: Basil (placed, not yet approved) ──
    const cookie = await cookieFor("@demo_basil");
    await page.setCookie({ name: "aura_session", value: cookie.split("=").slice(1).join("="), url: BASE });
    await page.goto(BASE + "/#consent", { waitUntil: "networkidle0" });
    const p1 = await text("#consent-body");
    ok(vp + ": signed in, not approved: the panel says it is shown to no one and offers Approve", /shown to no one/.test(p1) && (await page.$("#consent-approve")) !== null, p1);
    ok(vp + ": ...and does not show their cell to them either", !p1.includes(person("@demo_basil").cell));
    await shot(page, `consent-${vp}-1-signed-in-not-approved.png`, { clip: await clipOf(page, "#consent") });
    await page.click("#consent-approve"); await sleep(700);
    ok(vp + ": approving: panel says approved and offers Withdraw", /approved showing your placement/.test(await text("#consent-body")) && (await page.$("#consent-withdraw")) !== null);
    await shot(page, `consent-${vp}-2-approved.png`, { clip: await clipOf(page, "#consent") });
    ok(vp + ": lookup now shows Basil", (await lookup("@demo_basil")).includes(person("@demo_basil").cell));
    await page.click("#consent-withdraw"); await sleep(500).catch(() => {});
    await page.evaluate(() => document.getElementById("consent").scrollIntoView()); await sleep(700);
    ok(vp + ": withdrawing: panel offers Approve again", (await page.$("#consent-approve")) !== null);
    await shot(page, `consent-${vp}-3-withdrawn.png`, { clip: await clipOf(page, "#consent") });
    ok(vp + ": lookup hides Basil again at once", /Nothing is shown/.test(await lookup("@demo_basil")));
    await page.goto(BASE + "/map.html", { waitUntil: "networkidle0" }); await sleep(900);
    ok(vp + ": map is back to 8 people", /^8 people/.test(await text("#status")));
    // a handle that is not placed: signed in, told it privately, nothing recorded
    const c2 = await cookieFor("@someone_else"); await page.setCookie({ name: "aura_session", value: c2.split("=").slice(1).join("="), url: BASE });
    await page.goto(BASE + "/", { waitUntil: "networkidle0" });
    ok(vp + ": a signed-in handle with no placement is told so (only them), no Approve offered", /no Wavefront 1 placement/.test(await text("#consent-body")) && (await page.$("#consent-approve")) === null);
    await ctx.close();
  }
  // the raw file, once more, over the wire
  for (const p of ["/data/placement.json", "/tests/fixtures/placement-fixture.json"]) ok("raw " + p + " is 404", (await rawReq("GET", p)).status === 404);
  ok("no console errors or failed requests", errs.length === 0, errs.join("\n"));
  await browser.close(); stop(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fail ? "\n" + fail + " FAILED" : "\nall e2e consent checks passed"); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });

async function clipOf(page, sel) {
  const r = await page.$eval(sel, e => { e.scrollIntoView({ block: "start" }); const b = e.getBoundingClientRect(); return { x: Math.max(0, b.x + scrollX - 8), y: Math.max(0, b.y + scrollY - 8), width: b.width + 16, height: Math.min(b.height + 16, 1100) }; });
  await new Promise(r => setTimeout(r, 150)); return r;
}
