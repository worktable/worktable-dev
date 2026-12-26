import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fc from "fast-check";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  setWorkspaceRootOverride,
  getDocAliasesPath,
} from "./workspace.ts";
import {
  aliasesResolveAcyclically,
  docAliasReservationError,
  parseDocAliasesSnapshot,
  prepareDocAliasPrefixRetirement,
  readDocAliases,
  recordDocAlias,
  resolveDocAlias,
  resolveDocAliasIn,
  retireDocAlias,
  type DocAliases,
} from "./doc-aliases.ts";
import {
  docExists,
  renameDoc,
  writeDoc,
} from "./store.ts";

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
  it("prefers exact aliases over the longest matching prefix", () => {
    const aliases: DocAliases = {
      exact: { "old/special": "exact-target" },
      prefixes: { old: "new", "old/nested": "deep" },
    };
    expect(resolveDocAliasIn(aliases, "old/special")).toBe("exact-target");
    expect(resolveDocAliasIn(aliases, "old/nested/doc")).toBe("deep/doc");
    expect(resolveDocAliasIn(aliases, "old/other")).toBe("new/other");

    // The same alias set changed in place, as alias updates do.
    aliases.exact["old/other"] = "renamed";
    delete aliases.prefixes["old/nested"];
    expect(resolveDocAliasIn(aliases, "old/other")).toBe("renamed");
    expect(resolveDocAliasIn(aliases, "old/nested/doc")).toBe("new/nested/doc");
  });

  it("compacts chains when a document is renamed repeatedly", async () => {
    await recordDocAlias("space", "a", "b", "exact");
    await recordDocAlias("space", "b", "c", "exact");

    expect((await resolveDocAlias("space", "a")).path).toBe("c");
    expect((await resolveDocAlias("space", "b")).path).toBe("c");
    const stored = await readDocAliases("space");
    expect(stored.aliases?.exact).toEqual({ a: "c", b: "c" });
    expect(
      resolveDocAliasIn(
        {
          exact: { "Legacy/Movable": "Current", current: "final" },
          prefixes: {},
        },
        "legacy/movable"
      )
    ).toBe("final");
  });

  it("serializes concurrent alias updates without losing either rename", async () => {
    await Promise.all([
      recordDocAlias("space", "a", "b", "exact"),
      recordDocAlias("space", "c", "d", "exact"),
    ]);
    expect((await readDocAliases("space")).aliases?.exact).toEqual({
      a: "b",
      c: "d",
    });
  });

  it("uses one prefix alias for a moved folder and retargets older aliases", async () => {
    await recordDocAlias("space", "legacy", "plans", "prefix");
    await recordDocAlias("space", "plans", "archive", "prefix");

    expect((await resolveDocAlias("space", "legacy/q3/doc")).path).toBe(
      "archive/q3/doc"
    );
    expect((await resolveDocAlias("space", "plans/q4")).path).toBe("archive/q4");
    expect(
      resolveDocAliasIn(
        {
          exact: {},
          prefixes: {
            "Legacy/Folder": "Current",
            Current: "archive",
          },
        },
        "Legacy/Folder/Child"
      )
    ).toBe("archive/Child");
    expect(
      resolveDocAliasIn(
        {
          exact: {},
          prefixes: { "Legacy/Folder": "Current" },
        },
        "legacy/folder/child"
      )
    ).toBe("legacy/folder/child");
  });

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

  it("applies a prefix alias only once when a folder moves into an ancestor", async () => {
    await recordDocAlias("space", "a/b", "a", "prefix");

    expect((await resolveDocAlias("space", "a/b/b/c")).path).toBe("a/b/c");
  });

  it("reserves exact aliases and every path under a prefix alias", async () => {
    await recordDocAlias("space", "old-doc", "new-doc", "exact");
    await recordDocAlias("space", "old-folder", "new-folder", "prefix");

    expect(await docAliasReservationError("space", "old-doc")).toContain("exact");
    expect(await docAliasReservationError("space", "old-folder/child")).toContain(
      "prefix"
    );
    expect(await docAliasReservationError("space", "OLD-FOLDER/Child")).toContain(
      "prefix"
    );
    expect(await docAliasReservationError("space", "available")).toBeNull();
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

  it("fails closed on corrupt or comparison-ambiguous portable state", async () => {
    const path = getDocAliasesPath("space");
    await recordDocAlias("space", "old", "current", "exact");
    expect((await resolveDocAlias("space", "old")).path).toBe("current");

    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "{not-json", "utf8");

    expect((await resolveDocAlias("space", "old")).path).toBeNull();
    expect(await docAliasReservationError("space", "anything")).toContain("Corrupt");

    for (const kind of ["exact", "prefixes"] as const) {
      await writeFile(
        path,
        JSON.stringify({
          type: "worktable.doc-aliases",
          version: 1,
          exact:
            kind === "exact"
              ? { Legacy: "first", legacy: "second" }
              : {},
          prefixes:
            kind === "prefixes"
              ? { "Legacy/Folder": "first", "legacy/folder": "second" }
              : {},
        }),
        "utf8"
      );

      expect(
        (
          await resolveDocAlias(
            "space",
            kind === "exact" ? "legacy" : "legacy/folder/child"
          )
        ).path
      ).toBeNull();
    }

    await writeFile(
      path,
      JSON.stringify({
        type: "worktable.doc-aliases",
        version: 1,
        exact: { repaired: "current" },
        prefixes: {},
      }),
      "utf8"
    );
    expect((await resolveDocAlias("space", "repaired")).path).toBe("current");
  });

  it("rejects a synced cycle reached through a target plus real suffix", async () => {
    const path = getDocAliasesPath("space");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        type: "worktable.doc-aliases",
        version: 1,
        exact: {},
        prefixes: { a: "b/c", "a/b": "b", "b/b": "a/b" },
      }),
      "utf8"
    );

    expect((await readDocAliases("space")).aliases).toBeNull();
    expect((await resolveDocAlias("space", "b/b/b")).error).toContain(
      "cycle or hop limit"
    );
  });

  it("requires explicit retirement before an alias path is reusable", async () => {
    await writeDoc("space", "current", "# Current");
    await recordDocAlias("space", "old", "current", "exact");

    const blockedWrite = await writeDoc("space", "old", "# Replacement");
    expect(blockedWrite.ok).toBe(false);
    expect(blockedWrite.error).toContain("reserved");
    expect((await renameDoc("space", "current", "old")).error).toContain(
      "reserved"
    );

    expect(await retireDocAlias("space", "old", "exact")).toBe(true);
    expect(await docAliasReservationError("space", "old")).toBeNull();
    expect((await writeDoc("space", "old", "# Replacement")).ok).toBe(true);
    expect(await docExists("space", "old")).toBe(true);
  });
});

