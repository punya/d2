"use strict";
window.addEventListener("DOMContentLoaded", () => {
  ensurePanel();
  installClickHandler();
  init(1000);
});

let pending = [];
let nextId = 1;

function init(reconnectDelay) {
  const d2ErrDiv = window.document.querySelector("#d2-err");
  const d2SVG = window.document.querySelector("#d2-svg-container");

  const devMode = document.body.dataset.d2DevMode === "true";
  const ws = new WebSocket(`ws://${window.location.host}/watch`);
  let isInit = true;
  let ratio;
  ws.onopen = () => {
    reconnectDelay = 1000;
    console.info("watch websocket opened");
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (devMode) {
      console.debug("watch websocket received data", ev);
    } else {
      console.debug("watch websocket received data");
    }
    if (msg.svg) {
      // we can't just set `d2SVG.innerHTML = msg.svg` need to parse this as xml not html
      const parsedXML = new DOMParser().parseFromString(msg.svg, "text/xml");
      d2SVG.replaceChildren(parsedXML.documentElement);
      changeFavicon("/static/favicon.ico");
      const svgEl = d2SVG.querySelector(".d2-svg");
      // just use inner SVG in watch mode
      svgEl.parentElement.replaceWith(svgEl);
      let width = parseInt(svgEl.getAttribute("width"), 10);
      let height = parseInt(svgEl.getAttribute("height"), 10);
      if (isInit) {
        if (msg.scale) {
          ratio = msg.scale;
        } else {
          if (width > height) {
            if (width > window.innerWidth) {
              ratio = window.innerWidth / width;
            }
          } else if (height > window.innerHeight) {
            ratio = window.innerHeight / height;
          }
        }
        // Scale svg fit to zoom
        isInit = false;
      }
      if (ratio) {
        // body padding is 8px
        svgEl.setAttribute("width", width * ratio - 16);
        svgEl.setAttribute("height", height * ratio - 16);
      }

      d2ErrDiv.style.display = "none";
      repaintPending();
    }
    if (msg.err) {
      d2ErrDiv.innerText = msg.err;
      d2ErrDiv.style.display = "block";
      changeFavicon("/static/favicon-err.ico");
      d2ErrDiv.scrollIntoView();
    }
  };
  ws.onerror = (ev) => {
    console.error("watch websocket connection error", ev);
  };
  ws.onclose = (ev) => {
    console.error(`watch websocket closed with code`, ev.code, `and reason`, ev.reason);
    console.info(`reconnecting in ${reconnectDelay / 1000} seconds`);
    setTimeout(() => {
      if (reconnectDelay < 16000) {
        reconnectDelay *= 2;
      }
      init(reconnectDelay);
    }, reconnectDelay);
  };
}

const changeFavicon = function (iconURL) {
  const faviconLink = document.getElementById("favicon");
  faviconLink.href = iconURL;
};

// ---------- Comment layer ----------

