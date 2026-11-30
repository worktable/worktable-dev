export const FORMAT_SPEC = `# Worktable format

Worktable has four durable primitives:

1. **Docs** are documents stored as markdown, BlockNote JSON, or Quickdraw drawing JSON and addressed by an extensionless path within a space.
2. **HTML docs** are self-contained pages stored as HTML files in a space's docs tree and addressed through the MCP by htmlId. Prefer HTML docs in Worktable for custom visual or interactive artifacts. Create them with worktable_html_write: a new .html written straight into the folder is a plain file, which never runs, until a person opens it as an HTML doc.
3. **Records** are independently addressable YAML items grouped into optional typed collections.
4. **Annotations** are comment or instruction threads attached to Docs, blocks, text ranges, or HTML docs.

Choose Docs when value lives in prose, reasoning, or a whole document; choose Drawing Docs for a freehand scratchpad, shapes, and spatial notes. Choose Records when items change separately or need validation, filtering, sorting, grouping, comparison, or automation. Choose HTML when custom presentation or interaction materially improves the work. Use Annotations for situated feedback and agent instructions.

Inside workspace content, identify Docs with decoded, extensionless paths without a leading slash, such as \`specs/doc-urls-for-agents\`. Markdown links use portable root-relative paths such as \`[Title](/specs/doc-urls-for-agents)\`; never persist an origin or \`/spaces/...\` application URL. External chat may use a returned \`urlToSendInChat\`.

Record schemas may use a \`document\` field for a same-space Doc. Store the same portable path form; \`many: true\` stores an array. Friendly input with a leading slash or \`.md\` suffix is normalized. A valid path may point to a missing or archived Doc.

Records are canonical shared data. HTML-local filters, drafts, preferences, and temporary selections belong in \`worktable.state\`; HTML that reads or writes Records needs explicit per-collection permissions.

## Drawing Docs (V2 document storage)

Drawing source is a strict JSON envelope saved as a .quickdraw file:

{"type":"worktable.quickdraw","version":1,"title":"Scratchpad","grid":"none","snapshot":{"document":{"store":{}}}}

grid is optional and controls the saved canvas background: "none", "lines", "ruled", "dots", "crosses", or "iso" (isometric). New drawings use "none". Drawings without grid open with dots. Preserve the existing grid value when editing raw source unless the user asks to change the background.

Prefer worktable_drawings_read to inspect drawings and their changes, and worktable_drawings_write to create, edit, undo or redo. Read worktable_guidance topic "drawings" for typed operations, attached connectors, previews, retry and targeted undo. For exact source control, create with worktable_files_write: spaceId, an extensionless path, format={"id":"worktable.quickdraw","sourceVersion":1}, lifetime, and source as a JSON string (encoding="utf8"). To edit raw source, read it with worktable_files_read and source: true, preserve the full envelope including existing records and grid, and replace it through worktable_files_write with expectedRevision set to the returned sourceRevision. A conflict requires rereading and reconciling; never blindly retry a replacement with a newer revision. These APIs require V2 storage.

snapshot.document.store maps each record's unique id to that record. All shapes have id, typeName="shape", type, x, y, rot (radians), z (stacking order), and props. For example, this complete freehand stroke can be added under the key "ink-1":

{"id":"ink-1","typeName":"shape","type":"draw","x":100,"y":100,"rot":0,"z":1,"props":{"color":"black","size":"m","pts":[0,0,0.5,20,30,0.7],"done":true,"isPen":true}}

Supported shape types and props:
- draw/highlight: color, size, pts (flat local x,y,pressure triples), optional done, isPen, dash.
- text: color, size, text, font; optional positive scale, positive w, autosize, align (start/middle/end).
- note: color, size, text, font; optional positive scale.
- line/arrow: color, size, dx, dy, dash; optional bend, startBinding and endBinding. Each binding is {shapeId,anchor}, where shapeId identifies an existing geo/image/text/note shape and anchor is top/right/bottom/left/center. Bound endpoints follow target changes in drawing tools and canvas; raw source replacements must supply consistent endpoint geometry.
- geo: color, size, positive w and h, geo (rectangle/ellipse/triangle/diamond/hexagon/star), dash, fill (none/semi/solid/pattern), font; optional label and labelSize.
- image: positive w and h, assetId referencing an asset record.

Colors: black, grey, light-violet, violet, blue, light-blue, yellow, orange, green, light-green, light-red, red. Sizes: s/m/l/xl. Fonts: draw/sans/serif/mono. Dash: draw/solid/dashed/dotted. Assets have only id, typeName="asset", positive w and h, and src as an embedded base64 PNG/JPEG/WebP/GIF data URL. Remote URLs and SVG are rejected. No extra properties are accepted. IDs must match store keys, be 1–200 characters, and cannot be __proto__, constructor, or prototype. Numbers must be finite and within ±10,000,000. Title is 1–200 nonblank characters, text/labels up to 50,000 characters, pts up to 300,000 numbers, total up to 5,000 records and 8 MiB UTF-8 source.

Typed text is searchable; freehand marks require a PNG preview or browser inspection to interpret. There is no OCR or live merging. Clean idle canvases refresh after external edits, retaining compatible local undo steps. Conflicting unsaved ink can be kept with Save a copy before Reload drawing. Each autosave retains a full source version under the Worktable's history retention policy, so embedded images can grow history quickly.
`

/** How files behave for an agent, added to the format spec. */
export const FILES_SPEC = `## Files and the folder

A file or Doc whose name starts with a dot, such as .env or .gitignore, or that sits in a folder whose name starts with one, is hidden. Hidden items stay hidden: they aren't listed, searched, shared or sent to agents, and Worktable doesn't create or move anything there.

With a shell you can also write straight into a Space's folder. Those writes are never blocked or checked: the last write wins. Worktable records settled changes on disk to a plain file it already keeps as versions marked as made on disk, and may merge quick successive changes into one. A new file written on disk has no history until Worktable keeps it, a file over 64 MiB keeps no new versions while it stays that large, and a Doc changed on disk gets no version of its own. To have a replace checked against the revision you read, so a newer change is refused rather than overwritten, write through worktable_files_write or worktable_docs_write with expectedRevision.`

/** Held on the preview surface with worktable_files_update's toSpaceId. */
export const FILES_SPACE_MOVE_SPEC = `Moving one Doc or file to another Space with worktable_files_update and toSpaceId keeps its identity, versions, comments and share links; it needs edit on both Spaces. Links don't follow it: links and Record fields in the old Space that pointed at it, and its own links and images into the old Space, stop resolving, and the result lists them. Reading it by its old path says where it went. A folder, an archived Doc, a Doc with files under it and an HTML Doc that uses Records don't move between Spaces.`
