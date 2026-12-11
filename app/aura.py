#!/usr/bin/env python3
"""aura.phext.io — consumer backend (future; NOT deployed in v1).

The v1 site is static: lookup, probe scoring and the map run client-side from
data/placement.json + probes.json. This server serves those files from an
explicit allow-list (STATIC below) and is the write-path leg.
It refuses to start without its secrets; the operator step is:

  1. phext-lattice gains the SSO audience "aura" (branch
     emise/aura-sso-audience) and is merged to exo;
  2. Will, on awsbox: appends PHEXT_SSO_AURA_URL=https://aura.phext.io
     to /etc/phext-edit/oauth.env, redeploys phext-edit, and hands this
     app its secrets (AURA_SSO_SECRET = the shared PHEXT_SSO_SECRET
     value; AURA_SESSION_SECRET = generated locally for aura only).

phext.tech SSO shape (copied from the house pattern, console.py):
  - sign-in:  GET /login -> 302 {SSO_BASE}/api/auth/sso/aura?return=<path>
  - callback: GET /api/auth/callback?assertion=<token>
      token = base64url(payload-json) "." base64url(HMAC-SHA256(secret, body))
      claims: aud, who, handle, name, email, editor, ret, iat, exp, jti
      verify: signature (constant-time) -> aud == "aura" -> exp -> iat
      skew -> jti burned server-side on first use (replay rejected)
  - session: our own sealed cookie under AURA_SESSION_SECRET.

Placement writes: POST /api/place (session required) appends one hop to
aura.phext — via the back-channel SQ endpoint when AURA_SQ_ENDPOINT is
set, else a local append to AURA_PHEXT_PATH. Either way the durable
record is aura.phext in wbic16/aura (see aura.phext's genesis scroll for
the format). Placement is permanent; repositioning appends a new hop of
kind "reposition" — it never edits an earlier hop.

Stdlib only. Env: AURA_SSO_SECRET, AURA_SESSION_SECRET,
AURA_SSO_BASE (default https://phext.tech), AURA_SQ_ENDPOINT (optional),
AURA_PHEXT_PATH (default ../aura.phext), AURA_JTI_PATH, AURA_PORT (8454).
"""
import base64, hashlib, hmac, json, os, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, quote

_env = os.environ.get
SSO_BASE = _env("AURA_SSO_BASE", "https://phext.tech").rstrip("/")
SSO_SECRET = _env("AURA_SSO_SECRET", "")
SESSION_SECRET = _env("AURA_SESSION_SECRET", "")
AUD = "aura"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PHEXT_PATH = os.environ.get("AURA_PHEXT_PATH", os.path.join(ROOT, "aura.phext"))
JTI_PATH = os.environ.get("AURA_JTI_PATH", os.path.join(ROOT, "app", ".jti-burned"))
SQ_ENDPOINT = os.environ.get("AURA_SQ_ENDPOINT", "")


def b64url(d): return base64.urlsafe_b64encode(d).rstrip(b"=").decode()
def b64url_dec(s): return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

