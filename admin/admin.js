/* Login only. Token stays in this browser; never log it. */
(function () {
  "use strict";

  var TOKEN_KEY = "chasm-admin-gh-token";

  function repoSlug() {
    var host = location.hostname;
    var path = location.pathname.split("/").filter(Boolean);
    if (/\.github\.io$/i.test(host) && path[0]) {
      return host.replace(/\.github\.io$/i, "") + "/" + path[0];
    }
    var canon = document.querySelector('link[rel="canonical"]');
    if (canon) {
      try {
        var u = new URL(canon.href);
        var parts = u.pathname.split("/").filter(Boolean);
        if (/\.github\.io$/i.test(u.hostname) && parts[0]) {
          return u.hostname.replace(/\.github\.io$/i, "") + "/" + parts[0];
        }
      } catch (e) {}
    }
    return "";
  }
  var EDITOR_URL = "../geofences/?edit=1";
  var API = "https://api.github.com";

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; }
    catch (e) { return ""; }
  }
  function setToken(token) { localStorage.setItem(TOKEN_KEY, token); }
  function clearToken() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
  }

  function applyTheme(pref) {
    var resolved = pref === "system"
      ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
      : pref;
    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-theme-pref", pref);
    try { localStorage.setItem("geofence-theme", pref); } catch (e) {}
  }

  function bootTheme() {
    var pref = "dark";
    try {
      var stored = localStorage.getItem("geofence-theme");
      if (stored === "light" || stored === "system" || stored === "dark") pref = stored;
    } catch (e) {}
    applyTheme(pref);
    var sel = document.getElementById("theme-select");
    if (sel) {
      sel.value = pref;
      sel.addEventListener("change", function () { applyTheme(sel.value); });
    }
  }

  function validateToken(token) {
    var repo = repoSlug();
    if (!repo) return Promise.resolve({ ok: false, error: "This editor only works on the published GitHub Pages site." });
    return fetch(API + "/repos/" + repo, {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28"
      }
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: "GitHub rejected this token. Check that it is current and belongs to the account that owns this repo." };
      }
      if (res.status === 404) {
        return { ok: false, error: "This token cannot see the repo. Limit it to this one repository and grant Contents: Read and write." };
      }
      if (!res.ok) return { ok: false, error: "Could not check the token (HTTP " + res.status + ")." };
      return res.json().then(function (data) {
        var perms = data.permissions || {};
        if (!perms.push && !perms.admin && !perms.maintain) {
          return { ok: false, error: "This token can read the repo but cannot write. Set Contents to Read and write." };
        }
        return { ok: true };
      });
    }).catch(function () {
      return { ok: false, error: "Could not reach GitHub to check the token." };
    });
  }

  function showSession(has) {
    var box = document.getElementById("session-box");
    if (box) box.hidden = !has;
  }

  function goEditor() {
    location.href = EDITOR_URL;
  }

  function boot() {
    bootTheme();
    var input = document.getElementById("token-input");
    var error = document.getElementById("login-error");
    var loginBtn = document.getElementById("btn-login");
    var existing = getToken();
    showSession(!!existing);

    document.getElementById("btn-continue").addEventListener("click", function () {
      var token = getToken();
      if (!token) { showSession(false); return; }
      error.textContent = "Checking…";
      validateToken(token).then(function (result) {
        if (!result.ok) {
          clearToken();
          showSession(false);
          error.textContent = result.error;
          return;
        }
        goEditor();
      });
    });
    document.getElementById("btn-logout").addEventListener("click", function () {
      clearToken();
      showSession(false);
      error.textContent = "Logged out on this browser.";
    });
    function attempt() {
      var token = (input.value || "").trim();
      input.value = "";
      if (!token) { error.textContent = "Paste a token first."; return; }
      error.textContent = "Checking…";
      loginBtn.disabled = true;
      validateToken(token).then(function (result) {
        loginBtn.disabled = false;
        if (!result.ok) { error.textContent = result.error; return; }
        setToken(token);
        goEditor();
      });
    }
    loginBtn.addEventListener("click", attempt);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") attempt();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
