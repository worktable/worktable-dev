// How wide words are before they are drawn: what a table's columns are made
// from, and how a long word is kept from breaking when text is large.

/** The app's sans, each letter as a part of the type size, rounded up. */
const widths: [string, number][] = [
  ["ijl ", 0.25],
  ["!',.:;I|", 0.3],
  ["()1[]{}", 0.35],
  ["-frt", 0.4],
  ['"', 0.45],
  ["*/7?\\_`", 0.5],
  ["2FLaksvxyz", 0.55],
  ["&BKPTYZbdpq", 0.65],
  ["#+<=>RSVX^~", 0.7],
  ["ADHNU", 0.75],
  ["CGw", 0.8],
  ["OQ", 0.85],
  ["MWm", 0.95],
  ["@", 1],
  ["%", 1.1],
]
const sizes = new Map(
  widths.flatMap(([letters, size]) =>
    [...letters].map((letter) => [letter, size] as const)
  )
)

/** The width of some words on one line, at a type size of 1. */
export function lengthOf(words: string) {
  let sum = 0
  for (const letter of words) sum += (sizes.get(letter) ?? 0.6) + 0.02
  return sum
}

/** The same for code, whose letters are all as wide, beside text of size 1. */
export const codeOf = (words: string) => words.length * 0.52

// Chinese, Japanese and Korean go on to the next line at any letter, and an
// address or a number this long can't be kept whole.
const whole = /[^\s\-\u2010-\u2015\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff]+-?/g
const longest = 24

/** The width of the longest word that shouldn't break, at a type size of 1. */
export const wordOf = (words: string, width = lengthOf) =>
  (words.match(whole) ?? []).reduce(
    (most, word) =>
      word.length > longest ? most : Math.max(most, width(word)),
    0
  )
