/**
 * The page a chat app opens beside a conversation to show Worktable
 * (MCP Apps, io.modelcontextprotocol/ui). It is only a loader: it talks to the
 * host, waits for what worktable_show answered, and asks that Worktable for
 * the pages themselves through the agent's own connection. Hosts keep a copy
 * of this page for as long as they like, and an agent's Worktables can run
 * different releases, so nothing in it may depend on one release: the page
 * code always comes from the Worktable whose content it shows.
 *
 * A Worktable serves it, and so does a router in front of several.
 */

import { PANEL_LOAD, PANEL_META, PANEL_MIME, PANEL_URI } from "./panel.ts"

const DISPLAY = {
  availableDisplayModes: ["inline", "fullscreen"],
  preferredDisplayMode: "fullscreen",
}

/** What `resources/read` answers for the panel's page. */
export function panelContents(uri: string = PANEL_ADDRESS) {
  return {
    contents: [
      {
        uri,
        mimeType: PANEL_MIME,
        text: PANEL_PAGE,
        _meta: {
          // No outside addresses: everything goes through the connection.
          ui: { prefersBorder: true, csp: {}, ...DISPLAY },
          "openai/ui": DISPLAY,
          "openai/widgetDescription":
            "Shows the Worktable page, where the person can read and edit it.",
          "openai/widgetPrefersBorder": true,
        },
      },
    ],
  }
}

