---
title: Skills
description: Read, install, update, and remove Worktable workflow skills.
---

Skills give agents instructions for working in Worktable. The MCP connection
gives them tools and access. You can use MCP without skills, and installing
skills does not connect an agent.

## Available skills

| Skill | Purpose |
| --- | --- |
| [Set up Worktable](/agents/setup/) | Install or connect Worktable for a user and verify access. |
| [Find a skill](/agents/library-check/) | Look up a Library skill on request. |
| [Find context](/agents/find-context/) | Retrieve sources and answer without changing the workspace. |
| [Edit documents](/agents/writing-docs/) | Create and revise prose while preserving existing work. |
| [Build HTML](/agents/building-widgets/) | Build and verify interactive HTML docs. |
| [Manage records](/agents/records-and-schemas/) | Model collections and update structured items. |
| [Review annotations](/agents/annotations-protocol/) | Attach feedback and handle requested revisions. |
| [Use threads](/agents/threads/) | Send and continue authorized conversations. |

The workflow skills are short. Each tells the agent to read its guide from
the connected Worktable with `worktable_guidance`, so a copy that an app never
updates still follows the current guide. Each page shows that guide. Set up
Worktable and Find a skill hold their full instructions.

Copy a skill for a one-off instruction, or download the complete package, with
supporting files and license, to install by hand. The
[skill manifest](/.well-known/skills/index.json) lists the files and the source
revision.

## Your team's skills

Your team can also keep its own skills as Docs in the
[Library](/concepts/#library). Agents get the version someone saved. When an
agent suggests a new skill or a change, it waits until a person approves it.

Choose **Library → Preferences** to tell your own agents how to use skills
in this Worktable. This leaves other people's preferences and shared team
agents alone.

- **When relevant** is the default. Agents can use a version you saved when
  its description directly matches the task. For a version someone else
  saved, agents should show the relevant instructions and ask you first.
- **Ask first** asks agents to show you the relevant instructions and wait
  for approval before applying any Library skill.
- **Only when requested** leaves skills out of connection instructions,
  workspace summaries and automatic suggestions. You can still ask an
  agent to list or read a skill by name.

Reconnect after a change to refresh the instructions. Agents decide how
to follow them. Your agent's own rules or an older installed copy of Check
the Library may still tell it to check on every task. Review those rules
separately. The optional rule in Getting Started asks the agent to check
for a direct match when you ask it to create or change something. The
general and Codex rules suggest checking the workspace summary once if
no descriptions are visible. With **Only when requested**, that summary
leaves out skills. To skip the check entirely, remove the skill instructions
from the agent's rule.

Built-in workflows such as **Find context** and **Edit documents** help
agents operate Worktable. Library preferences don't turn those off.

The Library is for how your team works. A skill that comes with a tool stays
with that tool, and a skill about one codebase stays in its repository.

## Installation

Plugins already include skills, so don't install a second copy:

- The general Worktable plugin bundles the six workflow skills
  along with its **Cloud** MCP connection.
- Worktable Skills bundles the same skills without a connection. The connect
  command, for a Worktable on Cloud or anywhere else, installs it in Claude Code,
  Codex, Copilot CLI, VS Code (with Copilot CLI), Antigravity, Devin (when
  signed in) and Factory Droid, where it shows as Worktable, unless the
  general plugin is already there. Pi installs the plugin's repository as a
  Pi package. Junie, Cline, Amp, Zed and Warp get the copy below. In Claude
  Code and Codex it also removes skills an earlier command copied, so none
  show twice. If the plugin can't be installed, the command copies the skills
  instead, as below, and says so. Antigravity gets Worktable Skills built from
  the skills the Worktable serves instead, or on Cloud the ones this site
  serves, and Kiro gets them the same way as a Power, with `kiro-cli`.
- OpenCode and Kilo load the same skills from a [skills address](#skills-address).
  The connect command adds it.
- Hermes and OpenClaw bundle the same six workflows and list team skills
  separately. Restart the agent to clear any cached suggestions.

To add only Set up Worktable, download its package from the
[Set up Worktable](/agents/setup/) page into your client's skills folder.

For a client with Agent Skills support, the CLI manages two locations:

| Target | Directory |
| --- | --- |
| `claude` | `~/.claude/skills` |
| `agents` | `~/.agents/skills` |

Check which one your client reads, then install:

```sh
worktable skills status
worktable skills install agents
```

Use `claude` instead of `agents` where needed. Worktable setup and MCP setup do
not install skills.

If Worktable runs on another computer and the connect command doesn't install
the skills for your agent, install only the skills:

```sh
curl -fsSL https://worktable.dev/install-skills | sh -s -- --target agents
```

This does not install the app, create a workspace, or configure MCP.

### Skills address

OpenCode and Kilo load skills from an address and download a skill again when
it changes. Each Worktable serves its own skills at `/.well-known/skills/`,
for example `http://localhost:7480/.well-known/skills/`, matching its release.
For Worktable Cloud, use this site's
`https://docs.worktable.dev/.well-known/skills/`.

The connect command adds the address to the `skills` setting in
`~/.config/opencode/opencode.json` or `~/.config/kilo/kilo.jsonc`: the
Worktable's own, or on Cloud this site's. If the Worktable doesn't serve it, the command
copies the skills to `~/.agents/skills` instead, which both read, and says so.
To add it yourself:

```json
{ "skills": ["http://localhost:7480/.well-known/skills/"] }
```

Restart OpenCode, or run `/reload` in Kilo, to load them. A skill from the
address replaces a copied one with the same name.

### Gemini app

The Gemini app takes one skill folder and never updates it. Download
[worktable.tar](/downloads/skills/gemini/worktable.tar), unpack it, and in
Gemini on the web or on Mac open **Customize**, then **Skills**, and upload the
`worktable` folder. It can look up team skills on request and names each workflow
guide, which the connected Worktable keeps current, so it counts once toward
Gemini's 100 active skills. Or save its
[SKILL.md](/downloads/skills/gemini/worktable/SKILL.md) in a folder named
`worktable` and upload that. To connect the Gemini app, see
[Chat apps](/agents/connections/#chat-apps).

## Update and remove

```sh
worktable skills update agents
worktable skills repair agents
worktable skills remove agents
```

Add `--preview` to inspect a change first. Automation can apply the reviewed
plan with `--plan-id <id> --yes`.

- `status` reports missing, outdated, modified, conflicting, and incomplete
  installations.
- `repair` restores missing files without overwriting your edits or unmanaged
  skills with the same name.
- `remove` deletes only unchanged files that Worktable installed.

With the skills-only installer, put `status`, `update`, `repair`, or `remove`
before `--target`. Plugin skills update with the plugin, and skills from an
address update with the Worktable that serves them. Skills you copied by
hand are yours to update or remove.

Bundled skills match the installed Worktable or plugin release. Downloads on
this site may be newer; each page shows its source revision.

See [Connections](/agents/connections/) to configure access and
[CLI commands](/reference/cli-commands/) for command options.
