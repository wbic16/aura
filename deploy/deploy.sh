#!/usr/bin/env bash
# Deploy aura.phext.io on the host that serves it (Will's phext.io server, "awsbox").
#
#   bash deploy/deploy.sh [--check | --dry-run | --verify-only | --rollback SHA]
#                         [--branch exo] [--service NAME] [--app-dir DIR] [--domain NAME]
#
# What "deploy" means for this site (see deploy/deploy.md):
#   aura.phext.io is nginx -> 127.0.0.1:PORT -> app/aura.py (stdlib Python), run from a
#   git checkout. Content and code both live in that checkout, so a deploy is:
#     1. back up the files the app writes (aura.phext, app/.jti-burned) — never reset them,
#     2. fast-forward the checkout to origin/BRANCH (never `reset --hard`, never force),
#     3. restart the aura service (aura.py serves from an allow-list; new files need it),
#     4. verify the live site over HTTPS: pages, scripts, the consent API, and that private
#        paths — above all the raw handle-to-cell file data/placement.json — are 404.
#   nginx, TLS, secrets and the unit file are NOT touched. Secrets are never read or printed.
#
# Modes
#   --check        Local self-test of the checkout: shell syntax, py_compile, route-table test,
#                  nginx-discovery parser fixture. No sudo, no network, touches nothing.
#   --dry-run      On the host, read-only: discover nginx vhost, upstream port, service, checkout,
#                  current vs origin commit, local modifications. Changes nothing.
#   --verify-only  Run just the HTTPS verification against the live domain (no sudo needed).
#                  (VERIFY_BASE=http://127.0.0.1:PORT points it at a local copy, for testing.)
#   --rollback SHA Check out SHA (detached) in the checkout, restart, verify.
#   (no flag)      Deploy.
#
# Run as a sudo-capable account (ubuntu), not root. The checkout and service belong to
# SERVICE_USER (wbic16 unless the unit says otherwise).
set -euo pipefail

BRANCH="${BRANCH:-exo}"
DOMAIN="${DOMAIN:-aura.phext.io}"
AURA_SERVICE="${AURA_SERVICE:-}"        # auto-detected from systemd when empty
APP_DIR="${APP_DIR:-}"                  # auto-detected from the unit's ExecStart when empty
APP_DIR_FALLBACK="/source/aura"         # house convention: /source/<repo>
SERVICE_USER="${SERVICE_USER:-}"        # auto-detected from the unit's User= when empty
MODE=deploy; ROLLBACK_SHA=""
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

