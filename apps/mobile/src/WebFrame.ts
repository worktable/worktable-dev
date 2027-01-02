import { Platform } from "react-native"
import { RECOGNITION_COLORS } from "../../../packages/types/src/recognition"
import { light, dark } from "./theme"

// Servers up to 0.1.65 don't know the app and send their whole web app. Keep its
// title, editing actions and search, and reserve a slot for Back in its header.
export const returnLink = "https://back.worktable.invalid/"
// Older Android System WebViews cannot resolve the site's OKLCH tokens.
function legacyColors(mode: "light" | "dark", c: typeof light) {
  return Object.entries({
    ...Object.fromEntries(
      RECOGNITION_COLORS.flatMap((key) => {
        const { solid, soft, ink } = c.recognition(key, key)
        return [
          ["recognition-" + key, solid],
          ["recognition-" + key + "-soft", soft],
          ["recognition-" + key + "-ink", ink],
        ]
      })
    ),
    background: c.paper,
    foreground: c.ink,
    "reading-foreground": c.reading,
    "muted-foreground": c.muted,
    muted: c.press,
    border: c.line,
    card: c.raised,
    popover: c.card,
    "card-foreground": c.ink,
    "popover-foreground": c.ink,
    "primary-text": c.focus,
    primary: c.key.face,
    "primary-foreground": c.contrast,
    input: c.edge,
  })
    .map(
      ([key, value]) =>
        "--theme-" + mode + "-" + key + ":" + value + "!important;"
    )
    .join("")
}

/**
 * Runs before a page's own scripts. A page that knows the app says so on its
 * root, tells the app what to draw and gets nothing but the nonce and theme.
 */
