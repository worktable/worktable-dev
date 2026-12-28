// How the app says when. One place, so a day reads the same everywhere.

type When = string | number
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString()
export const timeOf = (at: When) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  })

/** "Dec 9", and the year when it isn't this one. */
export function dateOf(at: When) {
  const date = new Date(at)
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  })
}

/** Whole days between then and now, by the calendar. */
function daysAgo(at: When) {
  return Math.round(
    (new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) /
      86400000
  )
}

/** "9:42" today, "Yesterday", a weekday this week, then a date. */
export function stamp(at: When) {
  const days = daysAgo(at)
  return days <= 0
    ? timeOf(at)
    : days === 1
      ? "Yesterday"
      : days < 7
        ? new Date(at).toLocaleDateString(undefined, { weekday: "short" })
        : dateOf(at)
}

/** The line above a day's messages. */
export function dayLabel(at: When) {
  const days = daysAgo(at)
  if (days <= 0) return "Today"
  if (days === 1) return "Yesterday"
  return (
    new Date(at).toLocaleDateString(undefined, { weekday: "short" }) +
    ", " +
    dateOf(at)
  )
}

/** "9:42" today, else "Dec 9, 9:42". */
export const moment = (at: When) =>
  sameDay(new Date(at), new Date())
    ? timeOf(at)
    : dateOf(at) + ", " + timeOf(at)