// Plain script, run as is by the host's frame. It provides `WorktablePanel`,
// which the page code builds on, and a small loader for that code's modules
// (Rollup's "system" output): a frame can't import modules from an address.
const LOADER = String.raw`
(function () {
  "use strict"
  var LOAD = "${PANEL_LOAD}", META = "${PANEL_META}"
  var boot = document.getElementById("boot")

  // ---- Host: JSON-RPC over postMessage ----
  var nextId = 1, waiting = {}, handlers = {}, last = {}
  function post(message) { window.parent.postMessage(message, "*") }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++
      waiting[id] = { resolve: resolve, reject: reject }
      post({ jsonrpc: "2.0", id: id, method: method, params: params || {} })
    })
  }
  function tell(method, params) {
    last[method] = params
    ;(handlers[method] || []).forEach(function (h) { h(params) })
  }
  function notify(method, params) {
    post({ jsonrpc: "2.0", method: method, params: params || {} })
  }
  // A listener added late still gets the latest message of its kind.
  function on(method, handler) {
    ;(handlers[method] = handlers[method] || []).push(handler)
    if (last[method]) handler(last[method])
    return function () {
      handlers[method] = handlers[method].filter(function (h) { return h !== handler })
    }
  }
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return
    var m = event.data
    if (!m || m.jsonrpc !== "2.0") return
    if (m.method) {
      if (m.id !== undefined) {
        // The host asks before it takes the frame away: what is still on its
        // way to Worktable gets a moment to arrive.
        var reply = function () { post({ jsonrpc: "2.0", id: m.id, result: {} }) }
        Promise.all((handlers[m.method] || []).map(function (h) { return h(m.params || {}) })).then(reply, reply)
        return
      }
      return tell(m.method, m.params || {})
    }
    var call = waiting[m.id]
    if (!call) return
    delete waiting[m.id]
    if (m.error) call.reject(new Error(m.error.message || "The app refused the request"))
    else call.resolve(m.result)
  })

  var host = null, context = {}
  function applyContext(next) {
    for (var key in next) context[key] = next[key]
    var theme = context.theme === "dark" ? "dark" : "light"
    document.documentElement.classList.toggle("dark", theme === "dark")
    document.documentElement.style.colorScheme = theme
    if (context.displayMode === "inline")
      notify("ui/notifications/size-changed", { height: 560 })
  }
  on("ui/notifications/host-context-changed", applyContext)

  function textOf(result) {
    return ((result && result.content) || []).map(function (c) { return c.text || "" }).join("\n")
  }
  function refuse(result) {
    var error = new Error(textOf(result) || "Worktable didn't answer")
    error.answered = true
    throw error
  }
  function call(name, args) {
    return request("tools/call", { name: name, arguments: args }).then(function (result) {
      var meta = result && result._meta && result._meta[META]
      if (result && result.isError) refuse(result)
      if (running && meta && meta.build && meta.build !== running) forget()
      return { meta: meta, result: result }
    })
  }

  // ---- What to show ----
  var start = null
  function args(extra) {
    var out = { key: start.key }
    if (start.worktable) out.worktable = start.worktable
    for (var k in extra) out[k] = extra[k]
    return out
  }
  // Only what the tool answered says it: the panel can't ask for a page
  // itself, or it could ask for one in another Worktable. The answer can take
  // a while when that Worktable was asleep.
  function findStart() {
    return new Promise(function (resolve) {
      on("ui/notifications/tool-result", resolve)
      setTimeout(function () { resolve(null) }, 60000)
    }).then(function (result) {
      if (result && result.isError) refuse(result)
      return result && result._meta && result._meta[META]
    })
  }

  // ---- Page code, kept in the browser for the next time ----
  // An app can reopen a panel with a result from before Worktable was updated,
  // so the build that runs is the one the code names, not the one asked for.
  var db = null, running = null
  function open() {
    return db || (db = new Promise(function (resolve) {
      try {
        var q = indexedDB.open("worktable-panel", 1)
        q.onupgradeneeded = function () { q.result.createObjectStore("code") }
        q.onsuccess = function () { resolve(q.result) }
        q.onerror = function () { resolve(null) }
      } catch (e) { resolve(null) }
    }))
  }
  function keep(key) {
    return open().then(function (d) {
      return d && new Promise(function (resolve) {
        var q = d.transaction("code").objectStore("code").get(key)
        q.onsuccess = function () { resolve(q.result) }
        q.onerror = function () { resolve(undefined) }
      })
    }).catch(function () {})
  }
  function store(key, value) {
    open().then(function (d) {
      if (!d) return
      var s = d.transaction("code", "readwrite").objectStore("code")
      s.put(value, key)
      // Only the builds opened lately are worth the room.
      var q = s.getAllKeys()
      q.onsuccess = function () {
        var builds = q.result.map(function (k) { return k.split("/")[0] })
          .filter(function (b, i, all) { return all.indexOf(b) === i && b !== start.build })
        q.result.forEach(function (k) {
          if (builds.slice(0, -2).indexOf(k.split("/")[0]) >= 0) s.delete(k)
        })
      }
    }).catch(function () {})
  }
  /** Worktable was updated: the next opening gets its new code. */
  function forget() {
    open().then(function (d) {
      if (!d || !start) return
      var s = d.transaction("code", "readwrite").objectStore("code")
      s.delete(IDBKeyRange.bound(start.build + "/", start.build + "0"))
    }).catch(function () {})
  }
  // A busy Worktable turns a request away; the next one gets through.
  function ask(path) {
    var once = function () {
      return call(LOAD, args({ path: path })).then(function (r) {
        if (!r.meta) throw new Error("The app left out the answer")
        return r.meta
      })
    }
    return once().catch(function () {
      return new Promise(function (resolve) { setTimeout(resolve, 1000) }).then(once)
    })
  }
  /**
   * Compressed and in parts, all asked for together. A Worktable from before
   * that doesn't say how many there are, and answers with the code as it is.
   */
  function fetchCode(name) {
    var build = "build=" + encodeURIComponent(start.build)
    var plain = function () { return ask("/panel/" + name + "?" + build) }
    if (!start.code || !window.DecompressionStream) return plain()
    var part = function (n) { return ask("/panel/pack/" + name + "?part=" + n + "&" + build) }
    var some = function (from, to) {
      var asked = []
      for (var n = from; n < to; n++) asked.push(part(n))
      return Promise.all(asked)
    }
    return some(0, start.code[name] || 1).then(function (parts) {
      return some(parts.length, parts[0].of).then(function (rest) { return parts.concat(rest) })
    }).then(function (parts) {
      var bytes = parts.slice(0, parts[0].of).map(function (p) {
        if (p.build !== parts[0].build) throw new Error("Worktable was updated while it opened")
        return Uint8Array.from(atob(p.gzip), function (c) { return c.charCodeAt(0) })
      })
      return new Response(new Blob(bytes).stream().pipeThrough(new DecompressionStream("gzip"))).json()
    }).catch(function (error) {
      // Worktable may have gone back to a release from before the parts.
      if (error.answered) return plain()
      throw error
    })
  }
  // Asked for before the page needs it; the page then takes that answer.
  var early = {}
  function code(name) {
    var ready = early[name]
    delete early[name]
    if (ready) return ready
    var key = start.build + "/" + name
    return keep(key).then(function (kept) {
      return kept || fetchCode(name).then(function (made) {
        store(key, made)
        return made
      })
    })
  }
  /**
   * The rest of what this page needs, beside the code every page starts with:
   * its own code, and its content when the answer that opened it has aged.
   */
  function prepare() {
    for (var name in start.code || {}) {
      if (name === "app" || modules[name.slice(6)]) continue
      early[name] = code(name)
      early[name].catch(function () {})
    }
    if (!start.again || Math.abs(Date.now() - start.at) < 4000) return Promise.resolve()
    var late = false
    var asked = ask(start.again).then(function (found) {
      // By then the person may have changed what it says.
      if (late) return
      start.answers = found.answers
      start.at = Date.now()
    }).catch(function () {})
    // Without it the page only asks for itself, so it isn't held up for long.
    return Promise.race([asked, new Promise(function (resolve) {
      setTimeout(function () { late = true; resolve() }, 8000)
    })])
  }

  // ---- Modules ----
  var modules = {}, registered = null
  function add(chunks) {
    chunks.forEach(function (chunk) {
      if (modules[chunk.name]) return
      registered = null
      var script = document.createElement("script")
      script.textContent = chunk.code
      document.head.appendChild(script)
      script.remove()
      if (!registered) throw new Error("This app doesn't let the page run")
      modules[chunk.name] = { deps: registered[0].map(base), declare: registered[1], exports: {}, importers: [] }
    })
  }
  function base(path) { return path.slice(path.lastIndexOf("/") + 1) }
  function link(name, order) {
    var m = modules[name]
    if (!m) throw new Error("Part of the page is missing: " + name)
    if (m.linked) return
    m.linked = true
    var made = m.declare(function (key, value) {
      if (typeof key === "object") for (var k in key) m.exports[k] = key[k]
      else m.exports[key] = value
      m.importers.forEach(function (set) { set(m.exports) })
      return value
    }, { meta: { url: "https://panel.worktable.invalid/" + name }, import: function (path) { return load(base(path)) } })
    m.execute = made.execute
    m.deps.forEach(function (dep, i) {
      link(dep, order)
      var set = made.setters[i]
      if (set) { modules[dep].importers.push(set); set(modules[dep].exports) }
    })
    order.push(m)
  }
  var loading = {}
  function load(name) {
    var ready = modules[name] ? Promise.resolve()
      : (loading[name] = loading[name] || code("chunk/" + name).then(function (r) { add(r.chunks) }))
    // Asked for again after a failure.
    ready.catch(function (error) {
      delete loading[name]
      // The updated Worktable no longer has this part of the older page.
      if (error.answered) { forget(); tell("worktable/updated", {}) }
    })
    return ready.then(function () {
      var order = []
      link(name, order)
      return order.reduce(function (before, m) {
        return before.then(function () { return m.ran || (m.ran = Promise.resolve(m.execute && m.execute())) })
      }, Promise.resolve())
    }).then(function () { return modules[name].exports })
  }
  window.System = { register: function (deps, declare) { registered = [deps, declare] } }

  window.WorktablePanel = {
    version: 1,
    request: request,
    notify: notify,
    on: on,
    call: function (name, extra) { return call(name, args(extra)) },
    context: function () { return context },
    host: function () { return host },
    start: function () { return start },
    part: load,
    ready: function () { boot.remove() },
  }

  function failed(error) {
    boot.innerHTML = ""
    var text = document.createElement("p")
    text.textContent = error && error.answered ? error.message : "Couldn't open Worktable here."
    var again = document.createElement("button")
    again.textContent = "Try Again"
    again.onclick = function () {
      boot.innerHTML = "<i></i>"
      modules = {}
      loading = {}
      early = {}
      begin()
    }
    boot.append(text, again)
    if (window.console) console.error(error)
    // Nobody can look inside a phone's app: Worktable's own log says why.
    if (start && !(error && error.answered)) {
      var why = encodeURIComponent(String((error && error.message) || error).slice(0, 200))
      var app = encodeURIComponent(((host && host.hostInfo) || {}).name || "an app")
      call(LOAD, args({ path: "/panel/failed?app=" + app + "&why=" + why })).catch(function () {})
    }
  }

  var greeted = null
  function greet() {
    return greeted || (greeted = request("ui/initialize", {
      protocolVersion: "2026-01-26",
      appInfo: { name: "worktable", title: "Worktable", version: "1" },
      appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    }).then(function (result) {
      host = result || {}
      applyContext(host.hostContext || {})
      notify("ui/notifications/initialized")
    }).catch(function (error) {
      greeted = null
      throw error
    }))
  }
  function begin() {
    greet().then(function () { return start || findStart() }).then(function (found) {
      if (!found) throw new Error("Nothing to show")
      start = found
      var app = code("app"), page = prepare()
      return app.then(function (made) { return page.then(function () { return made }) })
    }).then(function (app) {
      running = app.build
      var style = document.getElementById("app-style") || document.createElement("style")
      style.id = "app-style"
      style.textContent = app.css
      document.head.appendChild(style)
      add(app.chunks)
      return load(app.entry)
    }).catch(failed)
  }
  begin()
})()
`

