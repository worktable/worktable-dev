import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildProgram } from "../apps/cli/src/index.ts";
import { CATALOG_TOOLS, routeCatalogCall } from "../packages/server/src/mcp/catalog.ts";
import {
  renderCliCommandsPage,
  renderHtmlRuntimePage,
  renderDrawingGuidePage,
  renderMcpToolsPage,
  renderWhatsNewPage,
} from "./generate-docs-content.ts";

const root = join(import.meta.dir, "..");

// Markdown treats a bare <token> as an HTML tag and drops it at render time.
// Every generated page must carry `<` only inside inline code, fenced code,
// or HTML comments (which are intentionally invisible).
function bareAngleBrackets(markdown: string): string[] {
  const withoutFences = markdown
    .replace(/```[\s\S]*?```/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/?(?:details|summary)>/g, "");
  const offenders: string[] = [];
  for (const line of withoutFences.split("\n")) {
    const outsideCode = line
      .split(/(`[^`]*`)/)
      .filter((_, i) => i % 2 === 0)
      .join("");
    if (/(?<!\\)</.test(outsideCode)) offenders.push(line);
  }
  return offenders;
}

function pages(): Record<string, string> {
  const tools = JSON.parse(readFileSync(join(root, "mcp-tools.json"), "utf8"));
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  return {
    "mcp-tools": renderMcpToolsPage(tools),
    "cli-commands": renderCliCommandsPage(buildProgram() as never),
    "whats-new": renderWhatsNewPage(changelog),
    "html-doc-runtime": renderHtmlRuntimePage(),
    "drawing-operations": renderDrawingGuidePage(),
  };
}

describe("generate-docs-content", () => {
  test("no generated page carries a bare < outside code", () => {
    for (const [name, content] of Object.entries(pages())) {
      expect({ page: name, offenders: bareAngleBrackets(content) }).toEqual({
        page: name,
        offenders: [],
      });
    }
  });

  test("whats-new excludes [Unreleased] and CHANGELOG HTML comments", () => {
    const page = pages()["whats-new"];
    expect(page).not.toContain("Unreleased");
    const withoutMarker = page
      .split("\n")
      .filter((line) => !line.startsWith("<!-- Generated at build time"))
      .join("\n");
    expect(withoutMarker).not.toContain("<!--");
    expect(page).toMatch(/## \d+\.\d+\.\d+ — \d{4}-\d{2}-\d{2}/);
  });

  test("MCP reference covers every tool and provides valid drawing arguments", () => {
    const tools = JSON.parse(readFileSync(join(root, "mcp-tools.json"), "utf8")) as Array<{
      name: string;
    }>;
    const page = pages()["mcp-tools"];
    for (const tool of tools) {
      expect(page).toContain(`### ${tool.name}`);
    }
    const example = renderDrawingGuidePage().match(/```json\n([\s\S]*?)\n```/);
    expect(example).not.toBeNull();
    const drawingsWrite = CATALOG_TOOLS.find((tool) => tool.name === "worktable_drawings_write")!;
    const args = drawingsWrite.inputSchema.parse(JSON.parse(example![1]!));
    expect(routeCatalogCall(drawingsWrite, args).operations.map(({ id }) => id)).toEqual(["drawings.create"]);
  });
});
