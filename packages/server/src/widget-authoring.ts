import { createHash } from "node:crypto"
import { documentFontPreloads, previewFontCss } from "./preview-fonts.ts"
import type { McpSurface } from "./mcp/surface.ts"
import {
  buildWidgetShareRuntimeScript,
  SHARE_FONT_CSS,
} from "./widget-share-runtime.ts"
import { WIDGET_COMMENT_RUNTIME } from "./widget-comment-runtime.ts"
import { HTML_IMAGE_PICKER } from "./html-image-runtime.ts"
import type { WidgetFile } from "@worktable/types"
import { parseDocument, Parser } from "htmlparser2"
import { filesEnabled } from "./files-enabled.ts"
import {
  buildHtmlDocThemeCss,
  HTML_DOC_COLOR_SCHEME_CSS,
} from "./html-doc-theme.ts"
import {
  expandHtmlIcons,
  htmlCodeIconsScript,
} from "./html-icons.ts"
import { expandHtmlQr } from "./html-qr.ts"

export type WidgetTheme = "light" | "dark"

export type WidgetValidationSeverity = "hint" | "warning" | "error"

export type WidgetSuggestedPermissions = Partial<
  Pick<WidgetFile["permissions"], "network" | "records" | "state">
>

export type WidgetValidationIssue = {
  severity: WidgetValidationSeverity
  code: string
  message: string
  hint?: string
  suggestedPermissions?: WidgetSuggestedPermissions
}