export const start = (
  nonce: string,
  theme: "light" | "dark",
  /** The phone's text size, where the web view doesn't follow it itself. */
  size = 1,
  /** The Doc it opens was just made, and starts in its title. */
  created = false
) => `
if (window.top === window) {
  ${size === 1 ? "" : `document.documentElement.style.webkitTextSizeAdjust = "${Math.round(size * 100)}%";`}
  window.__worktableApp = ${JSON.stringify({ nonce, theme, prints: Platform.OS === "android", created })};
  const embedded = () => document.documentElement.dataset.worktableEmbed === "1";
  const post = (message) => window.ReactNativeWebView?.postMessage(JSON.stringify({
    worktable: 1, nonce: ${JSON.stringify(nonce)}, ...message
  }));
  const tell = (ready) => post({ type: "page", embedded: embedded(), ready });
  // A Doc's text comes with the page and covers it until the page has its own.
  const early = () => document.querySelector("#worktable-opening-preview:not(:empty)");
  const logo = () => !early() && document.querySelector(".initial-loader");
  // The app's own loading view stays over the page's logo, over a page with
  // nothing in it yet and over the page's own grey bars.
  const view = () => early() || document.querySelector("main");
  // Behind a Doc's readable text, its editor can still be loading out of sight.
  const bars = () => !view()?.querySelector("[data-document-preview]") &&
    view()?.querySelector("[data-document-loading]");
  const loading = () => logo() || bars() || (view() && !view().textContent.trim() &&
    !view().querySelector("img, canvas, iframe, video, svg, input, button"));
  // The name a page starts with, for as long as it is in sight.
  const named = () => {
    let last, due, pane;
    const say = () => {
      due = undefined;
      const first = view()?.querySelector("h1");
      const at = first?.getBoundingClientRect();
      const text = at?.bottom > 12 && at.top < innerHeight ? first.textContent.trim() : "";
      // Names of tabs can stay at the top, and nothing goes by under those.
      const away = !!at?.width && !!pane?.contains(first) && pane.scrollTop > 4 &&
        !view().querySelector("[data-sticky-tabs]");
      if (last === text + away) return;
      last = text + away;
      post({ type: "heading", text, away });
    };
    const soon = () => { due ??= requestAnimationFrame(say); };
    addEventListener("scroll", ({ target }) => {
      const moved = target === document ? document.scrollingElement : target;
      if (moved?.querySelector?.("h1")) pane = moved;
      soon();
    }, { capture: true, passive: true });
    new MutationObserver(soon).observe(document.body, {
      childList: true, subtree: true, characterData: true
    });
    say();
  };
  const shown = () => {
    // This runs twice in a page. What has been shown isn't covered again.
    if (window.__worktableShown || !embedded()) return tell(true);
    tell(false);
    if (window.__worktableShown === false) return;
    window.__worktableShown = false;
    let last, drawing;
    const show = () => {
      if (window.__worktableShown) return;
      window.__worktableShown = true;
      watch.disconnect();
      clearInterval(last);
      named();
      tell(true);
    };
    const check = () => {
      // Whatever it is showing by then is better than waiting on. Its own grey
      // bars are no better than the app's, until the app would give up on it.
      let waited = 0;
      if (!logo()) last ??= setInterval(() => {
        if (++waited >= (bars() ? 15 : 4)) show();
      }, 1000);
      if (loading() || drawing) return;
      drawing = true;
      // Laying the page out is what asks for its fonts. Then it has two frames
      // to draw with them.
      document.body.offsetHeight;
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      Promise.race([document.fonts.ready, wait(1500)]).then(() =>
        requestAnimationFrame(() => requestAnimationFrame(() => {
          drawing = false;
          if (loading()) check();
          else show();
        }))
      );
    };
    const watch = new MutationObserver(check);
    watch.observe(document.body, {
      childList: true, subtree: true, attributeFilter: ["data-document-loading"]
    });
    check();
  };
  if (document.body && document.readyState !== "loading") shown();
  else document.addEventListener("DOMContentLoaded", shown, { once: true });
}
${frame}`
const frame = `
(function install() {
  if (!document.body || document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install, { once:true });
    return;
  }
  if (window.top !== window || document.getElementById("wt-return") ||
      document.documentElement.dataset.worktableEmbed === "1") return;
  const style = document.createElement("style");
  style.textContent = \`
    @supports not (color:oklch(0.5 0.2 240)) {
      :root { ${legacyColors("light", light)} ${legacyColors("dark", dark)} }
      [data-worktable-app-header] {background:var(--background)!important;border-color:var(--border)}
    }
    [data-worktable-app-header] {
      padding-top:0!important; min-height:3.25rem!important; padding-left:3.25rem!important;
    }
    #worktable-opening-preview:not(:empty) {top:3.25rem!important}
    body:has(#worktable-opening-preview:not(:empty)):not(:has([data-worktable-app-header])) #wt-return::after {
      content:attr(data-preview-title); position:absolute; left:3.25rem; top:0;
      width:calc(100vw - 5rem); height:3.25rem; line-height:3.25rem;
      font-weight:600; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; pointer-events:none;
    }
    [data-worktable-app-header] button[aria-haspopup] {font-weight:600; font-size:1rem}
    [data-worktable-app-header] button[aria-haspopup] > span {font-size:inherit}
    [data-worktable-app-header] [data-perf="header-search"] {color:var(--foreground)}
    body:has(#worktable-opening-preview:not(:empty)) .initial-loader,
    [data-document-preview] .worktable-document-status { display:none!important }
    [data-worktable-app-header] > a[aria-label="Worktable home"] {display:none!important}
    [data-worktable-app-header] ~ div > main {padding-bottom:0!important}
    @media (max-width: 767px) {
      .worktable-document-content {padding-top:1.25rem!important; padding-inline:1.125rem!important}
      .worktable-document-content .worktable-doc-byline {margin-bottom:1.25rem}
      .worktable-document-content {--doc-h1-size:2rem}
      .worktable-document-content :is(h2,.bn-block-content[data-level="2"]) {font-size:1.55rem}
    }
    #wt-return {
      position:fixed; z-index:31; left:0; top:0; display:grid; place-items:center;
      width:3.25rem; height:3.25rem; color:inherit; touch-action:manipulation;
    }
    #wt-return:active {opacity:0.5}
    #wt-return::before {
      content:""; width:9px; height:9px; border:solid currentColor; border-width:0 0 2px 2px;
      transform:translateX(2px) rotate(45deg); border-radius:1px;
    }
  \`;
  document.head.append(style);
  const back = document.createElement("a");
  back.id = "wt-return";
  back.dataset.previewTitle = document.querySelector("#worktable-opening-preview h1")?.textContent || "";
  back.setAttribute("aria-label", "Back");
  back.href = "${returnLink}";
  document.body.append(back);
  document.addEventListener("click", event=>{
    const a=event.target.closest?.("a[href]");
    if(!a || a.hasAttribute("download") || a.origin!==location.origin || a.pathname===location.pathname) return;
    if(!/^[/](?:threads|spaces|library|recent|activity)(?:[/]|$)/.test(a.pathname))return;
    event.preventDefault(); event.stopPropagation();
    location.href=back.href+"visit/"+encodeURIComponent(a.pathname+a.search+a.hash);
  }, true);

})();true;`

// Open the shell's Settings once the deferred header has hydrated.
export const openSettings = (section?: string) => `
(function(){
  const ready=()=>{
    if(!document.querySelector("[data-worktable-app-header]")) return false;
    requestAnimationFrame(()=>requestAnimationFrame(()=>window.dispatchEvent(new CustomEvent("worktable:open-settings",{detail:${JSON.stringify({ section })}}))));
    return true;
  };
  if(ready()) return;
  const observer=new MutationObserver(()=>{if(ready())observer.disconnect()});
  observer.observe(document.body,{childList:true,subtree:true});
  setTimeout(()=>observer.disconnect(),15000)
})();true;`
