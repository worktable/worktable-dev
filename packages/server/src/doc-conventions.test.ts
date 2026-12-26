import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeSpace } from "./store.ts";
import { type DocConventionIssue } from "./doc-conventions.ts";
import { dispatchOperation } from "./mcp/dispatcher.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import type { SpaceFile } from "@worktable/types";

const testDir = join(tmpdir(), `worktable-doc-conventions-test-${Date.now()}`);
const spacesDir = join(testDir, "spaces");
const SPACE = "doc-conventions-space";

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString();
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: id,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  };
}

const codes = (issues: DocConventionIssue[]) => issues.map((i) => i.code).sort();

describe("doc conventions", () => {
  describe("MCP write integration", () => {
    beforeEach(async () => {
      mkdirSync(spacesDir, { recursive: true });
      setWorkspaceRootOverride(testDir);
      await writeSpace(makeSpace(SPACE));
    });

    afterEach(() => {
      setWorkspaceRootOverride(null);
      if (existsSync(testDir)) {
        rmSync(testDir, { recursive: true, force: true });
      }
    });

    it("clean write returns empty warnings; edit returns warnings on final state", async () => {
      const clean = (await dispatchOperation("docs.write", { lifetime: "durable",
        spaceId: SPACE,
        docPath: "notes",
        content: "# Notes\n\nfine",
      })) as { warnings: DocConventionIssue[] };
      expect(clean.warnings).toEqual([]);

      const edited = (await dispatchOperation("docs.edit", {
        spaceId: SPACE,
        docPath: "notes",
        edits: [{ oldText: "fine", newText: "fine\n\nSee [missing](/not-yet-written)." }],
      })) as { ok: boolean; warnings: DocConventionIssue[] };
      expect(edited.ok).toBe(true);
      expect(codes(edited.warnings)).toEqual(["broken_outbound_link"]);
    });
  });
});
