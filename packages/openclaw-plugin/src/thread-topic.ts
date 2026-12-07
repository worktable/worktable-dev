// A thread nobody has named yet carries its first message's words as its
// name. OpenClaw posts the agent's answer itself, so the agent names the
// thread in that answer: a first line "Topic: …", which the plugin takes off
// and sends as the reply's title. Worktable applies it only while the thread
// is still unnamed.

/** Worktable's longest thread name (THREAD_TITLE_MAX_LENGTH). */
const TITLE_MAX_LENGTH = 160

/** Added to a message whose thread has no name yet. */
export const TOPIC_REQUEST =
  'This thread has no topic yet. Begin your reply with one line: "Topic:" and a few words on what the thread is about. Worktable names the thread with it and leaves that line out of your reply.'

const TOPIC_LINE = /^[\s>#*_]*topic[\s*_]*[:：][\s*_]*(.*)$/i

/**
 * The topic line an answer starts with, and the answer without it. An answer
 * that is only a topic line, or starts any other way, stays as it is.
 */
export function splitTopic(reply: string): { topic?: string; body: string } {
  const lines = reply.split("\n")
  const first = lines.findIndex((line) => line.trim() !== "")
  const match = first === -1 ? null : TOPIC_LINE.exec(lines[first]!)
  if (!match) return { body: reply }
  // Blank lines go, the indentation of the first line kept (a code block).
  const body = lines
    .slice(first + 1)
    .join("\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd()
  const topic = cleanTopic(match[1]!)
  if (!topic || !body.trim()) return { body: reply }
  return { topic, body }
}

function cleanTopic(text: string): string {
  const plain = text
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“‘]+|["'”’.]+$/g, "")
    .trim()
  // Lengths are UTF-16 code units, as Worktable counts them.
  if (plain.length <= TITLE_MAX_LENGTH) return plain
  let cut = plain.slice(0, TITLE_MAX_LENGTH - 1)
  // Never half an emoji.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  const space = cut.lastIndexOf(" ")
  return `${(space > TITLE_MAX_LENGTH / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}
