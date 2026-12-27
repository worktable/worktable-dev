import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { existsSync, mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import {
  issueSessionCookie,
  verifyOwnerSessionCookie,
  SESSION_COOKIE_NAME,
  verifyRawCookieHeader, setOwnerPassword,
} from "./session-store.ts";
import { stat, readFile } from "node:fs/promises";

let appDir: string;
let workspaceDir: string;

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-app-"));
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-ws-"));
  setAppDirOverride(appDir);
  setWorkspaceRootOverride(workspaceDir);
});

afterEach(() => {
  setAppDirOverride(null);
  setWorkspaceRootOverride(null);
  for (const dir of [appDir, workspaceDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

// Helper: extract the raw Set-Cookie value the issuer produced via a Context.
async function issueCookieValue(): Promise<string> {
  const app = new Hono();
  app.get("/", async (c) => {
    await issueSessionCookie(c);
    return c.json({ ok: true });
  });
  const res = await app.fetch(new Request("https://localhost/"));
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  if (!match) throw new Error("no session cookie issued");
  return match[1]!;
}

describe("session cookie signing (single scheme, one verifier)", () => {
  it("rejects a tampered cookie payload/signature (fast-check)", async () => {
    const value = await issueCookieValue();
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: value.length - 1 }),
        fc.constantFrom(..."ABCXYZ0189-_".split("")),
        async (idx, ch) => {
          if (value[idx] === ch) return; // skip a no-op edit
          const tampered = value.slice(0, idx) + ch + value.slice(idx + 1);
          expect(
            await verifyRawCookieHeader(`${SESSION_COOKIE_NAME}=${tampered}`)
          ).toBe(false);
        }
      ),
      { numRuns: 200 }
    );
  });

  it("renews a session still in use, and not one issued today", async () => {
    const app = new Hono();
    app.get("/", async (c) => {
      await verifyOwnerSessionCookie(c, { renew: true });
      return c.json({ ok: true });
    });
    const renewed = async (cookie: string) =>
      (
        await app.fetch(
          new Request("https://localhost/", { headers: { Cookie: cookie } })
        )
      ).headers.get("Set-Cookie");
    const value = await issueCookieValue();
    expect(await renewed(`${SESSION_COOKIE_NAME}=${value}`)).toBeNull();
    try {
      setSystemTime(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000));
      const fresh = await renewed(`${SESSION_COOKIE_NAME}=${value}`);
      expect(await renewed(`${SESSION_COOKIE_NAME}=forged`)).toBeNull();
      // Past the first week, the first cookie is over and the renewed one is not.
      setSystemTime(new Date(Date.now() + 6 * 24 * 60 * 60 * 1000));
      expect(
        await verifyRawCookieHeader(`${SESSION_COOKIE_NAME}=${value}`)
      ).toBe(false);
      expect(await verifyRawCookieHeader(fresh!.split(";")[0]!)).toBe(true);
    } finally {
      setSystemTime();
    }
  });
});

describe("session store persistence", () => {
  it("stores the password hash and HMAC secret in app-storage at 0o600, not the workspace", async () => {
    await setOwnerPassword("hunter2pass");
    const file = join(appDir, "session.json");
    expect(existsSync(file)).toBe(true);
    const mode = (await stat(file)).mode & 0o777;
    expect(mode).toBe(0o600);

    const raw = JSON.parse(await readFile(file, "utf8")) as {
      passwordHash: string;
      secret: string;
    };
    expect(typeof raw.passwordHash).toBe("string");
    expect(typeof raw.secret).toBe("string");
    // The plaintext password is never stored.
    expect(JSON.stringify(raw)).not.toContain("hunter2pass");

    // Nothing leaked into the workspace folder.
    expect(readdirSync(workspaceDir)).not.toContain("session.json");
  });
})
