---
title: CLI
description: Find commands for running, connecting, and managing Worktable.
---

The CLI installs as `worktable`, with `wtb` as an alias. Running `worktable`
without a command launches or reuses the server and opens the browser.

The generated [CLI commands](/reference/cli-commands/) reference contains every
public command, option, and default.

| Task | Commands | Guide |
| --- | --- | --- |
| Install and configure | `setup`, `launch` | [CLI install](/start/install/) |
| Inspect the installation | `status`, `doctor`, `paths` | [Troubleshooting](/guides/troubleshooting/) |
| Connect agents | `mcp setup`, `mcp status`, `mcp test`, `mcp repair` | [Connections](/agents/connections/) |
| Reach several Worktables (preview) | `add`, `default`, `remove` | [Several Worktables](#several-worktables-preview) |
| Install workflow skills | `skills install`, `skills update`, `skills remove` | [Skills](/agents/skills/) |
| Connect another computer | `agent invite`, `agent connect` | [Remote access](/guides/remote-access/) |
| Manage a background host | `service status`, `service restart`, `service logs` | [CLI install](/start/install/) |
| Transfer a workspace | `workspace export`, `workspace import` | [Workspace backups](/guides/import-export/) |
| Update or uninstall | `update`, `uninstall` | [Updates](/guides/update-and-uninstall/) |

## Host ownership

`status` identifies whether Desktop, a managed service, or a foreground CLI
session owns the local server. Service start and restart refuse to run beside
a Desktop-owned or foreground host. Desktop can attach to a managed service.

`doctor` reports installation problems and interrupted workspace handoffs.
`paths --json` provides resolved paths for scripts. Use these before assuming
the workspace lives at its default location.

## Several Worktables (preview)

With **Settings → Agents → Preview agent tools** on, Codex and Claude Code
reach every Worktable on this computer's list through one `worktable` entry
each. With it off, these commands are hidden and refuse to run.

| Command | Does |
| --- | --- |
| `worktable add <address>` | Adds a self-hosted Worktable for Codex and Claude Code |
| `worktable default` | Lists this computer's Worktables and marks the Default |
| `worktable default <name>` | Makes a Worktable the Default, by name or `@handle` |
| `worktable remove <name>` | Removes a Worktable from this computer and deletes its keys |
| `worktable login` | Signs Codex and Claude Code in to Worktable Cloud |
| `worktable logout` | Signs them out of Worktable Cloud |
| `worktable mcp status` | Also lists the Worktables and where their keys are kept |

### Add a Worktable

Run `worktable mcp setup` first. Then, for example:

```sh
worktable add acme.example.com
```

This prints one approval link for each program set up here, so Codex and
Claude Code each join Acme as their own agent. Approve each one in Acme. Acme
needs preview agent tools on too.

A Worktable on another computer needs an `https://` address. Plain `http://`
works only for this computer, such as `localhost`.

Cloud Worktables aren't added this way. Use `worktable login`.

`worktable remove Acme` deletes this computer's keys for Acme. Its agents stay
in Acme's **Settings → Agents** until you remove them there.

### Worktable Cloud

```sh
worktable login
```

This opens Worktable Cloud's sign-in once for each program set up here. A
program set up before you turned previews on needs `worktable mcp setup` again
first, so its `worktable` entry can reach Cloud. Each
program then reaches every Cloud Worktable its agent is in, beside this
computer's, through the same `worktable` entry. On Cloud, choose which
Worktables each agent is in on the **Agents** page.

A program that already had its own Cloud entry stays the same agent, with its
name and access. Once it signs in, that entry is removed. `worktable logout`
signs both programs out and puts those entries back.

Signing in this way needs the agent router preview on your Cloud account.

### The Default

Agents use the Default when a request doesn't say which Worktable it's for.
Setup makes this computer's Worktable the Default, or the one your agents'
`worktable` entry already reached. Once you sign in to Worktable Cloud, the
Default is the one you choose on Cloud's **Agents** page. Agents reach the others when you name one,
or through a thread that belongs to it. They read a Space wherever it is, but
write to a Space outside the Default only when you name its Worktable. Search
and waiting for work cover every Worktable.

When the Default can't be reached, agents keep reading from your other
Worktables. They create new content in another Worktable only when you name it.

### Setup

With preview agent tools on, `worktable mcp setup` gives Codex and Claude Code
one `worktable` entry that runs `worktable mcp --client codex` or
`worktable mcp --client claude-code`. You don't need to run these yourself.

Setup folds the entries an earlier setup wrote, for this computer and for
self-hosted Worktables, into that one entry. Each agent stays the same member
with the same key. Cloud entries and entries you added yourself stay as they
are. To go back to one entry per Worktable, turn preview agent tools off and
run `worktable mcp setup` again.

Codex passes only a few variables to Worktable, so its entry names the others
Worktable needs. On Linux they include the two that reach the desktop keychain:

```toml
[mcp_servers.worktable]
command = "/home/ana/.local/bin/worktable"
args = ["mcp", "--client", "codex"]
env_vars = ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "WORKTABLE_MCP_PREVIEW"]
```

### Keys

Each program's key for each Worktable is kept in the system keychain: Keychain
on macOS, Credential Manager on Windows, and the desktop keychain on Linux.
Where none works, such as a Linux server without a desktop, keys go in a file
only you can read. Setup chooses once, and `worktable mcp status` shows which.
No key is written into Codex's or Claude Code's config.

If the keychain stops working, agents are told to run `worktable mcp repair`.
Repair moves the keys it can still read to the private file and says so. A
Worktable whose keys can't be read is named, with the `worktable add` command
that connects it again.

## Removal

`worktable uninstall` removes the installation and keeps the workspace.
`--purge` also deletes workspace content. Review the removal plan and export
any content you need before purging.

## Completion

The installer configures bash, zsh, or fish completion unless disabled. To add
it later, run `worktable completion install`; `worktable completion zsh` prints
the script for manual installation.
