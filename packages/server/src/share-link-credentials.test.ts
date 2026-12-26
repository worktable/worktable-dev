import { expect, test, spyOn } from "bun:test"
import {
  hashSharePassword,
  mintShareTicket,
  shareTicketLinkId,
  supportedSharePasswordHash,
  validShareTicket,
  verifySharePassword,
  verifyShareLinkPassword,
  SharePasswordLimited,
} from "./share-link-credentials.ts"

test("tickets are bound to purpose, link, password revision, workspace and expiry", () => {
  const secret = new Uint8Array(32).fill(7)
  const link = {
    id: "lnk_aaaaaaaaaaaaaaaaaaaaaa",
    passwordRevision: 1,
    workspaceEpoch: "first-workspace",
  }
  const now = 1_800_000_000_000
  const made = mintShareTicket(secret, link, "unlock", now + 60_000, now)!
  expect(made.maxAge).toBe(60)
  expect(shareTicketLinkId(made.ticket, "unlock")).toBe(link.id)
  expect(validShareTicket(made.ticket, secret, link, "unlock", now)).toBe(true)
  for (const changed of [
    { ...link, id: "lnk_bbbbbbbbbbbbbbbbbbbbbb" },
    { ...link, passwordRevision: 2 },
    { ...link, workspaceEpoch: "other" },
  ]) {
    expect(validShareTicket(made.ticket, secret, changed, "unlock", now)).toBe(
      false
    )
  }
  // Static tickets retain their old MAC; adding or editing access cuts off
  // an existing unlock and frame ticket without changing the password.
  const live = { ...link, grantRevision: "first-grant" }
  const liveTicket = mintShareTicket(secret, live, "frame", null, now)!
  expect(validShareTicket(liveTicket.ticket, secret, live, "frame", now)).toBe(true)
  expect(validShareTicket(liveTicket.ticket, secret, { ...live, grantRevision: "changed-grant" }, "frame", now)).toBe(false)
  expect(validShareTicket(liveTicket.ticket, secret, link, "frame", now)).toBe(false)
  expect(validShareTicket(made.ticket, secret, { ...link, grantRevision: "static" }, "unlock", now)).toBe(true)
  expect(validShareTicket(made.ticket, secret, live, "unlock", now)).toBe(false)
  expect(validShareTicket(made.ticket, secret, link, "frame", now)).toBe(false)
  expect(
    validShareTicket(
      made.ticket,
      new Uint8Array(32).fill(8),
      link,
      "unlock",
      now
    )
  ).toBe(false)
  expect(
    validShareTicket(made.ticket, secret, link, "unlock", now + 60_000)
  ).toBe(false)
  expect(
    validShareTicket(
      made.ticket.replace(".1.", ".2."),
      secret,
      link,
      "unlock",
      now
    )
  ).toBe(false)
  expect(mintShareTicket(secret, link, "frame", null, now)!.maxAge).toBe(300)
  expect(mintShareTicket(secret, link, "frame", now - 1, now)).toBeNull()
})

test("passwords are salted Argon2id hashes and unsupported encodings fail closed", async () => {
  const password = "test-only visitor password"
  const hash = await hashSharePassword(password)
  expect(supportedSharePasswordHash(hash)).toBe(true)
  expect(hash).not.toContain(password)
  expect(await verifySharePassword(password, hash)).toBe(true)
  expect(await verifySharePassword("wrong password", hash)).toBe(false)
  expect(await verifySharePassword(password, "later-version")).toBe(false)
})

test("failed link guesses stop before native verification and recover on expiry or password change", async () => {
  const hash = await hashSharePassword("test-only password")
  const link = { id: crypto.randomUUID(), passwordRevision: 1 }
  const now = Date.now()
  const verify = spyOn(Bun.password, "verify").mockResolvedValue(false)
  try {
    for (let attempt = 0; attempt < 30; attempt++)
      expect(await verifyShareLinkPassword(link, "wrong", hash, now)).toBe(
        false
      )
    await expect(
      verifyShareLinkPassword(link, "wrong", hash, now)
    ).rejects.toBeInstanceOf(SharePasswordLimited)
    expect(verify).toHaveBeenCalledTimes(30)
    verify.mockResolvedValue(true)
    expect(
      await verifyShareLinkPassword(
        { ...link, passwordRevision: 2 },
        "new",
        hash,
        now
      )
    ).toBe(true)
    expect(
      await verifyShareLinkPassword(link, "right", hash, now + 60_000)
    ).toBe(true)
  } finally {
    verify.mockRestore()
  }
})
