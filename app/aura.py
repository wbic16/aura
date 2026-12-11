#!/usr/bin/env python3
"""aura.phext.io — consumer backend.

The site is mostly static (index.html, map.html, scripts), served from an
explicit allow-list (STATIC below), plus a small API:

  GET  /api/placements   PUBLIC. Only the people who have signed in and approved
                         being shown (see "Consent" below). Nothing else about
                         anyone is reachable over HTTP: the raw handle-to-cell
                         file (data/placement.json) is read from disk by this
                         process and is NOT in the allow-list (404).
  GET  /api/me           the signed-in person's own consent state (nothing about
                         anyone else; {"signedIn": false} without a session).
  POST /api/consent      {"action": "approve" | "withdraw"} — session required;
                         records the person's own choice. Needs the header
                         X-Aura-Consent: 1 (a cross-site page cannot send it).
  POST /api/place        placement write path (unchanged).

Consent ("The Exocortex is Opt-In"): a Wavefront 1 placement is shown only after
that person signs in (the SSO below, unchanged) and explicitly approves it, and
stops being shown the moment they withdraw. The session handle must match the
placement's handle (case-insensitive, "@" ignored); if it does not match, nobody
is shown (fail closed). Approvals are append-only hops in aura.phext ("aura
consent" scrolls, kind approval | withdrawal); the latest hop per handle wins.
The history is kept in aura.phext, which is never served.

The write path refuses to start without its secrets; the operator step is:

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
AURA_PHEXT_PATH (default ../aura.phext), AURA_JTI_PATH, AURA_PORT (8454),
AURA_PLACEMENT_PATH (default data/placement.json — read from disk, never served).
"""
import base64, hashlib, hmac, json, os, re, sys, threading, time, urllib.request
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
PLACEMENT_RAW = os.environ.get("AURA_PLACEMENT_PATH", os.path.join(ROOT, "data", "placement.json"))
# What an approved person's entry may contain publicly (nothing else leaves the server).
PUBLIC_FIELDS = ("handle", "name", "class_", "region_original", "levels", "cell",
                 "cell_index", "score_sources")
# probes.json holds the ten probe statements plus Will's working notes on each
# (source, rationale ...) which describe the placements of the people who wrote them.
# Only what the page needs is public.
PROBE_PUBLIC_FIELDS = ("tweet_text", "author_handle", "primary_axis", "axis_index",
                       "agree_level", "disagree_level")
PROBES_PATH = os.path.join(ROOT, "probes.json")
_lock = threading.Lock()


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


# ── consent ──────────────────────────────────────────────────────────────────
def norm_handle(h):
    return str(h or "").strip().lower().lstrip("@")

def clean(v):
    return re.sub(r"[\x00-\x1f\x7f]", " ", str(v if v is not None else ""))[:200]

_raw = {"key": None, "by": {}, "field": ""}

def raw_placements():
    """handle(normalised) -> member dict, from the raw file on disk (never served)."""
    try:
        st = os.stat(PLACEMENT_RAW); key = (st.st_mtime_ns, st.st_size)
    except OSError:
        return {}, ""
    with _lock:
        if _raw["key"] != key:
            with open(PLACEMENT_RAW, encoding="utf-8") as f: d = json.load(f)
            _raw.update(key=key, field=d.get("field", ""),
                        by={norm_handle(m["handle"]): m for m in d.get("members", []) if m.get("handle")})
        return _raw["by"], _raw["field"]

def consent_state():
    """normalised handle -> "approval" | "withdrawal" (latest hop wins), from aura.phext."""
    try:
        with open(PHEXT_PATH, "rb") as f: text = f.read().decode("utf-8", "replace")
    except OSError:
        return {}
    out = {}
    for scroll in text.split("\x02"):
        lines = scroll.split("\n")
        if lines[0].strip() != "aura consent": continue
        kv = {}
        for ln in lines[1:]:
            if ": " in ln:
                k, v = ln.split(": ", 1); kv[k.strip()] = v.strip()
        if kv.get("kind") in ("approval", "withdrawal") and kv.get("handle"):
            out[norm_handle(kv["handle"])] = kv["kind"]
    return out

