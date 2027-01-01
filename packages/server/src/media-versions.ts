import {
  DOCUMENT_GENERATION_MAX_ENTRY_BYTES,
  filePolicy,
  type DocumentGenerationManifestV2,
  type MediaVersion,
} from "@worktable/types"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import {
  listDocumentGenerationsV2,
  readDocumentGenerationManifestV2,
} from "./document-version-store-v2.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { fileVersionAsOf, serveGeneration } from "./file-history.ts"
import type { CurrentFile } from "./document-page-service.ts"
import {
  contentHashFromHex,
  contentHashOf,
  currentFileRevision,
  FileRevisionError,
  settlePlaybackRevision,
} from "./file-revision.ts"

function versionOf(
  manifest: DocumentGenerationManifestV2
): MediaVersion | null {
  const entry = manifest.authoredSource.entries[0]
  if (
    manifest.format.id !== BUILTIN_DOCUMENT_FORMATS.file ||
    manifest.authoredSource.entries.length !== 1 ||
    !entry ||
    entry.bytes > DOCUMENT_GENERATION_MAX_ENTRY_BYTES
  )
    return null
  return {
    fileId: manifest.documentId,
    generation: manifest.id,
    hash: contentHashFromHex(entry.sha256),
  }
}

export async function mediaVersionAsOf(
  spaceId: string,
  path: string,
  at: number
) {
  const then = await fileVersionAsOf(spaceId, path, at)
  return then && versionOf(then.manifest)
}

// Resolve a saved moment only on demand. No hash or history scan on Play.
export async function currentMediaVersion(spaceId: string, file: CurrentFile) {
  if (
    filePolicy(file.fileName, "page") !== "media" ||
    file.pinned.size > DOCUMENT_GENERATION_MAX_ENTRY_BYTES
  )
    return null
  await settlePlaybackRevision(file.pinned)
  const hash = await contentHashOf(file.pinned)
  const versions = await listDocumentGenerationsV2({
    every: true,
    workspaceRoot: getWorkspaceRoot(),
    spaceId,
    documentId: file.documentId,
  })
  if (
    (await currentFileRevision(file.pinned.path)).revision !==
    file.pinned.revision
  )
    throw new FileRevisionError("changed", "This recording changed.")
  for (const manifest of versions) {
    const version = versionOf(manifest)
    if (version?.hash === hash) return version
  }
  return null
}

// The historical stream addresses one manifest directly, including on the
// second and later ranges. Never re-select the nearest version by time.
export async function openMediaVersion(
  spaceId: string,
  file: CurrentFile,
  version: MediaVersion
) {
  if (version.fileId !== file.documentId) return null
  const workspaceRoot = getWorkspaceRoot()
  const manifest = await readDocumentGenerationManifestV2({
    every: true,
    workspaceRoot,
    spaceId,
    documentId: file.documentId,
    generationId: version.generation,
  })
  if (!manifest || versionOf(manifest)?.hash !== version.hash) return null
  const kept = await serveGeneration({
    workspaceRoot,
    manifest,
    fileName: file.fileName,
  })
  if (!kept) return null
  // Even a full GET can start playing before the response finishes. Check
  // the kept bytes up front, sharing a single hash across ranges. The
  // stream still verifies the same disk revision on every chunk.
  if ((await contentHashOf(kept.pinned)) !== version.hash)
    throw new FileRevisionError(
      "changed",
      "A kept recording no longer matches its version."
    )
  return {
    fileName: kept.fileName,
    pinned: kept.pinned,
    validator: version.hash,
  }
}
