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
os.environ.update(AURA_SSO_SECRET="test-only-not-a-secret", AURA_SESSION_SECRET="test-only-not-a-secret")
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
                  "/.git/HEAD", "/.git/config", "/PROBES.md", "/data/", "/data/../app/aura.py",
                  "/../README.md", "/%2e%2e/README.md", "/map.js/../app/aura.py", "/deploy/deploy.sh"):
            st, _, _ = self.req("GET", p); self.assertEqual(st, 404, p)
            st, _, _ = self.req("HEAD", p); self.assertEqual(st, 404, "HEAD " + p)

    def test_sso_and_write_path_unchanged(self):
        st, hd, _ = self.req("GET", "/login")
        self.assertEqual(st, 302); self.assertTrue(hd["Location"].startswith("https://phext.tech/api/auth/sso/aura?return="))
        self.assertEqual(self.req("GET", "/api/auth/callback")[0], 403)
        self.assertEqual(self.req("POST", "/api/place", b"{}")[0], 401)
        self.assertEqual(self.req("POST", "/map", b"{}")[0], 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
