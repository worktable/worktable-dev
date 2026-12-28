// What a new thing starts as, wherever it is made. The mobile app shares
// this, so it stays free of the DOM and React.

/** A name as part of a path or an id. */
export function nameSlug(name: string, otherwise: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || otherwise
  )
}

/** The first of path, path-2, path-3 that nothing has. */
export function freePath(path: string, taken: ReadonlySet<string>): string {
  const key = (value: string) => value.normalize("NFC").toLowerCase()
  let free = path
  for (let suffix = 2; taken.has(key(free)); suffix += 1)
    free = `${path}-${suffix}`
  return free
}

const INVALID_WIDGET_CHARS = /[<>:"|?*\\]/
export const MAX_WIDGET_NAME_LENGTH = 80
export const MAX_WIDGET_DESCRIPTION_LENGTH = 180

export function sanitizeWidgetName(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, " ")
    .replace(/\.{2,}/g, ".")
}

export function validateWidgetName(name: string): string | null {
  if (!name) return null
  if (INVALID_WIDGET_CHARS.test(name)) return "Name contains invalid characters"
  if (name.length > MAX_WIDGET_NAME_LENGTH)
    return `Name must be under ${MAX_WIDGET_NAME_LENGTH} characters`
  if (name === "." || name === "..") return "Invalid name"
  return null
}

export function buildWidgetShellHtml(name: string): string {
  const escapedName = escapeHtml(name)
  return `<!doctype html>
<html data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapedName}</title>
  <style>
    :root {
      color-scheme: light dark;
      --ad-bg: #f7f4ee;
      --ad-surface: rgba(255, 255, 255, 0.86);
      --ad-text: #20252d;
      --ad-muted: #667085;
      --ad-border: rgba(32, 37, 45, 0.13);
    }
    html[data-theme="dark"] {
      --ad-bg: #0d1117;
      --ad-surface: rgba(255, 255, 255, 0.035);
      --ad-text: #f4f7fb;
      --ad-muted: #9aa7b2;
      --ad-border: rgba(255, 255, 255, 0.12);
    }
    body {
      min-height: 100vh;
      margin: 0;
      display: grid;
      place-items: center;
      background: var(--ad-bg);
      color: var(--ad-text);
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    main {
      max-width: 520px;
      margin: 24px;
      padding: 20px;
      border: 1px dashed var(--ad-border);
      border-radius: 14px;
      background: var(--ad-surface);
      text-align: center;
    }
    h1 { margin: 0 0 6px; font-size: 16px; font-weight: 500; line-height: 1.3; }
    p { margin: 0; color: var(--ad-muted); font-size: 13px; line-height: 1.5; }
  </style>
</head>
<body>
  <main>
    <h1>${escapedName}</h1>
    <p>Empty HTML doc. Ask an agent to build it out.</p>
  </main>
</body>
</html>`
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
}