export const PANEL_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Worktable</title>
<style>
html,body,#root{height:100%;margin:0}
#boot{position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;font:14px/1.5 system-ui,sans-serif;color:#6b6b6b;background:#fff}
.dark #boot{color:#a3a3a3;background:#171717}
#boot p{margin:0;max-width:36ch}
#boot button{font:inherit;padding:6px 14px;border:1px solid currentColor;border-radius:8px;background:none;color:inherit;cursor:pointer}
#boot i{width:20px;height:20px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:turn .8s linear infinite;opacity:0;animation:turn .8s linear infinite,show .2s .4s forwards}
@keyframes turn{to{transform:rotate(1turn)}}
@keyframes show{to{opacity:.7}}
@media (prefers-reduced-motion:reduce){#boot i{animation:show .2s .4s forwards}}
</style>
</head>
<body>
<div id="root"></div>
<div id="boot" role="status" aria-label="Opening Worktable"><i></i></div>
<script>${LOADER}</script>
</body>
</html>
`

/** FNV-1a: only to tell one page from another. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5
  for (let at = 0; at < text.length; at++)
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, "0")
}

/**
 * Where apps are told to find the page. They keep what they read there and
 * don't ask again, so a changed page has another address.
 */
export const PANEL_ADDRESS = `${PANEL_URI}/${fingerprint(PANEL_PAGE)}`

export const PANEL_RESOURCE = {
  uri: PANEL_ADDRESS,
  name: "Worktable",
  description: "Shows a Worktable page beside the conversation.",
  mimeType: PANEL_MIME,
}
