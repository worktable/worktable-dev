import { expect, test } from "bun:test";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

test("fixture CLI verifies committed examples in a fresh process", () => {
  // Cold startup exposed a format/reader import cycle hidden by suite ordering.
  expect(() => execFileSync(process.execPath, [
    "run", join(import.meta.dir, "cli.ts"), "verify",
  ], { stdio: "pipe", timeout: 10_000 })).not.toThrow();
});
