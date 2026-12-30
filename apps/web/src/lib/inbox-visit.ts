// A Doc opened from an Inbox item can be read and answered in one go. Which
// page belongs to which item lasts as long as the tab, so a reload keeps it.
const KEY = "worktable:inbox-visit"

/** An item led to this page. A thread has its own place to answer. */
export function startInboxVisit(item: string, path: string) {
  if (!/\/documents\/|\/library(\/|$)/.test(path)) return
  try {
    sessionStorage.setItem(KEY, JSON.stringify([path, item]))
  } catch {
    // The page opens without it.
  }
}

/** A skill's link becomes the address of the library it is in. */
const named = (path: string) => path.replace(/^\/library\/.*\//, "/library/")

/** The Inbox item this page was opened from. */
export function inboxVisit(path: string): string | undefined {
  try {
    const [at, item] = JSON.parse(sessionStorage.getItem(KEY)!) as string[]
    return named(at!) === named(path) ? item : undefined
  } catch {
    return
  }
}
