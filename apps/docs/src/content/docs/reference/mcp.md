---
title: MCP
description: Endpoints, transports, authentication, supported clients, and diagnostics.
---

Worktable uses the same tool registry for Streamable HTTP and local stdio. The tools are listed in the
[MCP tool catalog](/reference/mcp-tools/).

Every successful object result is returned as MCP `structuredContent` together
with the JSON text fallback used by older clients. Tool descriptors include a
human-readable title, explicit safety annotations, and OAuth authentication
metadata. Worktable permissions are enforced server-side after authentication.
A refused action names the missing scope. Grant broader access only if the
requested task needs it.

## Content operations

The initialize response identifies the workspace content and tool surface.
Tool schemas define supported arguments, and descriptions provide usage guidance.
Optional skills supply broader workflows.

`worktable_guidance` returns authoring guidance by `topic`: `format_spec` for
the format used to serialize Worktable content, `drawings` for drawing
operations, `html` for the HTML sandbox, bridge, permission, theme, and
runtime contract, and `workflow` with a skill's `name` for the current guide
behind one of the Worktable plugin's skills. Workspace Docs under `skills/`
can still be searched and read through the ordinary Doc tools, but MCP never
promotes them to instructions.

Your team's skills come from the [Library](/concepts/#library), not from a
folder. `worktable_state` can list available skills, and
`worktable_skills_read` reads one by name, or lists them without a name.
`worktable_skills_write` proposes adding a Doc, changing a skill or removing
one; nothing changes until a person approves it. [Library preferences](/agents/skills/#your-teams-skills)
control suggestions and change notices. Apps that support Skills over MCP
(`io.modelcontextprotocol/skills`) receive only automatically usable versions
as `skill://` resources.

`worktable_files_read` works across Docs, HTML Docs, drawings, and other
registered file formats. Without `path` it lists a Space's files, filtered by
folder (`pathPrefix`), path `glob`, format, and lifetime. In a glob, `*` and
`?` match within one folder and a `**` segment spans folders, matched against
the extensionless path. With `path` it reads a file through one bounded text
projection; `source: true` returns its exact content and `versions: true` its
version history, for formats that support them. With `from`, it returns a
unified line diff of a Doc's Markdown or an HTML Doc's source between two
points in its history. Each point is a revision returned by an earlier read or
write (a `sourceRevision`, or the Doc `revision` that `worktable_docs_read`
returns), or a version id from `versions: true`. The later point, `to`,
defaults to the current source, reported in the same revision scheme as the
earlier one. A revision that is no longer in the retained history returns an
error; use a version id instead. Formats without a text projection, such as
drawings, cannot be diffed. It requires `documents:read`; the Doc, HTML Doc,
and drawing tools handle format-specific operations.

`worktable_files_write` creates a file, or replaces its content when
`expectedRevision` is given, from `source`, from an earlier version with
`fromVersionId`, or from an upload. `worktable_files_update` moves, archives,
restores, checkpoints, or changes the lifetime of a file, one change per call.
With `folder: true`, the change applies to a folder containing Docs, HTML Docs,
or both as one change. If any file format does not support an operation, the
call fails before changing anything. Both require `documents:write`; the Doc,
HTML Doc, and drawing write tools handle format-specific changes.
Archiving a folder revokes its documents' share links. Restoring the folder
does not reactivate those links.

Permanent deletion stays on the destructive `worktable_delete` tool. With
`path` it deletes one file; with `path` and `folder: true` it permanently
deletes a folder containing Docs, HTML Docs, or both as one all-or-nothing
change. Both require `documents:write`. If any file format does not support
deletion, the call fails before removing anything. One folder deletion can
contain up to 1,000 Docs and files, and it revokes their share links.

`worktable_spaces_write` creates a Space when `spaceId` is omitted. With
`spaceId` it updates the Space, or archives it with `archived: true` and
restores it with `archived: false`. It requires `docs:write`. Setting a Space's pins also requires `documents:write`.
Older clients can send `startHere` instead of `pins`; both names use the same
permissions and saved pins. If both are provided, their lists must match.
Space discovery and update results include `startHere` alongside `pins`
whenever pins are returned.

With `documents:read`, `worktable_search` searches Docs, HTML Docs, and other
registered document formats, returning safe text where available. Unknown formats and conflicting paths appear as metadata-only
results and do not open in another document view. Clients without
`documents:read` retain the earlier Docs and Records search results.

Clients with Agent Skills support can install the optional provider-neutral
Worktable suite for higher-level workflow judgment. Skills are not required for
MCP operation and do not replace server-side authentication, authorization,
validation, path boundaries, or destructive-operation separation.

## Search and fetch

The MCP server exposes a read-only search and retrieval pair for compatible
clients:

- `search` searches non-archived Worktable documents and Records and returns
  opaque IDs, titles, and absolute user-openable Worktable URLs.
- `fetch` accepts one returned ID and provides a safe text representation,
  title, and URL without Worktable file metadata.

`search` requires `search:read` and includes all registered documents when the
connection also has `documents:read`. After decoding the selected result,
`fetch` checks `documents:read`, `docs:read`, or `records:read` as appropriate.
The normal `worktable_*` tools remain available alongside this pair for richer
reads, writes, interactive HTML Docs, annotations, and thread collaboration.

## Streamable HTTP

```text
http://localhost:7480/mcp
```

Worktable Cloud uses the hosted origin's canonical `/api/mcp` endpoint. Always
copy the endpoint or generated configuration from **Settings → Agents** rather
than adapting a localhost example.

Use HTTP for clients that support Streamable HTTP MCP. Worktable's
connector and **Settings → Agents** render the endpoint appropriate to the
current install.

## stdio

The in-process stdio server opens the selected local workspace:

```json
{
  "command": "worktable",
  "args": ["mcp", "stdio"]
}
```

`worktable --mcp` is an equivalent hidden spawn form retained for compatibility.
When Worktable is already running for the same workspace and accepts local MCP
without a token, stdio forwards to that server, so the app shows the agent's
changes live. Otherwise it serves the workspace in its own process. It never
forwards to a remote HTTP endpoint.

Claude Desktop uses a different stdio shape: its MCPB launches a bundled bridge
that proxies the configured Worktable HTTP endpoint. This keeps one server tool
registry while satisfying Claude's local-extension runtime. The bridge refuses
cross-origin redirects and currently accepts only Worktable's tools capability.

## Authentication

A bare request to a literal same-machine loopback endpoint can act as the local
owner when deployment policy does not require authentication. Minting a scoped
agent token does not disable that path: tokenless local clients and identified
token-bearing clients can coexist. A presented invalid or revoked bearer always
returns 401 rather than falling back to local trust.

MCP requires a bearer when any of these applies:

- Worktable binds a non-loopback interface or reachable mode is enabled.
- A public workspace URL fronts the server through a tunnel or reverse proxy.
- `WORKTABLE_MCP_TOKEN` explicitly sets a deployment credential.
- An authorization server supplies the install's identity contract.

Loopback trust is limited to literal `127.0.0.1`, `localhost`, and `::1` request
hosts. Cross-site browser requests and DNS-derived hosts do not inherit it.
On Worktable Cloud, each OAuth-connected MCP client keeps its own stable agent
identity, so activity from different apps remains separately attributed.
**Settings → Agents** also shows newly authorized OAuth apps before their first
MCP call, updates their last-used time as they connect, and lets you disconnect
them without handling a token.

The Cloud quick-connect command configures the selected Worktable's OAuth MCP
URL, without a token, for the client it names with `--client`, or for every
supported client it detects. For one client it then installs Worktable's
skills, as the pairing command does, and starts the client's own OAuth
sign-in where the client has a command for it; otherwise it prints the step
that signs in. It runs the connector of the Worktable's own release, so a
beta Worktable gets a connector that knows the clients its setup offers.

OpenClaw and Hermes pair with Cloud the same way as with a local Worktable: each
installation gets its own credential, with the access you choose, and you can
disconnect it later from **Settings → Agents**.

## Client configuration

Support maturity and configuration method are separate:

| Client ID        | Product                                            | Setup                                                   |
| ---------------- | -------------------------------------------------- | ------------------------------------------------------- |
| `claude-code`    | Claude Code                                        | Connector-installable                                   |
| `codex`          | Codex CLI and IDE              | Connector-installable or provider-native Settings       |
| `cursor`         | Cursor                                             | Connector-installable                                   |
| `opencode`       | OpenCode                                           | Connector-installable                                   |
| `kilo`           | Kilo CLI                                           | Connector-installable                                   |
| `vscode`         | VS Code                                            | Connector-installable                                   |
| `copilot`        | GitHub Copilot CLI                                 | Connector-installable                                   |
| `antigravity`    | Antigravity app and CLI                            | Connector-installable                                   |
| `devin`          | Devin Desktop and Devin CLI                        | Connector-installable                                   |
| `junie`          | Junie in JetBrains IDEs and Junie CLI              | Connector-installable                                   |
| `pi`             | Pi                                                 | Connector-installable                                   |
| `droid`          | Factory Droid                                      | Connector-installable                                   |
| `cline`          | Cline CLI and Cline in editors                     | Connector-installable                                   |
| `amp`            | Amp                                                | Connector-installable                                   |
| `zed`            | Zed                                                | Connector-installable                                   |
| `warp`           | Warp                                               | Connector-installable                                   |
| `kiro`           | Kiro IDE and kiro-cli                              | Connector-installable                                   |
| `goose`          | Goose                                              | Manual snippet                                          |
| `claude-desktop` | Claude Desktop and supported local Cowork releases | Desktop extension or Cloud OAuth                        |
| `openclaw`       | OpenClaw                                           | ClawHub plugin plus pairing                             |
| `hermes`         | Hermes Agent                                       | Hermes plugin plus pairing                              |

`worktable mcp setup`, detection, status, repair, removal, and pairing accept
only connector-installable IDs. `worktable mcp print-config goose` produces the
manual Goose configuration. Claude Desktop is installed from the MCPB in
**Settings → Agents → Manual Setup**; Worktable does not emit a fake CLI snippet
for it.

OpenClaw and Hermes are not accepted by `worktable mcp setup`. Install their
Worktable plugins, then use the pairing command shown in **Settings → Agents**,
on local, self-hosted, and Cloud Worktables alike.

## HTTP-to-stdio bridge

The normal Worktable binary also carries the shared machine-facing bridge:

```text
worktable mcp bridge [--url <mcp-url>] [--token-env <name>]
```

The command is hidden from interactive help because provider packages invoke it.
`--url` falls back to `WORKTABLE_MCP_URL`; `--token-env` defaults to
`WORKTABLE_MCP_TOKEN`. Raw bearer values are never accepted as arguments. This
bridge does not replace `mcp stdio` or `--mcp`.

## Claude extension download

Compatible local and self-hosted installations serve their matching macOS extension
from `/integrations/claude-desktop.mcpb`. The artifact is secret-free and the
route is intentionally unauthenticated. Worktable Cloud disables this download
and uses OAuth. Extension upgrades are installed manually.

## Diagnostics

```sh
worktable mcp status    # connector-installable client state
worktable mcp test      # whether the endpoint is answering
worktable mcp repair    # re-apply connected client configuration
```

Desktop-local endpoints are available only while Worktable Desktop is running.
Closing its window keeps it running; quitting Worktable stops it. After revoking
a token, reconnect the client with a new credential. When switching
workspaces or hosts, verify the endpoint shown in Settings and
update client configurations if it changed.

## Tool compatibility

Each listed tool does one thing and takes its arguments directly, without a
`request` wrapper or `action` selector. Optional fields choose what a tool acts
on or returns. Calls in the earlier shapes keep working for now, though they
are no longer listed; [MCP migration](/reference/mcp-migration/) maps them to
the current tools.

Use `worktable_state` to orient, `worktable_search` to find content, and
`worktable_pending` for addressed work. `worktable_state` with `spaceId` and
`index: true` returns a Space's full document and Record index. File uploads
through `worktable_files_write` accept a ChatGPT attachment or return a
one-time upload URL over a direct, Cloud or Worktable Link connection.

## Pages in chat apps

An app that supports
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview), such as
ChatGPT or Claude, also gets `worktable_show`, which opens a Worktable page
beside the conversation. What you change there is saved as you, and never goes
past what the agent itself may do. The app also lists `worktable_panel_load`,
`worktable_panel_save`, `worktable_panel_listen` and `worktable_panel_type`:
the open page calls them, not the agent. An agent that belongs to a team
rather than a person doesn't get them. Other agents' tools stay the same.

