// A short view of a Desktop release's notes for the update popover. The feed
// carries the whole changelog section as plain text: section names ("Added",
// "Changed", "Fixed") on their own lines, then one "• Lead: detail" line per
// entry. The leads alone say what a release brings; the full notes are a
// link away.

const LATER_SECTIONS = new Set(["fixed", "security"])
const BULLET = /^[•*-]\s+(.+)$/
// A lead names the change in a few words, ending at the first colon.
const LEAD = /^([^:]{1,60}):\s/

/** The leads of the first few entries: additions and changes before fixes. */
export function shortReleaseNotes(
  notes: string | null | undefined,
  limit = 4
): string[] {
  if (!notes) return []
  const first: string[] = []
  const later: string[] = []
  let section: string[] = first
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const bullet = BULLET.exec(line)
    if (!bullet) {
      section = LATER_SECTIONS.has(line.toLowerCase()) ? later : first
      continue
    }
    const lead = LEAD.exec(bullet[1])?.[1].trim()
    if (lead) section.push(lead)
  }
  const seen = new Set<string>()
  const leads: string[] = []
  for (const lead of [...first, ...later]) {
    const key = lead.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    leads.push(lead)
    if (leads.length === limit) break
  }
  return leads
}