die() { printf 'deploy.sh: %s\n' "$*" >&2; exit 1; }
log() { printf '==> %s\n' "$*"; }
usage() { sed -n '2,29p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# Print "PROXY url" / "ROOT path" for every server block whose server_name lists $1.
# Reads `nginx -T` output on stdin. Comments are stripped; braces are counted.
nginx_blocks_for() {
  sed 's/#.*//' | awk -v dom="$1" '
    { line=$0
      if (!insrv && line ~ /^[[:space:]]*server[[:space:]]*\{/) { insrv=1; sdepth=0; m=0; p=""; r="" }
      if (insrv) {
        if (line ~ /server_name/) { n=split(line, w, /[[:space:];]+/); for (i=1;i<=n;i++) if (w[i]==dom) m=1 }
        if (p=="" && match(line, /(^|[[:space:];{])proxy_pass[[:space:]]+[^[:space:];]+/)) { p=substr(line, RSTART, RLENGTH); sub(/^[^p]*proxy_pass[[:space:]]+/,"",p) }
        if (sdepth==1 && line ~ /^[[:space:]]*root[[:space:]]/) { r=line; sub(/^[[:space:]]*root[[:space:]]+/,"",r); sub(/;.*/,"",r) }
      }
      o=gsub(/\{/,"{",line); c=gsub(/\}/,"}",line); depth+=o-c
      if (insrv) { sdepth+=o-c; if (sdepth<=0) { if (m) { if (p!="") print "PROXY " p; if (r!="") print "ROOT " r } insrv=0 } }
    }' | sort -u
}

# ── --check: local, no sudo, no network, touches nothing ─────────────────────
run_check() {
  log "bash syntax";           bash -n "${BASH_SOURCE[0]}"
  command -v python3 >/dev/null || die "python3 is required for --check"
  log "py_compile app/aura.py"; (cd "$REPO_DIR" && python3 -B -c "import ast,sys; ast.parse(open('app/aura.py').read())")
  log "route table test";      python3 -B "$REPO_DIR/tests/test_routes.py"
  log "consent gate test";     python3 -B "$REPO_DIR/tests/test_consent.py"
  log "nginx discovery parser (fixture)"
  local fx got
  fx=$'http {\n  server {\n    listen 80;\n    server_name other.example;\n    proxy_pass http://127.0.0.1:9999;\n  }\n  server {\n    listen 443 ssl;\n    server_name www.x.test aura.phext.io;\n    location / {\n      proxy_pass http://127.0.0.1:8454;\n    }\n  }\n}\n'
  got="$(printf '%s' "$fx" | nginx_blocks_for aura.phext.io)"
  [[ "$got" == "PROXY http://127.0.0.1:8454" ]] || die "parser fixture failed: got '$got'"
  got="$(printf 'server { server_name aura.phext.io; location / { proxy_pass http://127.0.0.1:8454; } }\n' | nginx_blocks_for aura.phext.io)"
  [[ "$got" == "PROXY http://127.0.0.1:8454" ]] || die "one-line parser fixture failed: got '$got'"
  got="$(printf '%s' "$fx" | nginx_blocks_for nothere.example)"
  [[ -z "$got" ]] || die "parser fixture matched a domain it should not"
  if command -v node >/dev/null; then
    log "node tests"; node "$REPO_DIR/tests/scoring.test.mjs" >/dev/null; node "$REPO_DIR/tests/map.test.mjs" >/dev/null
  else
    log "node not found — skipping JS tests (run them where node is installed)"
  fi
  printf 'deploy.sh --check: ok\n'
}

# ── verification of the live site (curl only; no sudo) ───────────────────────
verify_live() {
  local base="${1:-https://${DOMAIN}}" fails=0 tmp code
  tmp="$(mktemp)"
  expect() {  # expect METHOD PATH CODE [needle]
    local m=$1 p=$2 want=$3 needle="${4:-}" args=(-sS --max-time 15 -o "$tmp" -w '%{http_code}')
    [[ "$m" == HEAD ]] && args=(-sS --max-time 15 -I -o "$tmp" -w '%{http_code}')
    [[ "$m" == POST ]] && args+=(-X POST -H 'Content-Type: application/json' -d '{"action":"withdraw"}')   # no session: must be refused, changes nothing
    code="$(curl "${args[@]}" "${base}${p}" || true)"
    if [[ "$code" != "$want" ]]; then printf '  FAIL %-4s %-24s got %s want %s\n' "$m" "$p" "$code" "$want"; fails=$((fails+1)); return; fi
    if [[ -n "$needle" ]] && ! grep -q -- "$needle" "$tmp"; then printf '  FAIL %-4s %-24s body lacks "%s"\n' "$m" "$p" "$needle"; fails=$((fails+1)); return; fi
    printf '  ok   %-4s %-24s %s\n' "$m" "$p" "$code"
  }
  log "verifying ${base}"
  expect GET  /                    200 "aura"
  if [[ "${VERIFY_BASIC:-0}" == 1 ]]; then
    log "basic checks only (rolled-back version predates the map)"
  else
    expect HEAD /                    200
    expect GET  /aura-art.js         200 "auraSVG"
    expect HEAD /aura-art.js         200
    expect GET  /map.html            200 "the Wavefront map"
    expect GET  /map                 200 "the Wavefront map"
    expect GET  /map.js              200 "groupByCell"
    expect GET  /style.css           200 "--gold"
  fi
  expect GET  /app.js              200 "scoreProbe"
  expect GET  /login               302
  expect GET  /.git/HEAD           404
  expect GET  /app/aura.py         404
  expect GET  /aura.phext          404
  expect GET  /probes.json         200 "tweet_text"
  if [[ "${VERIFY_BASIC:-0}" == 1 ]]; then
    :   # a rolled-back version predates the consent API; nothing more to check
  else
    # The raw handle-to-cell file must NOT be reachable, by any plausible path.
    expect GET  /data/placement.json 404
    expect GET  /data/               404
    expect GET  /placement.json      404
    expect GET  /consent.js          200 "aura:consent-changed"
    expect GET  /api/me              200 '"signedIn":false'
    expect POST /api/consent         401
    if curl -sS --max-time 15 "${base}/probes.json" | grep -q -e '"rationale"' -e 'Wavefront 1 member'; then
      printf '  FAIL GET  %-24s still carries placement notes\n' /probes.json; fails=$((fails+1))
    else printf '  ok   GET  %-24s no placement notes\n' /probes.json; fi
  fi
  if [[ "${VERIFY_BASIC:-0}" != 1 ]]; then
    if python3 - "$base" <<'PY'
import json, sys, urllib.request
PUBLIC = {"handle", "name", "class_", "region_original", "levels", "cell", "cell_index", "score_sources"}
r = urllib.request.urlopen(sys.argv[1] + "/api/placements", timeout=20)
cc = r.headers.get("Cache-Control", "")
assert "no-store" in cc, "Cache-Control lacks no-store: %r (a withdrawal must take effect at once)" % cc
d = json.load(r)
assert d.get("approved_only") is True, "approved_only flag missing"
ms = d["members"]
for m in ms:
    extra = set(m) - PUBLIC
    assert not extra, "unexpected fields in an approved entry: %s" % sorted(extra)
print("  ok   /api/placements approved-only, no-store, %d shown (public fields only)" % len(ms))
PY
    then :; else printf '  FAIL /api/placements shape\n'; fails=$((fails+1)); fi
  fi
  rm -f "$tmp"
  [[ $fails -eq 0 ]] || { printf 'verification FAILED (%d checks)\n' "$fails" >&2; return 1; }
  printf 'verification passed\n'
}

as_owner() { sudo -u "$SERVICE_USER" -H "$@"; }

# ── discovery on the host (read-only) ────────────────────────────────────────
discover() {
  [[ "${EUID}" -ne 0 ]] || die "do not run as root; run as a sudo-capable user."
  for c in sudo git curl python3 systemctl nginx; do command -v "$c" >/dev/null 2>&1 || [[ -x /usr/sbin/$c ]] || die "$c is required on this host"; done
  sudo -n true 2>/dev/null || sudo -v
  local conf blocks
  conf="$(sudo nginx -T 2>/dev/null)" || die "nginx -T failed; fix nginx first. Nothing was changed."
  blocks="$(printf '%s\n' "$conf" | nginx_blocks_for "$DOMAIN")"
  [[ -n "$blocks" ]] || die "nginx on this host has no server block for ${DOMAIN}. Wrong host? Nothing was changed."
  UPSTREAM="$(printf '%s\n' "$blocks" | awk '/^PROXY /{print $2; exit}')"
  [[ -n "$UPSTREAM" ]] || die "the ${DOMAIN} vhost has no proxy_pass (found: $(printf '%s' "$blocks" | tr '\n' ' ')). This script deploys the aura.py upstream; see deploy.md."
  PORT="$(printf '%s' "$UPSTREAM" | sed -n 's#^https\?://[^:/]*:\([0-9]\+\).*#\1#p')"
  [[ -n "$PORT" ]] || die "cannot read a port from proxy_pass ${UPSTREAM}"

  if [[ -z "$AURA_SERVICE" ]]; then
    local units; units="$(systemctl list-unit-files --type=service --no-legend 2>/dev/null | awk '{print $1}' | grep -i '^aura.*\.service$' || true)"
    [[ "$(printf '%s\n' "$units" | grep -c .)" == 1 ]] || die "cannot pick the aura service (candidates: '$(printf '%s' "$units" | tr '\n' ' ')'). Re-run with --service NAME."
    AURA_SERVICE="$units"
  fi
  AURA_SERVICE="${AURA_SERVICE%.service}.service"
  systemctl cat "$AURA_SERVICE" >/dev/null 2>&1 || die "systemd unit ${AURA_SERVICE} not found. Pass --service NAME."
  local exec; exec="$(systemctl show -p ExecStart --value "$AURA_SERVICE" 2>/dev/null | grep -o '/[^ ;]*app/aura\.py' | head -n1 || true)"
  [[ -n "$APP_DIR" ]] || { [[ -n "$exec" ]] && APP_DIR="${exec%/app/aura.py}" || APP_DIR="$APP_DIR_FALLBACK"; }
  [[ -n "$SERVICE_USER" ]] || SERVICE_USER="$(systemctl show -p User --value "$AURA_SERVICE" 2>/dev/null)"
  [[ -n "$SERVICE_USER" ]] || SERVICE_USER=wbic16
  id "$SERVICE_USER" >/dev/null 2>&1 || die "service user ${SERVICE_USER} does not exist"
  [[ -d "$APP_DIR/.git" ]] || die "${APP_DIR} is not a git checkout (pass --app-dir DIR)."
  [[ -f "$APP_DIR/app/aura.py" ]] || die "${APP_DIR}/app/aura.py is missing — not the aura checkout."
  as_owner git -C "$APP_DIR" config --get remote.origin.url >/dev/null || die "${APP_DIR} has no 'origin' remote"
}

report() {
  local head branch dirty
  head="$(as_owner git -C "$APP_DIR" rev-parse --short HEAD)"
  branch="$(as_owner git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
  dirty="$(as_owner git -C "$APP_DIR" status --porcelain --untracked-files=no | awk '{print $2}' | tr '\n' ' ')"
  printf '  host:        %s\n  domain:      %s\n  upstream:    %s (port %s)\n  service:     %s (%s, user %s)\n  checkout:    %s @ %s (%s)\n  local edits: %s\n' \
    "$(hostname)" "$DOMAIN" "$UPSTREAM" "$PORT" "$AURA_SERVICE" "$(systemctl is-active "$AURA_SERVICE" || true)" "$SERVICE_USER" \
    "$APP_DIR" "$head" "$branch" "${dirty:-none}"
  PREV_SHA="$(as_owner git -C "$APP_DIR" rev-parse HEAD)"
}

restart_and_wait() {
  sudo systemctl restart "$AURA_SERVICE"
  for _ in $(seq 1 20); do
    if curl -fs --max-time 2 -o /dev/null "http://127.0.0.1:${PORT}/" 2>/dev/null; then return 0; fi
    sleep 1
  done
  sudo systemctl status "$AURA_SERVICE" --no-pager -n 15 >&2 || true
  die "${AURA_SERVICE} did not answer on 127.0.0.1:${PORT} after restart. Roll back with: bash ${APP_DIR}/deploy/deploy.sh --rollback ${PREV_SHA}"
}

main() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --check) MODE=check; shift ;;
      --dry-run) MODE=dry; shift ;;
      --verify-only) MODE=verify; shift ;;
      --rollback) MODE=rollback; ROLLBACK_SHA=${2:?--rollback needs a commit}; shift 2 ;;
      --branch) BRANCH=${2:?}; shift 2 ;;
      --service) AURA_SERVICE=${2:?}; shift 2 ;;
      --app-dir) APP_DIR=${2:?}; shift 2 ;;
      --domain) DOMAIN=${2:?}; shift 2 ;;
      -h|--help) usage; exit 0 ;;
      *) die "unknown argument: $1 (try --help)" ;;
    esac
  done
  [[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "DOMAIN must be a hostname"
  [[ "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]] || die "BRANCH has odd characters"
  [[ "$BRANCH" != main && "$BRANCH" != master ]] || die "refusing to deploy ${BRANCH}: this repo deploys exo"

  case "$MODE" in
    check)  run_check; return 0 ;;
    verify) verify_live "${VERIFY_BASE:-https://${DOMAIN}}"; return $? ;;
  esac

  discover
  log "plan"; report
  as_owner git -C "$APP_DIR" fetch --quiet origin "$BRANCH"
  local target; target="$(as_owner git -C "$APP_DIR" rev-parse "origin/${BRANCH}")"
  printf '  origin/%s: %s\n' "$BRANCH" "${target:0:7}"

  if [[ "$MODE" == dry ]]; then
    local ahead; ahead="$(as_owner git -C "$APP_DIR" rev-list --count "HEAD..origin/${BRANCH}")"
    printf '  commits to fast-forward: %s\n' "$ahead"
    as_owner git -C "$APP_DIR" diff --stat HEAD "origin/${BRANCH}" | tail -n 25 || true
    printf 'dry run: nothing changed. Would back up aura.phext + .jti-burned, ff-merge, restart %s, verify.\n' "$AURA_SERVICE"
    return 0
  fi

  # Back up what the app writes. These are never reset or overwritten by a deploy.
  local stamp bk; stamp="$(date +%Y%m%d-%H%M%S)"; bk="$HOME/deploy-backups/aura-${stamp}"
  mkdir -p "$bk"
  for f in aura.phext app/.jti-burned; do
    [[ -f "$APP_DIR/$f" ]] && sudo cp -a "$APP_DIR/$f" "$bk/$(basename "$f")" && sudo chown "$(id -u):$(id -g)" "$bk/$(basename "$f")" || true
  done
  log "backup: ${bk}"

  if [[ "$MODE" == rollback ]]; then
    as_owner git -C "$APP_DIR" cat-file -e "${ROLLBACK_SHA}^{commit}" || die "unknown commit ${ROLLBACK_SHA}"
    if ! as_owner git -C "$APP_DIR" cat-file -e "${ROLLBACK_SHA}:consent.js" 2>/dev/null; then
      [[ "${ALLOW_PUBLIC_DATA_ROLLBACK:-0}" == 1 ]] || die "${ROLLBACK_SHA:0:7} predates the consent gate: it would serve data/placement.json (every handle and cell) publicly again. Nothing was changed. Roll back to a commit that has consent.js, or set ALLOW_PUBLIC_DATA_ROLLBACK=1 if you really mean it."
      export VERIFY_BASIC=1
    fi
    as_owner git -C "$APP_DIR" checkout --quiet --detach "$ROLLBACK_SHA"
    log "rolled the checkout back to ${ROLLBACK_SHA:0:7} (detached; the next deploy returns to ${BRANCH})"
  else
    as_owner git -C "$APP_DIR" checkout --quiet "$BRANCH" 2>/dev/null || as_owner git -C "$APP_DIR" checkout --quiet -b "$BRANCH" "origin/${BRANCH}"
    as_owner git -C "$APP_DIR" merge --ff-only --quiet "origin/${BRANCH}" \
      || die "cannot fast-forward ${BRANCH}: local commits or conflicting local edits in ${APP_DIR}. Nothing was changed; inspect with: sudo -u ${SERVICE_USER} git -C ${APP_DIR} status"
    log "checkout now at $(as_owner git -C "$APP_DIR" rev-parse --short HEAD)"
  fi

  as_owner python3 -B -c "import ast; ast.parse(open('${APP_DIR}/app/aura.py').read())" || die "app/aura.py does not parse; roll back with --rollback ${PREV_SHA}"
  log "restarting ${AURA_SERVICE}"; restart_and_wait
  if ! verify_live "${VERIFY_BASE:-https://${DOMAIN}}"; then
    die "live verification failed. Previous commit was ${PREV_SHA:0:7}: bash ${APP_DIR}/deploy/deploy.sh --rollback ${PREV_SHA}"
  fi
  printf 'deployed %s to https://%s (previous %s)\n' "$(as_owner git -C "$APP_DIR" rev-parse --short HEAD)" "$DOMAIN" "${PREV_SHA:0:7}"
}

main "$@"