def seal(secret, claims):
    body = b64url(json.dumps(claims, separators=(",", ":")).encode())
    sig = b64url(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
    return body + "." + sig

def open_sealed(secret, token):
    try:
        body, sig = token.split(".")
        want = b64url(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, want): return None
        return json.loads(b64url_dec(body))
    except Exception:
        return None

def burn_jti(jti, exp):
    seen = {}
    if os.path.exists(JTI_PATH):
        for line in open(JTI_PATH):
            try:
                k, v = line.rsplit(" ", 1); seen[k] = int(v)
            except ValueError: pass
    if jti in seen: return False
    seen = {k: v for k, v in seen.items() if v > time.time()}
    seen[jti] = exp
    with open(JTI_PATH, "w") as f:
        for k, v in seen.items(): f.write(f"{k} {v}\n")
    return True

def clamp_path(p, default="/"):
    if not p or not p.startswith("/") or p.startswith("//") or "://" in p:
        return default
    return p

def append_placement_hop(scroll_text):
    """Append one placement hop (universe) to aura.phext. Chain break
    0x02 separates universes; the scroll itself is written at its cell
    coordinate by the SQ layer — locally we append break + text and let
    the coordinate ride in the scroll header (see aura.phext format)."""
    data = ("\x02" + scroll_text).encode()
    if SQ_ENDPOINT:
        req = urllib.request.Request(SQ_ENDPOINT, data=data,
                                     headers={"Content-Type": "text/plain"})
        urllib.request.urlopen(req, timeout=10).read()
    else:
        with open(PHEXT_PATH, "ab") as f: f.write(data)


# The static site is served from an explicit allow-list — nothing else under
# ROOT is reachable (no .git, no app/, no aura.phext). Adding a page or a script
# to the site means adding it here; tests/test_routes.py checks the table.
STATIC = {
    "/":                  ("index.html",          "text/html; charset=utf-8"),
    "/map":               ("map.html",            "text/html; charset=utf-8"),
    "/map.html":          ("map.html",            "text/html; charset=utf-8"),
    "/style.css":         ("style.css",           "text/css; charset=utf-8"),
    "/app.js":            ("app.js",              "text/javascript"),
    "/aura-art.js":       ("aura-art.js",         "text/javascript"),
    "/map.js":            ("map.js",              "text/javascript"),
    "/probes.json":       ("probes.json",         "application/json"),
    "/config.json":       ("config.json",         "application/json"),
    "/data/placement.json": ("data/placement.json", "application/json"),
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args): pass

    def session(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            part = part.strip()
            if part.startswith("aura_session="):
                c = open_sealed(SESSION_SECRET, part[len("aura_session="):])
                if c and c.get("exp", 0) > time.time(): return c
        return None

    def redirect(self, loc, extra=None):
        self.send_response(302); self.send_header("Location", loc)
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers()

    def send_file(self, path, ctype, head=False):
        try:
            with open(path, "rb") as f: body = f.read()
        except OSError:
            self.send_error(404); return
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body))); self.end_headers()
        if not head: self.wfile.write(body)

    def do_HEAD(self):
        """HEAD for the static allow-list only (deploy verification, caches).
        Everything else keeps its GET behaviour, so a HEAD never has side effects."""
        u = urlparse(self.path)
        if u.path in STATIC:
            name, ctype = STATIC[u.path]
            self.send_file(os.path.join(ROOT, *name.split("/")), ctype, head=True)
        else:
            self.send_error(404)

    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == "/login":
            if not SSO_SECRET:
                self.send_error(503, "SSO being switched on"); return
            ret = clamp_path((q.get("return") or ["/"])[0])
            self.redirect(f"{SSO_BASE}/api/auth/sso/{AUD}?return={quote(ret)}")
        elif u.path == "/api/auth/callback":
            self.callback(q)
        elif u.path in STATIC:
            name, ctype = STATIC[u.path]
            self.send_file(os.path.join(ROOT, *name.split("/")), ctype)
        else:
            self.send_error(404)

    def callback(self, q):
        claims = open_sealed(SSO_SECRET, (q.get("assertion") or [""])[0]) if SSO_SECRET else None
        if not claims or claims.get("aud") != AUD: self.send_error(403); return
        now = time.time()
        if claims.get("exp", 0) <= now or claims.get("iat", 0) > now + 60:
            self.send_error(403); return
        if not claims.get("jti") or not burn_jti(claims["jti"], claims["exp"]):
            self.send_error(403); return
        sess = {"who": claims.get("who"), "handle": claims.get("handle"),
                "name": claims.get("name"), "email": claims.get("email"),
                "exp": int(now) + 30 * 24 * 3600}
        cookie = ("aura_session=" + seal(SESSION_SECRET, sess) +
                  "; Path=/; HttpOnly; Secure; SameSite=Lax")
        self.redirect(clamp_path(claims.get("ret") or "/"),
                      {"Set-Cookie": cookie})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path != "/api/place": self.send_error(404); return
        sess = self.session()
        if not sess: self.send_error(401); return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}")
            levels = [int(x) for x in body["levels"]]
            assert len(levels) == 9 and all(1 <= x <= 4 for x in levels)
        except Exception:
            self.send_error(400); return
        cell = ".".join(map(str, levels[0:3])) + "/" + ".".join(map(str, levels[3:6])) \
               + "/" + ".".join(map(str, levels[6:9]))
        idx = sum((levels[i] - 1) * 4 ** (8 - i) for i in range(9))
        ee = int((time.time() - 1795327200) // 420) + 1
        scroll = (f"aura placement\nwho: {sess['who']}\nhandle: {sess.get('handle')}\n"
                  f"kind: {body.get('kind', 'probe-placement')}\n"
                  f"levels: {' '.join(map(str, levels))}\ncell: {cell}\nindex: {idx}\n"
                  f"provenance: {body.get('provenance', '')}\nee: {ee}\n")
        append_placement_hop(scroll)
        out = json.dumps({"cell": cell, "index": idx}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out))); self.end_headers()
        self.wfile.write(out)


if __name__ == "__main__":
    if not (SSO_SECRET and SESSION_SECRET):
        print("AURA_SSO_SECRET / AURA_SESSION_SECRET unset — write path OFF; "
              "refusing to serve a half-configured backend.", file=sys.stderr)
        sys.exit(2)
    port = int(os.environ.get("AURA_PORT", "8454"))
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