const EXTERNAL_ASSET_URL_RE =
  /(?:\bsrc\s*=\s*["']https?:\/\/|<(?!a\b)[^>]*\bhref\s*=\s*["']https?:\/\/)/i
const EXTERNAL_CSS_URL_RE = /url\(\s*["']?https?:\/\//i
// Network permission governs data requests. Executable assets must stay bundled.
const EXTERNAL_JS_URL_RE = /\bimport\s*\(\s*["']https?:\/\//i
const EXTERNAL_CSS_RE = /<link\b[^>]*rel\s*=\s*["']stylesheet["'][^>]*>/i
const EXTERNAL_SCRIPT_RE = /<script\b[^>]*\bsrc\s*=/i
const INLINE_EVENT_HANDLER_RE = /\son[a-z]+\s*=/i
const BROWSER_STORAGE_RE = /\b(?:localStorage|sessionStorage|indexedDB)\b/i
const RAW_FETCH_RE = /\bfetch\s*\(/i
const DIRECT_WORKTABLE_API_FETCH_RE = /\bfetch\s*\(\s*['"]\/api\//i
const RECORD_CALL_RE =
  /\bworktable\s*\.\s*records\s*\.\s*(queryDetailed|query|create|update|delete|subscribeDetailed|subscribe)\s*\(\s*(["'`])([^"'`]+)\2/g
const ANY_RECORD_CALL_RE =
  /\bworktable\s*\.\s*records\s*\.\s*(queryDetailed|query|create|update|delete|subscribeDetailed|subscribe)\s*\(/g

type WidgetRecordAction = "read" | "create" | "update" | "delete"

const RECORD_ACTION_PERMISSIONS: Record<string, WidgetRecordAction[]> = {
  query: ["read"],
  queryDetailed: ["read"],
  subscribe: ["read"],
  subscribeDetailed: ["read"],
  create: ["create"],
  update: ["update"],
  delete: ["delete"],
}

export type BuildWidgetFileInput = {
  id: string
  name: string
  description?: string
  createdBy?: string
  updatedBy?: string
  metadata?: Record<string, unknown>
  permissions?: WidgetFile["permissions"]
  /** Omit to keep the existing requests; null drops them. */
  requests?: WidgetFile["requests"] | null
  /** Whether this writer could read the Space's files; omit to keep it as it is. */
  spaceImages?: boolean
  existing?: WidgetFile
  now?: string
}

export const WIDGET_STYLE_TOKENS = [
  "--ad-bg",
  "--ad-surface",
  "--ad-surface-2",
  "--ad-text",
  "--ad-muted",
  "--ad-border",
  "--ad-accent",
  "--ad-accent-soft",
  "--ad-danger",
  "--ad-warning",
  "--ad-success",
  "--ad-radius",
  "--ad-shadow",
] as const

export type HtmlGuideProfile = "runtime"

/** The theme Worktable serves every HTML Doc (html-doc-theme.ts). */
export const HTML_GUIDE_THEME = `## Theme

Worktable themes every HTML Doc for light and dark mode and sets html[data-theme] to the one shown; on a share link, that is the visitor's. Use its variables instead of fixed colors; don't define a palette or add a theme switch.
- Surfaces: --background (the page), --card, --popover, --muted, --surface-hover, --surface-selected
- Text: --foreground, --muted-foreground, --primary-text (links and accents)
- Lines: --border, --card-border, --input
- Actions: --primary, with --primary-foreground on it
- Status: --success, --warning, --destructive, --info
- Charts: --chart-1 to --chart-5, in that order
- Shape and type: --radius, --shadow, --font-sans, --font-display, --font-mono

Body text, the page title (h1, in the display font), links, code, tables and form controls are already styled, and any CSS the page writes overrides them. The variables are complete colors: write var(--primary), never hsl(var(--primary)). Don't use prefers-color-scheme, which follows the computer rather than Worktable. For a palette of the page's own, set the variables on :root and again under html[data-theme="dark"]. Chart and canvas code reads a value with getComputedStyle(document.documentElement).getPropertyValue("--chart-1"): an oklch() color, which canvas and CSS accept but some chart libraries' color parsers don't. Read it again when html's data-theme changes, as it can on a share link.

The page fills its pane edge to edge and Worktable adds no outer margin, so pad the page's content, as main does below; a full-bleed layout pads the regions that hold text. Previews report text that touches an edge.

A page needs only its layout:

<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pipeline</title>
<style>
main{max-width:960px;margin:0 auto;padding:32px 24px}
.card{background:var(--card);border:1px solid var(--card-border);border-radius:var(--radius);padding:16px}
</style>
</head>
<body><main><h1>Pipeline</h1><section class="card">…</section></main></body>
</html>`

/** How an HTML Doc should read, taught on the preview surface. */
export const HTML_GUIDE_DESIGN = `## Make the page easy to take in

A reader glances at a page for a few seconds before deciding to read it. Build it around what they need, not the order of the source.
- Open with the point: the title, then the decision, blocker or outcome that changes what the reader does, with its owner and date. Use the source's own title and words: no tagline, eyebrow or subtitle.
- Show, don't narrate: a sequence as a timeline with its problem point marked, amounts as bars against their target or budget, options as a grid on the same rows with check and cross icons, a change as the old value struck through and the new one, a problem and its fix on one row. Write sentences only for reasoning, never to narrate a visual beside them.
- Use icons (see Icons) for status, type and direction, with a short fragment beside each rather than a sentence.
- Say each fact once. Cut labels that restate a heading or what sits below it, lead paragraphs that summarize the page, chart captions, repeated next steps, empty slots like "Not noted", source footers and timestamps.
- Keep the hierarchy simple: one title, a few sections, one big number or mark per section, labels of one to three words, body text at least 15px, color only where it means something. Pair blocks of similar size; leave no half-empty card or row.
- Stay exact: keep qualifiers with their numbers (median, first session, time window), keep who said what, use one date format in order, and invent nothing. A target is not a commitment, and a gap in the source is not a finding.
- Render at a wide and a phone width and look. On a phone, stack rather than squeeze and keep names with their values. Then cut what a reader would skip.`

const htmlGuideRuntime = (theme: string) => `## Runtime and data contract

Records hold canonical shared data. worktable.state holds HTML-Doc-local UI state such as filters, drafts, preferences, and selections. Browser storage is not a supported persistence contract, and direct /api fetches are not a supported Worktable data interface.

${theme}Available APIs:
- worktable.records.query(collectionId, query?)
- worktable.records.queryDetailed(collectionId, query?)
- worktable.records.create(collectionId, data, options?) (options.id never overwrites: an id that already exists rejects with CONFLICT; use update)
- worktable.records.update(collectionId, recordId, patch)
- worktable.records.delete(collectionId, recordId)
- worktable.records.subscribe(collectionId, query?, callback)
- worktable.records.subscribeDetailed(collectionId, query?, callback)
- worktable.state.get(key?)
- worktable.state.set(key, value) or worktable.state.set(patch)
- worktable.state.update(async current => nextState)
- worktable.navigation.openDocument(path)
- worktable.ui.notify(message, options?): a short message to whoever has the page open; options.tone is success, warning or error
- worktable.ui.getTheme()
- worktable.ui.getViewport()
- worktable.diagnostics.report({ level, code, message, hint, detail })

Every worktable.records call requires explicit per-collection permissions. Cross-collection expansion, backlinks, and relation-path filters also require read permission on target collections. Worktable warns when literal calls reveal missing permissions; dynamic collection ids require explicit coverage. Reading works as soon as the page is saved. Creating, updating and deleting Records in a collection wait until a person allows it on the page; until then those calls reject with NEEDS_APPROVAL, so tell the person, and handle it the way you handle a missing permission. A person's answer holds through your later edits. Name each collection the page edits: a page can't edit every collection.

A page can exchange data with a website only once a person allows that site. Worktable finds the sites itself, from the addresses the page's scripts name when it is saved and from requests it tries while open, and asks the person; you don't set network. A request to a site nobody allowed is blocked. Runtime APIs are brokered through the parent and need no site.

openDocument accepts a Space-root document path such as plans/brief and must be called from a button or link click. Worktable follows moved-path aliases and opens the canonical document. Docs with registered viewers use their specialized view; other supported formats open a read-only download fallback. Missing or conflicting documents reject without leaving the current HTML Doc.

addEventListener is supported for interaction. A form's submit event reaches the page's own handler: call event.preventDefault() there and save through Records or state. A form never sends anywhere, and a button inside a form submits it unless it has type="button". Inline event handlers are accepted with a warning.

Narrative Doc writes validate Mermaid automatically. HTML cannot reliably expose Mermaid embedded in arbitrary markup or JavaScript. worktable_mermaid validates raw Mermaid source; with preview: true it also returns an SVG that can be embedded.`

const HTML_GUIDE_SHARE_LINKS = `## Share links

Someone can share an HTML Doc by link with people outside the team, including its live data. Visitors run the same HTML with the same SDK, read-only: records create, update and delete reject with LINK_READ_ONLY, state writes last only for that visitor's browser tab, and openDocument is unavailable. On a link the page can't fetch anything, even with network permission. Visitors can read only the collections and fields the link grants, so handle a rejected query the way you handle a missing permission. Write one tool for members and visitors; don't detect visitors or build a separate version.`

// Agents change part of a page with edits, so the guide doesn't ask for a
// complete page on every write.
export const HTML_GUIDE_SHARED = `# Worktable HTML Doc Authoring

An HTML Doc is one HTML document rendered in a sandbox inside a Worktable Space. It includes doctype, html, head, viewport metadata, and body. External scripts, stylesheets, fonts, images, and other http/https assets are not supported; ordinary links are supported, and inline SVG, CSS, data URLs, and local HTML/JavaScript remain inside the artifact.`

const HTML_GUIDE_CHANGES = `## Changing an HTML Doc

Read it with worktable_html_read: it returns the source as html, and its revision. Change part of the page with edits on worktable_html_write: copy each oldText exactly from that html, with enough surrounding text to match once, and pass the revision as expectedRevision so a change made since is never overwritten. Edits apply in order, and all apply or none do. On no_match or ambiguous, read again and copy the text exactly; on revision_conflict, read again and redo the change on the current source. Replace the whole page with html only when most of it changes; that needs expectedRevision too.

Generated HTML is often one long line. worktable_search with exact finds text in HTML Docs and returns a short excerpt around each match, enough to copy an oldText from.

With a shell, a large page can move outside the call. worktable_html_read gives a downloadUrl for the source it read. worktable_html_write with upload gives a one-time link that takes a page with curl -T and saves it as the call would have; to replace a page that way, pass htmlId and expectedRevision. A link the page was refused through is used up: ask for a new one.

Name, description and permissions change without html. What a person allowed holds through your edits; asking for more is a new request for that part only.`

/** Space images in HTML Docs (html-space-images.ts). */
export const HTML_GUIDE_SPACE_IMAGES = `## Images from the Space

Show an image kept in the Space with a plain img element, such as <img src="img/hero.jpg" alt="Hero">. The path resolves from the HTML Doc's folder, or from the Space root with a leading /, as Markdown Docs embed images. Upload images with worktable_files_write, for example to an img folder beside the HTML Doc. PNG, JPEG, GIF and WebP files show.

Worktable places each named image in the page as a data URL whenever the page is served: for people, in previews, in old versions and on share links. An image can be up to 2 MiB, and a page's images up to 4 MiB together. An image that is missing, archived, over a cap or of another type shows broken, and the write warns about it. A page shows Space images only when it was last saved by someone who can read the Space's files: a person, or a connection with documents:read. Only literal src attributes in the markup count: images built by code, such as img.src = path, srcset or CSS backgrounds, don't show. In page code, img.src returns the data URL, and data-worktable-src holds the path.

The page loads whole, with all its images, and loads them again after any change, so nothing loads lazily. Put a large gallery in a Markdown Doc, which loads images separately and opens them full screen.`

/** Library icons in HTML Docs, taught on the preview surface (html-icons.ts). */
export const HTML_GUIDE_ICONS = `## Icons

Where a word only labels, such as a status, a type, a direction or a step, use an icon instead: any Lucide icon, by its name on lucide.dev. Write an empty svg with the name, such as <svg data-icon="circle-check"></svg>, and Worktable draws it whenever the page is served, 1em square in the text color, so font-size sizes it and color colors it. Beside text in a flex row, use align-items:center for one line; for text that can wrap, use align-items:start and give the icon margin-top:calc((1lh - 1em) / 2) so it stays on the first line. Don't align icons to the baseline. Give an icon that stands alone an aria-label. Use these rather than emoji or SVG icons you draw yourself. A write warns about a name Lucide lacks. Icons page code adds are drawn too, such as row.innerHTML = '<svg data-icon="circle-check"></svg>', when the page writes the name out in its scripts, in a data-icon attribute or as a quoted name such as a status map's "circle-x"; a name built from pieces isn't found. Create an svg with innerHTML or createElementNS, not createElement.`


/** QR codes in HTML Docs (html-qr.ts), taught on the preview surface. */
export const HTML_GUIDE_QR = `## QR codes

To show a QR code for a web address (http or https), write an empty svg with the address, such as <svg data-qr="https://example.com/book"></svg>, and Worktable draws it whenever the page is served: dark squares on white with the margin scanners need, 10em square unless you give it a width or height. <svg data-qr="share"></svg> shows the share link a visitor opened the page with, such as on a slide that asks the room to open it. Inside Worktable that spot stays empty; to show the room a link from there, the person uses Share's QR Code. Don't draw a QR code yourself.`

export const HTML_GUIDE_SLIDES = `## Slides

Make slides when someone will present to a room or send a deck. What goes on each slide, and how it looks and moves, follows the request: a few words, a chart, a diagram that builds step by step or answers a click, a live view of Records. Whatever a deck holds, these make it work in Worktable:
- One slide at a time. Each slide is a 16:9 frame fitted to the pane and centered. The arrow keys, Page Up, Page Down and Space move between slides, so does a tap on a touch screen, and small controls sit in a corner. A slide that steps through its own build can take the arrow keys first and move on after its last step.
- A slide scales as one piece. Make each slide a size container (container-type:inline-size) and size what is inside in cqw, so it looks the same in a small pane and on a projector.
- The slide number lives in the address (#3). Set it with history.replaceState when the slide changes and read it when the page starts. Worktable keeps the address when an edit loads the page again, so the presenter stays on their slide. Don't keep it in worktable.state, which everyone shares.
- On a phone held upright (narrow, portrait, touch only), show every slide in a numbered stack to scroll through.
- Print gives one slide per page: an @page rule at 16:9 with no margin, and in print every slide shows, finished, and ends its page.
- With scripts off, every slide still shows. Saved versions are shown that way.
- Worktable has its own full screen. Don't add one.`

export function getHtmlAuthoringGuide(
  _profile: HtmlGuideProfile = "runtime",
  options: { surface?: McpSurface } = {}
): string {
  const intro = `${HTML_GUIDE_SHARED}\n\n${HTML_GUIDE_CHANGES}`
  // Space images follow the file features (htmlSpaceImagesEnabled).
  const images = filesEnabled() ? `\n\n${HTML_GUIDE_SPACE_IMAGES}` : ""
  const icons = `\n\n${HTML_GUIDE_ICONS}`
  // The served theme has its own section.
  const runtime = `${HTML_GUIDE_THEME}\n\n${htmlGuideRuntime("")}`
  // Slides are on the preview surface until they are released.
  const slides = options.surface === "preview" ? `\n\n${HTML_GUIDE_SLIDES}` : ""
  // So are QR codes.
  const qr = options.surface === "preview" ? `\n\n${HTML_GUIDE_QR}` : ""
  return `${intro}\n\n${HTML_GUIDE_DESIGN}\n\n${runtime}\n\n${HTML_GUIDE_SHARE_LINKS}${images}${icons}${qr}${slides}\n\n## Visual inspection\n\nUse worktable_files_render with the HTML Doc's path to receive a PNG of the saved document alongside revision, font/renderer versions, and diagnostics. HTML create/update can request an opt-in preview object; omit it to save without rendering. Preview controls are theme, width, height, fullPage, clip in document CSS pixels, and timeoutMs. Request a narrow and a wide viewport to inspect responsive layouts.\n\nPreviews run the same HTML runtime with read-only data authority: permitted state reads and Records query POSTs work, but persistent state/Records writes, navigation, and external network are blocked. Records reads require both caller records:read scope and document collection permissions, including related collections. State is frozen; Records are live observations during capture, not a historical database snapshot. An app that writes during initialization may produce a partial preview.\n\nA preview reports ready, partial, failed, or unavailable. Inspect diagnostics rather than treating an image as proof that every asynchronous task completed. A saved write remains successful even if its preview fails; retry worktable_files_render, not the write. The preview identifies the exact saved source revision, and state/data capture metadata explains why identical HTML can look different later.`
}

function hasRecordPermission(
  permissions: WidgetFile["permissions"] | undefined,
  collectionId: string,
  action: WidgetRecordAction
): boolean {
  const recordPermissions = permissions?.records ?? {}
  return !!(
    recordPermissions[collectionId]?.[action] ??
    recordPermissions["*"]?.[action]
  )
}

export function inferWidgetRecordPermissions(
  html: string
): Record<string, Partial<Record<WidgetRecordAction, true>>> {
  const inferred: Record<string, Partial<Record<WidgetRecordAction, true>>> = {}
  for (const match of html.matchAll(RECORD_CALL_RE)) {
    const method = match[1]
    const collectionId = match[3]
    if (!method || !collectionId) continue
    for (const action of RECORD_ACTION_PERMISSIONS[method] ?? []) {
      inferred[collectionId] ??= {}
      inferred[collectionId][action] = true
    }
  }
  return inferred
}

/** Whether some worktable.records call names its collection with an
 *  expression rather than a literal (a template literal with `${...}`
 *  counts as an expression), so the HTML alone can't tell which
 *  collections it reaches. */
export function hasDynamicRecordCollection(html: string): boolean {
  const calls = html.match(ANY_RECORD_CALL_RE)?.length ?? 0
  const literals = Array.from(html.matchAll(RECORD_CALL_RE)).filter(
    (match) => !(match[2] === "`" && match[3]?.includes("${"))
  ).length
  return calls > literals
}

/** The page's permissions with the edits it asked for, which aren't missing. */
function withPendingEdits(
  permissions: WidgetFile["permissions"] | undefined,
  pending: WidgetFile["requests"] | undefined
): WidgetFile["permissions"] | undefined {
  if (!permissions || !pending?.records) return permissions
  const records = { ...permissions.records }
  for (const [collectionId, actions] of Object.entries(pending.records)) {
    records[collectionId] = { ...(records[collectionId] ?? {}), ...Object.fromEntries(actions.map((action) => [action, true])) }
  }
  return { ...permissions, records }
}

function addRecordPermissionWarnings(
  html: string,
  permissions: WidgetFile["permissions"] | undefined,
  issues: WidgetValidationIssue[]
): void {
  const inferred = inferWidgetRecordPermissions(html)
  for (const [collectionId, actions] of Object.entries(inferred)) {
    const missing = (Object.keys(actions) as WidgetRecordAction[]).filter(
      (action) => !hasRecordPermission(permissions, collectionId, action)
    )
    if (missing.length === 0) continue
    issues.push({
      severity: "warning",
      code: "missing_record_permission",
      message: `Widget uses worktable.records for '${collectionId}' but is missing ${missing.join(", ")} permission${missing.length === 1 ? "" : "s"}.`,
      hint: `Add ${missing.map((action) => `permissions.records.${collectionId}.${action} = true`).join(" and ")}, or remove the matching worktable.records call.`,
      suggestedPermissions: {
        records: {
          [collectionId]: Object.fromEntries(
            missing.map((action) => [action, true])
          ),
        },
      },
    })
  }

  const literalCalls = Object.values(inferred).reduce(
    (count, actions) => count + Object.keys(actions).length,
    0
  )
  const totalCalls = Array.from(html.matchAll(ANY_RECORD_CALL_RE)).length
  // Nothing to suggest once the author has declared the collections.
  const declared = Object.keys(permissions?.records ?? {}).length > 0
  if (totalCalls > 0 && literalCalls === 0 && !declared) {
    issues.push({
      severity: "hint",
      code: "dynamic_record_collection",
      message:
        "Widget uses worktable.records with a dynamic collection id, so Worktable cannot infer record permissions.",
      hint: "Declare explicit permissions.records entries for every collection the widget may access.",
    })
  }
}

const DARK_THEME_RULE_RE = /html\s*\[\s*data-theme\s*=\s*["']dark["']\s*\]/i
// A page background set to a fixed color, in a rule for html, body or :root.
// A value built from a variable follows the theme.
const FIXED_PAGE_BACKGROUND_RE =
  /(?:^|[{};\s])(?::root|html|body)(?:\s*,\s*(?::root|html|body))*\s*\{[^}]*\bbackground(?:-color)?\s*:(?![^;}]*var\()\s*(?!(?:transparent|inherit|initial|unset|none|canvas)\b)[^;}]+/i

// The same, set in a style attribute on html or body.
const FIXED_INLINE_PAGE_BACKGROUND_RE =
  /<(?:html|body)\b[^>]*\bstyle\s*=\s*(["'])(?:(?!\1).)*?\bbackground(?:-color)?\s*:(?![^;"']*var\()\s*(?!(?:transparent|inherit|initial|unset|none|canvas)\b)[^;"']+/i

/** Hints for pages that step outside the theme Worktable serves them. */
function addThemeHints(html: string, issues: WidgetValidationIssue[]) {
  if (
    (FIXED_PAGE_BACKGROUND_RE.test(html) ||
      FIXED_INLINE_PAGE_BACKGROUND_RE.test(html)) &&
    !DARK_THEME_RULE_RE.test(html)
  ) {
    issues.push({
      severity: "hint",
      code: "fixed_page_colors",
      message:
        "The page background is a fixed color, so the page won't follow dark mode.",
      hint: 'Use var(--background) and the theme\'s other variables, or add html[data-theme="dark"] rules.',
    })
  }
  if (/prefers-color-scheme/i.test(html)) {
    issues.push({
      severity: "hint",
      code: "system_color_scheme",
      message:
        "prefers-color-scheme follows the computer, not the theme Worktable shows.",
      hint: 'Use the theme\'s variables, or html[data-theme="dark"] rules.',
    })
  }
  if (/\bhsla?\(\s*var\(\s*--/i.test(html)) {
    issues.push({
      severity: "hint",
      code: "wrapped_theme_color",
      message:
        "Worktable's theme variables are complete colors; hsl(var(--...)) works only with a palette the page defines itself.",
      hint: "Write var(--primary), not hsl(var(--primary)).",
    })
  }
}

export function validateWidgetHtml(
  html: string,
  permissions?: WidgetFile["permissions"],
  /** Edits the page asked for that wait on a person; not missing. */
  pending?: WidgetFile["requests"]
): WidgetValidationIssue[] {
  const issues: WidgetValidationIssue[] = []
  if (!/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(html)) {
    issues.push({
      severity: "hint",
      code: "missing_viewport",
      message:
        "Widget should include a viewport meta tag for mobile rendering.",
    })
  }
  if (EXTERNAL_SCRIPT_RE.test(html)) {
    issues.push({
      severity: "error",
      code: "external_script",
      message: "External script sources are not allowed in widgets.",
    })
  }
  if (EXTERNAL_CSS_RE.test(html)) {
    issues.push({
      severity: "error",
      code: "external_stylesheet",
      message: "External stylesheets are not allowed in widgets.",
    })
  }
  if (
    EXTERNAL_ASSET_URL_RE.test(html) ||
    EXTERNAL_CSS_URL_RE.test(html) ||
    EXTERNAL_JS_URL_RE.test(html)
  ) {
    issues.push({
      severity: "error",
      code: "external_asset",
      message: "External http/https assets are not allowed in widgets.",
    })
  }
  if (BROWSER_STORAGE_RE.test(html)) {
    issues.push({
      severity: "warning",
      code: "browser_storage",
      message:
        "Browser storage can be unavailable or temporary in widget sandboxes. Prefer worktable.state for widget-local state.",
    })
  }
  if (RAW_FETCH_RE.test(html)) {
    const isDirectApi = DIRECT_WORKTABLE_API_FETCH_RE.test(html)
    const rawFetchMessage =
      "A fetch reaches a site only once a person allows it; Worktable asks them for each site the page uses. Handle a refused fetch gracefully."
    issues.push({
      severity: "warning",
      code: isDirectApi ? "direct_worktable_api_fetch" : "raw_fetch",
      message: isDirectApi
        ? "Prefer worktable.records or worktable.state over direct fetches to Worktable's own REST API."
        : rawFetchMessage,
    })
  }
  if (INLINE_EVENT_HANDLER_RE.test(html)) {
    issues.push({
      severity: "hint",
      code: "inline_event_handler",
      message:
        "Prefer addEventListener over inline on* handlers for maintainability and CSP compatibility.",
    })
  }
  addThemeHints(html, issues)
  addRecordPermissionWarnings(html, withPendingEdits(permissions, pending), issues)
  return issues
}

export function getBlockingWidgetIssue(
  issues: WidgetValidationIssue[]
): WidgetValidationIssue | undefined {
  return issues.find((issue) => issue.severity === "error")
}

export function buildWidgetFile({
  id,
  name,
  description,
  createdBy = "agent",
  updatedBy = "agent",
  metadata,
  permissions,
  requests,
  spaceImages,
  existing,
  now = new Date().toISOString(),
}: BuildWidgetFileInput): WidgetFile {
  if (existing) {
    const {
      requests: existingRequests,
      spaceImages: existingImages,
      ...rest
    } = existing
    const nextRequests =
      requests === undefined ? existingRequests : (requests ?? undefined)
    const nextImages = spaceImages === undefined ? existingImages : spaceImages
    return {
      ...rest,
      ...(nextRequests ? { requests: nextRequests } : {}),
      ...(nextImages ? { spaceImages: true as const } : {}),
      name,
      description,
      updatedAt: now,
      updatedBy,
      metadata: metadata ?? existing.metadata,
      permissions: permissions ?? existing.permissions,
    }
  }

  return {
    version: 1,
    kind: "worktable.widget",
    id,
    name,
    description,
    createdAt: now,
    updatedAt: now,
    createdBy,
    archive: null,
    metadata: metadata ?? {},
    runtime: { type: "html", entry: "index.html" },
    permissions: permissions ?? {
      network: false,
      records: {},
      state: { read: true, write: true },
    },
    ...(requests ? { requests } : {}),
    ...(spaceImages ? { spaceImages: true as const } : {}),
  }
}

/** The theme a frame is served in, as applyWidgetTheme reads it. */
export function normalizeTheme(theme: string | null | undefined): WidgetTheme {
  return theme === "light" ? "light" : "dark"
}

export function applyWidgetTheme(
  html: string,
  themeInput?: string | null
): string {
  const theme = normalizeTheme(themeInput)
  if (/<html\b[^>]*data-theme\s*=/.test(html)) {
    return html.replace(
      /<html\b([^>]*)data-theme\s*=\s*["'][^"']*["']([^>]*)>/i,
      `<html$1data-theme="${theme}"$2>`
    )
  }
  if (/<html\b/i.test(html)) {
    return html.replace(/<html\b([^>]*)>/i, `<html$1 data-theme="${theme}">`)
  }
  return `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${html}</body></html>`
}

function escapeClosingScript(value: string): string {
  return value.replace(/<\/script/gi, "<\\/script")
}

export function buildWidgetHostStyles(
  fontStyles = previewFontCss("/worktable-preview")
): string {
  return `<style data-worktable-runtime="host-smoothness">
${fontStyles}
${HTML_DOC_COLOR_SCHEME_CSS}
html { min-height: 100%; }
body { min-height: 100%; -webkit-text-size-adjust: 100%; text-rendering: optimizeLegibility; }
*, *::before, *::after { box-sizing: border-box; }
button, input, select, textarea { font: inherit; }
button, [role="button"], input, select, textarea, summary { -webkit-tap-highlight-color: transparent; }
button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"], input[type="range"], input[type="checkbox"], input[type="radio"], select, summary { touch-action: manipulation; }
input[type="range"] { cursor: pointer; }
:focus-visible { outline: 2px solid var(--ad-accent, Highlight); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior: auto !important; transition-duration: 0.01ms !important; }
}
</style>`
}

const SCRIPT_PROTOCOL_RE = /^(?:javascript|vbscript):/i

function stripControlAndSpace(value: string): string {
  let out = ""
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x20) out += value[i]
  }
  return out
}

/**
 * Whether authored HTML contains any script, inline event handler, or script
 * URL. Pages without authored scripts run only Worktable's injected runtime,
 * locked to its exact CSP script hash.
 */
export function hasAuthoredScripts(html: string): boolean {
  let found = false
  const parser = new Parser({
    onopentag(name, attributes) {
      if (found) return
      if (name.toLowerCase() === "script") {
        found = true
        return
      }
      for (const [attr, value] of Object.entries(attributes)) {
        if (attr.toLowerCase().startsWith("on")) {
          found = true
          return
        }
        if (
          typeof value === "string" &&
          SCRIPT_PROTOCOL_RE.test(stripControlAndSpace(value))
        ) {
          found = true
          return
        }
      }
    },
  })
  parser.end(html)
  return found
}

function buildWidgetRuntimeScriptBody(
  spaceId: string,
  widgetId: string,
  scripted: boolean
): string {
  const apiBase = `/api/spaces/${encodeURIComponent(spaceId)}/widgets/__document/${Buffer.from(widgetId, "utf8").toString("base64url")}`
  const config = JSON.stringify({
    spaceId,
    widgetId,
    apiBase,
    runtimeVersion: "2.0-smooth",
    scripted,
  })
  const script = `(function(){
const cfg=${config};
const originalFetch=typeof window.fetch==='function'?window.fetch.bind(window):async function(){throw new Error('fetch is not available in this widget runtime')};
// This closure runs before authored scripts. Its token lets the parent distinguish
// the gesture-gated SDK from authored code posting the broker message directly.
const postToParent=window.parent.postMessage.bind(window.parent);
const navigationToken=Array.from(crypto.getRandomValues(new Uint32Array(4)),function(value){return value.toString(16).padStart(8,'0')}).join('-');
// The app names this frame with a key at the front of its address fragment.
// Only the document it loaded knows it: a document something else navigated
// the frame to can't. Take it off before the page's own code reads the address.
let frameKey='';
(function(){
  const found=/^#wtk-([0-9a-f]{32})(?:~(.*))?$/.exec(location.hash);
  if(!found)return;
  frameKey=found[1];
  try{history.replaceState(history.state,'',found[2]?'#'+found[2]:location.pathname+location.search)}catch{}
})();
const userActivation=navigator.userActivation;
const userActivationGetter=userActivation&&Object.getOwnPropertyDescriptor(Object.getPrototypeOf(userActivation),'isActive')?.get;
const eventIsTrustedGetter=Object.getOwnPropertyDescriptor(Event.prototype,'isTrusted')?.get;
const composedPathFn=Event.prototype.composedPath;
const preventDefaultFn=Event.prototype.preventDefault;
const getAttributeFn=Element.prototype.getAttribute;
const NativeURL=window.URL;
const nativeApply=Reflect.apply;
const enqueueMicrotask=typeof queueMicrotask==='function'?queueMicrotask.bind(window):function(callback){Promise.resolve().then(callback)};
let trustedClickInProgress=false;
let commentingMode=false;
window.addEventListener('message',function(event){
  if(event.source!==window.parent)return;
  if(event.data&&event.data.type==='worktable.comment.set')commentingMode=event.data.mode===true;
});
window.addEventListener('click',function(event){
  let trusted=false;
  try{trusted=typeof eventIsTrustedGetter==='function'&&nativeApply(eventIsTrustedGetter,event,[])===true}catch{}
  if(!trusted)return;
  trustedClickInProgress=true;
  enqueueMicrotask(function(){trustedClickInProgress=false});
},true);
function handleExternalLink(event){
  if(commentingMode)return;
  if(event.type==='click'&&event.button!==0)return;
  if(event.type==='auxclick'&&event.button!==1)return;
  let path;
  try{path=nativeApply(composedPathFn,event,[])}catch{return}
  let anchor=null;
  for(let i=0;i<path.length;i++){
    if(path[i] instanceof HTMLAnchorElement){anchor=path[i];break}
  }
  if(!anchor)return;
  let rawHref;
  try{rawHref=nativeApply(getAttributeFn,anchor,['href'])}catch{return}
  if(typeof rawHref!=='string')return;
  const trimmed=rawHref.trim();
  if(!trimmed||trimmed[0]==='#'||!/^https?:\\/\\//i.test(trimmed))return;
  let url;
  try{url=new NativeURL(trimmed)}catch{return}
  if((url.protocol!=='http:'&&url.protocol!=='https:')||url.username||url.password||url.href.length>2048)return;
  try{nativeApply(preventDefaultFn,event,[])}catch{}
  // isTrusted is LegacyUnforgeable on the event itself, not Event.prototype.
  if(event.isTrusted!==true)return;
  postToParent({type:'worktable.link.open',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,url:url.href},'*');
}
window.addEventListener('click',handleExternalLink,true);
window.addEventListener('auxclick',handleExternalLink,true);
function hasActiveUserGesture(){
  if(typeof userActivationGetter==='function'){
    try{if(nativeApply(userActivationGetter,userActivation,[])===true)return true}catch{}
  }
  return trustedClickInProgress;
}
const diagnostics=[];
let diagnosticSeq=0;
function now(){try{return new Date().toISOString()}catch{return String(Date.now())}}
function emitDiagnostic(level,code,message,hint,detail){
  const diagnostic={id:'wd-'+(++diagnosticSeq),level,code,message,hint,detail:detail||null,timestamp:now()};
  diagnostics.push(diagnostic);
  try{window.dispatchEvent(new CustomEvent('worktable:diagnostic',{detail:diagnostic}))}catch{}
  try{window.parent&&window.parent.postMessage({type:'worktable.widget.diagnostic',widgetId:cfg.widgetId,diagnostic},'*')}catch{}
  if(level==='error') console.error('[Worktable widget]',message,hint||'',detail||'');
  else if(level==='warning') console.warn('[Worktable widget]',message,hint||'',detail||'');
  else console.info('[Worktable widget]',message,hint||'',detail||'');
  return diagnostic;
}
window.__worktableDiagnostics=diagnostics;
window.addEventListener('error',function(event){emitDiagnostic('error','runtime_error',event.message||'Widget runtime error','Check the widget script around this stack trace.',{filename:event.filename,lineno:event.lineno,colno:event.colno})});
window.addEventListener('unhandledrejection',function(event){emitDiagnostic('error','unhandled_rejection','Widget promise rejected','Handle async errors inside the widget.',{reason:String(event.reason&&event.reason.message||event.reason)})});
function permissionHint(body,fallback){
  if(body&&body.missingPermission) return 'Add '+body.missingPermission+' = true to this widget permissions.';
  return fallback||'Check widget permissions and the Worktable runtime API call.';
}
// Broker Worktable REST through the PARENT window instead of fetching from inside
// the sandboxed iframe. The iframe has an opaque origin (sandbox="allow-scripts",
// no allow-same-origin), so a direct credentialed /api fetch sends Origin: null and
// is blocked by the same-origin CORS policy when the install is exposed (and a
// SameSite cookie wouldn't attach). The parent is same-origin + authenticated, so it
// fetches on the widget's behalf; it allowlists the widget's own paths only.
const __wtPending={};let __wtSeq=0;
window.addEventListener('message',function(event){
  if(event.source!==window.parent) return;
  const d=event.data;
  if(!d||(d.type!=='worktable.api.response'&&d.type!=='worktable.navigation.response')||typeof d.id!=='string') return;
  const cb=__wtPending[d.id]; if(!cb) return; delete __wtPending[d.id]; cb(d);
});
postToParent({type:'worktable.navigation.handshake',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,frameKey:frameKey,scripted:cfg.scripted},'*');
// Reveal parsed markup without waiting for images or other non-blocking assets.
function announceDocumentReady(){
  postToParent({type:'worktable.document.ready',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken},'*');
}
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',announceDocumentReady,{once:true});
else queueMicrotask(announceDocumentReady);
function revokeNavigationAuthority(){
  postToParent({type:'worktable.navigation.frame-leaving',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken},'*');
}
window.addEventListener('beforeunload',revokeNavigationAuthority);
window.addEventListener('pagehide',revokeNavigationAuthority);
function brokerParent(type,payload){
  return new Promise(function(resolve,reject){
    const id='wapi-'+(++__wtSeq)+'-'+Math.random().toString(36).slice(2);
    const timer=setTimeout(function(){if(__wtPending[id]){delete __wtPending[id];reject(new Error('Worktable request timed out'))}},30000);
    __wtPending[id]=function(res){clearTimeout(timer);resolve(res)};
    try{postToParent({type:type,id:id,widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,...payload},'*')}
    catch(e){clearTimeout(timer);delete __wtPending[id];reject(e)}
  });
}
function brokerApi(path,opts){return brokerParent('worktable.api.request',{path:path,method:(opts&&opts.method)||'GET',body:(opts&&opts.body!==undefined)?opts.body:null})}
async function req(path,opts,context){
  const res=await brokerApi(path,opts);
  const body=(res&&res.body)||{};
  if(!res||!res.ok){
    const status=(res&&res.status)||0;
    const err=new Error(body.error||('HTTP '+status));
    err.code=body.code||'HTTP_ERROR';
    err.status=status;
    err.missingPermission=body.missingPermission;
    err.suggestedPermissions=body.suggestedPermissions;
    if(body.record)err.record=body.record;
    const code=body.missingPermission?'missing_widget_permission':err.code;
    emitDiagnostic(status>=500?'error':body.code==='NEEDS_APPROVAL'?'info':'warning',code,err.message,permissionHint(body),{path,status,missingPermission:body.missingPermission||null,suggestedPermissions:body.suggestedPermissions||null,context:context||null});
    throw err;
  }
  return body;
}
function isWorktableApiUrl(input){
  try{const value=typeof input==='string'?input:(input&&input.url)||'';return value.indexOf('/api/')===0||value.indexOf(location.origin+'/api/')===0}catch{return false}
}
window.fetch=function(input,init){
  if(isWorktableApiUrl(input)) emitDiagnostic('warning','direct_worktable_api_fetch','This widget called Worktable REST directly.','Prefer worktable.records, worktable.state, or a brokered runtime API so permissions and errors stay smooth.',{input:String(typeof input==='string'?input:(input&&input.url)||'')});
  return originalFetch(input,init);
};
// A request the frame's policy refused names its site to the app, which
// asks a person. Only the site's name leaves; an address can carry a key.
const reportedSites={};
document.addEventListener('securitypolicyviolation',function(event){
  if(event.isTrusted!==true||event.effectiveDirective!=='connect-src')return;
  let site='';
  try{site=new URL(event.blockedURI).host.toLowerCase()}catch{return}
  if(!site||reportedSites[site])return;
  reportedSites[site]=true;
  postToParent({type:'worktable.network.blocked',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,site:site},'*');
},true);
window.addEventListener('submit',function(event){
  if(event.defaultPrevented) return;
  event.preventDefault();
  // The page still works, so this is for its author, not its reader.
  emitDiagnostic('info','form_submit_intercepted','A form submit was kept inside the page instead of navigating away.','Handle the submit event of the form and save through worktable.records or worktable.state.');
});
function normalizeStateSetArgs(key,value){
  if(typeof key==='string') return {mode:'key',key,value};
  if(key&&typeof key==='object') return {mode:'patch',patch:key};
  return {mode:'replace',state:{}};
}
// The revision of each Record as the page last read it, sent back with an
// update so the page never writes over a change it hasn't seen.
const seenRevisions=new Map();
function noteSeen(collection,list){for(const record of list||[]){if(record&&typeof record.id==='string'&&typeof record.revision==='string')seenRevisions.set(collection+' '+record.id,record.revision)}}
function readRecords(collection,query){return req(cfg.apiBase+'/records/'+collection+'/query',{method:'POST',body:JSON.stringify(query||{})},{api:'records',collection,action:'read'}).then(r=>{noteSeen(collection,r.records);return r})}
const records={
  query:(collection,query)=>readRecords(collection,query).then(r=>r.records),
  queryDetailed:(collection,query)=>readRecords(collection,query),
  create:(collection,data,opts)=>req(cfg.apiBase+'/records/'+collection,{method:'POST',body:JSON.stringify({data,id:opts&&opts.id,metadata:opts&&opts.metadata})},{api:'records',collection,action:'create'}).then(r=>r.record),
  update:(collection,id,patch)=>{
    const ifRevision=seenRevisions.get(collection+' '+id);
    return req(cfg.apiBase+'/records/'+collection+'/'+id,{method:'PATCH',body:JSON.stringify(ifRevision?{data:patch,ifRevision}:{data:patch})},{api:'records',collection,action:'update',recordId:id})
      .then(r=>{noteSeen(collection,[r.record]);return r.record},err=>{if(err&&err.code==='RECORD_CHANGED'&&err.record)noteSeen(collection,[err.record]);throw err});
  },
  delete:(collection,id)=>req(cfg.apiBase+'/records/'+collection+'/'+id,{method:'DELETE'},{api:'records',collection,action:'delete',recordId:id}),
  subscribe:(collection,query,callback)=>subscribeWith(collection,query,callback,(c,q)=>records.query(c,q)),
  subscribeDetailed:(collection,query,callback)=>subscribeWith(collection,query,callback,(c,q)=>records.queryDetailed(c,q)),
};
function subscribeWith(collection,query,callback,fetcher){let closed=false;async function load(){if(closed)return;callback(await fetcher(collection,query||{}))}load().catch(err=>emitDiagnostic('error','record_subscribe_load_failed',err.message,'Check record read permissions.',{collection}));
  // Live updates are relayed through the PARENT window. The sandboxed iframe's own
  // WebSocket would be rejected when exposed (null Origin), so the parent (which
  // holds a working same-origin space subscription) forwards record-change events.
  function onChange(event){if(event.source!==window.parent)return;const d=event.data;if(d&&d.type==='worktable.records.changed'&&d.collection===collection&&!closed){load().catch(err=>emitDiagnostic('error','record_subscribe_reload_failed',err.message,'Check record read permissions.',{collection}))}}
  window.addEventListener('message',onChange);
  try{postToParent({type:'worktable.subscribe',widgetId:cfg.widgetId,spaceId:cfg.spaceId,collection:collection,navigationToken:navigationToken},'*')}catch(e){}
  return()=>{closed=true;window.removeEventListener('message',onChange);try{postToParent({type:'worktable.unsubscribe',widgetId:cfg.widgetId,spaceId:cfg.spaceId,collection:collection,navigationToken:navigationToken},'*')}catch(e){}}}
const state={
  get:async(key)=>{const r=await req(cfg.apiBase+'/state',undefined,{api:'state',action:'read'});return key?r.state[key]:r.state},
  set:async(key,value)=>{const args=normalizeStateSetArgs(key,value);const r=await req(cfg.apiBase+'/state',undefined,{api:'state',action:'read'});const next=args.mode==='key'?{...r.state,[args.key]:args.value}:args.mode==='patch'?{...r.state,...args.patch}:args.state;await req(cfg.apiBase+'/state',{method:'PUT',body:JSON.stringify({state:next})},{api:'state',action:'write'});return args.mode==='key'?args.value:next},
  update:async(updater)=>{const current=await state.get();const next=await updater(current);await req(cfg.apiBase+'/state',{method:'PUT',body:JSON.stringify({state:next||{}})},{api:'state',action:'write'});return next||{}},
};
const navigation={
  openDocument:async(path)=>{
    const supplied=typeof path==='string'?path:'';
    if(!supplied.trim()){
      const err=new Error('Document path is required.');
      err.code='VALIDATION_ERROR';
      emitDiagnostic('warning','document_navigation_failed',err.message,'Use a Space-root path such as plans/brief.',{path:path});
      throw err;
    }
    if(!hasActiveUserGesture()){
      const err=new Error('Open documents from a user action.');
      err.code='USER_ACTION_REQUIRED';
      emitDiagnostic('warning','document_navigation_failed',err.message,'Call openDocument from a button or link click.',{path:supplied});
      throw err;
    }
    let res;
    try{res=await brokerParent('worktable.navigation.open-document',{path:supplied,navigationToken:navigationToken})}
    catch(error){
      emitDiagnostic('warning','document_navigation_failed','Could not open document.','Try again.',{path:supplied,error:String(error&&error.message||error)});
      throw error;
    }
    const body=(res&&res.body)||{};
    if(!res||!res.ok){
      const err=new Error(body.error||'Could not open document.');
      err.code=body.code||'NAVIGATION_ERROR';
      err.status=(res&&res.status)||0;
      emitDiagnostic('warning','document_navigation_failed',err.message,'Check the document path and try again.',{path:supplied,status:err.status,code:err.code});
      throw err;
    }
    return body.target;
  },
};
// A page's notice shows to whoever has it open, as a short message from
// Worktable. Pages name its kind as tone, level or type.
function noticeTone(options){const tone=options&&(options.tone||options.level||options.type);return tone==='error'||tone==='warning'||tone==='success'?tone:'info'}
const ui={
  notify:(message,options)=>{
    const text=String(message==null?'':message).trim().slice(0,200);
    emitDiagnostic('info','widget_notice',text,undefined,options||null);
    if(text)postToParent({type:'worktable.ui.notify',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,message:text,tone:noticeTone(options)},'*');
  },
  getDiagnostics:()=>diagnostics.slice(),
  reportDiagnostic:(diagnostic)=>emitDiagnostic(diagnostic&&diagnostic.level||'warning',diagnostic&&diagnostic.code||'widget_report',diagnostic&&diagnostic.message||'Widget reported a diagnostic',diagnostic&&diagnostic.hint,diagnostic&&diagnostic.detail),
  getTheme:()=>document.documentElement.getAttribute('data-theme')||'dark',
  getViewport:()=>({width:window.innerWidth,height:window.innerHeight}),
};
window.worktable={version:cfg.runtimeVersion,records,state,navigation,ui,diagnostics:{list:ui.getDiagnostics,report:ui.reportDiagnostic},toast:ui.notify};
${WIDGET_COMMENT_RUNTIME}
// Where the reader is: the address fragment (#3) and the scroll position.
// Worktable loads a page again for a new revision; it opens the new one at
// the same fragment and sends the scroll position back.
(function(){
  let last='',timer=0;
  function report(){
    const hash=String(location.hash||'');
    const place={hash:hash.length<=256?hash:'',x:Math.round(window.scrollX),y:Math.round(window.scrollY)};
    const key=place.hash+' '+place.x+' '+place.y;
    if(key===last) return;
    last=key;
    postToParent({type:'worktable.place',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,place:place},'*');
  }
  // At once, then at most every 100 ms while it keeps scrolling: a new
  // version can arrive right after the reader stops.
  function soon(){if(timer) return;report();timer=setTimeout(function(){timer=0;report()},100)}
  window.addEventListener('scroll',soon,{passive:true});
  window.addEventListener('hashchange',report);
  for(const name of ['pushState','replaceState']){
    const original=history[name];
    if(typeof original!=='function') continue;
    history[name]=function(){const result=original.apply(this,arguments);report();return result};
  }
  window.addEventListener('message',function(event){
    if(event.source!==window.parent) return;
    const d=event.data;
    if(!d||d.type!=='worktable.place.restore'||!d.place) return;
    const x=Number(d.place.x)||0,y=Number(d.place.y)||0;
    // The page may still be laying out: try for a moment, and stop when the
    // reader moves first.
    let tries=0,stopped=false;
    const stop=function(){stopped=true};
    for(const type of ['wheel','touchstart','keydown','pointerdown']) window.addEventListener(type,stop,{once:true,passive:true});
    function restore(){
      if(stopped) return;
      window.scrollTo(x,y);
      if((Math.abs(window.scrollY-y)>2||Math.abs(window.scrollX-x)>2)&&tries++<40) setTimeout(restore,50);
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',restore,{once:true});
    else restore();
  });
})();
// Print prints this page, with its own page rules, not the app around it:
// from Worktable's Print PDF, and from Ctrl or Cmd+P inside the page.
window.addEventListener('message',function(event){
  if(event.source!==window.parent) return;
  if(event.data&&event.data.type==='worktable.print') window.print();
});
window.addEventListener('keydown',function(event){
  if(!(event.ctrlKey||event.metaKey)||event.altKey||event.shiftKey||String(event.key).toLowerCase()!=='p') return;
  event.preventDefault();
  window.print();
});
// A picture on the page opens in the app's image viewer.
${HTML_IMAGE_PICKER}
watchImages(function(images,index){
  postToParent({type:'worktable.image.open',widgetId:cfg.widgetId,spaceId:cfg.spaceId,navigationToken:navigationToken,index:index,images:images},'*');
});
// Interaction ping: user gestures inside the sandboxed frame never bubble to
// the parent window, so inferred review ("reading = review" needs dwell AND an
// interaction) would otherwise never fire for HTML docs. Post a throttled,
// content-free signal the parent route counts as interaction.

// Back-compat: widgets authored before the AgentDash -> Worktable rename call agentdash.*.
// The runtime always binds worktable.*; alias the legacy global so those shipped
// widgets keep working. (CSS tokens stay --ad-* for the same reason.)
window.agentdash=window.worktable;window.__agentdashDiagnostics=diagnostics;
})();`
  return escapeClosingScript(script)
}

/** Deterministic CSP script-src hash for the injected runtime on scriptless pages. */
export function widgetRuntimeScriptHash(
  spaceId: string,
  widgetId: string
): string {
  const body = buildWidgetRuntimeScriptBody(spaceId, widgetId, false)
  return `'sha256-${createHash("sha256").update(body).digest("base64")}'`
}

export function buildWidgetRuntimeScript(
  spaceId: string,
  widgetId: string,
  options?: { mode?: "share"; scripted?: boolean }
): string {
  if (options?.mode === "share") return buildWidgetShareRuntimeScript()
  const body = buildWidgetRuntimeScriptBody(
    spaceId,
    widgetId,
    options?.scripted ?? true
  )
  return `<script data-worktable-runtime="sdk">${body}</script>`
}

export function injectWidgetRuntime(
  html: string,
  spaceId: string,
  widgetId: string,
  /** `share` is the address of the share link serving the page. */
  options?: { mode?: "share"; share?: string | null; scripted?: boolean }
): string {
  const scripted =
    options?.mode === "share"
      ? true
      : (options?.scripted ?? hasAuthoredScripts(html))
  // Icons page code adds come from the page as written, not the runtime.
  const runtime =
    buildWidgetRuntimeScript(spaceId, widgetId, { ...options, scripted }) +
    (options?.mode === "share" || scripted ? htmlCodeIconsScript(html) : "")
  const runtimeInsertionIndex = trustedRuntimeInsertionIndex(html)
  let output = `${html.slice(0, runtimeInsertionIndex)}${runtime}${html.slice(runtimeInsertionIndex)}`
  return injectWidgetHostStyles(
    output,
    options?.mode === "share"
      ? { fontStyles: SHARE_FONT_CSS, share: options.share ?? null }
      : undefined
  )
}

/** The same typography and host styles are used for live and static previews. */
export function injectWidgetHostStyles(
  html: string,
  options?: { fontStyles: string; share?: string | null }
): string {
  // Library icons and QR codes are drawn in with the theme, on every path
  // that serves it.
  let output = expandHtmlQr(expandHtmlIcons(html), options?.share ?? null)
  let shell = inspectWidgetHtmlShell(output)
  if (!shell.hasViewport) {
    const viewport = `<meta name="viewport" content="width=device-width, initial-scale=1">`
    const insertionIndex =
      shell.headCloseStart ??
      shell.headOpenEnd ??
      trustedRuntimeInsertionIndex(output)
    output = `${output.slice(0, insertionIndex)}${viewport}${output.slice(insertionIndex)}`
    shell = inspectWidgetHtmlShell(output)
  }
  const hostStyles = buildWidgetHostStyles(options?.fontStyles)
  // The fonts the page uses start loading with it; share links bring their own.
  const preloads = options?.fontStyles
    ? ""
    : documentFontPreloads("/worktable-preview", output)
  const theme = `${preloads}<style data-worktable-runtime="theme">${buildHtmlDocThemeCss("attribute")}</style>`
  if (shell.headOpenEnd !== null) {
    // Host styles remain last so their safety rails keep the existing cascade.
    if (shell.headCloseStart !== null) {
      output = `${output.slice(0, shell.headCloseStart)}${hostStyles}${output.slice(shell.headCloseStart)}`
    } else {
      output = `${output}${hostStyles}`
    }
    // The theme comes first in the head, so its layer sorts below any layer
    // the page declares.
    return `${output.slice(0, shell.headOpenEnd)}${theme}${output.slice(shell.headOpenEnd)}`
  }
  // Without a head, the theme goes where the SDK does, which the parser
  // places in the head ahead of the page's own styles.
  const themeIndex = trustedRuntimeInsertionIndex(output)
  return `${output.slice(0, themeIndex)}${theme}${output.slice(themeIndex)}${hostStyles}`
}

function trustedRuntimeInsertionIndex(html: string): number {
  const document = parseDocument(html, {
    withStartIndices: true,
    withEndIndices: true,
  })
  const doctypeIndex = document.children.findIndex(
    (node) => "name" in node && node.name.toLowerCase() === "!doctype"
  )
  if (doctypeIndex < 0) return 0
  const precedingContentIsInert = document.children
    .slice(0, doctypeIndex)
    .every(
      (node) =>
        node.type === "comment" ||
        node.type === "directive" ||
        (node.type === "text" && "data" in node && node.data.trim() === "")
    )
  const doctypeEnd = document.children[doctypeIndex]?.endIndex
  return precedingContentIsInert &&
    doctypeEnd !== null &&
    doctypeEnd !== undefined
    ? doctypeEnd + 1
    : 0
}

function inspectWidgetHtmlShell(html: string): {
  headOpenEnd: number | null
  headCloseStart: number | null
  hasViewport: boolean
} {
  const document = parseDocument(html, {
    withStartIndices: true,
    withEndIndices: true,
  })
  type ParsedNode = (typeof document.children)[number]
  const isNamedElement = (
    node: ParsedNode,
    name: string
  ): node is ParsedNode & { name: string; children: ParsedNode[] } =>
    "name" in node && "children" in node && node.name === name
  const htmlElement = document.children.find((node) =>
    isNamedElement(node, "html")
  )
  const shellChildren = htmlElement?.children ?? document.children
  const headElement = shellChildren.find((node) => isNamedElement(node, "head"))
  const shellHeadStart = headElement?.startIndex ?? null
  const shellHeadEnd = headElement?.endIndex ?? null
  let headOpenEnd: number | null = null
  let headCloseStart: number | null = null
  let hasViewport = false
  let parser: Parser
  parser = new Parser({
    onopentag(name, attributes) {
      if (
        name === "head" &&
        parser.startIndex === shellHeadStart &&
        headOpenEnd === null
      ) {
        headOpenEnd = parser.endIndex + 1
      }
      if (name === "meta" && attributes["name"]?.toLowerCase() === "viewport") {
        hasViewport = true
      }
    },
    onclosetag(name, isImplied) {
      if (
        name === "head" &&
        !isImplied &&
        parser.endIndex === shellHeadEnd &&
        headCloseStart === null
      ) {
        headCloseStart = parser.startIndex
      }
    },
  })
  parser.end(html)
  return { headOpenEnd, headCloseStart, hasViewport }
}