def public_probes():
    try:
        with open(PROBES_PATH, encoding="utf-8") as f: probes = json.load(f)
    except (OSError, ValueError):
        return None
    return json.dumps([{k: p[k] for k in PROBE_PUBLIC_FIELDS if k in p} for p in probes],
                      ensure_ascii=False, separators=(",", ":")).encode()

def approved_members():
    by, _ = raw_placements(); st = consent_state()
    return [{k: m[k] for k in PUBLIC_FIELDS if k in m}
            for h, m in by.items() if st.get(h) == "approval"]

def record_consent(sess, kind):
    """Append the person's own approval/withdrawal. Returns their new state."""
    by, _ = raw_placements(); h = norm_handle(sess.get("handle")); m = by.get(h) if h else None
    if m is None: return None
    scroll = (f"aura consent\nwho: {clean(sess.get('who'))}\nhandle: {clean(m['handle'])}\n"
              f"kind: {kind}\nee: {int((time.time() - 1795327200) // 420) + 1}\n")
    with _lock:
        with open(PHEXT_PATH, "ab") as f: f.write(("\x02" + scroll).encode())
    return consent_state().get(h) == "approval"

def my_state(sess):
    if not sess: return {"signedIn": False}
    h = norm_handle(sess.get("handle")); by, _ = raw_placements()
    placed = bool(h) and h in by
    return {"signedIn": True, "handle": clean(sess.get("handle")) or None, "placed": placed,
            "approved": placed and consent_state().get(h) == "approval"}


# The static site is served from an explicit allow-list — nothing else under
# ROOT is reachable (no .git, no app/, no aura.phext, no data/placement.json —
# that file is read by this process only; the public view is /api/placements).
# /probes.json is served separately, stripped to PROBE_PUBLIC_FIELDS.
# Adding a page or a script
# to the site means adding it here; tests/test_routes.py checks the table.
STATIC = {
    "/":                  ("index.html",          "text/html; charset=utf-8"),
    "/map":               ("map.html",            "text/html; charset=utf-8"),
    "/map.html":          ("map.html",            "text/html; charset=utf-8"),
    "/style.css":         ("style.css",           "text/css; charset=utf-8"),
    "/app.js":            ("app.js",              "text/javascript"),
    "/aura-art.js":       ("aura-art.js",         "text/javascript"),
    "/map.js":            ("map.js",              "text/javascript"),
    "/consent.js":        ("consent.js",          "text/javascript"),
    "/config.json":       ("config.json",         "application/json"),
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

    def send_json(self, obj, status=200):
        body = json.dumps(obj, separators=(",", ":")).encode()
        self.send_response(status); self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store"); self.send_header("Vary", "Cookie")
        self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)

    def send_probes(self, head=False):
        body = public_probes()
        if body is None: self.send_error(404); return
        self.send_response(200); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body))); self.end_headers()
        if not head: self.wfile.write(body)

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
        if u.path == "/probes.json":
            self.send_probes(head=True)
        elif u.path in STATIC:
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
        elif u.path == "/probes.json":
            self.send_probes()
        elif u.path == "/api/placements":
            _, field = raw_placements()
            self.send_json({"field": field, "approved_only": True, "members": approved_members()})
        elif u.path == "/api/me":
            self.send_json(my_state(self.session()))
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

    def consent(self):
        sess = self.session()
        if not sess: self.send_error(401); return
        if self.headers.get("X-Aura-Consent") != "1": self.send_error(403); return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 1024: raise ValueError
            action = json.loads(self.rfile.read(n) or b"{}").get("action")
            assert action in ("approve", "withdraw")
        except Exception:
            self.send_error(400); return
        st = my_state(sess)
        if not st["placed"]:
            self.send_json(dict(st, error="no placement is recorded for this handle"), 404); return
        record_consent(sess, "approval" if action == "approve" else "withdrawal")
        self.send_json(my_state(sess))

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/api/consent": self.consent(); return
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
