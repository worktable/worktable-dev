import { HTML_DOC_THEME } from "./html-doc-theme.generated"

/**
 * An `svg` code block in a Doc or a message, as a picture.
 *
 * It is always shown as an image, never put in the page: a browser runs no
 * script in an SVG image and loads nothing for it, so whoever wrote it can
 * only draw.
 */
export interface SvgPicture {
  /** The drawing as a file of its own. */
  markup: string
  /** The same, as a data URL for an image's `src`. */
  src: string
  width: number
  height: number
}

const MAX_SOURCE = 200_000
/** How wide a drawing that gives only its shape is drawn. */
const DEFAULT_WIDTH = 640

// The names an HTML Doc uses. The page shows through where a drawing asks for
// the background, since a thread's and a Doc's differ.
const ROLES = [
  "foreground",
  "muted-foreground",
  "card",
  "muted",
  "border",
  "primary",
  "primary-foreground",
  "success",
  "warning",
  "destructive",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
] as const
const rules = (mode: "light" | "dark") =>
  `:root{--background:transparent;${ROLES.map(
    (role) => `--${role}:${HTML_DOC_THEME[mode][role]}`
  ).join(";")}}`
// An image answers this query with the theme of the page it is on, except in
// Safari, where it is always the system's.
const THEME_STYLE = {
  page: `<style>${rules("light")}@media (prefers-color-scheme:dark){${rules("dark")}}</style>`,
  light: `<style>${rules("light")}</style>`,
  dark: `<style>${rules("dark")}</style>`,
}
const FIXED_COLOR =
  /(?:fill|stroke|stop-color|color|background|(?:^|[^\w-])--[\w-]+)\s*[=:]\s*(?:["']\s*)?(?!none\b|transparent\b|inherit\b|currentColor\b|var\(|url\()[#a-z]/i

// HTML's names that agents reach for and XML doesn't have.
const ENTITIES = new Map(
  Object.entries({
    nbsp: "\u00a0",
    rarr: "→",
    larr: "←",
    uarr: "↑",
    darr: "↓",
    harr: "↔",
    times: "×",
    deg: "°",
    middot: "·",
    bull: "•",
    hellip: "…",
    ndash: "–",
    mdash: "—",
    plusmn: "±",
    asymp: "≈",
    le: "≤",
    ge: "≥",
  })
)

/**
 * Text such as "TV & shelf" isn't XML, and an image with one stray ampersand
 * shows nothing at all. CDATA says what it means.
 */
const repaired = (value: string) =>
  value.replace(
    /<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|&(#\d+;|#x[\da-f]+;|\w+;)?/gi,
    (match, entity?: string) => {
      if (match[0] === "<") return match
      if (!entity) return "&amp;"
      if (/^(?:amp|lt|gt|quot|apos);$/.test(entity)) return match
      if (entity[0] !== "#")
        return ENTITIES.get(entity.slice(0, -1)) ?? "&amp;" + entity
      const code = Number(entity.slice(1, -1).replace(/^x/i, "0x"))
      return code >= 32 || [9, 10, 13].includes(code) ? match : ""
    }
  )

/**
 * Whether every tag in the drawing closes, in order, with its attributes
 * quoted and named once. A browser shows a broken image for one that doesn't.
 */
function isWhole(body: string): boolean {
  const open = ["svg"]
  let whole = true
  // A comment that never ends takes the rest with it, so nothing closes.
  const rest = body.replace(
    /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g,
    (
      _,
      closing?: string,
      name?: string,
      attributes?: string,
      empty?: string
    ) => {
      whole &&= open.length > 0
      if (!name) return ""
      if (closing) whole &&= open.pop() === name
      else if (!empty) open.push(name)
      const names = attributes!
        .replace(/"[^"]*"|'[^']*'/g, " ")
        .match(/[\w:.-]+/g)
      whole &&= new Set(names).size === (names?.length ?? 0)
      return ""
    }
  )
  return whole && open.length === 0 && !rest.includes("<")
}

/**
 * The picture an `svg` block draws, or null when it isn't one drawing. Name
 * the theme where it can differ from the system's.
 */
export function svgPicture(
  source: string,
  theme: "page" | "light" | "dark" = "page"
): SvgPicture | null {
  if (source.length > MAX_SOURCE) return null
  const text = source
    .replace(
      /^\uFEFF?\s*(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|\s)*/i,
      ""
    )
    .trim()
  const root = /^<svg\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/i.exec(text)
  if (!root || !/<\/svg>$/i.test(text)) return null

  const attributes = new Map<string, string>()
  for (const [, name, double, single] of root[1]!.matchAll(
    /\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  ))
    attributes.set(name!, double ?? single ?? "")

  const box = (attributes.get("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  const length = (name: string) => {
    const value = attributes.get(name)?.trim() ?? ""
    return /^\d*\.?\d+(?:px)?$/.test(value) ? Number.parseFloat(value) : 0
  }
  const [boxWidth, boxHeight] =
    box.length === 4 && box[2]! > 0 && box[3]! > 0 ? [box[2]!, box[3]!] : [0, 0]
  let width = length("width")
  let height = length("height")
  if (!boxWidth && !(width && height)) return null
  const ratio = boxWidth ? boxHeight / boxWidth : height / width
  if (!width && height) width = height / ratio
  if (!width) width = Math.max(boxWidth, DEFAULT_WIDTH)
  if (!height) height = width * ratio

  if (!boxWidth) attributes.set("viewBox", `0 0 ${width} ${height}`)
  attributes.set("width", String(Math.round(width)))
  attributes.set("height", String(Math.round(height)))
  attributes.set("xmlns", "http://www.w3.org/2000/svg")
  if (/\bxlink:/.test(text))
    attributes.set("xmlns:xlink", "http://www.w3.org/1999/xlink")
  // Ink and type follow the page unless the drawing chose its own.
  const style = attributes.get("style") ?? ""
  // Colors of its own were chosen for a light page. A drawing with any stays
  // on white in both themes, unless it handles dark itself.
  const paper = FIXED_COLOR.test(text) && !/prefers-color-scheme/i.test(text)
  attributes.set(
    "style",
    `color:var(--foreground);${paper ? "background:#fff;" : ""}${style}`
  )
  if (!attributes.has("fill") && !/(?:^|;)\s*fill\s*:/.test(style))
    attributes.set("fill", "currentColor")
  if (!attributes.has("font-family") && !/font-family/.test(style))
    attributes.set("font-family", "system-ui, sans-serif")

  const body = repaired(text.slice(root[0].length))
  if (!isWhole(body)) return null
  const markup = `<svg ${[...attributes]
    .map(([name, value]) => {
      const quoted = repaired(value).replace(/"/g, "&quot;")
      return `${name}="${quoted.replace(/</g, "&lt;")}"`
    })
    .join(" ")}>${THEME_STYLE[paper ? "light" : theme]}${body}`
  try {
    return {
      markup,
      src: "data:image/svg+xml," + encodeURIComponent(markup),
      width: Math.round(width),
      height: Math.round(height),
    }
  } catch {
    // Half of a character that takes two, such as an emoji cut short.
    return null
  }
}
