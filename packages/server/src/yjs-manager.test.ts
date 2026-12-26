import { writeManagedFixtureDoc as writeDoc, writeManagedFixtureHtml as writeWidget } from "./fixtures/managed-content.ts"
import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { getDocPath, getDocProvenance, listDocVersions, readDoc, stableHash, writeSpace, docExists } from "./store.ts";
import { getServerEditor } from "./blocknote.ts";
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts";
import { YjsDocManager, yjsManager } from "./yjs-manager.ts";
import { wsManager } from "./ws.ts";
import { MERMAID_BLOCK_NORMALIZER_VERSION, type SpaceFile } from "@worktable/types"
import {
  readDocumentInventory,
  updateDocumentInventory,
} from "./document-inventory.ts"
import { setDocumentLifecycleStepHookForTests } from "./document-lifecycle-journal.ts"
import {
  resetWorkspaceSafetyForTests,
} from "./workspace-safety.ts"
import { buildWidgetFile } from "./widget-authoring.ts"
import { moveDocumentFolder } from "./document-folder-move.ts"
import { readWidgetHtml } from "./widget-store.ts"

const MESSAGE_SYNC = 0;
const MESSAGE_INTENT = 43;

const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text, styles: {} }],
});

function intentMessage(): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_INTENT);
  return encoding.toUint8Array(encoder);
}

/**
 * Mutate a loaded doc's fragment the way a connected editor would: a Yjs
 * transaction whose origin is neither file-watcher nor initial-load, so it
 * schedules a persist. replaceContent is NOT a stand-in for this — it applies
 * already-on-disk content and resets the guard bookkeeping.
 */
async function simulateClientEdit(spaceId: string, docPath: string, blocks: unknown[]): Promise<void> {
  await simulateManagerClientEdit(yjsManager, spaceId, docPath, blocks);
}

async function simulateManagerClientEdit(
  manager: YjsDocManager,
  spaceId: string,
  docPath: string,
  blocks: unknown[]
): Promise<void> {
  const ydoc = await manager.getOrCreateDoc(spaceId, docPath);
  const editor = await getServerEditor();
  ydoc.transact(() => {
    const fragment = ydoc.getXmlFragment("document-store");
    fragment.delete(0, fragment.length);
    editor.blocksToYXmlFragment(blocks, fragment);
  }, "test-client");
}

function firstText(ydoc: Y.Doc): Y.XmlText {
  const find = (node: Y.XmlFragment | Y.XmlElement): Y.XmlText | null => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) return child;
      if (child instanceof Y.XmlElement) {
        const text = find(child);
        if (text) return text;
      }
    }
    return null;
  };
  const text = find(ydoc.getXmlFragment("document-store"));
  if (!text) throw new Error("the document has no text");
  return text;
}

/** An editor update that leaves the content as it was, like the initial sync echo. */
function typeAndUndo(ydoc: Y.Doc): void {
  const text = firstText(ydoc);
  ydoc.transact(() => text.insert(0, "x"), "test-client");
  ydoc.transact(() => text.delete(0, 1), "test-client");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await sleep(10);
  }
}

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

async function syncUpdateMessage(
  serverDoc: Y.Doc,
  blocks: unknown[]
): Promise<Uint8Array> {
  const editor = await getServerEditor();
  const clientDoc = new Y.Doc();
  Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(serverDoc));
  const serverState = Y.encodeStateVector(serverDoc);
  clientDoc.transact(() => {
    const fragment = clientDoc.getXmlFragment("document-store");
    fragment.delete(0, fragment.length);
    editor.blocksToYXmlFragment(
      blocks as Parameters<typeof editor.blocksToYXmlFragment>[0],
      fragment
    );
  }, "test-client");
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(clientDoc, serverState));
  clientDoc.destroy();
  return encoding.toUint8Array(encoder);
}

class FakeWs {
  sent: unknown[] = [];
  closed = false;

  send(data: string | ArrayBuffer | Uint8Array) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
  }
}

const testDir = join(tmpdir(), `worktable-yjs-manager-test-${Date.now()}`);
const spacesDir = join(testDir, "spaces");
const appDir = join(testDir, "app");
const originalAppDir = process.env["WORKTABLE_APP_DIR"];

function yjsStatePath(docPath: string): string {
  const workspaceKey = createHash("sha256").update(testDir).digest("hex").slice(0, 16);
  return join(appDir, "yjs", workspaceKey, "test-space", `${docPath}.bin`);
}

