# Deploying aura.phext.io

`deploy/deploy.sh` is the only supported way to change what aura.phext.io serves.
It is safe to re-run. No GitHub Actions; no manual steps.

## The command

From a sudo-capable account (not root) on the host that serves the site — Will's
phext.io server (`awsbox`; the other phext.io sites, e.g. edit.phext.io, deploy the
same way from `/source/<repo>`):

```bash
ssh ubuntu@mc.phext.io
bash /source/aura/deploy/deploy.sh            # deploy
```

First deploy of this script (the checkout predates `deploy/`), run the script straight from
`origin/exo` — one command, same result (adjust `/source/aura` if the checkout lives elsewhere):

```bash
sudo -u wbic16 git -C /source/aura fetch origin exo \
  && sudo -u wbic16 git -C /source/aura show origin/exo:deploy/deploy.sh > /tmp/aura-deploy.sh \
  && bash /tmp/aura-deploy.sh --dry-run     # then the same without --dry-run
```

Look before you leap (changes nothing on the host):

```bash
bash /source/aura/deploy/deploy.sh --dry-run
```

## What it does

aura.phext.io is **nginx → 127.0.0.1:PORT → `app/aura.py`** (stdlib Python), run from a git
checkout. Evidence: `/` serves `index.html` but `/index.html` is a Python-style 404; HEAD
returned 501 before this change; `/login` redirects to phext.tech SSO; `POST /api/place`
answers 401. Content and code both live in the checkout, so deploying is:

1. **Discover** (read-only): `sudo nginx -T` must contain a server block for `aura.phext.io`
   with a `proxy_pass` (that gives the port; a host without the vhost is refused); the systemd
   unit is auto-detected (`aura*.service`, or `--service NAME`); the checkout is read from the
   unit's `ExecStart` (`…/app/aura.py`), falling back to `/source/aura` (or `--app-dir`).
2. **Back up** `aura.phext` and `app/.jti-burned` to `~/deploy-backups/aura-<stamp>/`. When the
   write path is on, `aura.py` appends recorded placements to `aura.phext` *inside the
   checkout*, so a deploy must never reset or overwrite it, and never does.
3. **Fast-forward** the checkout to `origin/exo` (`git merge --ff-only`). No `reset --hard`, no
   force, never `main`. If local commits or conflicting local edits exist it stops with nothing
   changed.
4. **Restart** the aura service. `aura.py` serves files from an explicit allow-list (`STATIC`), so
   new pages and scripts only appear after a restart. Downtime is about a second.
5. **Verify** over HTTPS: `/`, `/aura-art.js`, `/map.html`, `/map`, `/map.js`, `/style.css`, `/consent.js`,
   `/app.js`, HEAD, `/login` (302) answer as expected, and the consent gate is proven live:
   - `/data/placement.json`, `/data/`, `/placement.json` are **404** — the raw handle-to-cell file is not reachable;
   - `/api/placements` answers 200, `Cache-Control: no-store`, `approved_only: true`, and every entry has
     only the public fields (handle, name, class_, region_original, levels, cell, cell_index, score_sources);
   - `/api/me` without a session says `{"signedIn":false}`; `POST /api/consent` without a session is 401;
   - `/probes.json` carries no placement notes; `/.git/HEAD`, `/app/aura.py`, `/aura.phext` are 404.
   A failed check exits non-zero and prints the rollback command.

It does **not** touch nginx, TLS, the systemd unit, or any secret. It never reads or prints
`AURA_SSO_SECRET` / `AURA_SESSION_SECRET`. nginx sends `expires 5m` on this site, so visitors may
see the previous version for up to five minutes after a deploy.

## Other modes

| Command | What it does |
|---|---|
| `bash deploy/deploy.sh --check` | Local self-test, no sudo, no network: shell syntax, `aura.py` parses, `tests/test_routes.py`, `tests/test_consent.py`, the nginx-discovery parser fixture, and the JS tests when `node` is present. |
| `bash deploy/deploy.sh --dry-run` | On the host, read-only: prints host, vhost upstream, service, checkout, current vs origin commit, local edits, and the diffstat it would fast-forward. |
| `bash deploy/deploy.sh --verify-only` | Just the HTTPS verification of the live site. Works from anywhere with `curl`. |
| `bash deploy/deploy.sh --rollback SHA` | Detached checkout of `SHA`, restart, verify. The next normal deploy returns to `exo`. **Refuses a commit that predates the consent gate** (no `consent.js`), because that version serves `data/placement.json` publicly; `ALLOW_PUBLIC_DATA_ROLLBACK=1` overrides. |

Options: `--branch NAME` (default `exo`; `main`/`master` are refused), `--service NAME`,
`--app-dir DIR`, `--domain NAME`. Environment overrides: `BRANCH`, `DOMAIN`, `AURA_SERVICE`,
`APP_DIR`, `SERVICE_USER`; `VERIFY_BASE=http://127.0.0.1:PORT` points verification at a local copy.

## Routes served (`app/aura.py`)

Static allow-list (`STATIC`): `/` (index.html), `/map` and `/map.html`, `/style.css`, `/app.js`,
`/aura-art.js`, `/map.js`, `/consent.js`, `/config.json`. `/probes.json` is served stripped of the working
notes. API: `GET /api/placements` (approved people only), `GET /api/me`, `POST /api/consent`,
`POST /api/place`, `/login`, `/api/auth/callback`. Everything else is 404 — including
`data/placement.json`, which the process reads from disk but never serves. Adding a page or script to the
site means adding it to `STATIC`; `tests/test_routes.py` checks the table.

## The consent gate on the host

- Approvals are appended to `aura.phext` in the checkout (hops `aura consent`, kind `approval` or
  `withdrawal`; latest per handle wins) — the same file the placement write path uses, so the deploy's
  backup and never-reset rules already cover it. It is never served.
- The raw file `data/placement.json` stays in the checkout (the server reads it; set `AURA_PLACEMENT_PATH` to
  move it elsewhere, e.g. outside the checkout). The git history of the public repo still contains it —
  that is a repo decision for Will, not something a deploy can change.
- Until the aura SSO audience is switched on (see `app/aura.py`), nobody can sign in, so nobody is shown:
  the map and the lookup are empty by design.
- nginx's `expires` on this site must not cache `/api/*` (a withdrawal has to take effect at once). The
  app sends `Cache-Control: no-store` and the verification fails if that header is missing; if it fails
  because nginx rewrote it, add `location /api/ { expires off; proxy_pass …; }`.

## Not verified from the tooling that wrote this

The script was written without shell access to the host (SSH to awsbox was refused from the
authoring environment), so discovery is by inspection rather than assumption — it refuses to run on
a host without the `aura.phext.io` vhost, and `--dry-run` shows what it found before anything
changes. It was rehearsed end to end against a mock host (stubbed `sudo`, `systemctl`, `nginx`) —
see the PR for the transcript — but its first real run should be `--dry-run`.

## Troubleshooting

- *"cannot pick the aura service"* — pass `--service NAME` (see `systemctl list-unit-files | grep -i aura`).
- *"no server block for aura.phext.io"* — wrong host.
- *"cannot fast-forward"* — the checkout has local commits or conflicting edits; inspect with
  `sudo -u wbic16 git -C /source/aura status`. Recorded placements in `aura.phext` are expected local
  edits and do not block a fast-forward unless upstream touches that file.
- *Verification failed after restart* — `journalctl -u aura.service -n 50`, then the rollback command
  the script printed.
