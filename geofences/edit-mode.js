/* Minimal inline editor. Token stays in this browser only; never log it. */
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
  var BRANCH = "main";
  var FILE_PATH = "geofences/data/content_overrides.json";
  var API = "https://api.github.com";
  var COMMITTER = {
    name: "Cybercab Geofence Stats",
    email: "noreply@users.noreply.github.com"
  };

  var state = {
    editing: false,
    dirty: false,
    overrides: emptyOverrides(),
    defaults: emptyOverrides(),
    undo: [],
    dropLine: null,
    dragging: null
  };

  function emptyOverrides() {
    return { version: 1, text: {}, order: {}, hidden: {} };
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (e) {
      return "";
    }
  }

  function setToken(token) {
    localStorage.setItem(TOKEN_KEY, token);
  }

  function clearToken() {
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch (e) {}
  }

  function authHeaders(token) {
    return {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
  }

  function validateToken(token) {
    var repo = repoSlug();
    if (!repo) return Promise.resolve({ ok: false, error: "This editor only works on the published GitHub Pages site." });
    return fetch(API + "/repos/" + repo, { headers: authHeaders(token) })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) {
          return { ok: false, error: "GitHub rejected this token. Check that it is current and belongs to the account that owns this repo." };
        }
        if (res.status === 404) {
          return { ok: false, error: "This token cannot see the repo. Limit it to this one repository and grant Contents: Read and write." };
        }
        if (!res.ok) {
          return { ok: false, error: "Could not check the token (HTTP " + res.status + ")." };
        }
        return res.json().then(function (data) {
          var perms = data.permissions || {};
          if (!perms.push && !perms.admin && !perms.maintain) {
            return { ok: false, error: "This token can read the repo but cannot write. Set Contents to Read and write." };
          }
          return { ok: true };
        });
      })
      .catch(function () {
        return { ok: false, error: "Could not reach GitHub to check the token." };
      });
  }

  function overridesUrl() {
    var custom = document.documentElement.getAttribute("data-overrides-url");
    return custom || "data/content_overrides.json";
  }

  function loadOverrides() {
    return fetch(overridesUrl(), { cache: "no-cache" })
      .then(function (res) {
        if (!res.ok) return emptyOverrides();
        return res.json();
      })
      .then(function (data) {
        state.overrides = normalize(data);
        applyOverrides(state.overrides);
      })
      .catch(function () {
        state.overrides = emptyOverrides();
      });
  }

  function normalize(data) {
    var out = emptyOverrides();
    if (!data || typeof data !== "object") return out;
    if (data.text && typeof data.text === "object") {
      Object.keys(data.text).forEach(function (k) {
        out.text[k] = String(data.text[k] == null ? "" : data.text[k]);
      });
    }
    if (data.order && typeof data.order === "object") {
      Object.keys(data.order).forEach(function (k) {
        if (Array.isArray(data.order[k])) out.order[k] = data.order[k].map(String);
      });
    }
    if (data.hidden && typeof data.hidden === "object") {
      Object.keys(data.hidden).forEach(function (k) {
        out.hidden[k] = !!data.hidden[k];
      });
    }
    return out;
  }

  function applyText(id, value, except) {
    var nodes = document.querySelectorAll('[data-edit-id="' + cssEscape(id) + '"]');
    for (var i = 0; i < nodes.length; i++) {
      if (except && nodes[i] === except) continue;
      if (nodes[i].textContent !== value) nodes[i].textContent = value;
    }
  }

  function applyOrder(containerName, ids) {
    var containers = document.querySelectorAll('[data-edit-container="' + cssEscape(containerName) + '"]');
    for (var c = 0; c < containers.length; c++) {
      reorderContainer(containers[c], ids);
    }
  }

  function reorderContainer(container, ids) {
    var kids = Array.prototype.slice.call(container.children);
    var byId = {};
    kids.forEach(function (el) {
      var id = el.getAttribute("data-edit-block");
      if (id) byId[id] = el;
    });
    var leftover = {};
    Object.keys(byId).forEach(function (id) { leftover[id] = byId[id]; });
    var ordered = [];
    (ids || []).forEach(function (id) {
      if (leftover[id]) {
        ordered.push(leftover[id]);
        delete leftover[id];
      }
    });
    kids.forEach(function (el) {
      var id = el.getAttribute("data-edit-block");
      if (id && leftover[id]) {
        ordered.push(el);
        delete leftover[id];
      }
    });
    var oi = 0;
    var frag = document.createDocumentFragment();
    kids.forEach(function (el) {
      if (el.hasAttribute("data-edit-block")) frag.appendChild(ordered[oi++]);
      else frag.appendChild(el);
    });
    container.appendChild(frag);
  }

  function applyHidden(id, hidden) {
    var nodes = document.querySelectorAll('[data-edit-block="' + cssEscape(id) + '"]');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (state.editing) {
        el.hidden = false;
        el.classList.toggle("admin-hidden-preview", !!hidden);
      } else {
        el.classList.remove("admin-hidden-preview");
        if (hidden) el.setAttribute("hidden", "");
        else el.removeAttribute("hidden");
      }
    }
  }

  function applyOverrides(data) {
    Object.keys(data.text || {}).forEach(function (id) {
      applyText(id, data.text[id]);
    });
    Object.keys(data.order || {}).forEach(function (name) {
      applyOrder(name, data.order[name]);
    });
    Object.keys(data.hidden || {}).forEach(function (id) {
      applyHidden(id, data.hidden[id]);
    });
  }

  function cssEscape(value) {
    if (window.CSS && CSS.escape) return CSS.escape(value);
    return String(value).replace(/"/g, "\\x22");
  }

  function collectPageState() {
    var draft = emptyOverrides();
    var seenText = {};
    document.querySelectorAll("[data-edit-id]").forEach(function (el) {
      var id = el.getAttribute("data-edit-id");
      if (!id || seenText[id]) return;
      seenText[id] = true;
      draft.text[id] = el.textContent;
    });
    document.querySelectorAll("[data-edit-container]").forEach(function (container) {
      var name = container.getAttribute("data-edit-container");
      if (!name || draft.order[name]) return;
      var ids = [];
      Array.prototype.forEach.call(container.children, function (el) {
        var id = el.getAttribute("data-edit-block");
        if (id && ids.indexOf(id) === -1) ids.push(id);
      });
      draft.order[name] = ids;
    });
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      var id = el.getAttribute("data-edit-block");
      if (!id || draft.hidden[id] !== undefined) return;
      draft.hidden[id] = el.classList.contains("admin-hidden-preview");
    });
    return draft;
  }

  function sameList(a, b) {
    a = a || [];
    b = b || [];
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function pageKeySets() {
    var keys = { text: {}, order: {}, hidden: {} };
    document.querySelectorAll("[data-edit-id]").forEach(function (el) {
      var id = el.getAttribute("data-edit-id");
      if (id) keys.text[id] = true;
    });
    document.querySelectorAll("[data-edit-container]").forEach(function (el) {
      var name = el.getAttribute("data-edit-container");
      if (name) keys.order[name] = true;
    });
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      var id = el.getAttribute("data-edit-block");
      if (id) keys.hidden[id] = true;
    });
    return keys;
  }

  function diffFromDefaults(page) {
    var out = emptyOverrides();
    var def = state.defaults || emptyOverrides();
    Object.keys(page.text || {}).forEach(function (id) {
      var current = page.text[id] == null ? "" : String(page.text[id]);
      var original = def.text[id] == null ? "" : String(def.text[id]);
      if (current !== original) out.text[id] = current;
    });
    Object.keys(page.order || {}).forEach(function (name) {
      if (!sameList(page.order[name], def.order[name])) out.order[name] = (page.order[name] || []).slice();
    });
    Object.keys(page.hidden || {}).forEach(function (id) {
      var now = !!page.hidden[id];
      var original = !!(def.hidden && def.hidden[id]);
      if (now && !original) out.hidden[id] = true;
    });
    return out;
  }

  function pageDiff() {
    return diffFromDefaults(collectPageState());
  }

  function applyDefaults() {
    var def = state.defaults || emptyOverrides();
    Object.keys(def.text || {}).forEach(function (id) {
      applyText(id, def.text[id]);
    });
    Object.keys(def.order || {}).forEach(function (name) {
      applyOrder(name, def.order[name]);
    });
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      var id = el.getAttribute("data-edit-block");
      if (id) applyHidden(id, !!(def.hidden && def.hidden[id]));
    });
  }

  function restoreTo(diff) {
    applyDefaults();
    applyOverrides(diff || emptyOverrides());
    if (state.editing) applyHiddenFlagsForEdit();
  }

  function refreshHideButtons() {
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      var btn = el.querySelector(".admin-hide-btn");
      if (btn) updateHideLabel(btn, el.classList.contains("admin-hidden-preview"));
    });
  }

  function snapshotForUndo() {
    state.undo.push(clone(pageDiff()));
    if (state.undo.length > 40) state.undo.shift();
  }

  /* ---- Public lock + login ---- */

  function tokenStepsHtml() {
    return (
      "<details open>" +
        "<summary>How to create a fine-grained token</summary>" +
        "<ol>" +
          "<li>On GitHub, open your photo in the top-right corner and choose Settings.</li>" +
          "<li>Scroll the left sidebar to the bottom and open Developer settings.</li>" +
          "<li>Open Personal access tokens, then Fine-grained tokens.</li>" +
          "<li>Choose Generate new token.</li>" +
          "<li>Give it a name, such as site editor.</li>" +
          "<li>Set an expiry. 90 days is a reasonable start.</li>" +
          "<li>Under Repository access, choose Only select repositories and pick this site’s repo only.</li>" +
          "<li>Under Repository permissions, set Contents to Read and write. Leave every other permission at No access.</li>" +
          "<li>Generate the token, copy it once, and paste it here. It is stored only in this browser.</li>" +
        "</ol>" +
      "</details>"
    );
  }

  function safeWhyHtml() {
    return (
      "<div class=\"admin-login-safe\">" +
        "<h3>Why this is hard to attack</h3>" +
        "<p>There is no site password and no login server to guess at. Only a GitHub token for this one repo can save a change, and GitHub is what accepts or rejects it.</p>" +
        "<p>The token never leaves this browser except to talk to api.github.com. It is not stored in the repo, and a Log out button clears it.</p>" +
        "<p>Saved edits are stored as plain text, so a change cannot inject a script into the public page.</p>" +
      "</div>"
    );
  }

  function openLogin(onSuccess) {
    closeLogin();
    var backdrop = document.createElement("div");
    backdrop.className = "admin-login-backdrop";
    backdrop.id = "admin-login-backdrop";
    backdrop.innerHTML =
      "<div class=\"admin-login-panel\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"admin-login-title\">" +
        "<h2 id=\"admin-login-title\">Site editor</h2>" +
        "<p>Paste a fine-grained GitHub token for this one repo (Contents: Read and write). It stays in this browser only.</p>" +
        "<label for=\"admin-token-input\">GitHub token</label>" +
        "<input id=\"admin-token-input\" type=\"password\" autocomplete=\"off\" spellcheck=\"false\" autocapitalize=\"off\">" +
        "<p class=\"admin-login-error\" id=\"admin-login-error\" role=\"alert\"></p>" +
        "<div class=\"admin-login-actions\">" +
          "<button type=\"button\" class=\"admin-primary\" id=\"admin-login-submit\">Log in</button>" +
          "<button type=\"button\" id=\"admin-login-cancel\">Cancel</button>" +
        "</div>" +
        tokenStepsHtml() +
        safeWhyHtml() +
      "</div>";
    document.body.appendChild(backdrop);
    var input = document.getElementById("admin-token-input");
    var error = document.getElementById("admin-login-error");
    var submit = document.getElementById("admin-login-submit");
    function finish(token) {
      input.value = "";
      closeLogin();
      if (onSuccess) onSuccess(token);
    }
    function attempt() {
      var token = (input.value || "").trim();
      input.value = "";
      if (!token) {
        error.textContent = "Paste a token first.";
        return;
      }
      error.textContent = "Checking…";
      submit.disabled = true;
      validateToken(token).then(function (result) {
        submit.disabled = false;
        if (!result.ok) {
          error.textContent = result.error;
          return;
        }
        setToken(token);
        finish(token);
      });
    }
    submit.addEventListener("click", attempt);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter") attempt();
    });
    document.getElementById("admin-login-cancel").addEventListener("click", closeLogin);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeLogin();
    });
    document.addEventListener("keydown", onLoginEscape);
    input.focus();
  }

  function onLoginEscape(e) {
    if (e.key === "Escape") closeLogin();
  }

  function closeLogin() {
    document.removeEventListener("keydown", onLoginEscape);
    var el = document.getElementById("admin-login-backdrop");
    if (el) el.remove();
  }

  function placeLock() {
    if (document.getElementById("admin-lock-btn")) return;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.id = "admin-lock-btn";
    btn.className = "admin-lock-btn";
    btn.setAttribute("aria-label", "Admin");
    btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5 7V5.2A3 3 0 0 1 11 5.2V7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    btn.addEventListener("click", onLockClick);
    var ver = document.getElementById("app-version");
    if (ver && ver.parentNode) ver.parentNode.insertBefore(btn, ver.nextSibling);
    else {
      var footer = document.querySelector("footer");
      if (footer && footer.parentNode) footer.parentNode.appendChild(btn);
      else document.body.appendChild(btn);
    }
    refreshLock();
  }

  function refreshLock() {
    var btn = document.getElementById("admin-lock-btn");
    if (!btn) return;
    if (state.editing) {
      btn.setAttribute("data-state", "editing");
      btn.setAttribute("aria-label", "Exit editor");
    } else if (getToken()) {
      btn.setAttribute("data-state", "in");
      btn.setAttribute("aria-label", "Edit this page");
    } else {
      btn.setAttribute("data-state", "out");
      btn.setAttribute("aria-label", "Admin");
    }
  }

  function onLockClick() {
    if (state.editing) {
      exitEdit(false);
      return;
    }
    var token = getToken();
    if (!token) {
      openLogin(function () {
        startEdit();
      });
      return;
    }
    validateToken(token).then(function (result) {
      if (!result.ok) {
        clearToken();
        openLogin(function () { startEdit(); });
        return;
      }
      startEdit();
    });
  }

  /* ---- Edit mode ---- */

  function startEdit() {
    if (state.editing) return;
    state.editing = true;
    state.dirty = false;
    state.undo = [];
    document.body.classList.add("admin-editing");
    if (!/edit=1/.test(location.search)) {
      var url = new URL(location.href);
      url.searchParams.set("edit", "1");
      history.replaceState(null, "", url);
    }
    buildToolbar();
    enableEditing();
    applyHiddenFlagsForEdit();
    refreshLock();
    syncToolbarStatus();
    sizeToolbar();
  }

  function applyHiddenFlagsForEdit() {
    Object.keys(state.overrides.hidden || {}).forEach(function (id) {
      applyHidden(id, state.overrides.hidden[id]);
    });
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      if (el.classList.contains("admin-hidden-preview")) el.hidden = false;
    });
  }

  function exitEdit(afterSave) {
    if (state.editing && state.dirty && !afterSave) {
      if (!window.confirm("Leave the editor? Unsaved changes will be discarded.")) return;
      restoreTo(state.overrides);
    }
    state.editing = false;
    document.body.classList.remove("admin-editing");
    disableEditing();
    var bar = document.getElementById("admin-toolbar");
    if (bar) bar.remove();
    document.body.style.removeProperty("--admin-toolbar-h");
    var url = new URL(location.href);
    if (url.searchParams.has("edit")) {
      url.searchParams.delete("edit");
      history.replaceState(null, "", url);
    }
    restoreTo(state.overrides);
    refreshLock();
  }

  function buildToolbar() {
    if (document.getElementById("admin-toolbar")) return;
    var bar = document.createElement("div");
    bar.id = "admin-toolbar";
    bar.className = "admin-toolbar";
    bar.innerHTML =
      "<span class=\"admin-toolbar-label\">Editing</span>" +
      "<button type=\"button\" class=\"admin-primary\" id=\"admin-save\">Save</button>" +
      "<button type=\"button\" id=\"admin-discard\">Discard</button>" +
      "<button type=\"button\" id=\"admin-undo\">Undo</button>" +
      "<button type=\"button\" id=\"admin-exit\">Exit</button>" +
      "<button type=\"button\" id=\"admin-logout\">Log out</button>" +
      "<span class=\"admin-toolbar-status\" id=\"admin-toolbar-status\"></span>";
    var existingTheme = document.querySelector("header .theme-picker, .header-tools .theme-picker");
    if (existingTheme) {
      /* Keep the page theme control visible; do not move it. */
    } else {
      var theme = document.createElement("label");
      theme.className = "theme-picker";
      theme.innerHTML =
        "<span class=\"theme-label\">Theme</span>" +
        "<select aria-label=\"Color theme\">" +
          "<option value=\"dark\">Dark</option>" +
          "<option value=\"light\">Light</option>" +
          "<option value=\"system\">System</option>" +
        "</select>";
      var sel = theme.querySelector("select");
      var current = document.documentElement.getAttribute("data-theme-pref") || "dark";
      sel.value = current;
      sel.addEventListener("change", function () {
        var pageSel = document.getElementById("theme-select");
        if (pageSel) {
          pageSel.value = sel.value;
          pageSel.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          applyLocalTheme(sel.value);
        }
      });
      bar.appendChild(theme);
    }
    document.body.appendChild(bar);
    document.getElementById("admin-save").addEventListener("click", saveDraft);
    document.getElementById("admin-discard").addEventListener("click", discardDraft);
    document.getElementById("admin-undo").addEventListener("click", undoDraft);
    document.getElementById("admin-exit").addEventListener("click", function () { exitEdit(false); });
    document.getElementById("admin-logout").addEventListener("click", function () {
      if (state.dirty && !window.confirm("Log out and discard unsaved changes?")) return;
      clearToken();
      state.dirty = false;
      exitEdit(true);
    });
  }

  function applyLocalTheme(pref) {
    var resolved = pref === "system"
      ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
      : pref;
    document.documentElement.setAttribute("data-theme", resolved);
    document.documentElement.setAttribute("data-theme-pref", pref);
    document.documentElement.style.colorScheme = resolved;
    try { localStorage.setItem("geofence-theme", pref); } catch (e) {}
  }

  function sizeToolbar() {
    var bar = document.getElementById("admin-toolbar");
    if (!bar) return;
    document.body.style.setProperty("--admin-toolbar-h", bar.offsetHeight + "px");
  }

  function syncToolbarStatus(message, html) {
    var el = document.getElementById("admin-toolbar-status");
    if (!el) return;
    if (html) {
      el.innerHTML = html;
      return;
    }
    el.textContent = message || (state.dirty ? "Unsaved changes" : "No unsaved changes");
  }

  function enableEditing() {
    document.querySelectorAll("[data-edit-id]").forEach(function (el) {
      el.setAttribute("contenteditable", "plaintext-only");
      if (el.contentEditable !== "plaintext-only") el.setAttribute("contenteditable", "true");
      el.addEventListener("paste", onPastePlain);
      el.addEventListener("input", onTextInput);
      el.addEventListener("focus", function () {
        if (!el._snap) {
          snapshotForUndo();
          el._snap = true;
        }
      });
      el.addEventListener("blur", function () { el._snap = false; flatten(el); });
    });
    document.querySelectorAll("[data-edit-block]").forEach(decorateBlock);
    document.addEventListener("pointermove", onDragMove);
    document.addEventListener("pointerup", onDragEnd);
  }

  function disableEditing() {
    document.querySelectorAll("[data-edit-id]").forEach(function (el) {
      el.removeAttribute("contenteditable");
      el.removeEventListener("paste", onPastePlain);
      el.removeEventListener("input", onTextInput);
    });
    document.querySelectorAll(".admin-block-tools").forEach(function (el) { el.remove(); });
    document.querySelectorAll("[data-edit-block]").forEach(function (el) {
      el.classList.remove("admin-edit-block", "admin-dragging");
    });
    document.removeEventListener("pointermove", onDragMove);
    document.removeEventListener("pointerup", onDragEnd);
    clearDropLine();
  }

  function flatten(el) {
    var text = el.textContent;
    if (el.childElementCount) el.textContent = text;
    return text;
  }

  function onPastePlain(e) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData("text/plain") || "";
    text = text.replace(/\r\n/g, "\n");
    if (document.queryCommandSupported && document.queryCommandSupported("insertText")) {
      document.execCommand("insertText", false, text);
    } else {
      var sel = window.getSelection();
      if (!sel.rangeCount) return;
      sel.deleteFromDocument();
      sel.getRangeAt(0).insertNode(document.createTextNode(text));
      sel.collapseToEnd();
    }
  }

  function onTextInput(e) {
    var el = e.currentTarget;
    var id = el.getAttribute("data-edit-id");
    var text = flatten(el);
    state.dirty = true;
    applyText(id, text, el);
    syncToolbarStatus();
  }

  function decorateBlock(el) {
    el.classList.add("admin-edit-block");
    if (el.querySelector(":scope > .admin-block-tools")) return;
    var tools = document.createElement("div");
    tools.className = "admin-block-tools";
    var handle = document.createElement("button");
    handle.type = "button";
    handle.className = "admin-drag-handle";
    handle.setAttribute("aria-label", "Drag to reorder");
    handle.textContent = "↕";
    handle.addEventListener("pointerdown", onDragStart);
    var hide = document.createElement("button");
    hide.type = "button";
    hide.className = "admin-hide-btn";
    hide.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      snapshotForUndo();
      var id = el.getAttribute("data-edit-block");
      var next = !el.classList.contains("admin-hidden-preview");
      el.classList.toggle("admin-hidden-preview", next);
      state.overrides.hidden[id] = next;
      state.dirty = true;
      updateHideLabel(hide, next);
      syncToolbarStatus();
    });
    updateHideLabel(hide, el.classList.contains("admin-hidden-preview"));
    tools.appendChild(handle);
    tools.appendChild(hide);
    el.appendChild(tools);
  }

  function updateHideLabel(btn, hidden) {
    btn.textContent = hidden ? "Show" : "Hide";
    btn.setAttribute("aria-label", hidden ? "Show this block" : "Hide this block");
  }

  function onDragStart(e) {
    if (e.button != null && e.button !== 0) return;
    var block = e.currentTarget.closest("[data-edit-block]");
    if (!block) return;
    e.preventDefault();
    snapshotForUndo();
    state.dragging = {
      el: block,
      container: block.parentNode,
      id: block.getAttribute("data-edit-block")
    };
    block.classList.add("admin-dragging");
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
  }

  function onDragMove(e) {
    if (!state.dragging) return;
    var container = state.dragging.container;
    var blocks = Array.prototype.filter.call(container.children, function (el) {
      return el.hasAttribute("data-edit-block") && el !== state.dragging.el && el !== state.dropLine;
    });
    var target = null;
    var before = true;
    for (var i = 0; i < blocks.length; i++) {
      var box = blocks[i].getBoundingClientRect();
      var mid = box.top + box.height / 2;
      if (e.clientY < mid) {
        target = blocks[i];
        before = true;
        break;
      }
      target = blocks[i];
      before = false;
    }
    if (!target) return;
    ensureDropLine();
    if (before) container.insertBefore(state.dropLine, target);
    else container.insertBefore(state.dropLine, target.nextSibling);
  }

  function onDragEnd() {
    if (!state.dragging) return;
    var el = state.dragging.el;
    var container = state.dragging.container;
    if (state.dropLine && state.dropLine.parentNode === container) {
      container.insertBefore(el, state.dropLine);
    }
    el.classList.remove("admin-dragging");
    clearDropLine();
    state.dragging = null;
    state.dirty = true;
    var name = container.getAttribute("data-edit-container");
    if (name) {
      var ids = [];
      Array.prototype.forEach.call(container.children, function (child) {
        var id = child.getAttribute("data-edit-block");
        if (id) ids.push(id);
      });
      state.overrides.order[name] = ids;
      applyOrder(name, ids);
    }
    syncToolbarStatus();
  }

  function ensureDropLine() {
    if (state.dropLine) return;
    var line = document.createElement("div");
    line.className = "admin-drop-line";
    line.setAttribute("aria-hidden", "true");
    state.dropLine = line;
  }

  function clearDropLine() {
    if (state.dropLine && state.dropLine.parentNode) state.dropLine.parentNode.removeChild(state.dropLine);
    state.dropLine = null;
  }

  function discardDraft() {
    restoreTo(state.overrides);
    state.dirty = false;
    refreshHideButtons();
    syncToolbarStatus("Discarded. Back to the last saved copy.");
  }

  function undoDraft() {
    var prev = state.undo.pop();
    if (!prev) {
      syncToolbarStatus("Nothing to undo.");
      return;
    }
    restoreTo(prev);
    state.dirty = true;
    refreshHideButtons();
    syncToolbarStatus();
  }

  function utf8ToBase64(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = "";
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function sanitizeDraft(draft) {
    var out = emptyOverrides();
    Object.keys(draft.text || {}).forEach(function (k) {
      out.text[k] = String(draft.text[k] == null ? "" : draft.text[k]);
    });
    Object.keys(draft.order || {}).forEach(function (k) {
      if (Array.isArray(draft.order[k])) out.order[k] = draft.order[k].map(String);
    });
    Object.keys(draft.hidden || {}).forEach(function (k) {
      if (draft.hidden[k]) out.hidden[k] = true;
    });
    return out;
  }

  function mergeRemote(remote, local) {
    var out = normalize(remote);
    var keys = pageKeySets();
    Object.keys(out.text).forEach(function (k) {
      if (keys.text[k]) delete out.text[k];
    });
    Object.keys(out.order).forEach(function (k) {
      if (keys.order[k]) delete out.order[k];
    });
    Object.keys(out.hidden).forEach(function (k) {
      if (keys.hidden[k]) delete out.hidden[k];
    });
    Object.keys(local.text || {}).forEach(function (k) {
      out.text[k] = local.text[k];
    });
    Object.keys(local.order || {}).forEach(function (k) {
      out.order[k] = local.order[k];
    });
    Object.keys(local.hidden || {}).forEach(function (k) {
      if (local.hidden[k]) out.hidden[k] = true;
      else delete out.hidden[k];
    });
    return out;
  }

  function saveDraft() {
    var token = getToken();
    if (!token) {
      openLogin(function () { saveDraft(); });
      return;
    }
    if (!repoSlug()) {
      syncToolbarStatus("This editor only works on the published GitHub Pages site.");
      return;
    }
    var local = sanitizeDraft(pageDiff());
    syncToolbarStatus("Saving…");
    var saveBtn = document.getElementById("admin-save");
    if (saveBtn) saveBtn.disabled = true;
    var headers = authHeaders(token);
    fetch(API + "/repos/" + repoSlug() + "/contents/" + FILE_PATH + "?ref=" + encodeURIComponent(BRANCH), {
      headers: headers
    }).then(function (res) {
      if (res.status === 404) return { sha: null, remote: emptyOverrides() };
      if (!res.ok) throw new Error("Could not read the current file (HTTP " + res.status + ").");
      return res.json().then(function (file) {
        var remote = emptyOverrides();
        try { remote = normalize(JSON.parse(base64ToUtf8(file.content.replace(/\n/g, "")))); }
        catch (e) {}
        return { sha: file.sha, remote: remote };
      });
    }).then(function (cur) {
      var merged = mergeRemote(cur.remote, local);
      var body = {
        message: "content: inline edit",
        content: utf8ToBase64(JSON.stringify(merged, null, 2) + "\n"),
        branch: BRANCH,
        committer: COMMITTER
      };
      if (cur.sha) body.sha = cur.sha;
      return fetch(API + "/repos/" + repoSlug() + "/contents/" + FILE_PATH, {
        method: "PUT",
        headers: Object.assign({ "Content-Type": "application/json" }, headers),
        body: JSON.stringify(body)
      }).then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) {
            var msg = "Save failed (HTTP " + res.status + ").";
            if (res.status === 409 || res.status === 422) msg = "The file changed on GitHub. Try Save again.";
            if (res.status === 401 || res.status === 403) msg = "GitHub rejected the token. Log in again with a token that can write Contents.";
            throw new Error(msg);
          }
          data._merged = merged;
          return data;
        });
      });
    }).then(function (data) {
      state.overrides = data._merged || local;
      state.dirty = false;
      var sha = data.commit && data.commit.sha;
      var link = sha ? "https://github.com/" + repoSlug() + "/commit/" + sha : "";
      var html = "Saved, live in about 1 minute.";
      if (link) html += ' <a href="' + link + '" target="_blank" rel="noopener">View commit</a>';
      syncToolbarStatus("", html);
    }).catch(function (err) {
      syncToolbarStatus(err.message || "Save failed.");
    }).then(function () {
      if (saveBtn) saveBtn.disabled = false;
    });
  }

  function bootFromQuery() {
    var params = new URLSearchParams(location.search);
    if (params.get("edit") !== "1") return;
    var token = getToken();
    if (!token) {
      openLogin(function () { startEdit(); });
      return;
    }
    validateToken(token).then(function (result) {
      if (!result.ok) {
        clearToken();
        openLogin(function () { startEdit(); });
        return;
      }
      startEdit();
    });
  }


  function bootThemeSelect() {
    var sel = document.getElementById("theme-select");
    if (!sel || sel.getAttribute("data-admin-theme") === "1") return;
    sel.setAttribute("data-admin-theme", "1");
    var pref = "dark";
    try {
      var stored = localStorage.getItem("geofence-theme");
      if (stored === "light" || stored === "system" || stored === "dark") pref = stored;
    } catch (e) {}
    sel.value = pref;
    sel.addEventListener("change", function () {
      var pageSel = sel;
      applyLocalTheme(pageSel.value);
    });
  }
  function boot() {
    placeLock();
    bootThemeSelect();
    state.defaults = collectPageState();
    loadOverrides().then(function () {
      bootFromQuery();
    });
    window.addEventListener("resize", sizeToolbar);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
