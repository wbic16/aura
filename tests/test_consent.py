#!/usr/bin/env python3
"""Consent-gate tests for app/aura.py — stdlib only, no network, no real secrets.
Run:  python3 tests/test_consent.py        (deploy/deploy.sh --check runs it too)

Runs the real Handler on an ephemeral port against a SYNTHETIC placement file
(tests/fixtures/placement-fixture.json: fake @demo_* people) and a temp aura.phext.
Signs people in through the real SSO callback (assertion minted with the dummy
SSO secret, jti burned on first use). Checks: an unapproved person leaks nothing
through any endpoint; sign-in alone shows nothing; sign-in + approve shows exactly
that person's public fields; withdraw hides them again; the raw file is a 404."""
import base64, hashlib, hmac, http.client, importlib.util, json, os, sys, tempfile, threading, time, unittest
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
TMP = tempfile.mkdtemp(prefix="aura-consent-")
FIX = os.path.join(HERE, "fixtures", "placement-fixture.json")
SSO, SESS = "test-sso-secret-not-real", "test-session-secret-not-real"
os.environ.update(AURA_SSO_SECRET=SSO, AURA_SESSION_SECRET=SESS, AURA_PLACEMENT_PATH=FIX,
                  AURA_PHEXT_PATH=os.path.join(TMP, "aura.phext"), AURA_JTI_PATH=os.path.join(TMP, "jti"))
spec = importlib.util.spec_from_file_location("aura_app", os.path.join(ROOT, "app", "aura.py"))
aura = importlib.util.module_from_spec(spec); spec.loader.exec_module(aura)
FIXTURE = json.load(open(FIX))
ALL = FIXTURE["members"]
PUBLIC = set(aura.PUBLIC_FIELDS)
_n = [0]

def b64(d): return base64.urlsafe_b64encode(d).rstrip(b"=").decode()
def assertion(handle, who="github:1"):
    _n[0] += 1; now = int(time.time())
    body = b64(json.dumps({"aud": "aura", "who": who, "handle": handle, "name": "t", "email": "t@example.invalid",
                           "iat": now, "exp": now + 300, "jti": f"jti-{os.getpid()}-{_n[0]}", "ret": "/"}).encode())
    return body + "." + b64(hmac.new(SSO.encode(), body.encode(), hashlib.sha256).digest())


