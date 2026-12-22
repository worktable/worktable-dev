// ============================================================
// Writing an uploaded file
// ============================================================
//
// One write path for every upload: the app's Upload and Upload New Version,
// the one-time links agents send files to, directly or through Worktable
// Link, and files attached in ChatGPT. Each body is staged on disk as it
// arrives, so no transfer holds a file in memory, and saved from there. The
// write service checks it against the storage limit (storage-limit.ts).

import { DOCUMENT_GENERATION_MAX_ENTRY_BYTES } from "@worktable/types"
import {
  BUILTIN_DOCUMENT_FORMATS,
  createBuiltinDocumentFormatRegistry,
} from "./document-format-registry.ts"
import {
  createRegisteredDocument,
  DocumentWriteError,
  readRegisteredDocumentSource,
  replaceRegisteredDocument,
} from "./document-write-service.ts"
import { readCurrentFileSource } from "./current-file-source.ts"
import { contentHashFromHex, FileRevisionError } from "./file-revision.ts"
import {
  discardStagedFile,
  StagingFile,
  type StagingAdmission,
  type StagedFile,
} from "./staged-file.ts"
import { DocumentSourceReadError } from "./document-source-errors.ts"

/** The largest file an upload takes: one version entry. */
export const FILE_UPLOAD_MAX_BYTES = DOCUMENT_GENERATION_MAX_ENTRY_BYTES
export const FILE_UPLOAD_TOO_LARGE = "Files can be up to 64 MiB."
const FILE_REPLACE_TOO_LARGE =
  "This file is larger than 64 MiB, so its history can't keep it. Replace it on disk, or upload under a new name."
const FILE_KEEP_BOTH_TRIES = 100
const fileRegistry = createBuiltinDocumentFormatRegistry()

/**
 * A request's or response's body staged on disk as it arrives, hashed on
 * the way, or null once it passes `max`: a sender that leaves out
 * Content-Length, as curl does from stdin, can't make the server keep more.
 * At most one chunk is in memory at a time. A body over the limit, or one
 * that fails or is cut off partway, leaves no staged file behind. The caller
 * discards the staged file once it is saved.
 */
export async function stageUploadBody(
  message: Request | Response | (() => Response),
  max: number = FILE_UPLOAD_MAX_BYTES,
  admit?: StagingAdmission
): Promise<StagedFile | null> {
  const file = await StagingFile.create(admit).catch((error) => {
    if (typeof message !== "function") void message.body?.cancel().catch(() => {})
    throw error
  })
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const { body } = typeof message === "function" ? message() : message
    if (body) {
      reader = body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (file.byteLength + value.byteLength > max) {
          await reader.cancel().catch(() => undefined)
          await file.discard()
          return null
        }
        await file.append(value)
      }
    }
    return await file.finish()
  } catch (error) {
    void reader?.cancel().catch(() => {})
    await file.discard()
    throw error
  }
}

/**
 * Stage a body and give it to `save`, removing the staged file after,
 * whatever happens; null, with nothing kept, when it is over the limit.
 */
export async function withStagedUpload<T>(
  message: Request | Response,
  save: (file: StagedFile) => Promise<T>
): Promise<T | null> {
  const file = await stageUploadBody(message)
  if (!file) return null
  try {
    return await save(file)
  } finally {
    await discardStagedFile(file)
  }
}

/**
 * Whether a new file at this path could be a file rather than a Doc. A
 * `.json` can: it is a Doc only when it holds Doc blocks, which the write
 * checks once it has the bytes. An uploaded `.html` is a file: only
 * Worktable's HTML tools, or a person, make an HTML Doc.
 */
export function namesAFile(path: string): boolean {
  const leaf = path.split("/").at(-1) ?? ""
  const format = fileRegistry.fileSourceForFilename(leaf, { anyFile: true })
    ?.registration.id
  return (
    format === BUILTIN_DOCUMENT_FORMATS.file ||
    format === BUILTIN_DOCUMENT_FORMATS.richText ||
    format === BUILTIN_DOCUMENT_FORMATS.html
  )
}

/**
 * A replace refused before anything changed: it named no revision, or one
 * the file is no longer at. A stale one gives the revision it is at now.
 */
export class FileReplaceRefused extends Error {
  readonly code: "REVISION_REQUIRED" | "REVISION_CHANGED"
  readonly details: { revision: string } | undefined
  constructor(
    code: "REVISION_REQUIRED" | "REVISION_CHANGED",
    message: string,
    revision?: string
  ) {
    super(message)
    this.name = "FileReplaceRefused"
    this.code = code
    this.details = revision !== undefined ? { revision } : undefined
  }
}

export function fileWriteFailure(error: unknown) {
  if (error instanceof FileReplaceRefused) {
    return {
      body: { error: error.message, code: error.code, ...error.details },
      status: 409,
    } as const
  }
  if (!(error instanceof DocumentWriteError)) return null
  const status =
    error.reason === "not-found"
      ? 404
      : error.reason === "forbidden"
        ? 403
        : error.reason === "invalid"
          ? 400
          : 409
  return { body: { error: error.message, code: error.code }, status } as const
}

const FILE_REVISION_CHANGED =
  "This file changed since you read it. Read it again, then replace it with its new revision."

