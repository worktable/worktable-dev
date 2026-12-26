import { expect, test } from "bun:test"
import { encode } from "uqr"
import { shareLinkQr, shareLinkQrPath } from "./share-link-qr"

const LINK =
  "https://share.worktable.cloud/s/d-0123456789abcdef0123456789abcdef/icJQfl80qxBzECa00PU-tRUatJDEHS_Qp_V4Kke13wI"

test("a link's code draws exactly the squares its encoding has dark", () => {
  const qr = shareLinkQr(LINK)
  const drawn = Array.from({ length: qr.size }, () =>
    Array<boolean>(qr.size).fill(false)
  )
  for (const run of qr.runs)
    for (let x = run.x; x < run.x + run.length; x++) drawn[run.y]![x] = true
  expect(drawn).toEqual(encode(LINK, { ecc: "M", border: 0 }).data)
  // One closed box per run, nothing outside the view box.
  expect(shareLinkQrPath(qr).match(/M/g)).toHaveLength(qr.runs.length)
  expect(shareLinkQrPath(qr)).toStartWith("M0 0h7v1h-7z")
})
