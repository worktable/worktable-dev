# How files behave

These are the rules Worktable's file handling keeps, so that taking in any file
behaves predictably for people and agents. Each rule gives the guarantee, why
it matters, where the code keeps it, and the tests that prove it. Where the code
doesn't meet a rule yet, the gap is listed under the rule.

Check a change to how files are stored, served, versioned or classified against
every rule it touches. When a change makes a rule true or breaks one, update
this page in the same pull request. Paths below are relative to
`packages/server/src` unless they start with `packages/` or `apps/`.

## Words

- **File:** anything in a Space's folder. **Plain file:** a file Worktable
  doesn't edit itself (an image, a CSV, a PDF). **Doc:** Markdown, rich text,
  an HTML Doc or a drawing. A rule that says "file" covers both.
- **Through Worktable:** the app, the HTTP API, agent tools and file links.
- **On disk:** anything writing the Space's folder directly, such as an agent
  with a shell.

Writes on disk are never refused or checked: the last write wins. Rules that
need the writer's cooperation, such as naming the revision a replace is based
on or refusing a write over a limit, cover writes through Worktable only. What
Worktable records of a change on disk depends on the file:

- A plain file Worktable already keeps (uploaded, moved or otherwise managed
  through it) gets a version once its Space's changes settle, marked as made on
  disk. Changes in quick succession merge into one version, and a Space that
  keeps changing is recorded after at most 10 seconds
  (`file-change-recorder.ts`), so a version can hold a state the writer hadn't
  finished.
- A new file written on disk has no history until Worktable keeps it.
- A file over 64 MiB keeps no new versions while it stays that large; versions
  from before it grew stay in its history.
- A Doc gets no version when the change settles. Its next write through
  Worktable first keeps what is on disk as a recovery point.

## Trust

### 1. Reading never changes a file

Opening, viewing, downloading, indexing, previewing, sharing and archiving never
change a file's bytes. A file changes only when someone writes or restores it,
or when a move within a Space rewrites links that pointed at what moved (a move
to another Space rewrites none); each change through
Worktable keeps a version when the file fits in history. A new oversized
file can only be added under a free name. Nothing becomes a Worktable format
unless a person chooses it, and the original is kept.

**Why:** people and agents keep their own files in a Space. A file that changes
because someone looked at it can't be trusted, and an agent's next write would
conflict with a change nobody made.

**Enforced in:** `file-revision.ts` (reads open one pinned revision),
`file-response.ts`, `yjs-manager.ts` (an open with no edit persists nothing),
`link-rewrite.ts` (move rewrites, recorded as versions).

**Proved by:**

- `routes-documents.test.ts` "keeps a Doc overwritten with plain JSON as the
  same unreadable item, with its history": its page, source, an agent read and
  an editor connection leave the bytes on disk identical.
- `routes-documents.test.ts` "moves, archives, restores and deletes a plain
  file once files are on".
- `yjs-manager.test.ts` "opening a legacy doc with id-less blocks records no
  version".
- `workspace-transfer-v2.test.ts` "excludes incompatible history before
  portability validation and preserves source bytes".

**Gaps:** a version carries a reason only when its writer gives one. No test
checks that indexing, previews and shared pages leave a file's bytes unchanged.

### 2. Any content is accepted; names follow written rules

Within published limits, any bytes are stored, listed and downloadable
unchanged: unknown, damaged and encrypted files included. Only a name or an
object can be refused, and only for a reason on this list:

| Reason                 | Examples                                                                                                                           | Where                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Hidden                 | A file or Doc whose name starts with a dot, or in a folder whose name does (`.env`, `.git/HEAD`); see [Hidden files](#hidden-files) | `document-format-registry.ts`            |
| Unsafe                 | Empty or absolute paths, `.` and `..`, backslashes, encoded separators, NUL, a segment over 255 bytes, ill-formed Unicode          | `document-path.ts` (`UNSAFE_CODES`)      |
| Not portable           | Reserved Windows names, characters Windows refuses, a trailing dot or space, a path that is too long                               | `document-path.ts` (`PORTABILITY_CODES`) |
| A Doc's name           | `.md`, `.excalidraw` and `.quickdraw` are for the Doc tools; a `.json` holding Doc blocks is a Doc                                 | `file-uploads.ts` (`namesAFile`)         |
| A link or special file | Symbolic links, sockets and devices are skipped; an export leaves them out and lists them                                          | `document-adapters.ts`                   |
| Over a limit           | An upload over its size limit or a write past the Worktable storage limit                                                         | `file-uploads.ts`, `storage-limit.ts`    |

A `.json` that doesn't hold Doc blocks and an outside `.html` are plain files,
so they upload as files.

The normal upload and version limit is 64 MiB. `WORKTABLE_LARGE_FILES=on`
lets a person use **Upload File** in a Space for a new file up to 1 GiB,
subject to available storage. Larger than 64 MiB means no history, no
replacement through the app and no new timed links or comments. A name
collision gets a numbered name. Thread attachments, Doc drops and agent
uploads keep their existing limits. Removing the flag stops new transfers.
Files already saved remain ordinary readable files.

**Why:** a Worktable that silently drops, renames or rewrites what it is given
loses work. A refusal that names its reason lets a person or agent fix the name.

**Enforced in:** `document-path.ts`, `file-uploads.ts`, `routes/documents.ts`,
`document-write-service.ts`.

**Proved by:**

- `routes-documents.test.ts` "uploads, serves and replaces files, keeping each
  version": `.json`, `package.json` and `.csv` come back byte for byte; a `.md`
  is refused.
- `routes-documents.test.ts` "streams an upload to disk as it arrives, and saves
  only a whole one": one byte over the limit is refused and nothing is kept.
- `document-catalog.test.ts` "lists every visible file and Doc by its whole name
  once files are on": `.git/HEAD` and `.DS_Store` aren't listed.
- `document-path.test.ts` "rejects unsafe encodings, separators, dot segments,
  and malformed Unicode".
- `document-path.test.ts` "refuses a new name for one reason on the written
  list, and says which": each refusal carries its own code (`HIDDEN_NAME`,
  `UNSAFE_PATH`, `NOT_PORTABLE`, `DOC_NAME`).

**Gaps:**

- Listings skip links and special files without saying so; only an export
  reports them.

### 3. Every file stays usable

A file Worktable can't read, version or preview (an unknown type, over a limit,
damaged) still lists, opens as a card, downloads, and says what's missing and
why, to people and to agents. A type Worktable doesn't know is a plain file. No
single file can make a Space fail to open.

**Why:** a file that can't be opened or taken out is lost, even if its bytes are
still on disk.

**Enforced in:** `file-limits.ts` (`fileNoHistory`, decided from the size on
disk without reading the file), `document-page-service.ts`,
`mcp/dispatcher.ts` (`fileOverVersionLimit`), `apps/web/src/components/file-page.tsx`.

**Proved by:**

- `routes-documents.test.ts` "keeps a version when a file with history changes
  on disk": a file over 64 MiB still lists, says it has no history, downloads
  whole and by range, and a replace is refused with the reason.
- `mcp-documents.test.ts` "sends a file to a one-time upload link and reads it
  back from a download link": agents get `noHistory` with its message and a
  working download link.
- `mcp-documents.test.ts` "reads supported formats through one bounded inert
  projection": an invalid Doc reads as invalid instead of failing.
- `routes-documents.test.ts` "keeps a Doc overwritten with plain JSON as the
  same unreadable item, with its history": its page names the failed check,
  data that isn't Doc blocks or an unknown field.
- `document-catalog.test.ts` "keeps missing, newer, and unknown inventoried
  formats visible and inert".

An unreadable Doc's page names the check it failed: an unknown field by name,
or that its contents aren't Doc blocks (`document-page-service.ts`, read only
for that page and kept until the file changes). A file whose type has no
preview says so: "No preview for this file type". A PDF the viewer can't show
keeps its page, with a card that says why (password protected, or it couldn't
be loaded) and Download beside it.