/**
 * The revision a replace of the file names, as it is now, or at `version`
 * (its version on disk, as its page gives it). Its bytes are read once the
 * Space's lock is released, pinned to one revision.
 */
async function currentFileRevision(
  spaceId: string,
  path: string,
  version?: string
): Promise<string> {
  const current = await readCurrentFileSource({
    spaceId,
    path,
    ...(version !== undefined ? { revision: version } : {}),
  })
  if (current) return current.sourceRevision
  // Not a plain file: refused as it always was, missing or a Doc.
  await readRegisteredDocumentSource({ spaceId, path })
  throw new DocumentWriteError("unsupported", "This document is not a file")
}

/**
 * The sourceRevision a replace is based on. A file's page gives its version
 * instead, which names its bytes on disk; it stands for the file's revision
 * while the file is still at that version.
 */
async function baseRevision(
  spaceId: string,
  path: string,
  named: string
): Promise<string> {
  if (named.startsWith("rev_")) return named
  try {
    return await currentFileRevision(spaceId, path, named)
  } catch (error) {
    if (!(error instanceof FileRevisionError) || error.reason !== "changed") {
      throw error
    }
    throw new FileReplaceRefused(
      "REVISION_CHANGED",
      FILE_REVISION_CHANGED,
      await currentFileRevision(spaceId, path)
    )
  }
}

/** `name-2.ext`, `name-3.ext`… for keeping both when a name is taken. */
function numberedFilePath(path: string, n: number): string {
  const slash = path.lastIndexOf("/")
  const folder = path.slice(0, slash + 1)
  const leaf = path.slice(slash + 1)
  const dot = leaf.lastIndexOf(".")
  return dot > 0
    ? `${folder}${leaf.slice(0, dot)}-${n}${leaf.slice(dot)}`
    : `${folder}${leaf}-${n}`
}

/**
 * What an upload does when the name is taken: refuse, keep both (`name-2`),
 * or replace the file, keeping its old version in history. A replace names
 * the revision it is based on, a sourceRevision or the version the file's
 * page gave, and is refused once the file changed since. Only a person's
 * Replace Anyway, after that refusal, replaces whatever is current.
 */
export type FileUploadMode =
  | { kind: "create"; keepBoth: boolean }
  | { kind: "replace"; expectedRevision: string }
  | { kind: "replace-current" }

export interface FileUploadResult {
  /** 201 when a file was created, 200 when one was replaced. */
  status: 200 | 201
  result:
    | Awaited<ReturnType<typeof createRegisteredDocument>>
    | Awaited<ReturnType<typeof replaceRegisteredDocument>>
  contentHash: string
}

/**
 * Save an uploaded file, staged on disk, by the rules of `mode`. Its content
 * hash is the one computed as it was staged. The caller discards the staged
 * file after.
 */
export async function writeUploadedFile(options: {
  spaceId: string
  path: string
  file: StagedFile
  mode: FileUploadMode
  actor: string
  source: string
}): Promise<FileUploadResult> {
  const { spaceId, path, file: bytes, mode } = options
  const contentHash = contentHashFromHex(bytes.sha256)
  if (mode.kind !== "create") {
    try {
      const expectedRevision =
        mode.kind === "replace"
          ? await baseRevision(spaceId, path, mode.expectedRevision)
          : await currentFileRevision(spaceId, path)
      const result = await replaceRegisteredDocument({
        spaceId,
        path,
        bytes,
        expectedRevision,
        updatedBy: options.actor,
        source: options.source,
        reason: "Uploaded a new version",
        expectedFormatId: BUILTIN_DOCUMENT_FORMATS.file,
        separateVersion: true,
      })
      return { status: 200, result, contentHash }
    } catch (error) {
      // The file now is past what a version holds, so replacing it would
      // lose it: nothing could keep it in history.
      if (
        error instanceof DocumentSourceReadError &&
        error.reason === "too-large"
      ) {
        throw new DocumentWriteError("conflict", FILE_REPLACE_TOO_LARGE)
      }
      // Someone saved a newer version first. It stays current.
      if (
        error instanceof DocumentWriteError &&
        error.currentRevision !== undefined
      ) {
        throw new FileReplaceRefused(
          "REVISION_CHANGED",
          FILE_REVISION_CHANGED,
          error.currentRevision
        )
      }
      throw error
    }
  }
  const result = await withUploadName(path, mode.keepBoth, (candidate) =>
    createRegisteredDocument({
      spaceId,
      path: candidate,
      format: { id: BUILTIN_DOCUMENT_FORMATS.file, sourceVersion: 1 },
      bytes,
      createdBy: options.actor,
      source: options.source,
      reason: "Uploaded",
      htmlAsFile: true,
    })
  )
  return { status: 201, result, contentHash }
}

export async function withUploadName<T>(
  path: string,
  keepBoth: boolean,
  create: (candidate: string) => Promise<T>
): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await create(n === 1 ? path : numberedFilePath(path, n))
    } catch (error) {
      if (
        !keepBoth ||
        n >= FILE_KEEP_BOTH_TRIES ||
        !(error instanceof DocumentWriteError) ||
        error.reason !== "conflict"
      )
        throw error
    }
  }
}
