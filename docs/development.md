# Develop Worktable

This guide is for the [public application source](https://github.com/worktable/worktable-dev).
To use Worktable without building it, follow the [installation guide](https://docs.worktable.dev/start/install/).

## Prerequisites

- Node **24.22.3**.
- Bun **1.3.14**, as pinned by `packageManager` in `package.json`.
- Git.

Desktop development and full verification also need the pinned Rust toolchain
and platform dependencies. See [Desktop development](../apps/desktop/README.md)
and the [Linux CI workflow](../.github/workflows/ci.yml).

```sh
git clone https://github.com/worktable/worktable-dev.git
cd worktable-dev
bun install --frozen-lockfile
```

## Run locally

Use a disposable workspace and separate application state so development does
not change your everyday workspace. In the first terminal, from the repo root:

```sh
WORKTABLE_WORKSPACE="$PWD/.local-dev/workspace" \
WORKTABLE_APP_DIR="$PWD/.local-dev/app" \
HOST=127.0.0.1 PORT=7481 \
bun run --cwd packages/server dev
```

In a second terminal, from the same repo root:

```sh
WORKTABLE_API_URL=http://127.0.0.1:7481 \
bun run --cwd apps/web dev --host 127.0.0.1 --port 5180 --strictPort
```

Open `http://127.0.0.1:5180`. Complete onboarding for this development workspace.
The web app proxies API requests to the first terminal. Stop both processes with
Ctrl+C. `.local-dev/` is ignored by Git; do not put real secrets in demo content.
If a port is occupied, choose another and keep the API port and URL consistent.

The web app loads General Sans from the Worktable server, which serves a
provisioned local file. Raw General Sans font files are not included in this
repository; without one, the app uses fallback fonts. See the
[font setup notes](../apps/desktop/ui/fonts/README.md).

## Repository map

| Directory                                                                 | Purpose                                                        |
| ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `apps/web`                                                                | Browser interface                                              |
| `apps/cli`                                                                | Installed CLI, setup, service lifecycle, and agent connections |
| `apps/desktop`                                                            | Native macOS application                                       |
| `apps/mobile`                                                             | Android and iOS app (trial), with its own lockfile             |
| `apps/docs`                                                               | Product documentation site                                     |
| `packages/server`                                                         | File storage, HTTP routes, authentication, and MCP tools       |
| `packages/mcp`, `packages/mcp-connect`                                    | MCP transport and remote-agent connector                       |
| `packages/openclaw-plugin`, `packages/hermes-plugin`, `plugins/worktable` | Agent integrations and skills                                  |
| `packages/types`, `packages/ui`                                           | Shared contracts and UI components                             |
| `scripts`, `fixtures`                                                     | Build tools, verification, and synthetic workspaces            |

Read [DESIGN_SYSTEM.md](../DESIGN_SYSTEM.md) before changing UI styling.
Hosted service operations and the marketing sites are not included here.

## Verify a change

See [AGENTS.md](../AGENTS.md) for testing and review principles.

Run commands from the repository root:

```sh
bun run typecheck
bun run typecheck:lab
bun run test:policy
bun run test:required
bun run lint:changed --base origin/main
```

`lint:changed` lints the files you changed and fails only on errors your change
adds, so existing lint debt does not block you. CI runs it on every product
change.

Use the least expensive canonical test lane that proves the changed behavior
while developing. `test:required` covers standard, server, CLI, and packaged
boundaries. `test:full` adds Desktop contracts and browser journeys.
`test:changed` retains required tests and selects browser/Desktop lanes for their
owning surface. Server protocols, shared contracts, toolchain inputs and unknown
paths select every lane; unavailable history also falls back conservatively.

Before relying on full verification, install Chromium with
`bunx playwright@1.65.2 install --with-deps chromium` and the Rust/native
dependencies listed in CI, and run `bun scripts/provision-product-font.ts` so
browser journeys render with General Sans as releases do. `bun run verify:full`
also builds release-lab artifacts; follow the source-identity setup in
[Building](building.md) first.
No test requires a production Cloud deployment.

Boot the affected runtime path and exercise the behavior as well as running
tests. Use the [synthetic fixtures](../fixtures/README.md) where useful and
describe what you verified in the PR.

For a change meant to make Worktable faster, measure it with the
[perf lane](../scripts/perf/README.md) and put the before and after numbers in
the PR. The CI build fails when a web bundle grows past its budget, and
`bun run perf:guards` fails on unregistered polling, broad invalidation and
catalog builds on the request path. See [Keep Worktable fast](performance.md).

## Documentation checks

For repository guides and issue templates:

```sh
bun scripts/repository-docs.ts
```

This checks local links, YAML, and unresolved merge conflicts in its configured
scope. For product documentation, run `bun run build:docs`. The build generates
reference content from the owning source.

CI selects checks from the changed paths. Documentation-only changes use the
repository and site checks. Product changes retain build, typecheck, and required
tests; shared contracts and unknown paths select all lanes. Public `main`, manual
runs, and the weekly schedule run full verification. The required `verify` result
checks the selected jobs and their evidence for the same source and run.
Pull requests merge through the merge queue, which runs the required checks
once more on the change on top of current `main`, so a pull request does not
need rebasing when `main` moves. To retry a failed Verify run, re-run all
its jobs: the required `verify` result accepts only evidence from one attempt.
See [CI](../.github/workflows/ci.yml) for lane selection and job details.

## Generated files

MCP metadata, theme files, brand assets, and drawing preview assets are checked
in but generated. Regenerate the corresponding output with `generate:tools`,
`generate:theme`, `generate:brand`, or `generate:previews`; do not edit it by hand.
`generate:previews` updates the shared font manifest and native drawing browser
bundle after changes to their source, font dependencies, or the Quickdraw patch.
Check generated outputs with:

```sh
bun run check:tools
bun run check:theme
bun run check:brand
bun run check:previews
```

CI source checks and standalone release assembly check preview asset integrity.
Run `check:previews` locally when changing preview sources or their dependencies;
ordinary build and test commands do not repeat this check. Regenerate and review
stale outputs rather than bypassing the check.

Agents' MCP tools are defined in `packages/server/src/mcp/catalog.ts`. Each
does one thing with flat arguments and runs an operation from `operations.ts`;
`legacy-calls.ts` still answers calls in the earlier grouped shape without
listing them. `mcp-tools.json` records what agents see and what agent
directories review, so it changes only deliberately: the `tool-surface` check
fails a pull request that changes any tool's name, schema, description, title,
annotations or security schemes, unless the pull request has the
`tool-surface-change` label. Compare against another
revision with `bun run check:tool-surface --base <ref>`; add `--approved` to
accept a change outside a pull request.

### The panel in chat apps

ChatGPT, Claude and other apps that support
[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) can show a
Worktable page beside a conversation. It is offered to every app that says it
can show one, for an agent that works for a person rather than a team; other
agents' tools stay as they are. `mcp-tools.panel.json`
records the panel's own tools, and `check:tool-surface` holds them still too.

- `packages/mcp-router/src/panel-page.ts` is the page the app opens: a loader
  that apps keep for a long time, so it depends on no one release.
- `apps/web/src/panel` runs the web app's own pages in it. `fetch`,
  `WebSocket`, images and frames go through the agent's connection.
  `bun run --cwd apps/web build:panel` builds it into `dist/client/panel`;
  the server offers no panel without that build.
- `packages/server/src/mcp/panel` answers it. The work is recorded as the
  person's and never exceeds the agent's own access. `api.ts` lists every
  request the panel may make; a page that needs a new one adds it there.
- The page code comes from the Worktable it shows, which may not be the only
  one the agent works in. Every other tool, `worktable_show` included, is
  therefore marked for the agent only, and apps refuse a panel that calls it.

Apps differ in what they allow a panel, and none says so. Write for the
strictest rather than for one by name, and let the panel find out what it can:

- The frame may not be a secure context (no `crypto.randomUUID` or clipboard)
  and may refuse all storage (`localStorage`, IndexedDB).
- A call may carry 256 KB at most, so a larger body goes ahead in parts.
- An app may ask the person before every tool call that isn't marked read-only.
  Opening a page must make none. Typing then waits for one Save
  (`sockets.ts`), and nothing marked read-only may change content.

An app that connects with an MCP revision before 2026-07-28 keeps the panel
through a session id. Worktable Link does not carry it, so Cloud says the same
in each request it sends on.

For product docs, use `bun run dev:docs` or `bun run build:docs`. CLI and MCP
reference pages, runtime references, skill pages, and skill downloads are generated
from their owning sources. Edit the command/tool definitions, runtime guide, or
canonical skill instead of the published output. The plugin's workflow skills
only point to their guides in `packages/server/src/mcp/workflow-guides`, which
the server serves through `worktable_guidance`; run `bun run generate:guides`
after changing one. Keep page titles within three
words where possible and link shared procedures rather than copying them.
See [Contributing](../CONTRIBUTING.md) before opening a pull request.