function readYjsStateHeader(docPath: string): Record<string, unknown> {
  const data = readFileSync(yjsStatePath(docPath));
  const magic = Buffer.from("WTYJS1\n");
  expect(data.subarray(0, magic.length).toString("utf8")).toBe("WTYJS1\n");
  const lengthEnd = data.indexOf(10, magic.length);
  const headerLength = Number(data.subarray(magic.length, lengthEnd).toString("utf8"));
  return JSON.parse(
    data.subarray(lengthEnd + 1, lengthEnd + 1 + headerLength).toString("utf8")
  );
}

/** Write a room state file for the document's current version. */
async function writeStateFile(
  docPath: string,
  header: Record<string, unknown>,
  blocks: unknown[]
): Promise<void> {
  const provenance = (await getDocProvenance("test-space", docPath))!;
  const editor = await getServerEditor();
  const room: Y.Doc = editor.blocksToYDoc(blocks, "document-store");
  const headerBytes = Buffer.from(
    JSON.stringify({
      type: "worktable.yjs-state",
      docContentHash: provenance.contentHash,
      docVersionId: provenance.versionId,
      storedAt: new Date().toISOString(),
      ...header,
    })
  );
  mkdirSync(dirname(yjsStatePath(docPath)), { recursive: true });
  writeFileSync(
    yjsStatePath(docPath),
    Buffer.concat([
      Buffer.from(`WTYJS1\n${headerBytes.length}\n`),
      headerBytes,
      Y.encodeStateAsUpdate(room),
    ])
  );
  room.destroy();
}

