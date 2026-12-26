import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createStaticFileResponse,
  resolveStaticFilePath,
} from "./static-assets.ts";

describe("static file responses", () => {
  it("rejects traversal outside the static root", () => {
    const dir = mkdtempSync(join(tmpdir(), "worktable-static-response-"));
    try {
      expect(resolveStaticFilePath(dir, "/assets/%2e%2e/secret.txt")).toBeNull();
      expect(createStaticFileResponse(dir, "/assets/../secret.txt")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
})