// Decode the base64url + xml-escape class token D2 puts on each shape/connection
// back to the source path. Returns null if the token does not decode cleanly.
function decodePath(token) {
  if (!/^[A-Za-z0-9_-]+=*$/.test(token)) return null;
  // base64.URLEncoding always pads to a multiple of 4; non-multiples are utility classes.
  if (token.length % 4 !== 0) return null;
  let std = token.replace(/-/g, "+").replace(/_/g, "/");
  let raw;
  try {
    raw = atob(std);
  } catch (_) {
    return null;
  }
  // atob produces a "byte string" — re-interpret as UTF-8.
  let bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  let s;
  try {
    s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (_) {
    return null;
  }
  // Reverse xml.EscapeText.
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#34;/g, '"')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function pathFromElement(el) {
  // D2 only puts the base64 path class on <g> wrappers (d2svg.go drawShape/drawConnection).
  // Restricting the walk to <g> avoids false positives like a markdown label's <div class="md">,
  // whose "md" class happens to base64-decode to a 1-byte valid UTF-8 string.
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.tagName === "g" && cur.classList.length) {
      for (const tok of cur.classList) {
        const p = decodePath(tok);
        if (p !== null) return { path: p, el: cur };
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function installClickHandler() {
  const container = document.querySelector("#d2-svg-container");
  container.addEventListener("click", (ev) => {
    // In comment mode, suppress link navigation so shapes with `link:` don't
    // tear down the page (and the pending list) when clicked.
    if (ev.target.closest("a[href]")) ev.preventDefault();
    const hit = pathFromElement(ev.target);
    const path = hit ? hit.path : "";
    addPending(path);
  });
}

function addPending(path) {
  const item = { id: nextId++, path, text: "" };
  pending.push(item);
  renderPanel();
  repaintPending();
  // Focus the newly-added textarea.
  const ta = document.querySelector(`textarea[data-comment-id="${item.id}"]`);
  if (ta) ta.focus();
}

function updateText(id, text) {
  const item = pending.find((c) => c.id === id);
  if (item) item.text = text;
}

function removePending(id) {
  pending = pending.filter((c) => c.id !== id);
  renderPanel();
  repaintPending();
}

function pendingAsMarkdown() {
  const lines = [];
  for (const c of pending) {
    const text = c.text.trim().replace(/\s+/g, " ");
    if (!text) continue;
    if (c.path === "") {
      lines.push(`- (general): ${text}`);
    } else {
      lines.push(`- \`${c.path}\`: ${text}`);
    }
  }
  return lines.join("\n");
}

async function copyAsMarkdown() {
  const md = pendingAsMarkdown();
  if (!md) return;
  const btn = document.querySelector("#d2-comments-copy");
  try {
    await navigator.clipboard.writeText(md);
    flashLabel(btn, "Copied ✓", 1200);
  } catch (err) {
    console.error("clipboard write failed:", err);
    flashLabel(btn, "Copy failed", 1500);
  }
}

function flashLabel(btn, msg, ms) {
  if (!btn) return;
  const orig = btn.textContent;
  btn.textContent = msg;
  btn.disabled = true;
  setTimeout(() => {
    btn.textContent = orig;
    btn.disabled = false;
  }, ms);
}

function ensurePanel() {
  if (document.querySelector("#d2-comments-panel")) return;
  const panel = document.createElement("div");
  panel.id = "d2-comments-panel";
  panel.innerHTML = `
    <div id="d2-comments-header">
      <span>Pending comments (<span id="d2-comments-count">0</span>)</span>
      <button type="button" id="d2-comments-copy">Copy as markdown</button>
    </div>
    <div id="d2-comments-list"></div>
    <div id="d2-comments-hint">
      Click a node, container, or edge to attach a comment.<br>
      Click empty space for an unanchored comment.<br>
      Copy pastes a bulleted markdown summary onto your clipboard.
    </div>
  `;
  document.body.appendChild(panel);
  panel.querySelector("#d2-comments-copy").addEventListener("click", copyAsMarkdown);
}

function renderPanel() {
  const list = document.querySelector("#d2-comments-list");
  const count = document.querySelector("#d2-comments-count");
  count.textContent = String(pending.length);
  list.replaceChildren();
  for (const item of pending) {
    const entry = document.createElement("div");
    entry.className = "d2-comment-entry";
    const header = document.createElement("div");
    header.className = "d2-comment-path";
    header.textContent = item.path === "" ? "(general)" : item.path;
    const ta = document.createElement("textarea");
    ta.dataset.commentId = String(item.id);
    ta.value = item.text;
    ta.rows = 2;
    ta.placeholder = "Comment...";
    ta.addEventListener("input", (e) => updateText(item.id, e.target.value));
    const del = document.createElement("button");
    del.type = "button";
    del.className = "d2-comment-delete";
    del.textContent = "×";
    del.title = "Delete";
    del.addEventListener("click", () => removePending(item.id));
    header.appendChild(del);
    entry.appendChild(header);
    entry.appendChild(ta);
    list.appendChild(entry);
  }
}

// Re-mark every SVG element whose decoded class matches a pending path. Called
// on every websocket push (the SVG is replaced wholesale) and on every panel
// state change.
function repaintPending() {
  const svg = document.querySelector("#d2-svg-container svg");
  if (!svg) return;
  for (const el of svg.querySelectorAll(".d2-pending-comment")) {
    el.classList.remove("d2-pending-comment");
  }
  const wanted = new Set(pending.map((c) => c.path).filter((p) => p !== ""));
  if (wanted.size === 0) return;
  for (const g of svg.querySelectorAll("g[class]")) {
    for (const tok of g.classList) {
      const p = decodePath(tok);
      if (p !== null && wanted.has(p)) {
        g.classList.add("d2-pending-comment");
        break;
      }
    }
  }
}
