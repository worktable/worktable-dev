/**
 * Copy text to the clipboard. Prefers the async Clipboard API and falls back
 * to a hidden textarea + execCommand where that is missing (plain-HTTP LAN
 * installs) or refused.
 *
 * Mirrors apps/web/src/lib/clipboard.ts verbatim — packages/ui can't import app
 * libs, so the logic is duplicated here. Keep the two in sync.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // A page framed by another app can be refused this and still copy below.
    }
  }

  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.opacity = "0"
  document.body.appendChild(textarea)
  textarea.select()
  try {
    if (!document.execCommand("copy")) {
      throw new Error("execCommand copy failed")
    }
  } finally {
    document.body.removeChild(textarea)
  }
}

/** Text as HTML text or an attribute value. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
}

/**
 * Copy a link that pastes as its title wherever formatting is kept (mail,
 * docs, most chat composers) and as the plain address everywhere else.
 * Without a title, or where the browser can't put formatted text on the
 * clipboard (plain-HTTP installs), it copies the address alone.
 *
 * Mirrors apps/web/src/lib/clipboard.ts; keep the two in sync.
 */
export async function copyLink(
  url: string,
  title?: string | null
): Promise<void> {
  const name = title?.trim()
  if (
    !name ||
    typeof ClipboardItem === "undefined" ||
    !navigator.clipboard?.write
  )
    return copyText(url)
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([url], { type: "text/plain" }),
        "text/html": new Blob(
          [`<a href="${escapeHtml(url)}">${escapeHtml(name)}</a>`],
          { type: "text/html" }
        ),
      }),
    ])
  } catch {
    // Some browsers allow writing text but not formatted text.
    await copyText(url)
  }
}