**Gaps:**

- Downloading an unreadable Doc's source is for the owner only and stops at
  64 MiB.
- The file page's "Too large to preview" state has no test; "Couldn't load
  preview" is tested for a PDF only (`apps/web/e2e/pdf-viewer.browser.ts`).

### 4. Editors keep what they don't show

An editor may open a file only if opening and closing it without an edit leaves
the bytes identical, and an edit keeps everything outside it. Where an editor
can't promise that, it opens read-only, or says so before the first save, which
becomes a new version with the original kept. A file is a Doc only if it passes
that Doc format's full check; otherwise it's a plain file.

**Why:** a shell agent's `data.json` once opened in the Doc editor, and the first
edit saved it as empty paragraphs.

**Enforced in:** `rich-text-blocks.ts` (the Doc block check), `doc-source-kind.ts`
and `json-source-kind.ts` (whether a `.json` is a Doc), `yjs-manager.ts`,
`blocknote.ts`.

**Proved by:**

- `yjs-manager.test.ts` "opening a legacy doc with id-less blocks records no
  version": opening and closing leaves the file byte for byte, though the editor
  gives the blocks ids in memory.
- `yjs-manager.test.ts` "normalizes a legacy Mermaid code block in memory and
  persists it only after an edit".
- `yjs-manager.test.ts` "never opens or rewrites a read-only Markdown document".
- `document-format-registry.test.ts` "takes JSON as a rich-text Doc only when it
  holds Doc blocks".
- `routes-documents.test.ts` "keeps a Doc overwritten with plain JSON as the
  same unreadable item, with its history": the editor refuses it.

The Doc check refuses a block or table-cell field the editor doesn't know, so a
write holding one is refused by name and an existing Doc holding one is listed as
unreadable. Fields an earlier Worktable editor wrote, always at default values,
stay known (`EARLIER_BLOCK_PROPS`); the editor drops them on the next save,
which changes nothing the Doc shows.

**Gaps:** unknown style keys inside text are still accepted, since Worktable's
own writes never store them. An agent reading an unreadable Doc is told it
isn't Doc blocks, without the field that made it so.

### 5. What a file is doesn't change silently

Whether a file is a Doc or a plain file stays as it is when its bytes change.
Bytes that aren't a Doc written over a Doc leave the same item, marked
unreadable, with its history. A plain-file `.json` stays a plain file when Doc
blocks are later written into it. An `.html` from outside is a plain file with a
static preview unless Worktable made it or a person chooses Open as HTML Doc;
that choice is recorded and travels with export. Changing kind never converts
content, loses history or grants new abilities.

**Why:** an item that turns into something else changes what can run and what
an edit does, without anyone deciding it.

**Enforced in:** `doc-source-kind.ts`, `source-kind-records.ts` (each item's
recorded kind), `document-write-service.ts` (`openFileAsHtmlDoc`),
`document-catalog.ts`.

**Proved by:**

- `routes-documents.test.ts` "keeps a Doc overwritten with plain JSON as the
  same unreadable item, with its history".
- `routes-documents.test.ts` "keeps HTML that was there an HTML Doc, and takes
  HTML added later as a file a person can open": agents can't open a file as an
  HTML Doc, and a kept `.json` stays a file.
- `routes-documents.test.ts` "uploads, serves and replaces files, keeping each
  version": a kept file stays a file whatever is written into it.
- `workspace-transfer-v2.test.ts` "keeps a file opened as an HTML Doc one
  through export and restore".
- `document-filesystem-coordinator.test.ts` "dispatches a changed .json or
  .html as what it is, a plain file by its whole name".

### 6. Identity survives

A file keeps its identity, and with it its history, comments, links and Used in,
across rename, move, replace, archive, restore and a change of kind. Only Delete
ends it. A new file at a deleted file's path doesn't inherit it.

Moving one Doc or file to another Space keeps its identity, history, comments,
state and share links. Its history and data are written to the new Space
before anything there names them, every kept file hard-linked rather than
copied, so the move costs as many versions as it has, not their size.
Versions kept by path from before the storage upgrade are written again in
the new Space, since each names its Space and path. Open comment requests
stay open in Pending through the move. The old
Space keeps a forward at its old path (`doc-departures.json`), read only when
a lookup there misses: the old address leads to the Doc for someone who can
read the new Space, and is plain not found for anyone else. For 30 days no
other Doc moved from a Space takes the path; a new Doc made there does, and
the forward stops applying there, as a name freed by a move within a Space is
free at once. Folders, archived Docs (their archive is kept in their Space),
Docs with sub-Docs or files under them, and HTML Docs that use Records don't
move between Spaces yet. Share links that open Records end, as do links whose
maker can't open the new Space.

A move or rename onto a path another document holds is refused, and the
refusal says when that document is archived, since an archived one is out of
sight.

**Why:** comments, links and history belong to the thing, not to its current
name.

