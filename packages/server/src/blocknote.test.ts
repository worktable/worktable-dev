import { describe, expect, it } from "bun:test";
import { inheritBlockIds } from "./blocknote.ts";

describe("inheritBlockIds", () => {
  it("never donates an id the incoming array already uses", async () => {
    const previous = [
      { id: "id-a", type: "paragraph", content: [{ type: "text", text: "same", styles: {} }], children: [] },
    ];
    const incoming = [
      { id: "id-a", type: "heading", content: [{ type: "text", text: "kept", styles: {} }] },
      { type: "paragraph", content: [{ type: "text", text: "same", styles: {} }] },
    ];
    const result = inheritBlockIds(incoming, previous) as any[];
    expect(result[0].id).toBe("id-a");
    // The paragraph matches id-a's content but may not duplicate its id.
    expect(result[1].id).toBeUndefined();
  });
});
