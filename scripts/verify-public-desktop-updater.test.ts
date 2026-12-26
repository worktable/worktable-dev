import { describe, expect, test } from "bun:test"
import { verifyTauriUpdaterSignature } from "./verify-public-desktop-updater"

const publicKeyDocument =
  "untrusted comment: minisign public key E7620F1842B4E81F\nRWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3"
const signatureDocument =
  "untrusted comment: signature from minisign secret key\nRWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=\ntrusted comment: timestamp:1555779966\tfile:test\nQtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA=="
const prehashedSignatureDocument =
  "untrusted comment: signature from minisign secret key\nRUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=\ntrusted comment: timestamp:1556193335\tfile:test\ny/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg=="
const encodedPublicKey = Buffer.from(publicKeyDocument).toString("base64")
const encodedSignature = Buffer.from(signatureDocument).toString("base64")
const encodedPrehashedSignature = Buffer.from(
  prehashedSignatureDocument
).toString("base64")

describe("public Desktop updater feed verification", () => {
  test("cryptographically binds Tauri's encoded Minisign documents", () => {
    expect(() =>
      verifyTauriUpdaterSignature(
        new TextEncoder().encode("test"),
        encodedSignature,
        encodedPublicKey
      )
    ).not.toThrow()
    expect(() =>
      verifyTauriUpdaterSignature(
        new TextEncoder().encode("test"),
        encodedPrehashedSignature,
        encodedPublicKey
      )
    ).not.toThrow()
    expect(() =>
      verifyTauriUpdaterSignature(
        new TextEncoder().encode("tampered"),
        encodedSignature,
        encodedPublicKey
      )
    ).toThrow("does not match its detached signature")
    expect(() =>
      verifyTauriUpdaterSignature(
        new TextEncoder().encode("test"),
        Buffer.from(
          signatureDocument.replace("file:test", "file:other")
        ).toString("base64"),
        encodedPublicKey
      )
    ).toThrow("trusted comment signature is invalid")
  })
})