describe("alias cycle validation", () => {
  // A small vocabulary makes cycles, ancestor moves and suffix-dependent
  // chains common, which is where skipping probes could go wrong.
  const segment = fc.constantFrom("a", "b", "c", "A");
  const path = fc
    .array(segment, { minLength: 1, maxLength: 3 })
    .map((segments) => segments.join("/"));
  const aliasMap = fc
    .array(fc.tuple(path, path), { maxLength: 6 })
    .map((entries) => {
      const map: Record<string, string> = Object.create(null);
      for (const [from, to] of entries) if (from !== to) map[from] = to;
      return map;
    });

  it("rejects exactly the alias files the exhaustive check rejects", () => {
    // The exhaustive mode is the unchanged earlier algorithm. Reading a file
    // through the supported parse path must reach the same verdict.
    let file = 0;
    fc.assert(
      fc.property(aliasMap, aliasMap, (exact, prefixes) => {
        const text = JSON.stringify({
          type: "worktable.doc-aliases",
          version: 1,
          exact,
          prefixes,
        });
        const parsed = parseDocAliasesSnapshot(text, `/aliases-${file++}.json`);
        // Malformed maps are rejected before any cycle check.
        fc.pre(!parsed.error?.startsWith("Corrupt document alias file"));
        expect(parsed.error === null).toBe(
          aliasesResolveAcyclically({ exact, prefixes }, { exhaustive: true })
        );
      }),
      { numRuns: 1000 }
    );
  }, 30_000);
});
