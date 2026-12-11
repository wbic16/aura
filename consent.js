"use strict";
/* aura.phext.io — your consent, in one small panel. Loaded by index.html and map.html.
   Nothing about a person is shown on this site until that person has signed in
   (the site's phext.tech SSO) and pressed Approve here; Withdraw hides it again.
   The server only ever tells you about yourself (GET /api/me). */
(function () {
  const root = document.getElementById("consent-body");
  if (!root) return;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ret = encodeURIComponent((location.pathname || "/") + (location.search || "") + "#consent");
  const changed = () => window.dispatchEvent(new Event("aura:consent-changed"));
  const WHAT = "your handle and name, your cell, your nine axis levels, your aura, your region " +
    "(Open water, Hearth or Shoals), and you as a neighbour in other people's results";

  function render(me, msg) {
    let h;
    if (!me || !me.signedIn) {
      h = "<p>Nobody is shown on this site until they sign in and approve it — that includes you. " +
        "Sign in with phext.tech to see whether you are in Wavefront 1 and to choose.</p>" +
        "<p><a class='button' href='/login?return=" + ret + "'>Sign in with phext.tech</a></p>";
    } else if (!me.handle) {
      h = "<p>You are signed in, but your phext.tech account has no handle to match a placement against, " +
        "so nothing about you is shown.</p>";
    } else if (!me.placed) {
      h = "<p>Signed in as <strong>" + esc(me.handle) + "</strong>. We hold no Wavefront 1 placement for this handle, " +
        "so there is nothing to show. You can still <a href='./#probe'>see your own aura</a>.</p>";
    } else if (!me.approved) {
      h = "<p>Signed in as <strong>" + esc(me.handle) + "</strong>. A Wavefront 1 placement was made for this handle " +
        "from the archive. <strong>Right now it is shown to no one.</strong></p>" +
        "<p>If you approve, this site will publicly show " + WHAT + ". You can withdraw at any time and it " +
        "disappears from the map and the lookup straight away.</p>" +
        "<p><button type='button' id='consent-approve'>Approve: show my placement</button></p>";
    } else {
      h = "<p>Signed in as <strong>" + esc(me.handle) + "</strong>. <strong>You approved showing your placement.</strong> " +
        "It appears on the map and in the lookup.</p>" +
        "<p><button type='button' class='secondary' id='consent-withdraw'>Withdraw: hide my placement</button></p>";
    }
    if (msg) h += "<p class='note' role='status'>" + esc(msg) + "</p>";
    root.innerHTML = h;
    const a = document.getElementById("consent-approve"), w = document.getElementById("consent-withdraw");
    if (a) a.addEventListener("click", () => send("approve"));
    if (w) w.addEventListener("click", () => send("withdraw"));
  }
  function send(action) {
    root.querySelectorAll("button").forEach(b => { b.disabled = true; });
    fetch("api/consent", { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Aura-Consent": "1" },
      body: JSON.stringify({ action: action }) })
      .then(r => r.json().then(j => { if (!r.ok && !j.signedIn) throw new Error("HTTP " + r.status); return j; }))
      .then(me => {
        render(me, action === "approve" ? "Approved. Your placement is now shown." : "Withdrawn. Your placement is hidden again.");
        changed();
      })
      .catch(() => load("That did not go through — nothing was changed. Try again."));
  }
  function load(msg) {
    return fetch("api/me", { cache: "no-store", credentials: "same-origin" })
      .then(r => r.json()).then(me => render(me, msg))
      .catch(() => { root.innerHTML = "<p class='msg'>Couldn't check your sign-in. Nothing about you is shown either way.</p>"; });
  }
  load();
})();
