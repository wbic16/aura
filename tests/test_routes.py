#!/usr/bin/env python3
"""Route-table test for app/aura.py — stdlib only, no network, no secrets.
Run:  python3 tests/test_routes.py        (deploy/deploy.sh --check runs it too)

Starts the real Handler on an ephemeral 127.0.0.1 port with dummy secrets and
checks: every STATIC path is served (GET and HEAD) byte-for-byte from the repo,
the new pages/scripts are in the table, and nothing outside the allow-list is
reachable (no .git, no app/, no aura.phext, no path traversal)."""
import http.client, importlib.util, os, sys, threading, unittest
from http.server import ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
import json, tempfile
os.environ.update(AURA_SSO_SECRET="test-only-not-a-secret", AURA_SESSION_SECRET="test-only-not-a-secret",
                  AURA_PHEXT_PATH=os.path.join(tempfile.mkdtemp(prefix="aura-routes-"), "aura.phext"))
spec = importlib.util.spec_from_file_location("aura_app", os.path.join(ROOT, "app", "aura.py"))
aura = importlib.util.module_from_spec(spec); spec.loader.exec_module(aura)


class Routes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), aura.Handler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.srv.server_close()

    def req(self, method, path, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        c.putrequest(method, path, skip_host=False); c.putheader("Content-Length", str(len(body or b"")))
        c.endheaders(body or b"")
        r = c.getresponse(); data = r.read(); c.close()
        return r.status, dict(r.getheaders()), data

    def test_static_table_files_exist_and_match(self):
        for path, (name, ctype) in aura.STATIC.items():
            with open(os.path.join(ROOT, *name.split("/")), "rb") as f: want = f.read()
            st, hd, data = self.req("GET", path)
            self.assertEqual(st, 200, path); self.assertEqual(data, want, path)
            self.assertEqual(hd["Content-Type"], ctype, path)
            st, hd, data = self.req("HEAD", path)
            self.assertEqual(st, 200, "HEAD " + path); self.assertEqual(data, b"")
            self.assertEqual(int(hd["Content-Length"]), len(want), "HEAD length " + path)

    def test_new_site_files_are_served(self):
        for p in ("/aura-art.js", "/map.js", "/map.html", "/map", "/style.css"):
            self.assertIn(p, aura.STATIC)
            self.assertEqual(self.req("GET", p)[0], 200, p)

    def test_everything_else_is_404(self):
        for p in ("/index.html", "/README.md", "/aura.phext", "/app/aura.py", "/tests/test_routes.py",
                  "/.git/HEAD", "/.git/config", "/PROBES.md", "/data/", "/data/placement.json", "/data/../app/aura.py",
                  "/../README.md", "/%2e%2e/README.md", "/map.js/../app/aura.py", "/deploy/deploy.sh"):
            st, _, _ = self.req("GET", p); self.assertEqual(st, 404, p)
            st, _, _ = self.req("HEAD", p); self.assertEqual(st, 404, "HEAD " + p)

    def test_real_placement_data_is_not_public(self):
        """The real 522-handle file stays on disk for the server only. Nobody has approved
        anyone here, so no public response may contain any real handle."""
        self.assertEqual(self.req("GET", "/data/placement.json")[0], 404)
        self.assertEqual(self.req("HEAD", "/data/placement.json")[0], 404)
        self.assertNotIn("/data/placement.json", aura.STATIC)
        with open(os.path.join(ROOT, "data", "placement.json"), encoding="utf-8") as f:
            handles = [m["handle"] for m in json.load(f)["members"]]
        self.assertGreater(len(handles), 500)
        st, hd, data = self.req("GET", "/api/placements"); self.assertEqual(st, 200)
        self.assertEqual(json.loads(data)["members"], []); self.assertIn("no-store", hd["Cache-Control"])
        # probes.json is public but stripped: the ten statements, none of Will's placement notes
        st, _, data = self.req("GET", "/probes.json"); self.assertEqual(st, 200)
        probes = json.loads(data); self.assertEqual(len(probes), 10)
        for p in probes: self.assertEqual(set(p) - set(aura.PROBE_PUBLIC_FIELDS), set())
        t = data.decode()
        for word in ("rationale", "Wavefront 1 member", "default-unmeasured", "contact points", "record-placed",
                     "placement.json", "expected_direction", "source"):
            self.assertNotIn(word, t)
        self.assertEqual(self.req("HEAD", "/probes.json")[0], 200)
        probe_authors = {p["author_handle"] for p in probes}   # public tweet authors, not placements
        for path in list(aura.STATIC) + ["/api/placements", "/api/me"]:
            t = self.req("GET", path)[2].decode("utf-8", "replace")
            for h in handles:
                if h not in probe_authors: self.assertNotIn('"' + h + '"', t, path)

    def test_sso_and_write_path_unchanged(self):
        st, hd, _ = self.req("GET", "/login")
        self.assertEqual(st, 302); self.assertTrue(hd["Location"].startswith("https://phext.tech/api/auth/sso/aura?return="))
        self.assertEqual(self.req("GET", "/api/auth/callback")[0], 403)
        self.assertEqual(self.req("POST", "/api/place", b"{}")[0], 401)
        self.assertEqual(self.req("POST", "/map", b"{}")[0], 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
