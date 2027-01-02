// Worktable's web app inside the Worktable mobile app. The app draws the top
// bar and moves between pages; each page runs here on its own, without the
// web app's header, sidebar, search or Home. src/embedded holds all of it and
// loads only there; this is what every page needs to tell.

/** What the app puts on the page before anything else runs. */
export interface EmbeddedStart {
  nonce: string
  theme: "light" | "dark"
  /** Whether it can print the page. */
  prints?: boolean
  /** The Doc on this page was just made there, and has no title yet. */
  created?: boolean
}

/**
 * Runs in the static shell before the first paint: says this page is the
 * app's, and holds what the app asks until src/embedded answers. A frame
 * inside the page has the same user agent, and is never the page.
 */
export const embeddedBootstrapScript = `(()=>{if(window.top!==window||!/\\bWorktableApp\\/1(?!\\d)/.test(navigator.userAgent))return;document.documentElement.dataset.worktableEmbed="1";const waiting=[];window.worktableApp={waiting,dispatch(event){waiting.push(event)}}})();`

/** Whether the mobile app shows this page. */
export const isEmbedded =
  typeof document !== "undefined" &&
  document.documentElement.dataset.worktableEmbed === "1"