**Enforced in:** `document-inventory.ts`, `document-lifecycle-journal.ts`,
`document-write-service.ts`, `deleted-items.ts`, `document-space-move.ts` and
`document-space-move-records.ts` (between Spaces), `doc-departures.ts`,
`document-occupant.ts` (what holds a path, and whether it's archived).

**Proved by:**

- `routes-documents.test.ts` "moves, archives, restores and deletes a plain
  file once files are on": one identity through move, archive and restore; a new
  file at the deleted path has a new identity and none of its history.
- `document-format-conformance.test.ts` "gives a registered writable format
  fenced CRUD and exact versions".
- `doc-rename.test.ts` "gives MCP the same annotation-aware rename lifecycle as
  REST".
- `document-identity-admission.test.ts` "keeps imported HTML identity and
  history through archive, move, and external deletion".
- `deleted-items.test.ts` "take their live editing state with them".
- `routes-documents.test.ts` "takes its history, comments and share links
  along, and forwards its old address": a Doc moved to another Space keeps its
  id, versions, comment and view link, its old address names where it went,
  and it moves back; an archived Doc stays, and a refusal names an archived
  Doc that holds the path.
- `document-lifecycle-journal.test.ts` "moves a document to another Space all
  or nothing, whichever step a crash interrupts".

**Gaps:**

- Archiving a Doc ends its share links for good, so restoring it doesn't
  bring them back.
- A move between Spaces doesn't rewrite links, since no link can point into
  another Space. Links and Record fields in the old Space that pointed at the
  Doc, and the Doc's own links and images into the old Space, stop resolving;
  the move reports them, up to ten of each. Older versions that showed files
  from the old Space don't show them.

## Knowing what a file is

### 7. One contract says what a file is, everywhere

Every surface asks the same file-type table, keyed by name with one case rule.
Where a surface treats a type differently on purpose, the table says so and
why; a difference it doesn't record is a bug. The name nominates a type;
content can only narrow it (a would-be Doc becomes a plain file), never widen it
or allow anything to run.

Audio and video use the `media` page policy. A private player can offer
MP3, WAV, M4A, Ogg (including `.opus`), FLAC, MP4, WebM, MOV and MKV. The
browser decides which codecs it can play. A filename alone never authorizes
playback. Ordinary downloads, public pages, previews for agents and text
extraction retain their own policies.

**Why:** when the app, the agent tools and shared pages disagree about a file,
each surface's behaviour is a surprise.

**Enforced in:** `packages/types/src/file-types.ts` (`fileTypeFor`: the base
name, A to Z folded, no other Unicode folding), `packages/types/src/file-type-notes.ts`,
`doc-source-kind.ts`, `file-media.ts`.

**Proved by:**

- `packages/types/src/file-types.test.ts` "decides by the base name under one
  case rule", "records why wherever surfaces disagree, and nowhere else" and
  "gives every type a policy on every surface, and every surface a default".
- `document-format-registry.test.ts` "normalizes extensions and resolves
  filenames deterministically": a Kelvin sign doesn't stand for "k".
- `document-format-registry.test.ts` "takes JSON as a rich-text Doc only when it
  holds Doc blocks".
- `routes-documents.test.ts` "keeps HTML that was there an HTML Doc, and takes
  HTML added later as a file a person can open".

The Doc format registry matches names under the same rule
(`document-format-registry.ts` uses the table's `foldFileName`).

Parts of Worktable on different versions are decided by
[rule 17](#17-the-previous-release-opens-what-this-one-wrote).

## Writes and versions

### 8. Writes are whole, and replaces are checked

A write through Worktable either becomes the current version completely or
leaves the previous one intact; an interrupted write never shows. Every replace
through Worktable names the revision it's based on: a stale one is refused as a
conflict (409 `REVISION_CHANGED`, with the current revision) and a missing one
as missing (428 `REVISION_REQUIRED`), never a silent overwrite. Replace Anyway
(`replace=current`) is for people only. Changes on disk aren't checked: the last
write wins, and what Worktable records of it is listed under [Words](#words). It
never claims versions it didn't see. Old versions are kept as the history policy says.

**Why:** an agent and a person editing the same file shouldn't lose each other's
work without knowing it.

**Enforced in:** `file-uploads.ts` (`FileReplaceRefused`), `staged-file.ts`
(uploads stream to a staged file and publish whole), `routes/documents.ts`
(`If-Match`), `routes/widgets.ts` (HTML Doc replace and restore), `routes/docs.ts` and
`store.ts` (Doc restore),
`mcp/dispatcher.ts` (`worktable_files_write`), `file-change-recorder.ts`
(changes on disk, once they settle).

**Proved by:**

- `routes-documents.test.ts` "uploads, serves and replaces files, keeping each
  version": stale, missing and agent Replace Anyway are each refused, and Upload
  New Version from a stale page keeps the agent's newer version.
- `routes-documents.test.ts` "streams an upload to disk as it arrives, and saves
  only a whole one": a cut-off replace leaves the current version and nothing
  staged.
- `mcp-documents.test.ts` "asks for the revision a replace is based on, on the
  preview surface too".
- `mcp-documents.test.ts` "sends a file to a one-time upload link and reads it
  back from a download link": upload links need a revision, and a stale one is
  refused.
- `linked-ingress.test.ts` "carries a file link in pieces: an upload saved after
  its last piece, and a download piece by piece".
- `routes-documents.test.ts` "keeps a version when a file with history changes
  on disk": a kept file's change becomes a version, a new file dropped on disk
  records nothing, and a file over 64 MiB is marked as having no history.
- `document-format-conformance.test.ts` "gives a registered writable format
  fenced CRUD and exact versions": a Doc changed on disk is kept as a recovery
  point before the next write.
- `routes-docs.test.ts` "replaces an existing doc only from the revision it
  read": a whole-Doc replace with no revision gets 428 and a stale one 409.
- `widget-versions.test.ts` "restores a version round-trip including
  permissions, bypassing the validation gate": restoring an HTML Doc version
  with no revision gets 428 and a stale one 409.
- `routes-docs.test.ts` "restores only versions owned by the active Doc
  generation": restoring a Doc version with no revision gets 428 and a stale
  one 409 with the current revision; the page's revision holds, as does a
  save the restorer's own editing room made since. The check runs under the
  namespace lock once open editors have saved, so no write lands between it
  and the restore. In the app, a changed Doc or HTML Doc asks before
  restoring (`version-history.browser.ts`).

**Gaps:**

- No test covers a ChatGPT attachment replace.

### 9. A revision is one state

Anything said to come from a revision (a download, a range, a Link piece, a
preview, a history read) comes from exactly those bytes, or says it's
unavailable. Nothing mixes revisions: a file replaced during a transfer fails
the transfer or restarts it.

Every playback range names the stamp the page opened, an immutable thread
attachment, or a kept document generation and its content hash. A changed
stamp returns 409, even on HEAD. A kept recording must still belong to the
file the caller can read and match the generation's hash. An old Doc first
selects its embed as of the Doc's save time. A missing version never falls
through to today's recording.

**Why:** a download stitched from two versions is a corrupt file that looks
fine.

**Enforced in:** `file-revision.ts`, `file-response.ts` (ETags, ranges,
`If-Range`), `linked-file-links.ts` (Link pieces pinned to one revision),
`file-history.ts`.

**Proved by:**

- `routes-documents.test.ts` "serves ranges of a file, streamed at one revision
  without holding its Space": ranges, `If-Range`, and a file changed mid-stream
  fails the transfer.
- `routes-documents.test.ts` "gives two same-size writes in one clock tick their
  own ETags".
- `routes-documents.test.ts` "serves a file as it was at an earlier moment, for
  an old Doc version".
- `linked-ingress.test.ts` "carries a file link in pieces: an upload saved after
  its last piece, and a download piece by piece".
- `mcp-document-previews.test.ts` "keeps HTML saved when preview runtime is
  unavailable and fences standalone captures to the source revision".
- `mcp-document-previews.test.ts` "shows agents a PDF's page and an image
  scaled down, on the preview surface, and says why a file has no preview": a
  file that changes while its page is drawn fails the preview.

**Gaps:** a Records import from a CSV reads the file again without its
revision, so the proposal and the import can see different bytes
(`records-import.ts`). Restoring a Doc copies at most 50 earlier images or
256 MiB; past that, images stay current (`file-history.ts`).

### 10. Every version says who made it

Writes through Worktable record the signed-in person or agent. A version made
from a change on disk, which only a plain file Worktable keeps gets, is marked
as made on disk (`createdBy: "external"`, `source: "filesystem"`).
A name written inside a file is display text, not authorship.

**Why:** history is only useful if it says who changed what.

**Enforced in:** `routes/documents.ts` (`documentWriteAttribution`),
`routes/file-links.ts` (a link writes as the agent that made it), `auth.ts`,
`document-write-service.ts` (`recordExternalFileChanges`).

**Proved by:**

- `routes-documents.test.ts` "keeps a version when a file with history changes
  on disk": the change on disk is recorded as made on disk.
- `bridge-e2e.test.ts` "runs the exact unpacked child with tool parity and
  authenticated write attribution": an agent's Doc write records its token.

## What Worktable derives

### 11. Derived output is replaceable, honest and private

Text, previews, facts and indexes are never the only copy of anything; losing
them loses no work. Each names the revision it came from and whether it's
complete. It's read only with current access to the file. Deletion or revoked
access stops it at once.

**Why:** derived output outlives its source by accident unless every path
checks, and stale output presented as current misleads.

**Enforced in:** `share-images.ts` (shared-page images keyed by content hash),
`document-preview-service.ts` and `html-preview.ts` (source revision and
`partial` status), `routes/file-links.ts` (access checked when a link is used),
`document-write-service.ts` (deletion), `item-pictures.ts` (a pinned item's
picture: its address names the version it is of, a version the item is no
longer at has none, it is read with the Space's access, and nothing is kept
on the server).

**Proved by:**

- `share-links-store.test.ts` "shows the images a shared Doc embeds from its
  Space, and a changed image at once".
- `share-links-store.test.ts` "opens several links to one document on their
  own, and revoking one leaves the rest": a Doc deleted mid-render answers 404.
- `deleted-items.test.ts` "take their live editing state with them".
- `activity.test.ts` "tells people who did what, newest first, without
  repeating itself": a deleted Doc's comment words leave the history on disk,
  an older path-only line's too, and a new Doc at the same path shows only its
  own.
- `routes-documents.test.ts` "names the Docs that use a file on the file's
  page": a deleted Doc leaves Used in.
- `search-excerpt.test.ts` "answers within its time budget while the index
  builds, then completes": a Doc deleted while a sync stalls isn't found.
- `doc-referrers.test.ts` "finds records by their document fields and HTML
  Docs by the docs they open": a deleted record leaves at once.
- `activity.test.ts` "tells people who did what, newest first, without
  repeating itself": a deleted Doc's comment lines lose their words.
- `html-preview.test.ts` "captures live data, diagnoses forbidden on-load writes
  and bad assets, and bounds unsettled/static HTML".

Contents and pictures derived from files are kept in the derived store
(`derived-store.ts`), one SQLite file per workspace in app data, never
backed up or exported. Each output is keyed by the item's identity, the
content hash of the version it was made from, its variant and its maker's
version, so output from another version or an older reader never answers. A
reader's refusal or failure is kept too. The store has no address of its
own: a read starts from an item its caller resolved with its access check,
so a deleted item's output can't be read from that moment. The sweep
(`derived-sweep.ts`) removes it a moment after its Space's documents change,
deletes made on disk included, and for every Space with kept output after
start. Proved by `derived-store.test.ts` "keeps a reader's output for one
version and reads it back a page of lines at a time" and "removes what was
derived from a file once the file is gone, deleted on disk included".

A search that answers before its index sync finishes checks each Doc hit
against the Space's catalog snapshot, so a deleted Doc's excerpt never shows
(`search-index.ts`). A record deleted or archived leaves the Docs it pointed
at as the store says so (`doc-referrers.ts`). A comment's event in Activity
names its Doc's id. Deleting a Doc erases what its comments said from the
stored history, keeping each line, once the delete commits
(`document-data-lifecycle-v2.ts`), and a deleted Space's when it leaves the
folder (`deleted-items.ts`); the feed shows a comment's words only with that
same Doc (`activity-feed.ts`). An older event with only a path goes with the
Doc deleted at that path.

**Gaps:** a Doc deleted on disk, outside Worktable, or in a workspace on the
older document storage, keeps its comments' words in the stored history; the
feed hides them, but an older event with only a path shows again for a new
Doc at that path. No test uses a download link
after its maker lost access to the Space.

## Safety

### 12. File content is data, never authority

Opening, previewing or extracting a file gives its content no access to the
Worktable, the network, credentials or anyone's agents; text inside a file is
never an instruction. Simple text formats are parsed within stated limits.
Container, binary and scriptable formats are parsed in isolation, with limits on
size, entries, depth, time, memory and output, and each parser can be switched
off without blocking storage or download. Files are served with explicit types,
`nosniff` and a sandbox.

**Why:** anyone can put a file in a Space, including a file written to attack
whoever opens it.

**Enforced in:** `file-response.ts` (CSP sandbox, `nosniff`, inline only where
the type table allows), `packages/types/src/file-types.ts`,
`apps/web/src/components/file-page.tsx` (an outside `.html` shows in a
`sandbox=""` frame), `records-import.ts` (row and column limits).

**Proved by:**

- `routes-documents.test.ts` "uploads, serves and replaces files, keeping each
  version": `nosniff`, the sandbox policy, and which types are served inline.
- `routes-documents.test.ts` "keeps HTML that was there an HTML Doc, and takes
  HTML added later as a file a person can open": an outside `.html` is served
  under the sandbox policy.
- `mcp-documents.test.ts` "reads supported formats through one bounded inert
  projection": scripts and styles in a file never surface or run.
- `mcp-document-previews.test.ts` "shows agents a PDF's page and an image
  scaled down, on the preview surface, and says why a file has no preview": a
  password, damage and a size past the limits each end in a reason, never a
  picture.

The one binary format Worktable decodes for agents is AVIF: the sandboxed preview browser converts it to PNG, with no network,
within 15 seconds, for a file up to 5 MiB whose container declares pictures up
to 8192 pixels a side and 40 million pixels (read from its box headers before
anything decodes it), and a PNG up to 5 MiB (`agent-image-conversion.ts`).
Past any limit, or with `WORKTABLE_AGENT_IMAGE_CONVERSION=off`, the agent gets
the file's bytes as before.

Pictures of files are drawn in the same sandboxed browser, for agents on the
MCP preview surface and for pinned tiles (`file-pictures.ts`,
`item-pictures.ts`): an image scaled down, and one page of
a PDF, which pdf.js parses there with no network, no workers, a PDF's scripts
and forms off, and 30 seconds at most. The page is handed the file's bytes at
one revision, at most 1 MiB at a time as it asks, never a path or a link. An
image up to 32 MiB is decoded only when its header declares at most 8192
pixels a side and 40 million pixels, which holds for the images inside a PDF
too; the server reads that header alone, at most 1 MiB, and never the image
whole. A picture is at most 4 million pixels and 4 MiB, drawn smaller when
it would pass either. `WORKTABLE_PICTURES_PDF=off` and
`WORKTABLE_PICTURES_IMAGE=off` turn each off. A file with no picture says why
and still reads and downloads. Pictures for tiles wait in the browser's
background lane: they run only when no other job waits, and never take a
place in its queue.

With **Audio and video** on in Settings → Labs, or `WORKTABLE_VIEWER_MEDIA=on`,
a signed-in app page uses native audio and
video elements, like its native images. Each request checks the session, team
member and access to the Space, draft or posted attachment. The playback route
checks the file policy, size and container signature before serving an explicit
media type. It keeps the attachment disposition, sandbox, same-origin resource
policy and `nosniff`, and forbids caching. It issues no bearer links. The app
doesn't hand playlists or remote Doc links to this player. A signature is a
format check, not proof that every decoder is safe. Verify the browser and
hosted transport before enabling this pilot. Removing the flag disables new
requests. It cannot recall bytes already buffered by the browser.

A PDF is parsed for people in the browser,
never on the server and never in the app's own page. pdf.js runs inside a
viewer frame: a document served with `sandbox allow-scripts`, so it has no
origin, and a policy that lets it fetch, frame, submit and navigate to
nothing. The frame is one self-contained document, with its code allowed by
hash (`apps/web/viewer-frames.ts` builds it, `viewer-frames.ts` serves it).
The app's page fetches the file at one version and hands the frame the bytes
it asks for, inside that file only, over a channel the frame document opens in
its handshake. The handshake names a one-time secret the page put in the frame
address's fragment, so only the document the page loaded there gets the file,
and nothing reaches a document the frame is navigated to later; and the viewer's own fonts and decoders by
plain name (`apps/web/src/components/viewer/viewer-frame.tsx`). Scripts inside
a PDF never run, forms can't be filled in, and a link out is opened by the
app's page, to the web or mail only. A password is asked for in the app's
page and kept only for that open. The pictures of pages beside the file are
drawn in the frame from the open file and never stored. A PDF a Doc embeds is a card that opens the same viewer full screen. Its limits: a file up to 64 MiB, images
up to 64 megapixels, and 30 seconds to show the first page; past any of them
the page shows the card. `WORKTABLE_VIEWER_PDF=off` turns the viewer off, and
PDFs go back to a card with Download. Another viewer of a parsed format uses
the same frame, host and messages (`viewer-frame-protocol.ts`).

- `apps/web/e2e/pdf-viewer.browser.ts` "a PDF opens and reads on its page,
  inside a frame that can reach nothing": the frame has no origin, cookies,
  storage, API or network, and can't read its parent.
- `apps/web/viewer-frames.test.ts` "is one document that loads nothing, under
  a policy that lets it reach nothing".
- `viewer-frames.test.ts` "sends a frame only under the policy that takes its
  origin away", "serves a viewer's own files by plain name, and nothing beside
  them" and "turns a viewer off without a release".
- `apps/web/src/lib/viewer-frame-protocol.test.ts`: what a frame may ask for.

Files parsed for their contents (PDF, Office) are parsed in the contents
lane (`contents-lane.ts`): one job at a time, in a worker process started
from the server's own executable (`server-entry.ts`, `contents-worker.ts`),
which loads only its readers. The worker gets the file's bytes on its input
and nothing else: no environment, no path or link, and an empty working
folder. It is killed past 60 seconds, 1 GiB of memory or 16 MiB of output,
and the job says why. `WORKTABLE_CONTENTS_<READER>=off` turns a reader off;
the file still lists and downloads. Proved by `contents-lane.test.ts` "stops
a reader that hangs, grows too large or writes too much, and says why" and
"gives a reader the file's bytes and nothing else, and returns what it read".

The PDF reader (`pdf-contents-reader.ts`) runs there, from the file's bytes
alone. pdf.js opens the file and reads each page's text, with eval off and
a PDF's scripts, forms and attachments never run or read; pdf-inspector
(Rust as WebAssembly) reads the same pages as Markdown that keeps headings
and tables. A page it marks, whose Markdown holds the first words pdf.js
read there, uses its Markdown; any other page keeps pdf.js's text. What
pdf.js asks for besides the file (character maps, fonts, decoders) comes
from the bundle, never a path or the network. An encrypted or damaged PDF is refused with the reason, and a page
that is only a picture is named, since Worktable reads no text from
pictures. At most 5,000 pages are read. Proved by `pdf-contents-reader.test.ts`
"refuses an encrypted or damaged PDF with the reason, never reads it as
empty" and "names a page that is only a picture, keeps text pages beside it,
and says nothing of an empty page".

**Gaps:** no test covers the web page's `sandbox=""` frame for an outside
`.html`. The PDF reader runs both engines in one worker, so a PDF large
enough to need most of the memory limit for one can be stopped for memory.
The PDF viewer is tested in Chromium only by the required checks.

## Cost

### 13. Cost doesn't grow with file size where it needn't

Memory per transfer stays bounded whatever the file's size: large files stream,
with ranges. Lists read no file content. A hash is computed once per version and
reused. Long transfers never hold a lock that other work waits on. Slow work is
bounded and cancellable, and shows as pending until it's ready.

Opening a page or scrolling past an embed does not request media. Play and
a deliberate jump to a time are loading intents. A current range reads a
12-byte signature and streams from a revision-checked handle. Its validator
comes from the stamp, without a whole-file hash. Historical ranges keep the
hash check before playback starts, including when a browser requests the
entire file. Resolving a durable time link or comment may hash the file
on demand outside the write lock. Current playback works above the 64 MiB
history limit.

For a new oversized file, the browser sends 4 MiB parts in order. A retry
of the last part must have identical bytes and returns the same receipt,
including after publication. One retry can wait for a save in progress.
The open tab gives each part five minutes including its response and
retries. It retries immediately when back online. Every part checks
edit access. An upload belongs to the workspace, Space, path and member
who started it. Worktable stages at most four active uploads per process.
It publishes a closed file under a free name after rechecking storage.
A cross-volume copy finishes before the Space write lock. Cancel stops
the active read and holds the slot until the stage is discarded. An idle
upload, including a stalled body, expires after ten minutes. Restarting
the server ends the upload.

**Why:** one large file shouldn't slow everyone else's Worktable.

**Enforced in:** `file-revision.ts` (256 KiB chunks, read outside the Space
lock, hashes kept per revision), `staged-file.ts` and `file-uploads.ts`
(uploads stream to disk, one chunk in memory), `file-limits.ts`.

**Proved by:**

- `routes-documents.test.ts` "serves ranges of a file, streamed at one revision
  without holding its Space": a 304 without opening the file, and a write
  succeeds while a download streams.
- `routes-documents.test.ts` "streams an upload to disk as it arrives, and saves
  only a whole one".
- `routes-documents.test.ts` "publishes large uploads once, only after the
  last part, and seeks without history" covers cancellation, replay, a
  concurrent name collision and reading the final bytes.
- `routes-documents.test.ts` "keeps a version when a file with history changes
  on disk": a file past 64 MiB moves, and its move names no revision.
- `mcp-documents.test.ts` "sends a file to a one-time upload link and reads it
  back from a download link": a 1.5 MB binary read comes by link with the
  revision a replace is based on.
- `mcp-documents.test.ts` "reads a text file of any size a page of lines at a
  time, on the preview surface": a 2.8 MB log pages from its first line to its
  last.
- `workspace-snapshot.test.ts` "hashes only files whose identity changed since
  the last capture".
- `perf-smoke` file reads and stats per request, in
  `scripts/perf/smoke-budgets.json`. See [Keep Worktable fast](performance.md).

An agent's read of a file that comes by link alone, a binary file over 1 MiB,
is decided from its name and size and hashed a chunk at a time for its
revision, never held whole (`mcp/file-results.ts` `fileReadsAs`). On the MCP
preview surface, a text, code or table file reads as its contents, a page of
lines at a time, at any size up to 64 MiB: the file is read at one revision a
chunk at a time, and only the page's lines are kept, at most 32 KiB of them
(`file-contents.ts`). Moving a
plain file names its new revision from a chunked hash after the Space's lock
is released, and a file past 64 MiB moves without being read. Restoring a
plain file's version copies it from where it is kept to a staged file, a chunk
at a time, checked against the hash its version recorded.

On the MCP preview surface, a posted binary attachment over 1 MiB can
also return a ten-minute download link. Each request checks the issuing
identity's access to the thread and the attachment revision. An explicit
offset, including zero, requests chunks. Connections without links and
the released tool keep their existing response. The player does no
transcription or analysis for agents.

**Gaps:**

- Where an agent gets no download link (a local stdio connection), a binary
  read still comes back whole as base64, up to 64 MiB.
- Bun 1.3 drops `Content-Length` from streamed GETs. HEAD reports the
  full size and ranges retain `Content-Range`. For playback GETs the server
  also sends `X-Worktable-Media-Length` with the exact body length. The
  development proxy removes that header and restores `Content-Length` after
  dechunking the uncompressed body. On upstream failure it ends the stream.
  Direct servers still use chunked framing. Verify seeking on each deployed
  path before enabling playback, especially in WebKit.
- No test shows that listing opens no file; only the perf budget does.

### 14. Storage is accounted, bounded and recoverable

The limit counts people's files: their Docs, files, Records and threads,
the workspace folder outside history (`filesBytes`), as Settings shows it.
Version history, deleted items and derived output don't count toward it, by
decision (Plan 22a item 12): they live under a total limit of 2.5 times the
limit (`storageTotalLimitBytes`, `STORAGE_CEILING_RATIO`), room for the files,
the history copy of each file's current version, and an allowance of half
the limit for older history, deleted items and indexes. Transfers in progress
(uploads being received, export packages and import staging) are temporary
and count toward neither, so disk use can briefly exceed both. Writes through
Worktable can't pass either; each says how many of its bytes are people's
files. Writes on disk are counted. A write past the limit for files is refused
at once, since removing history can't make room for files. At the total limit
the oldest history is pruned first, visibly. With the files past about 83% of
the limit and most of them replaced, the versions replaces must keep can fill
the history allowance; a replace is then refused as "close to" the limit,
where Settings already says so. Pruning never removes
an item's current version or the version that one replaced, so the last
change to anything can be undone; a replace that would need the version it
replaces gone is refused instead. A write is refused (507 `STORAGE_LIMIT`)
when it couldn't fit even if all prunable history went, in which case nothing
is pruned for it, or when pruning can't make room within a few seconds. A
person typing in a Doc keeps saving at the limit, counted but never refused. A
person's drawing saves may go past the limit by 5% of it, at most 64 MiB
(`storageGraceBytes`), so nobody loses a stroke when the Worktable fills; past
that they are refused like any write. At its limit a Worktable
still opens, reads, deletes and exports. On the MCP preview surface,
`worktable_state` tells an agent once the Worktable has used 80% of its
limit, and a file's versions say how many older ones were removed at the
limit, as Settings and the History panel tell a person. What people delete
leaves the backed-up folder at once and is removed after the history window.

The default limit is 2 GiB of files (`PROVEN_WORKTABLE_BYTES` in
`worktable-size.ts`). An export holds up to the total limit, 2.5 times
that (`EXPORT_CONTENT_RATIO`), plus 256 MiB (`EXPORT_HEADROOM_BYTES`): room
for what a person's drawing saves may add past the limit, the offline viewer
and ZIP headers, so a Worktable within its limits always exports with all
its history. Pruning keeps history within the total, so a Worktable of small
files with large old versions can hold nearly all of it as history; a full
one of uploaded files packs at about 1.5 times the limit, since the history
copy of a file's current version is stored once (package version 3). Past
4 GiB a package is ZIP64.
`WORKTABLE_STORAGE_LIMIT_BYTES` sets another; outside Cloud it is capped at
2 GiB. On Cloud, the plan's limit (`CLOUD_PLANS[plan].storageBytes`) comes
with every request the gateway admits, in the billing header's
`storageLimitBytes`, so a plan change applies on the next request, as the
people limit does (`notePlanStorage` in `hosted-billing.ts`; only with the
gateway's secret, so not from `/health`). The Worktable takes no more than the
proven size whatever it is sent, and every plan has that size until a larger
one is proven.

A lower limit never removes history (Plan 22a rule 13). When the limit goes
down, whether from a smaller plan, one that lapsed or a wrong setting, the
Worktable may keep what it holds: what it held in all then stays its total
limit until it fits the lower one again. Pruning keeps it within that, oldest
first, as at any limit but with no headroom, so nothing goes for the lower
limit itself. That figure doesn't follow use down: pruning frees whole
versions, a little more than a write needs, and following that would shed
history write by write. Its files meet the lower limit at once, so writes
that add files are refused until they fit. The total limit in force is
remembered in app data (`storage-pruned/<workspace>.kept.json`), so a limit
lowered while the server was stopped is noticed at start, before anything
is pruned.

**Why:** a Worktable that fills its disk, or grows past what its backup and
export can carry, can't be recovered.

**Enforced in:** `storage-usage.ts`, `storage-limit.ts`, `storage-pruning.ts`,
`deleted-items.ts`.

**Proved by:**

- `storage-limit.test.ts` "prunes deleted items first, then the oldest versions,
  enough for writes asking at once and no more".
- `storage-limit.test.ts` "admits restores and saved versions for what they
  keep, prunes a version once no restore holds it, and refuses when nothing is
  left": reads, a smaller replace and a delete still work at the limit.
- `storage-limit.test.ts` "leaves transfers out, counts a write on disk past the
  limit, and refuses the next new write".
- `storage-limit.test.ts` "refuses a write that doesn't fit from the first
  moment after start": before the first count, a write starts it at once and
  is refused, instead of going through uncounted.
- `storage-limit.test.ts` "keeps the version a replace supersedes, and lets a
  person keep drawing, at the limit": a replace prunes older history, never
  the version it replaced, and is refused when only that could make room; a
  person's drawing save is counted while an agent's is refused.
- `storage-usage.test.ts` "matches the disk through writes, a change on disk, a
  delete and an emptied trash".
- `deleted-items.test.ts` "move out of the workspace folder at once and are
  removed after the window".

**Gaps:**

- A write that needs room in the first seconds after start waits for the
  first count, up to 10 seconds; on a Worktable too large to count in that
  time, it goes through uncounted.
- Typing in a Doc has no bound past the limit: a person who keeps typing, or
  sends large edits through the editor connection, keeps adding bytes.
- Each file's current version is also kept as a history copy that pruning
  can't remove, so uploaded files take twice their size.
- The limit check doesn't cover annotations, Space metadata or pre-V2 HTML
  snapshots.
- No test covers a move or export at the limit.

## People and agents

### 15. Same file, same meaning

People and agents act on the same identities, revisions, permissions and bytes.
What they're shown may differ by interface, but it carries the same meaning and
says what's left out. What can be done with a file (view, contents, pictures,
compare, edit) is worked out for this file, revision, host and caller, each on
its own; one failing never takes the others down.

**Why:** an agent that sees a different file than its person makes changes the
person can't follow.

**Enforced in:** `document-catalog.ts`, `packages/types/src/file-types.ts`
(the agent policy beside the page policy), `file-limits.ts` (one no-history
reason for both), `mcp/file-results.ts`.

**Proved by:**

- `mcp-documents.test.ts` "sends a file to a one-time upload link and reads it
  back from a download link": the agent's bytes match the disk, and it gets the
  same no-history reason as the page.
- `routes-documents.test.ts` "keeps a version when a file with history changes
  on disk": the page's no-history reason.
- `mcp-document-previews.test.ts` "keeps HTML saved when preview runtime is
  unavailable and fences standalone captures to the source revision".
- `mcp-documents.test.ts` "reads code the type table doesn't list and a
  Dockerfile as text, and an AVIF as an image".
- `mcp-documents.test.ts` "reads a PDF's pages as contents, parsed once, and
  says when one is password protected": on the preview surface only.
- `file-contents.test.ts` "pages lines exactly as stored, however the bytes
  arrive" and "stops a page at its byte limit, and cuts only a line too long
  for any page".
- `mcp-documents.test.ts` "finds a line in a large log by exact text or
  regex, on the preview surface": the line number pages to that line, and a
  file too large or not text is skipped by name.
- `mcp-document-previews.test.ts` "shows agents a PDF's page and an image
  scaled down, on the preview surface, and says why a file has no preview":
  the picture names the revision it is of, and the released surface is as it
  was.

Code files the table knows (`.js`, `.ts`, `.css`) show as text on their page,
as agents read them. Plain text and logs are text to both; CSV and TSV are a
table to people and text to agents, which carries the same content. Source
code the table doesn't list (such as `.py` or `.go`) and a `Dockerfile` read
as text to agents, and an AVIF as a PNG they can see (`mcp/file-results.ts`).
On the MCP preview surface, a text, code or table file reads as contents: a
page of its lines, exactly as stored, with the lines it covers, how many the
file has, where the next page starts, and what it leaves out, such as a line
longer than a page, which is cut, or text that isn't UTF-8, which has no
contents. A PDF reads the same way: its pages, each starting with a mark
such as `<!-- Page 3 -->`, with an outline of the line each starts on and its
page count. It is parsed once per version in the contents lane and its
contents kept in the derived store: a moment after it is written, through
Worktable or on disk, and for every Space a minute after start
(`contents-background.ts`, which tells changed files by their source stamp
and parses one at a time behind anything someone waits for). A read that
would wait more than 20 seconds for a parse says the file is still being
read, and the parse goes on. A PDF that
is password protected, damaged, or that stopped its reader says so. The file
type table's contents surface names each type's reader.
An agent's exact or regex search there matches text files' lines too, with
the line numbers a page of contents uses; a file with more than 8 MiB of text
is listed as skipped rather than read (`doc-markdown-projection.ts`).
Also there, `worktable_files_render` gives an agent a picture of a plain file: one page of a PDF, with its page count, or an image
scaled down, which shows it an image too large to read as one. People see no
pictures of files yet.

A PDF is pages to people and bytes, or a download link, to agents: the type
table records the difference and why (`file-type-notes.ts`).

**Gaps:** a code type the table doesn't list, and a `Dockerfile`, is a card to
people but text to agents. Agents can't read a PDF's text yet. No test checks that the
HTTP API and agent tools report the same identity and revision for one file.

### 16. Everything can be taken out

A whole Worktable exports as its original files plus what carries identity,
history and relationships, at every size Worktable allows, without needing
support for any file type.

**Why:** people trust a place with their files when they can leave with all of
them.

**Enforced in:** `workspace-transfer-v2.ts`, `workspace-transfer-jobs.ts`,
`routes/workspace.ts` (a package downloads by range, under `If-Range` with
its hash, so a broken-off download resumes and never mixes two packages). A
package stores a history file once when its bytes match a file already in it
(package version 3, `sameAs`), so a file and the history copy of its current
version take its size once; importing recreates the copy and checks its hash.

**Proved by:**

- `routes-workspace.test.ts` "keeps a browser navigation alive until a
  deferred export downloads": a download resumes by range, a tag from
  another package gets the whole package, and a range past the end gets 416.
- `workspace-transfer-v2.test.ts` "creates a standard, independently browsable
  ZIP and round-trips content".
- `workspace-transfer-v2.test.ts` "keeps a file opened as an HTML Doc one
  through export and restore".
- `workspace-transfer-v2.test.ts` "supports all, none, age, and per-item history
  policies".
- `workspace-transfer-v2.test.ts` "stops ZIP generation at the archive ceiling
  and removes partial output".
- `workspace-transfer-v2.test.ts` "leaves links and special files out of a
  person's export, keeps hidden items, and refuses unsafe destinations".

**Gaps:** export stops at 2.25 GiB compressed and 8 GiB expanded. A
Worktable carried well past its limit, by typing in a Doc or by files written
on disk, may still not export with all its history; it exports with less. A
Cloud plan's limit, once Cloud passes one, isn't tied to the export cap yet.
The round trip at the limit is measured on a remote runner, not in a test.
Share links, visitor comments and private thread guest exchanges live in
app data, outside portable exports. Approved guest questions and their
attachments enter ordinary thread history and travel with it. A scoped
backup preserves private guest messages and files in the visitor store.
Restored guest invitations are closed. Passwords, browser grants and pending
review authority do not return with them.

## Versions side by side

### 17. The previous release opens what this one wrote

A Worktable that a release has used can still be opened and served by the
release before it. The older release may not understand something newer, and
then leaves it alone: it never refuses the Worktable over it, and never deletes
or rewrites it.

**Why:** an update that goes wrong has to be able to step back to the version
that worked. That only helps if the older version can run on what the newer
one left behind. Without this rule, the first start of a new release is a
one-way door for the whole Worktable.

A timed file comment remains an ordinary document comment. Its optional
`worktable.media` metadata records a schema version, integer milliseconds,
document ID, generation and content hash. Only the server writes this key.
The file page keeps its download card when playback is off. Existing comments
and their metadata stay in the annotation store. Enable
`WORKTABLE_MEDIA_MOMENTS=on` with playback only after the previous release
has preserved the metadata through edit, reply, export and restore. Turning
the switch off leaves existing comments and their locations intact.

**What it asks of a change:**

- **Readers ship first.** A new format, store or field that an older release
  would refuse goes out in two releases: one that can read it, then one that
  writes it.
- **Additions over version bumps.** Add a table, a file or an optional field
  the older release ignores. Raise a store's version only when the older
  release must not use it, and then by the two-release step above.
- **Work that cannot be undone waits.** Emptying deleted items, pruning history
  and one-way storage upgrades start only once the release has been confirmed
  as the one to keep.

**Where it bites today:** these refuse a version they do not know, so raising
one is a two-release change: the workspace layout
(`packages/types/src/workspace-layout.ts`), the team sign-in store
(`team-database.ts`) and the share links store (`share-links-store.ts`). The
search index and derived output are rebuilt on a mismatch and need no care.

**Tests:** `scripts/perf/step-back.ts`, run by the `step-back` workflow on
pull requests that change the server or the shared types. It starts this
build on a fresh Worktable, serves every screen and creates a Space, then
starts the latest stable release on the same folders and requires it to serve
the same screens and list the new Space.

**Gaps:**

- The check uses a Worktable without Teams, share links or visitor comments,
  so the stores that refuse an unknown version are not exercised by it yet.
- Nothing confirms a release as the one to keep, so work that cannot be undone
  still starts on the first run of a new release.
- One release back only. A Worktable that skips releases going forward has no
  matching promise going back.

## Moving a Worktable

### 18. Everything in app data says what it is

Everything Worktable keeps in the app folder, outside the workspace folder,
has one of four labels:

- **Worktable**: it belongs to the Worktable, and a move or rebuild carries
  it. Share links, Team sign-in, agent credentials and connections, visitor
  comments, Activity, read marks, settings.
- **Rebuildable**: it is derived from the Worktable and rebuilt on arrival.
  Editing state, the Records index, contents, pictures and search.
- **Deleted**: deleted items in their history window, kept out of every copy
  on purpose (rule 14).
- **Machine**: it belongs to this machine or install and stays behind.
  Release and update state, locks, logs, jobs, crash recovery for work under
  way, and the CLI's own files.

**Why:** a Worktable is only movable if what makes it that Worktable can be
told apart from what belongs to the computer it runs on. An unlabelled store
is one a move would silently leave behind.

**Enforced in:** `app-folder-stores.ts`, the one list of names directly under
the app folder, each with its label, how it is filed (per Worktable, or one
file shared by every Worktable on the machine) and what a Cloud backup
carries of it today. A sidecar named after a store (`config.json.bak`, a
temporary file during a write) belongs to that store.

**Proved by:** `app-folder-stores.test.ts` "knows what everything the server
and CLI keep in the app folder is": it reads every name the server and the
CLI put under the app folder and fails on one without a label, or on a label
for a name no code writes.

**Gaps:**

- A Cloud backup carries Team state, visitor comments, share links (one
  consistent copy of their store) and every store filed under the
  Worktable's own key (`worktable-store-backup.ts`), and a rebuild on another
  machine puts them back under the key it gets there. A link revoked after
  the last backup comes back with it. So do this Worktable's rows of the
  machine-wide files (agent credentials as hashes, agent connections, which
  app holds each credential), the owner's password and sign-in secret, and
  its own settings (spelling, history), never the machine's. A rebuild keeps
  people signed in and agents connected; an owner's restore to an earlier
  point retires every sign-in and credential, as before. An
  owner's restore in place keeps the stores it has. A person's export carries
  none of it.
- Credentials and agent connections are kept in files shared by every
  Worktable on the machine, one row per Worktable; carrying them means taking
  that Worktable's rows. The owner password and settings are one object for
  the whole machine: on Cloud that is the Worktable's, but on a computer that
  serves several Worktables they share it, and a move has no rule for that
  yet. Settings also mixes Worktable choices with machine ones (update checks,
  the public address).
- A revoked credential or link, a disconnected agent, a cancelled
  invitation or a removed member makes the next backup due at once
  (`backup-urgency.ts`), on a Cloud that reads that. If the machine dies
  before that backup lands, a rebuild brings the revoked thing back.
- The scan reads how the code names paths today. A store built some other
  way would slip past it.

## Record history

A Record's file holds its latest values. Every change made to a Record
through Worktable is also kept beside Doc versions: who made it, when, the
HTML Doc it was made through, and each field that really changed with the
value before and after. A write that leaves a Record as it is keeps nothing
and changes nothing, the Record's "updated by" and time included. One call
or import that changes many Records marks each of their changes with the same
id.

History is one small file per Record that has changed, at
`versions/<space>/records/<collection>/<record>.jsonl`, one line per change.
It is in the workspace folder, so backups and exports carry it, and it counts
as history, never toward the limit for files (rule 14). An export under a
bounded history policy takes each Record's history whole. It is kept as long
as Doc versions are, under the same setting: past the window, or beyond the
newest few under a count, changes go, and a Record's newest change always
stays, so it can say who last changed it and what that replaced. Reading a
Record or its collection never reads history; it is read when someone opens
it, a page of changes at a time, with older pages asked for from the last
change shown.

History is bounded however it is written. A value over 64 KiB is not kept:
its change says only that it was too large. One change stays within 256 KiB:
its largest values go first, then, when the names of its fields alone are too
much, which fields changed; an archive's reason is kept to 2,048 characters.
A Record's history stays within 1 MiB, its oldest changes going first, so a
read never loads more than that, and a history is only ever rewritten from
changes that were read whole. No part of a history's path may be a link:
history is written inside the workspace folder and nowhere else, and a change
that would follow a link is not kept. Each change
is admitted under the storage limit as history (rule 14); one that would pass
the total limit is not kept, and the Record's write stands.

**Why:** an agent that writes a field a person just changed leaves no trace of
what was there. History is how a person sees what an agent overwrote, and what
an undo would put back.

**Enforced in:** `record-history.ts` (the file, its lines and pruning),
`record-store.ts` (`createRecord`, `updateRecord`, `setRecordArchive`,
`deleteRecord`, `readRecordChanges`), `storage-limit.ts`
(`admitStorageWrite`), `version-retention.ts`
(`runRetentionSweep`), `workspace-transfer-v2.ts` (`classifyVersion`),
`routes/records.ts` (`GET .../history`).

**Proved by:**

- `record-history.test.ts` "keeps who changed what and what it replaced": an
  agent's draft, a person's change through a page, an agent writing over it,
  an archive with its reason and a restore; a repeated write adds nothing; a
  deleted Record's history goes with it.
- `record-history.test.ts` "marks the records one call changed, and holds
  history to the retention policy": a count keeps the newest few, an age
  window keeps a Record's newest change and removes what a Record that is gone
  left behind, a second pass removes nothing, and keeping everything walks
  nothing.
- `record-history.test.ts` "stays bounded: a value too large is not kept, and
  a history loses its oldest changes first": a history filled by large values
  stays within its size and keeps the newest, a read returns a page with the
  total, a reason far too long and a change to more fields than fit cost no
  earlier change, a history left far larger from outside still reads from its
  newest end and is left alone by the sweep, and a link in place of a
  collection's history folder keeps no change and writes nothing outside.
- `storage-limit.test.ts` "keeps no Record change that would pass the total
  limit, and still writes the Record".
- `workspace-transfer-v2.test.ts` "carries every Record's history whole under
  a bounded history policy".
- `activity.test.ts` "says what happened to records: one line a call, and
  nothing when nothing changed": an unchanged write leaves the Record as it
  was.

**Gaps:**

- A deleted Record is removed at once, and its history with it. It does not
  wait in deleted items for the history window as a deleted Doc does.
- A Record changed or deleted on disk keeps no change: the change is seen, as
  any file change is, but nothing says what it replaced.
- Making room at the storage limit doesn't remove Record history; only the
  history setting and each history's own size do. At the total limit a change
  is written without being kept.
- A value over 64 KiB can't be seen or put back from history.
- Agents read a Record's history, and archive a Record instead of deleting
  it, on the preview surface only: `worktable_records_query` with `recordId`
  and `history`, `worktable_records_update` with `archived`.
- On the preview surface an agent's update of one Record sends the
  `revision` it read: a fingerprint of the stored Record (`record-revision.ts`)
  that any change, on disk too, replaces. Each kept change records the
  revision it found and the one it left. The write is refused if a field it
  writes changed since; when the kept changes don't lead without a gap from
  the revision read to the Record as stored (a change on disk, one not kept at
  the storage limit, or older than history is kept), it is refused without
  naming the change. Pages and the app don't send one yet.
- On the preview surface `worktable_records_query` with `changedSince` returns
  the Records written after that time, each with up to ten of its kept
  changes since then.
- Keeping a change is best effort: if it fails after the Record is written,
  the write stands and the failure is logged.

## Hidden files

A file or Doc whose name starts with a dot, or that sits in a folder whose name
does, is hidden: it isn't listed, searched, shared or sent to agents, and
Worktable doesn't create or move anything there. Hidden items stay on disk and
go into exports and backups. The agent guidance says so.

Moving a folder takes its hidden items with it, as Finder or a shell does:
each hidden file, and each hidden folder whole, goes to the same place in the
new folder, byte for byte and still hidden, in the same move. A crash rolls
them back or forward with the folder's Docs. The move is refused when one
would land on something already there, when a name in the folder holds a
backslash, which Windows reads as a separator, or when something is mounted
in the folder. Links and special files stay
where they are. Moving one Doc or file doesn't touch hidden items beside it.

Deleting a folder takes everything in it: its Docs and files, and with them
its hidden items, links and special files, each as itself. A link is never
followed. They leave in the same delete, so a crash leaves the folder whole or
gone, and the folder is gone from disk. Files other Docs use stay when the
delete keeps them. Delete is permanent: what the folder held waits in deleted
items, outside backups and exports, until the history window ends (rule 14).
Emptying deleted items never crosses into another filesystem: an item that
holds one stays, logged, for an operator.
The delete is refused, naming the item, when something in the folder can't be
moved: a folder Worktable can't write, anything mounted inside (a bind mount
of the same disk included), or a name with a backslash. Deleting a whole
Space is refused the same way when something is mounted in it, or its folder
is a mount. A move or delete finds the folder on disk however its name's
case is written, and a delete that would lose a file it keeps rolls back.
Deleting one Doc or file doesn't touch hidden items beside it.

**Enforced in:** `document-format-registry.ts` (`isHiddenName`,
`pathIsHidden`), `document-adapters.ts` (discovery), `document-write-service.ts`
and `document-lifecycle-journal.ts` (creates and moves refused; a folder
move's plan carries hidden items, and a folder delete's plan takes the rest of
the folder), `store.ts` (`deleteSpace`), `deleted-items.ts` (into deleted
items, then gone). Listing,
search, sharing and agent tools all read the catalog, so they inherit it.

**Proved by:**

- `document-catalog.test.ts` "lists every visible file and Doc by its whole name
  once files are on": hidden Docs, and a stale inventory entry for one, aren't
  listed.
- `routes-documents.test.ts` "moves, archives, restores and deletes a plain
  file once files are on": a move into a hidden folder is refused.
- `workspace-snapshot.test.ts` "captures hidden items whole, and refuses
  in-workspace destinations, overwrites, and linked content".
- `routes-documents.test.ts` "moves mixed folders with common write authority,
  hidden items included": `.env`, `.git/HEAD` and a dot-named Doc arrive
  byte for byte, the listing is unchanged, and a link stays behind; a hidden
  new name is refused.
- `document-lifecycle-journal.test.ts` "recovers one all-or-nothing mixed
  folder generation": a crash before, during or after the hidden items move
  leaves them all in one folder.
- `routes-documents.test.ts` "deletes mixed folders with common write
  authority, files in them included": `.env`, `.git/HEAD`, a dot-named Doc and
  a link leave with the folder, byte for byte and the link as itself, and the
  folder is gone; a folder Worktable can't write refuses the delete by name.
- `document-lifecycle-journal.test.ts` "settles one mixed document folder
  atomically across compensation and committed recovery": after a crash at
  any point, the folder's contents are all in the folder or all deleted.
- `storage-usage.test.ts` "matches the disk through writes, a change on disk,
  a delete and an emptied trash": a deleted folder's hidden items count as
  deleted items until the window ends.
- `deleted-items.test.ts` "a crash mid-move leaves the store consistent, and
  the next pass finishes": a link and a FIFO reach deleted items on another
  disk.
- `deleted-items.test.ts` "move a deleted Space with its history, and clear
  what older versions left behind": a mount in the Space, or its folder being
  one, refuses the delete by name.

**Gaps:** a direct read by path of a symbolic link to a Doc still follows the
link.

## Agents

Agents learn these rules from the tools' descriptions and from
`worktable_guidance` topic `format_spec`. `format_spec` also says that hidden
files stay hidden, and that a write straight to disk is
last writer wins while a write through Worktable's tools with
`expectedRevision` is checked (`FILES_SPEC` in `mcp/format-spec.ts`). Any change to what agents receive is
an MCP change: hold it on the preview surface (`PREVIEW_CHANGES` in
`mcp/catalog.ts`, recorded in `mcp-tools.preview.json`) until agent directories
review it. See [Develop Worktable](development.md#generated-files). Moving a
file to another Space (`toSpaceId` on `worktable_files_update`) is held there,
with what it keeps and leaves behind (`FILES_SPACE_MOVE_SPEC`).

## Adding a file type

A new file type ships when it passes the tests for the guarantees it uses. A
text viewer needs rules 1, 3, 7, 12 and 15; raising a size limit also needs 13,
14 and 16. Add the type to `packages/types/src/file-types.ts` with a policy for
every surface, and write down any deliberate difference with its reason.
A type whose format has to be parsed to be shown, as a PDF's does, is shown
from a viewer frame (rule 12), never by a parser in the app's own page.