class Consent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), aura.Handler); cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.srv.server_close()

    def setUp(self):  # every test starts with nobody approved
        open(aura.PHEXT_PATH, "wb").write(b"aura.phext test genesis\n")

    def req(self, method, path, body=None, cookie=None, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        h = dict(headers or {})
        if cookie: h["Cookie"] = cookie
        if body is not None: h["Content-Type"] = "application/json"
        c.request(method, path, body=json.dumps(body).encode() if body is not None else None, headers=h)
        r = c.getresponse(); data = r.read(); c.close()
        return r.status, dict(r.getheaders()), data

    def sign_in(self, handle, who="github:1"):
        st, hd, _ = self.req("GET", "/api/auth/callback?assertion=" + assertion(handle, who))
        self.assertEqual(st, 302)
        return hd["Set-Cookie"].split(";")[0]

    def consent(self, cookie, action):
        return self.req("POST", "/api/consent", {"action": action}, cookie, {"X-Aura-Consent": "1"})

    def shown(self):
        st, hd, data = self.req("GET", "/api/placements"); self.assertEqual(st, 200)
        self.assertIn("no-store", hd["Cache-Control"])
        return json.loads(data)["members"]

    def everything_public(self):
        """Every body an anonymous visitor can fetch."""
        out = []
        for p in list(aura.STATIC) + ["/probes.json", "/api/placements", "/api/me", "/nope", "/data/placement.json", "/aura.phext"]:
            out.append((p, self.req("GET", p)[2]))
        out.append(("POST /api/consent", self.consent(None, "approve")[2]))
        return out

    # ── unapproved: nothing leaks ──────────────────────────────────────────
    def test_nobody_approved_nothing_is_shown(self):
        self.assertEqual(self.shown(), [])
        for path, body in self.everything_public():
            t = body.decode("utf-8", "replace")
            for m in ALL:
                for needle in (m["handle"], m["name"], m["cell"], m["coordinate_original"]):
                    if path.startswith("/api") or needle.startswith("@demo"):
                        self.assertNotIn(needle, t, f"{needle} leaked via {path}")
        self.assertEqual(json.loads(self.req("GET", "/api/me")[2]), {"signedIn": False})

    def test_raw_placement_file_is_404_everywhere(self):
        for p in ("/data/placement.json", "/data/placement.json?x=1", "/data/", "/data", "/placement.json",
                  "/%64ata/placement.json", "/data/../data/placement.json", "/tests/fixtures/placement-fixture.json"):
            self.assertEqual(self.req("GET", p)[0], 404, p)
            self.assertEqual(self.req("HEAD", p)[0], 404, "HEAD " + p)
        self.assertNotIn("/data/placement.json", aura.STATIC)

    def test_served_scripts_do_not_fetch_the_raw_file(self):
        for p, (name, _) in aura.STATIC.items():
            if name.endswith((".js", ".html")):
                with open(os.path.join(ROOT, name), encoding="utf-8") as f: src = f.read()
                self.assertNotIn('fetch("data/placement.json"', src, name)
                self.assertNotIn("fetch('data/placement.json'", src, name)
                self.assertNotIn("/data/placement.json", src.replace("never served", ""), name)

    # ── sign in alone is not consent ───────────────────────────────────────
    def test_sign_in_without_approval_shows_nothing_not_even_to_them(self):
        c = self.sign_in("@demo_aria")
        me = json.loads(self.req("GET", "/api/me", cookie=c)[2])
        self.assertEqual(me, {"signedIn": True, "handle": "@demo_aria", "placed": True, "approved": False})
        self.assertEqual(self.shown(), [])
        self.assertEqual(json.loads(self.req("GET", "/api/placements", cookie=c)[2])["members"], [])

    def test_sign_in_and_approve_then_withdraw(self):
        c = self.sign_in("@demo_aria")
        st, _, body = self.consent(c, "approve"); self.assertEqual(st, 200)
        self.assertTrue(json.loads(body)["approved"])
        got = self.shown(); self.assertEqual([m["handle"] for m in got], ["@demo_aria"])
        aria = next(m for m in ALL if m["handle"] == "@demo_aria")
        self.assertEqual(set(got[0]), PUBLIC)                                  # only the public fields
        for k in PUBLIC: self.assertEqual(got[0][k], aria[k])
        txt = json.dumps(self.shown())
        for other in ALL:
            if other["handle"] != "@demo_aria":
                self.assertNotIn(other["handle"], txt); self.assertNotIn(other["name"], txt)
        for hidden in ("9.9.9", "continuous_scores", "coordinate_original", "values_original", '"counts"'):
            self.assertNotIn(hidden, txt)
        # visible to a stranger, with no session
        self.assertEqual([m["handle"] for m in json.loads(self.req("GET", "/api/placements")[2])["members"]], ["@demo_aria"])
        # withdraw: hidden again, at once
        st, _, body = self.consent(c, "withdraw"); self.assertEqual(st, 200)
        self.assertFalse(json.loads(body)["approved"]); self.assertEqual(self.shown(), [])
        # approve again works; history is append-only in aura.phext (not served)
        self.consent(c, "approve"); self.assertEqual(len(self.shown()), 1)
        hist = open(aura.PHEXT_PATH, "rb").read().decode()
        self.assertEqual(hist.count("aura consent"), 3)
        self.assertEqual(self.req("GET", "/aura.phext")[0], 404)

    def test_approval_is_per_person_and_cell_mates_stay_hidden(self):
        # aria, basil and cedar share a cell; only aria approves.
        self.consent(self.sign_in("@demo_aria"), "approve")
        got = self.shown()
        self.assertEqual([m["handle"] for m in got], ["@demo_aria"])
        self.assertEqual(sum(1 for m in got if m["cell"] == got[0]["cell"]), 1)   # no count of the unapproved
        # basil signs in but does not approve: still only aria
        self.sign_in("@demo_basil"); self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])
        # basil withdrawing without ever approving changes nothing and does not show them
        self.consent(self.sign_in("@demo_basil"), "withdraw"); self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])

    def test_handle_matching_is_case_and_at_insensitive_but_exact(self):
        c = self.sign_in("DEMO_ARIA"); self.consent(c, "approve")
        self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])
        c2 = self.sign_in("@demo_aria2")                       # not a placed handle: fail closed
        self.assertFalse(json.loads(self.req("GET", "/api/me", cookie=c2)[2])["placed"])
        st, _, body = self.consent(c2, "approve"); self.assertEqual(st, 404)
        self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])

    def test_signed_in_without_a_handle_is_never_shown(self):
        c = self.sign_in("")
        self.assertEqual(json.loads(self.req("GET", "/api/me", cookie=c)[2])["placed"], False)
        self.assertEqual(self.consent(c, "approve")[0], 404); self.assertEqual(self.shown(), [])

    def test_a_crafted_identity_cannot_approve_someone_else(self):
        # newline injection through the SSO "who" / "handle" fields must not forge a hop
        evil = "github:1\nhandle: @demo_dara\nkind: approval"
        c = self.sign_in("@demo_aria", who=evil); self.consent(c, "approve")
        self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])
        c = self.sign_in("@demo_fern\nkind: approval\nhandle: @demo_dara"); self.assertEqual(self.consent(c, "approve")[0], 404)
        self.assertEqual([m["handle"] for m in self.shown()], ["@demo_aria"])

    # ── the endpoints themselves ───────────────────────────────────────────
    def test_consent_endpoint_guards(self):
        self.assertEqual(self.req("POST", "/api/consent", {"action": "approve"}, None, {"X-Aura-Consent": "1"})[0], 401)
        c = self.sign_in("@demo_aria")
        self.assertEqual(self.req("POST", "/api/consent", {"action": "approve"}, c)[0], 403)      # no CSRF header
        self.assertEqual(self.consent(c, "delete-everything")[0], 400)
        self.assertEqual(self.req("POST", "/api/consent", {"nope": 1}, c, {"X-Aura-Consent": "1"})[0], 400)
        self.assertEqual(self.req("GET", "/api/consent")[0], 404)
        self.assertEqual(self.shown(), [])

    def test_forged_cookie_is_not_a_session(self):
        fake = "aura_session=" + b64(json.dumps({"handle": "@demo_aria", "who": "x", "exp": int(time.time()) + 999}).encode()) + ".AAAA"
        self.assertEqual(json.loads(self.req("GET", "/api/me", cookie=fake)[2]), {"signedIn": False})
        self.assertEqual(self.consent(fake, "approve")[0], 401)

    def test_assertion_replay_is_rejected(self):
        a = assertion("@demo_aria"); path = "/api/auth/callback?assertion=" + a
        self.assertEqual(self.req("GET", path)[0], 302); self.assertEqual(self.req("GET", path)[0], 403)

    def test_missing_raw_file_fails_closed(self):
        old = aura.PLACEMENT_RAW
        try:
            aura.PLACEMENT_RAW = os.path.join(TMP, "does-not-exist.json"); aura._raw["key"] = None
            self.assertEqual(self.shown(), [])
        finally:
            aura.PLACEMENT_RAW = old; aura._raw["key"] = None


if __name__ == "__main__":
    unittest.main(verbosity=2)