describe("YjsDocManager sync persistence", () => {
  beforeEach(async () => {
    resetWorkspaceSafetyForTests();
    setWorkspaceRootOverride(testDir);
    process.env["WORKTABLE_APP_DIR"] = appDir
    ensureWorkspaceManifest()
    mkdirSync(spacesDir, { recursive: true })
    await writeSpace(makeSpace("test-space"));
  });

  afterEach(() => {
    resetWorkspaceSafetyForTests()
    setDocumentLifecycleStepHookForTests(null)
    setWorkspaceRootOverride(null);
    if (originalAppDir === undefined) {
      delete process.env["WORKTABLE_APP_DIR"];
    } else {
      process.env["WORKTABLE_APP_DIR"] = originalAppDir;
    }
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("persists accepted edits and reloads portable content after a format transition", async () => {
    await writeDoc("test-space", "format-transition", [para("before")], {
      updatedBy: "user",
      source: "rest-api",
    });
    const cacheBuilder = new YjsDocManager();
    const cachedDoc = await cacheBuilder.getOrCreateDoc(
      "test-space",
      "format-transition"
    );
    const update = await syncUpdateMessage(cachedDoc, [para("latest edit")]);
    await cacheBuilder.shutdown();

    let failNextPersist = false;
    const manager = new YjsDocManager({
      beforePersistWrite: async () => {
        if (!failNextPersist) return;
        failNextPersist = false;
        throw new Error("persist unavailable");
      },
    });
    const ws = new FakeWs();

    try {
      const connecting = manager.handleConnection(
        ws,
        "test-space",
        "format-transition"
      );
      manager.handleMessage(ws, "test-space", "format-transition", update);

      failNextPersist = true;
      let transitionRan = false;
      await expect(
        manager.withDocFormatTransition(
          "test-space",
          "format-transition",
          async () => {
            transitionRan = true;
          }
        )
      ).rejects.toThrow("persist unavailable");
      expect(transitionRan).toBe(false);

      let contentDuringTransition: unknown = null;
      await manager.withDocFormatTransition(
        "test-space",
        "format-transition",
        async () => {
          contentDuringTransition = (
            await readDoc("test-space", "format-transition")
          ).data;
          await writeDoc("test-space", "format-transition", [
            para("portable transition target"),
          ]);
        }
      );
      await connecting;

      const reopened = await manager.getOrCreateDoc(
        "test-space",
        "format-transition"
      );
      const editor = await getServerEditor();
      const reopenedBlocks = editor.yDocToBlocks(
        reopened,
        "document-store"
      );

      expect(ws.closed).toBe(true);
      expect(JSON.stringify(contentDuringTransition)).toContain("latest edit");
      expect(JSON.stringify(reopenedBlocks)).toContain(
        "portable transition target"
      );
    } finally {
      await manager.shutdown();
    }
  });

  it("moves and removes persisted Yjs state alongside document lifecycle", async () => {
    await writeDoc("test-space", "folder/doc", [para("first")], {
      updatedBy: "user",
      source: "browser-yjs",
    });

    await yjsManager.getOrCreateDoc("test-space", "folder/doc");
    const originalStatePath = yjsStatePath("folder/doc");
    expect(existsSync(originalStatePath)).toBe(true);
    const originalBytes = readFileSync(originalStatePath);
    const originalSize = statSync(originalStatePath).size;
    expect(originalSize).toBeGreaterThan(0);
    expect(existsSync(join(spacesDir, "test-space", ".yjs", "folder", "doc.bin"))).toBe(false);
    const provenance = await getDocProvenance("test-space", "folder/doc");
    expect(readYjsStateHeader("folder/doc")).toMatchObject({
      type: "worktable.yjs-state",
      version: 2,
      docContentHash: provenance?.contentHash,
      docVersionId: provenance?.versionId,
      mermaidNormalizer: MERMAID_BLOCK_NORMALIZER_VERSION,
    });

    const renamedStatePath = yjsStatePath("folder/renamed");
    mkdirSync(dirname(renamedStatePath), { recursive: true });
    writeFileSync(renamedStatePath, "stale destination state");

    await yjsManager.renameState("test-space", "folder/doc", "folder/renamed");
    expect(existsSync(originalStatePath)).toBe(false);
    expect(existsSync(renamedStatePath)).toBe(true);
    expect(readFileSync(renamedStatePath)).toEqual(originalBytes);

    await yjsManager.deleteState("test-space", "folder/renamed");
    expect(existsSync(renamedStatePath)).toBe(false);
    expect(await docExists("test-space", "folder/doc")).toBe(true);

    await yjsManager.getOrCreateDoc("test-space", "folder/doc")
    expect(existsSync(originalStatePath)).toBe(true)
    await expect(
      yjsManager.withDocGenerationTransition(
        "test-space",
        "folder/doc",
        async () => {
          throw new Error("generation publication became uncertain")
        },
        () => false
      )
    ).rejects.toThrow("generation publication became uncertain")
    expect(existsSync(originalStatePath)).toBe(false)
    expect(yjsManager.isLoaded("test-space", "folder/doc")).toBe(false)
  });

  it("rejects machine-local Yjs state when provenance lags portable content", async () => {
    await writeDoc("test-space", "stale/doc", [para("old")], {
      updatedBy: "user",
      source: "browser-yjs",
    });

    const firstManager = new YjsDocManager();
    await firstManager.getOrCreateDoc("test-space", "stale/doc");
    const statePath = yjsStatePath("stale/doc");
    expect(existsSync(statePath)).toBe(true);
    const oldHeader = readYjsStateHeader("stale/doc");
    const oldProvenance = await getDocProvenance("test-space", "stale/doc")

    // Model a portable write that landed before its provenance transaction
    // failed. The old cache header still agrees with the old provenance, so
    // cache admission must independently compare both with current content.
    writeFileSync(
      await getDocPath("test-space", "stale/doc"),
      JSON.stringify([para("newer")])
    )
    const recentDate = new Date();
    utimesSync(statePath, recentDate, recentDate);

    const secondManager = new YjsDocManager();
    const loaded = await secondManager.getOrCreateDoc(
      "test-space",
      "stale/doc"
    )
    const editor = await getServerEditor()
    const loadedBlocks = editor.yDocToBlocks(loaded, "document-store")

    expect(oldHeader["docContentHash"]).toBe(oldProvenance?.contentHash)
    expect(JSON.stringify(loadedBlocks)).toContain("newer")
    expect(existsSync(statePath)).toBe(false)
  });

  it("opening a legacy doc with id-less blocks records no version", async () => {
    // Files written before canonical-on-write hold blocks without ids. The
    // no-op guard must let the disk blocks adopt the live doc's minted ids
    // before comparing — otherwise unchanged content hashes differently and
    // every open of a legacy doc records a phantom browser-yjs-sync version.
    const legacyPath = join(spacesDir, "test-space", "docs", "legacy-doc.json");
    mkdirSync(join(spacesDir, "test-space", "docs"), { recursive: true });
    writeFileSync(
      legacyPath,
      JSON.stringify([{ type: "paragraph", content: [{ type: "text", text: "legacy", styles: {} }] }])
    );
    const original = readFileSync(legacyPath);

    const ydoc = await yjsManager.getOrCreateDoc("test-space", "legacy-doc");
    typeAndUndo(ydoc);
    await yjsManager.flushPersist("test-space", "legacy-doc");
    // Opening and closing without an edit leaves the file's bytes as they
    // were, ids the editor minted included.
    expect(readFileSync(legacyPath)).toEqual(original);

    // No provenance was ever recorded for this doc, and a pure open must not
    // create one (a write would).
    expect(await getDocProvenance("test-space", "legacy-doc")).toBeUndefined();

    // A real edit to a Doc added outside Worktable is saved.
    await simulateClientEdit("test-space", "legacy-doc", [para("typed by a person")]);
    await yjsManager.flushPersist("test-space", "legacy-doc");
    expect(readFileSync(legacyPath, "utf8")).toContain("typed by a person");

    // A Markdown Doc never opens as a room, which would rewrite it.
    await writeDoc("test-space", "read-only", "# Keep me\n\nOriginal markdown.");
    await expect(yjsManager.getOrCreateDoc("test-space", "read-only")).rejects.toThrow(
      /Markdown.*read-only/i
    );
  });

  it("normalizes a legacy Mermaid code block in memory and persists it only after an edit", async () => {
    const legacyPath = join(
      spacesDir,
      "test-space",
      "docs",
      "legacy-mermaid.json"
    );
    mkdirSync(join(spacesDir, "test-space", "docs"), { recursive: true });
    const legacyContent = [
      {
        id: "diagram",
        type: "codeBlock",
        props: { language: "mermaid" },
        content: [
          { type: "text", text: "flowchart TD\nA-->B", styles: {} },
        ],
        children: [],
      },
    ];
    writeFileSync(legacyPath, JSON.stringify(legacyContent));

    const ydoc = await yjsManager.getOrCreateDoc(
      "test-space",
      "legacy-mermaid"
    );
    const editor = await getServerEditor();
    const opened = editor.yDocToBlocks(ydoc, "document-store") as any[];
    expect(opened[0].type).toBe("mermaid");
    expect(opened[0].props.data).toBe("flowchart TD\nA-->B");

    expect(JSON.parse(readFileSync(legacyPath, "utf8"))).toEqual(legacyContent);
    expect(existsSync(yjsStatePath("legacy-mermaid"))).toBe(false);
    expect(
      await getDocProvenance("test-space", "legacy-mermaid")
    ).toBeUndefined();

    await simulateClientEdit("test-space", "legacy-mermaid", [
      {
        id: "diagram",
        type: "mermaid",
        props: { data: "flowchart TD\nA-->C" },
      },
    ]);
    await yjsManager.flushPersist("test-space", "legacy-mermaid");

    const persisted = (await readDoc("test-space", "legacy-mermaid"))
      .data as any[];
    expect(persisted[0].type).toBe("mermaid");
    expect(persisted[0].props.data).toBe("flowchart TD\nA-->C");
    expect(existsSync(yjsStatePath("legacy-mermaid"))).toBe(true);
  });

  it("does not replace a later accepted room edit with an older disk sync", async () => {
    await writeDoc("test-space", "ordered-sync", [para("original")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    const manager = new YjsDocManager();
    try {
      const ydoc = await manager.getOrCreateDoc("test-space", "ordered-sync");
      const docPath = await getDocPath("test-space", "ordered-sync");
      writeFileSync(docPath, JSON.stringify([para("external edit")]));
      const diskSyncGeneration = manager.contentGeneration(
        "test-space",
        "ordered-sync"
      );
      if (diskSyncGeneration === null) throw new Error("room was not loaded");

      await simulateManagerClientEdit(manager, "test-space", "ordered-sync", [
        para("later room edit"),
      ]);
      await manager.syncFromDisk("test-space", "ordered-sync", {
        ifContentGeneration: diskSyncGeneration,
      });

      const editor = await getServerEditor();
      expect(
        JSON.stringify(editor.yDocToBlocks(ydoc, "document-store"))
      ).toContain("later room edit");
    } finally {
      await manager.deleteState("test-space", "ordered-sync");
    }
  });

  it("arms the stale-cache window synchronously when an agent write reaches a loaded doc", async () => {
    // An agent write to a LOADED doc commits through commitAgentWrite, which
    // applies the changed blocks to the room. It must arm protectedUntilMs
    // IMMEDIATELY — not on some later debounced persist — or a stale browser
    // update landing right after the agent write would be accepted over it.
    await writeDoc("test-space", "protect-doc", [para("browser content")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    const [loaded] = (await readDoc("test-space", "protect-doc")).data as Array<{ id: string }>;
    await yjsManager.getOrCreateDoc("test-space", "protect-doc");
    const loadStat = statSync(await getDocPath("test-space", "protect-doc"));

    const agentBlock = { ...para("agent content"), id: "agent-block" };
    const written = await yjsManager.commitAgentWrite(
      "test-space",
      "protect-doc",
      [{ replacedBlockIds: [loaded!.id], blocks: [agentBlock] }],
      async () => {
        const result = await writeDoc("test-space", "protect-doc", [agentBlock], {
          updatedBy: "worktable-agent",
          source: "mcp",
        });
        // Keep the file mtime inside the mtime-guard slack — the worst case,
        // where the mtime guard cannot catch the stale write either.
        utimesSync(await getDocPath("test-space", "protect-doc"), loadStat.atime, loadStat.mtime);
        return result;
      }
    );
    expect(written.ok).toBe(true);
    const editor = await getServerEditor();
    const room = await yjsManager.getOrCreateDoc("test-space", "protect-doc");
    expect(editor.yDocToBlocks(room, "document-store")).toEqual(written.content);

    // A stale browser state diverges the live doc with no human intent,
    // IMMEDIATELY after the agent write (no debounce has fired in between).
    // The armed window must refuse to persist it over the fresh agent version.
    await simulateClientEdit("test-space", "protect-doc", [para("stale browser state")]);
    await yjsManager.flushPersist("test-space", "protect-doc");

    const after = await getDocProvenance("test-space", "protect-doc");
    expect(after?.source).toBe("mcp");
  });

  const texts = async (blocks: unknown) =>
    (blocks as Array<{ content: Array<{ text: string }> }>).map((block) =>
      block.content.map((run) => run.text).join("")
    );

  it("holds typing that arrives while an agent write commits until the write is applied", async () => {
    await writeDoc("test-space", "held-doc", [para("A."), para("B.")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    const [a, b] = (await readDoc("test-space", "held-doc")).data as Array<{ id: string }>;
    const ws = new FakeWs();
    await yjsManager.handleConnection(ws, "test-space", "held-doc");
    const room = await yjsManager.getOrCreateDoc("test-space", "held-doc");
    const editor = await getServerEditor();
    const person = new Y.Doc();
    Y.applyUpdate(person, Y.encodeStateAsUpdate(room));
    const updates: Uint8Array[] = [];
    person.on("update", (update: Uint8Array) => updates.push(update));
    const group = person.getXmlFragment("document-store").get(0) as Y.XmlElement;
    const run = ((group.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    run.insert(run.length, " Typed.");
    const typing = encoding.createEncoder();
    encoding.writeVarUint(typing, MESSAGE_SYNC);
    syncProtocol.writeUpdate(typing, updates[0]!);

    const agentB = { ...para("B, by an agent."), id: b!.id };
    const written = await yjsManager.commitAgentWrite(
      "test-space",
      "held-doc",
      [{ replacedBlockIds: [b!.id], blocks: [agentB] }],
      async () => {
        yjsManager.handleMessage(ws, "test-space", "held-doc", encoding.toUint8Array(typing));
        // The room the write was checked against does not move under it.
        expect(await texts(editor.yDocToBlocks(room, "document-store"))).toEqual(["A.", "B."]);
        return writeDoc("test-space", "held-doc", [a, agentB], {
          updatedBy: "worktable-agent",
          source: "mcp",
        });
      }
    );
    expect(written.ok).toBe(true);
    expect(await texts(editor.yDocToBlocks(room, "document-store"))).toEqual([
      "A. Typed.",
      "B, by an agent.",
    ]);
  });

  it("keeps an existing websocket usable after a rename moves its live room", async () => {
    await writeDoc("test-space", "live-old", [para("original")], {
      updatedBy: "user",
      source: "rest-api",
    });
    const ws = new FakeWs();
    await yjsManager.handleConnection(ws, "test-space", "live-old");
    const serverDoc = await yjsManager.getOrCreateDoc("test-space", "live-old");

    const documentId = [...(await readDocumentInventory("test-space")).entries.values()].find(entry => entry.path === "live-old")!.documentId
    await updateDocumentInventory("test-space", {
      upsert: [
        {
          documentId,
          path: "live-old",
          format: { id: "worktable.rich-text", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/live-old.json" },
        },
      ],
    })
    await simulateClientEdit("test-space", "live-old", [
      para("edited before rename"),
    ])

    const { renameDocAndSync } = await import("./doc-rename.ts");
    let transitionEntered = () => {}
    let releaseTransition = () => {}
    const entered = new Promise<void>((resolve) => {
      transitionEntered = resolve
    })
    const held = new Promise<void>((resolve) => {
      releaseTransition = resolve
    })
    setDocumentLifecycleStepHookForTests((step) => {
      if (step !== "committed") return
      transitionEntered()
      return held
    })
    const renaming = renameDocAndSync("test-space", "live-old", "live-new")
    try {
      await entered
      // The socket URL remains immutable, and this frame arrives after the
      // portable source moved but before the live room is re-keyed.
      yjsManager.handleMessage(
        ws,
        "test-space",
        "live-old",
        await syncUpdateMessage(serverDoc, [para("edited during rename")])
      )
      releaseTransition()
      expect((await renaming).error).toBeNull()
    } finally {
      releaseTransition()
      setDocumentLifecycleStepHookForTests(null)
      await renaming.catch(() => undefined)
    }

    expect(
      JSON.stringify((await readDoc("test-space", "live-new")).data)
    ).toContain("edited before rename")
    await yjsManager.flushPersist("test-space", "live-new")
    expect(
      JSON.stringify((await readDoc("test-space", "live-new")).data)
    ).toContain("edited during rename")

    // The socket URL remains the old path after the room is re-keyed. New
    // frames must continue routing by socket ownership to the moved room.
    yjsManager.handleMessage(
      ws,
      "test-space",
      "live-old",
      await syncUpdateMessage(serverDoc, [para("edited after rename")])
    )
    await yjsManager.flushPersist("test-space", "live-new");

    const after = await readDoc("test-space", "live-new");
    expect(JSON.stringify(after.data)).toContain("edited after rename");
  });

  it("persists queued edits for every live room after a folder move", async () => {
    const documents = [
      {
        from: "live-folder",
        to: "moved-live-folder",
        edit: "parent edited during folder move",
      },
      {
        from: "live-folder/child",
        to: "moved-live-folder/child",
        edit: "child edited during folder move",
      },
    ] as const
    for (const document of documents) {
      await writeDoc("test-space", document.from, [para("original")], {
        updatedBy: "user",
        source: "rest-api",
      })
    }
    const inventory = await readDocumentInventory("test-space")
    await updateDocumentInventory("test-space", {
      upsert: documents.map((document) => ({
        documentId: [...inventory.entries.values()].find(entry => entry.path === document.from)!.documentId,
        path: document.from,
        format: { id: "worktable.rich-text", sourceVersion: 1 },
        source: {
          kind: "file" as const,
          relativePath: `docs/${document.from}.json`,
        },
      })),
    })
    const writtenWidget = await writeWidget(
      "test-space",
      buildWidgetFile({
        id: "live-folder/status",
        name: "Status",
        createdBy: "test",
        updatedBy: "test",
      }),
      "<h1>Live status</h1>"
    )
    writtenWidget.release?.()

    const rooms = await Promise.all(
      documents.map(async (document) => {
        const ws = new FakeWs()
        await yjsManager.handleConnection(ws, "test-space", document.from)
        const serverDoc = await yjsManager.getOrCreateDoc(
          "test-space",
          document.from
        )
        return { ...document, ws, serverDoc }
      })
    )

    let transitionEntered = () => {}
    let releaseTransition = () => {}
    const entered = new Promise<void>((resolve) => {
      transitionEntered = resolve
    })
    const held = new Promise<void>((resolve) => {
      releaseTransition = resolve
    })
    setDocumentLifecycleStepHookForTests((step) => {
      if (step !== "committed") return
      transitionEntered()
      return held
    })

    const renaming = moveDocumentFolder(
      "test-space",
      "live-folder",
      "moved-live-folder"
    )
    try {
      await entered
      for (const room of rooms) {
        yjsManager.handleMessage(
          room.ws,
          "test-space",
          room.from,
          await syncUpdateMessage(room.serverDoc, [para(room.edit)])
        )
      }
      releaseTransition()
      expect((await renaming).ok).toBe(true)
    } finally {
      releaseTransition()
      setDocumentLifecycleStepHookForTests(null)
      await renaming.catch(() => undefined)
    }

    for (const document of documents) {
      await yjsManager.flushPersist("test-space", document.to)
      expect(
        JSON.stringify((await readDoc("test-space", document.to)).data)
      ).toContain(document.edit)
    }
    expect(
      await readWidgetHtml("test-space", "moved-live-folder/status")
    ).toMatchObject({ data: "<h1>Live status</h1>" })
  })

  it("saves while typing continues, and records one version for the editing session", async () => {
    await writeDoc("test-space", "typing", [para("start")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    const versionsBefore = (await listDocVersions("test-space", "typing")).length;
    const startVersionId = (await getDocProvenance("test-space", "typing"))!.versionId;
    const manager = new YjsDocManager({
      timing: { persistDebounceMs: 200, persistMaxWaitMs: 600 },
    });
    const ws = new FakeWs();
    const saves: Array<{
      contentHash: string;
      provenance: { contentHash: string; versionId: string };
    }> = [];
    const spaceSocket = {
      send: (message: string) => {
        const event = JSON.parse(message);
        if (event.type === "doc_update" && event.docPath === "typing") saves.push(event.data);
      },
      close() {},
      data: { spaceId: "test-space", canReadDocs: true },
    };
    wsManager.subscribe(spaceSocket, "test-space");
    try {
      await manager.handleConnection(ws, "test-space", "typing");
      const ydoc = await manager.getOrCreateDoc("test-space", "typing");
      const text = firstText(ydoc);
      const stored = async () => (await readDoc("test-space", "typing")).data;
      const started = Date.now();
      // A keystroke every 50 ms never leaves the 200 ms quiet period.
      while (saves.length < 2) {
        if (Date.now() - started > 10_000) throw new Error("typing was never saved");
        manager.handleMessage(ws, "test-space", "typing", intentMessage());
        ydoc.transact(() => text.insert(0, "k"), "test-client");
        await sleep(50);
      }
      // Every save keeps the provenance describing what it wrote, which the
      // outside-edit detection and collaboration guards compare with, and
      // still names the version typing started from: no save recorded one.
      for (const save of saves) {
        expect(save.provenance.contentHash).toBe(save.contentHash);
        expect(save.provenance.versionId).toBe(startVersionId);
      }
      expect(JSON.stringify(await stored())).toContain("kk");

      // The session ends after a quiet period: one version with the final
      // text. A version is listed before the provenance names it, so wait
      // for the provenance, which moves last.
      await waitFor(
        async () =>
          (await getDocProvenance("test-space", "typing"))?.versionId !== startVersionId
      );
      const provenance = await getDocProvenance("test-space", "typing");
      const versions = await listDocVersions("test-space", "typing");
      expect(versions).toHaveLength(versionsBefore + 1);
      expect(versions[0]!.id).toBe(provenance!.versionId);
      expect(versions[0]!.createdBy).toBe("user");
      expect(versions[0]!.after.contentHash).toBe(stableHash(await stored()));
    } finally {
      wsManager.unsubscribe(spaceSocket);
      await manager.shutdown();
    }
  });

  it("keeps a session's unversioned typing in history when another author writes", async () => {
    await writeDoc("test-space", "interrupted", [para("start")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    // The session would end only after a minute of quiet.
    const manager = new YjsDocManager({
      timing: { persistDebounceMs: 60_000, persistMaxWaitMs: 300 },
    });
    const ws = new FakeWs();
    try {
      await manager.handleConnection(ws, "test-space", "interrupted");
      const ydoc = await manager.getOrCreateDoc("test-space", "interrupted");
      const text = firstText(ydoc);
      manager.handleMessage(ws, "test-space", "interrupted", intentMessage());
      ydoc.transact(() => text.insert(0, "typed "), "test-client");
      await waitFor(async () =>
        JSON.stringify((await readDoc("test-space", "interrupted")).data).includes("typed")
      );
      const typedHash = stableHash((await readDoc("test-space", "interrupted")).data);

      // Another author replaces the document outside the room.
      await writeDoc("test-space", "interrupted", [para("agent rewrite")], {
        updatedBy: "worktable-agent",
        source: "mcp",
      });

      const versions = await listDocVersions("test-space", "interrupted");
      expect(versions[0]!.createdBy).toBe("worktable-agent");
      expect(versions[1]).toMatchObject({
        createdBy: "user",
        source: "browser-yjs",
        after: { contentHash: typedHash },
      });
    } finally {
      await manager.shutdown();
    }
  });

  it("saves restored state that is newer than the document file", async () => {
    // An edit that arrived while the last save was writing is in the room's
    // state file but not in the document file, and the process then stopped.
    // The document version is an agent's, which a stale browser cache may
    // not overwrite right after opening; restored edits are not a cache.
    await writeDoc("test-space", "restored", [para("saved text")], {
      updatedBy: "worktable-agent",
      source: "mcp",
    });
    await writeStateFile(
      "restored",
      {
        version: 2,
        mermaidNormalizer: MERMAID_BLOCK_NORMALIZER_VERSION,
        matchesDocument: false,
      },
      [para("typed during the last save")]
    );

    const manager = new YjsDocManager({ timing: { persistDebounceMs: 20 } });
    try {
      // Opening the room is enough: no further edit arrives. Two people opening
      // it at once, as after a restart, share one room.
      const [first, second] = await Promise.all([
        manager.getOrCreateDoc("test-space", "restored"),
        manager.getOrCreateDoc("test-space", "restored"),
      ]);
      expect(first).toBe(second);
      await waitFor(async () =>
        JSON.stringify((await readDoc("test-space", "restored")).data).includes(
          "typed during the last save"
        )
      );
    } finally {
      await manager.shutdown();
    }
  });

  it("never stores room state under a document version it does not hold", async () => {
    await writeDoc("test-space", "racing", [para("first version")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    const firstBlocks = (await readDoc("test-space", "racing")).data as unknown[];
    await yjsManager.getOrCreateDoc("test-space", "racing");
    // A newer version lands while a sync still holds the first version's blocks.
    await writeDoc("test-space", "racing", [para("second version")], {
      updatedBy: "user",
      source: "browser-yjs",
    });
    await yjsManager.replaceContent("test-space", "racing", firstBlocks);

    const restarted = new YjsDocManager();
    try {
      const ydoc = await restarted.getOrCreateDoc("test-space", "racing");
      const editor = await getServerEditor();
      expect(JSON.stringify(editor.yDocToBlocks(ydoc, "document-store"))).toContain(
        "second version"
      );
    } finally {
      await restarted.shutdown();
    }
  });

  it("keeps rooms without clients loaded, and saves the oldest before unloading it past the limit", async () => {
    for (const path of ["empty-a", "empty-b", "empty-c"]) {
      await writeDoc("test-space", path, [para(path)], {
        updatedBy: "user",
        source: "browser-yjs",
      });
    }
    const manager = new YjsDocManager({
      timing: { maxEmptyRooms: 2, pingIntervalMs: 20 },
    });
    const sockets = new Map<string, FakeWs>();
    try {
      for (const path of ["empty-a", "empty-b", "empty-c"]) {
        const ws = new FakeWs();
        sockets.set(path, ws);
        await manager.handleConnection(ws, "test-space", path);
      }
      // Connected clients get keepalive pings.
      await waitFor(() =>
        [...sockets.values()].every((ws) =>
          ws.sent.some((frame) => frame instanceof Uint8Array && frame.length === 1 && frame[0] === 42)
        )
      );
      await simulateManagerClientEdit(manager, "test-space", "empty-a", [
        para("typed before closing"),
      ]);

      manager.handleDisconnect(sockets.get("empty-a")!, "test-space", "empty-a");
      manager.handleDisconnect(sockets.get("empty-b")!, "test-space", "empty-b");
      expect(manager.isLoaded("test-space", "empty-a")).toBe(true);
      expect(manager.isLoaded("test-space", "empty-b")).toBe(true);

      manager.handleDisconnect(sockets.get("empty-c")!, "test-space", "empty-c");
      await waitFor(() => !manager.isLoaded("test-space", "empty-a"));
      expect(JSON.stringify((await readDoc("test-space", "empty-a")).data)).toContain(
        "typed before closing"
      );
      expect(manager.isLoaded("test-space", "empty-b")).toBe(true);
      expect(manager.isLoaded("test-space", "empty-c")).toBe(true);
      await simulateManagerClientEdit(manager, "test-space", "empty-c", [
        para("typed before shutdown"),
      ]);
    } finally {
      await manager.shutdown();
    }
    expect(JSON.stringify((await readDoc("test-space", "empty-c")).data)).toContain(
      "typed before shutdown"
    );
  });
});
