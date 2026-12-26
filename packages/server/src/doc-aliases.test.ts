import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  setWorkspaceRootOverride,
} from "./workspace.ts";
import {
  prepareDocAliasPrefixRetirement,
  readDocAliases,
  recordDocAlias,
  resolveDocAlias,
  type DocAliases,
} from "./doc-aliases.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-aliases-"));
  setWorkspaceRootOverride(root);
});

afterEach(async () => {
  setWorkspaceRootOverride(null);
  await rm(root, { recursive: true, force: true });
});

describe("document aliases", () => {
  it("preserves descendant exact aliases when an intermediate folder moves", async () => {
    await recordDocAlias("space", "folder", "archive", "prefix");
    await recordDocAlias("space", "archive/target", "final", "exact");
    await recordDocAlias("space", "archive", "new-archive", "prefix");

    expect((await resolveDocAlias("space", "folder/target")).path).toBe("final");
    expect((await resolveDocAlias("space", "folder/other")).path).toBe(
      "new-archive/other"
    );
    expect((await readDocAliases("space")).aliases?.prefixes).toEqual({
      folder: "archive",
      archive: "new-archive",
    });
  });

  it("retires only aliases whose resolved destination belongs to a deleted folder", () => {
    const aliases: DocAliases = {
      exact: {
        "legacy-doc": "intermediate-doc",
        "intermediate-doc": "folder/doc",
        "folder/old-spelling": "elsewhere/doc",
        outside: "elsewhere/other",
      },
      prefixes: {
        "legacy-folder": "folder",
        "folder/old-prefix": "elsewhere/archive",
        unrelated: "elsewhere/current",
      },
    };

    const prepared = prepareDocAliasPrefixRetirement(aliases, "folder");
    expect(prepared).not.toBeNull();
    const retired = JSON.parse(prepared!) as DocAliases;
    expect(retired.exact).toEqual({
      "folder/old-spelling": "elsewhere/doc",
      outside: "elsewhere/other",
    });
    expect(retired.prefixes).toEqual({
      "folder/old-prefix": "elsewhere/archive",
      unrelated: "elsewhere/current",
    });

    expect(() =>
      prepareDocAliasPrefixRetirement(
        { exact: {}, prefixes: { legacy: "root" } },
        "root/folder"
      )
    ).toThrow("broader folder alias");

    // What a deletion keeps stays reachable through the folder alias that
    // led there, unless a more specific alias led somewhere else.
    const keeping = JSON.parse(
      prepareDocAliasPrefixRetirement(
        { exact: {}, prefixes: { old: "parent", "old/special": "elsewhere" } },
        "parent",
        new Set(["parent/kept.png", "parent/special/image.png"])
      )!
    ) as DocAliases;
    expect(keeping.exact).toEqual({ "old/kept.png": "parent/kept.png" });
    expect(keeping.prefixes).toEqual({ "old/special": "elsewhere" });
  });
});
