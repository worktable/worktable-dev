import { test } from "bun:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const native = (file) =>
  readFileSync(
    new URL("../modules/worktable-device/" + file, import.meta.url),
    "utf8"
  )
/** The request lists of one platform, with every name in them written out. */
function lists(source, constant, entry, uploads) {
  const names = Object.fromEntries(
    [...source.matchAll(constant)].map(([, name, value]) => [
      name.toLowerCase(),
      value,
    ])
  )
  const full = (value) =>
    value.replace(/\$\{?(\w+)\}?|\\\((\w+)\)/g, (_, a, b) =>
      full(names[(a ?? b).toLowerCase()])
    )
  return {
    ...Object.fromEntries(
      [...source.matchAll(entry)].map(([, method, text, name]) => [
        method,
        full(text ?? names[name.toLowerCase()]),
      ])
    ),
    upload: full(uploads.exec(source)[1]),
  }
}
const android = lists(
  native("android/src/main/java/dev/worktable/device/WorktableRequests.kt"),
  /private const val (\w+) = "(.*)"/g,
  /"([A-Z]+)" to (?:"(.*)"|(\w+))/g,
  /val uploads = Regex\("(.*)"\)/
)
const ios = lists(
  native("ios/WorktableRequests.swift"),
  /static let (\w+) = "(.*)"/g,
  /"([A-Z]+)": (?:"(.*)"|(\w+)),/g,
  /static let uploads = "(.*)"/
)

// A screen that asks for something only one phone allows works on the other
// and fails on this one, which nothing else would notice.
test("Android and iPhone may make the same requests", () => {
  assert.deepEqual(Object.keys(android).sort(), [
    "DELETE",
    "GET",
    "PATCH",
    "POST",
    "PUT",
    "upload",
  ])
  assert.deepEqual(ios, android)
})
