import { describe, it, expect, afterEach } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import {
  classifyWorkspaceTarget,
  ensureWorkspaceManifest,
  isWorkspaceManifest,
  setWorkspaceRootOverride,
  WorkspaceAdoptionError,
  type WorkspaceManifest,
} from "./workspace.ts";

const ORIGINAL_ENV = process.env["WORKTABLE_WORKSPACE"];

afterEach(() => {
  setWorkspaceRootOverride(null);
  if (ORIGINAL_ENV === undefined) {
    delete process.env["WORKTABLE_WORKSPACE"];
  } else {
    process.env["WORKTABLE_WORKSPACE"] = ORIGINAL_ENV;
  }
});

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function validManifest(
  overrides: Partial<WorkspaceManifest> = {}
): WorkspaceManifest {
  return {
    type: "worktable.workspace",
    version: 1,
    id: "ws_existing-id",
    name: "My Workspace",
    createdAt: "2024-01-01T00:00:00.000Z",
    cloud: { status: "unlinked" },
    ...overrides,
  };
}

function writeManifest(dir: string, contents: string): string {
  const path = join(dir, "worktable.workspace.json");
  writeFileSync(path, contents);
  return path;
}

describe("classifier security property", () => {
  it("never classifies arbitrary manifest bytes as valid unless they are a supported manifest, and never mutates them on reject", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (raw) => {
        const dir = tempDir("worktable-prop-");
        try {
          const path = writeManifest(dir, raw);
          const before = readFileSync(path);
          const result = classifyWorkspaceTarget(dir);

          if (result.outcome === "valid") {
            // Only a genuine supported manifest may classify valid.
            expect(isWorkspaceManifest(JSON.parse(raw))).toBe(true);
          } else {
            expect(result.outcome).toBe("reject");
            setWorkspaceRootOverride(dir);
            expect(() => ensureWorkspaceManifest()).toThrow(
              WorkspaceAdoptionError
            );
            const after = readFileSync(path);
            expect(after.equals(before)).toBe(true);
            setWorkspaceRootOverride(null);
          }
        } finally {
          setWorkspaceRootOverride(null);
          rmSync(dir, { recursive: true, force: true });
        }
      }),
      {
        numRuns: 200,
        // A workspace of a newer Worktable, opened by an older one.
        examples: [[JSON.stringify({ ...validManifest(), version: 3 })]],
      }
    );
  });
});
