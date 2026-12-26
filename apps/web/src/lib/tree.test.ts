import { describe, it, expect } from "bun:test";
import fc from "fast-check";
import { buildTree, flattenTreeOrder } from "./tree";
import type { TreeNode } from "./tree";

/** Collect all node names at any level */
function collectAllNodes(nodes: TreeNode[]): TreeNode[] {
  const all: TreeNode[] = [];
  for (const node of nodes) {
    all.push(node);
    all.push(...collectAllNodes(node.children));
  }
  return all;
}

describe("buildTree", () => {
  it("builds one coherent namespace for every input path independent of insertion order", () => {
    const segment = fc.stringMatching(/^[a-zA-Z0-9_-]{1,20}$/);
    const paths = fc.uniqueArray(fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/")), { maxLength: 20 });
    fc.assert(fc.property(paths, (input) => {
      const expected = new Set(input.flatMap((path) => path.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"))));
      for (const ordered of [input, [...input].reverse()]) {
        const nodes = collectAllNodes(buildTree(ordered));
        expect(nodes.length).toBe(expected.size);
        expect(new Set(nodes.map((node) => node.path))).toEqual(expected);
        for (const node of nodes) {
          expect(node.name).toBe(node.path.split("/").at(-1)!);
          const children = [...expected].filter((path) => path.slice(0, path.lastIndexOf("/")) === node.path && path.includes("/"));
          expect(new Set(node.children.map((child) => child.path))).toEqual(new Set(children));
          expect(node.isFolder).toBe(children.length > 0);
          expect(node.kind).toBe(input.includes(node.path) ? "document" : "folder");
        }
      }
    }), { numRuns: 200, examples: [[[]], [["-", "-/-", "0"]], [["a/b/c/d", "a/b/other", "standalone"]]] });
  });

});

describe("buildTree sorting", () => {
  it("updated mode sorts newest first; folders carry newest descendant", () => {
    const tree = buildTree(
      [
        { path: "old", updatedAt: "2026-01-01T00:00:00Z" },
        { path: "new", updatedAt: "2026-06-01T00:00:00Z" },
        { path: "f/stale", updatedAt: "2026-02-01T00:00:00Z" },
        { path: "f/fresh", updatedAt: "2026-07-01T00:00:00Z" },
      ],
      { mode: "updated" }
    );
    // Folder first (grouping), then docs newest-first.
    expect(tree.map((n) => n.path)).toEqual(["f", "new", "old"]);
    expect(tree[0].updatedAt).toBe(Date.parse("2026-07-01T00:00:00Z"));
    expect(tree[0].children.map((n) => n.path)).toEqual(["f/fresh", "f/stale"]);
  });

  it("flattenTreeOrder captures display order and round-trips", () => {
    const tree = buildTree(
      [{ path: "b" }, { path: "a" }, { path: "f/y" }, { path: "f/x" }],
      { order: ["f/y", "f/x", "b", "a"] }
    );
    const order = flattenTreeOrder(tree);
    expect(order).toEqual(["f", "f/y", "f/x", "b", "a"]);
    // Rebuilding with the captured order reproduces the same display order.
    const rebuilt = buildTree(
      [{ path: "b" }, { path: "a" }, { path: "f/y" }, { path: "f/x" }],
      { order }
    );
    expect(flattenTreeOrder(rebuilt)).toEqual(order);
  });
});
