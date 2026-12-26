import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeDoc, writeSpace, setDocArchived } from "./store.ts";
import { buildSpaceIndex } from "./space-index.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import type { SpaceFile } from "@worktable/types";

const testDir = join(tmpdir(), `worktable-space-index-test-${Date.now()}`);
const spacesDir = join(testDir, "spaces");
// Unique space id: immune to stray writes leaking from other test files.
const SPACE = "space-index-space";

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString();
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: `Space ${id}`,
    description: "An indexed space",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  };
}

const write = (path: string, md: string, human = false) =>
  writeDoc(SPACE, path, md, human
    ? { updatedBy: "user", source: "browser-yjs" }
    : { updatedBy: "worktable-agent", source: "mcp" });

describe("space index", () => {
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

  it("excludes archived docs and carries backlink counts", async () => {
    await write("hub", "# Hub\n\n[a](/a)", true);
    await write("a", "# A");
    await write("old", "# Old");
    await setDocArchived(SPACE, "old", true);

    const index = await buildSpaceIndex(SPACE);
    const all = index!.groups.flatMap((g) => g.docs);
    expect(all.map((d) => d.path).sort()).toEqual(["a", "hub"]);
    const a = all.find((d) => d.path === "a");
    expect(a?.backlinkCount).toBe(1);
  });
});