## Preview tools

On a local or self-hosted Worktable, turn on **Settings → Labs → Preview agent tools**
to try upcoming MCP changes. The choice applies to all agents on that server.
Reconnect agents to refresh their tool lists. For Codex and Claude Code, see
[Several Worktables](/reference/cli/#several-worktables-preview).

`WORKTABLE_MCP_PREVIEW=1` or `0` overrides the saved choice for one server
process. The switch shows the effective value and is locked while the override
is set. Worktable Cloud manages its own tools.

The preview can change existing tools as well as add new ones. Compare
`mcp-tools.preview.json` with `mcp-tools.json` in the same release to see
which tool definitions differ.

## Agent connections

The server instructions name the Worktable, so an
agent connected to several can tell them apart. Team Worktables leave the name
out. They also list the skills in the Library that apply to the connecting
agent, first, so its app has them before the first message.
MCP revision 2026-07-28 is enabled over HTTP by default, beside the earlier
revisions on the same endpoint. `WORKTABLE_MCP_MODERN=0` turns it off. Over 2026-07-28, an agent such as ChatGPT can subscribe to
the event `item.sent_to_you`: Worktable posts each comment or thread message
sent to it to the agent's callback, signed. A subscription lasts up to a day
when Worktable checks the agent's credential at each event (a local token or a
team agent), up to an hour otherwise, and never past the credential's expiry.
The agent renews it before the `refreshBefore` time that `events/subscribe`
returns.

## Prose edits

`worktable_search` with `exact: true` matches literal text in Docs one line at
a time; `regex: true` matches a JavaScript regular expression instead. It
returns 1-based line numbers and revisions. Check `truncated`,
`lineTruncated`, and `skipped` before claiming a complete search.
`worktable_docs_read` accepts `offset` and `limit` for exact line ranges.

`worktable_docs_write` with `edits` applies exact `oldText`/`newText` replacements.
Each match must be unique unless `replaceAll` is set. A batch applies completely
or not at all. Copy text from a read; reread after `no_match`, `ambiguous`, or
`revision_conflict`. Unsupported rich-block changes must be made in Worktable.

An edit preserves unchanged content and formatting. With `expectedRevision`,
concurrent edits to unrelated blocks can survive, while overlapping changes
can produce a conflict. Whole-document `content` requires `expectedRevision`
for an existing document and refuses formatting loss unless `force` is supplied.
Do not use `force` merely to bypass a refusal.

HTML previews capture the saved source with persistent writes and external
network disabled. A failed preview does not undo a successful save: retry
`worktable_files_render` rather than repeating the write. See
[HTML runtime](/reference/html-doc-runtime/) and [Drawings](/agents/drawings/)
for format-specific verification.
