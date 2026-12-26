import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import {
  issueSessionCookie,
  SESSION_COOKIE_NAME,
  verifyRawCookieHeader,
} from "./session-store.ts";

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
});
