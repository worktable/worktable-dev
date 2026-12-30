---
title: Connections
description: Connect an agent to local, self-hosted, or Cloud Worktable.
---

Open **Settings → Agents** in the workspace you want to use, or connect during
onboarding. Run generated commands on the computer where the agent runs, which
may not be the Worktable host.

## Coding agents

For a local CLI installation on the same computer:

```sh
worktable mcp setup
```

To set up one client, run `worktable mcp setup <client>` with `claude-code`,
`codex`, `cursor`, `vscode`, `copilot`, `antigravity`, `devin`, `junie`,
`opencode`, `kilo`, `pi`, `droid`, `cline`, `amp`, `zed`, `warp`, or `kiro`.
For Goose, use the
configuration from `worktable mcp print-config goose`. Each agent gets its own
key, so it shows in Worktable under its own name.

For an agent on another computer, choose it in **Add Agent** and copy its
command, or run `worktable agent invite` on the Worktable host. The command
redeems a single-use pairing code. For Claude Code, Codex, Copilot CLI, VS Code,
Antigravity, Devin, Pi and Factory Droid, the same command then installs
Worktable's [skills](/agents/skills/) as a plugin, and copies them for Junie,
Cline and Amp. For OpenCode and Kilo, it adds this Worktable's
[skills address](/agents/skills/#skills-address), so they load the skills from
it. The host must be reachable from that computer; see
[Remote access](/guides/remote-access/).

For **Worktable Cloud**, Claude Code, Codex, Copilot CLI, VS Code and
Antigravity install the [plugin](#plugins).
When the plugin would work in another of your Worktables, Settings shows this
Worktable's own command instead. Every other coding agent gets that command
too. It adds Cloud's address for this Worktable, without a token, installs
the skills the way it does on local Worktable, then starts the agent's own
sign-in: approve it in the browser that opens. OpenCode and Kilo get the
[skills address](/agents/skills/#skills-address) on this site. Cursor, VS Code,
Copilot CLI, Antigravity, Junie, Cline, Amp, Zed and Warp sign in from the
app, and the command ends with the step that does it. If the command can't
sign in, for example when an agent runs it, it prints that step too. The
command needs Node.js 18 or later, or Bun; without either, it connects Claude
Code and Codex only.

Whichever way you connect Claude Code or Codex, Worktable turns off the
Worktable connection it gets from your claude.ai or ChatGPT account, so the
agent works only as itself. In Codex that is `enabled = false` for Worktable's
app under `[apps]` in `config.toml`; in Claude Code, a `deniedMcpServers` entry
for `claude.ai Worktable` in its user `settings.json`. Your other apps and
connectors stay on. `worktable mcp remove` turns back on what setup turned
off, once the agent has no Worktable left, whichever Worktable on this computer
turned it off.

### Agent rules

Setup then asks whether to add Worktable to each agent's own rules, the file
it reads in every session. The rule asks the agent to save work in Worktable
and check for a matching [Library skill](/agents/skills/) when you ask it to
create or change something. It skips this check for conversation and
explanations. If no skill descriptions are visible, the Codex and general
rules suggest checking the workspace summary once. The Claude Code rule
uses the descriptions already in context.

Yes is the default. Pass `--rules` to add it
without the question, or `--no-rules` to skip it. When nobody can answer, such
as when an agent runs the command, setup adds it only with `--rules`.
The commands in **Settings → Agents** and onboarding include `--rules` while
**Add to … Rules** is ticked.

| Agent | Rules file |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md`, or `AGENTS.override.md` when it has rules |
| OpenCode | `~/.config/opencode/AGENTS.md` |
| Kilo | `~/.config/kilo/AGENTS.md` |
| VS Code, Copilot CLI | `~/.copilot/copilot-instructions.md` |
| Antigravity | `~/.gemini/GEMINI.md` |
| Devin | `~/.config/devin/AGENTS.md` |
| Junie | `~/.junie/AGENTS.md` |
| Zed | `~/.config/zed/AGENTS.md` |
| Cline | `~/.cline/rules/worktable.md` |
| Warp | `~/.agents/AGENTS.md` |
| Pi | `~/.pi/agent/AGENTS.md`, or `AGENTS.override.md` when it has rules |
| Factory Droid | `~/.factory/AGENTS.md` |
| Amp | `~/.config/amp/AGENTS.md` |
| Kiro | `~/.kiro/steering/worktable.md` |

Setup keeps the line between `<!-- worktable:start -->` and
`<!-- worktable:end -->`. Connecting again updates the original wording, and
`worktable mcp remove` takes it out once the agent has no Worktable left.
Setup leaves a section you edited in place. Cursor and apps such as Claude and
ChatGPT keep their rules in their settings, so Worktable shows the line to copy.

All versions of the rule ask agents to save work in Worktable when you
don’t specify a destination. If you ask for a draft or plan in chat,
agents should show it first, offer to save it in Worktable and wait for
your approval. Say “chat only” or “don’t save” to skip the offer too.

The Codex rule asks it to describe searches and saves in plain language and
name a Library skill only after reading it. The Claude Code rule asks it to
keep routine checks quiet, explain conflicts with your request and mention
skills only when you ask or need to approve one.

The connect command installs each agent's own rule. If you copy one rule
for several different agents in Getting Started, you get the general wording.

If you previously told an agent to always check the Library, it may still do
that on every task. Edit that rule in the agent's settings or rules file. You
can keep the part about saving work here.

Agents an earlier version connected get the same when Worktable first starts
after an update: their own key, and the account's Worktable turned off. Entries
you added yourself are left as they are.

### Several Worktables

A coding agent can work in several Worktables at once, such as your own and
your team's. In each one it is a separate member with the same name, and in
the agent each has its own entry:

- The first Worktable an agent connects is `worktable`.
- Each other one is named after its Worktable, such as `worktable-acme`. Its
  tools carry that name, so a request about Acme's work goes to Acme.
- Connecting a Worktable the agent already has updates its own entry. An
  entry belongs to the Worktable whose address it calls.

Connecting never replaces another Worktable's entry. `worktable mcp remove`
removes only this Worktable's, and leaves the others.

With preview agent tools on, Codex and Claude Code get one entry for all of
them instead. See [Several Worktables](/reference/cli/#several-worktables-preview).

For any other MCP agent, choose **Other** under **Other Ways to Connect** in
**Add Agent**. On Cloud, add the address to your agent and sign in. On local or
self-hosted Worktable, run the command shown, or create an access token under
**Other Ways** and copy it while it is shown. **Other Ways to Connect** also
has the plugin, the skills and this Worktable's MCP address for setting up by
hand.

Once an agent connects, it opens in **Settings → Agents**, where its name,
icon, access and Spaces save as you change them.

### OpenCode and Kilo

On local or self-hosted Worktable, choose **OpenCode** or **Kilo** and run the
command shown. It writes the server to `~/.config/opencode/opencode.json` or
`~/.config/kilo/kilo.jsonc` under `mcp.servers`, moves a `worktable` entry an
earlier version wrote directly under `mcp`, and keeps your other servers. Then
restart OpenCode, or run `/reload` in Kilo.

On Worktable Cloud, run the command shown, which signs in too. Or, under
**Other Ways**, add the settings shown to the same file, then run
`opencode mcp auth worktable` or `kilo mcp auth worktable` and sign in. They
name Cloud's address and the [skills address](/agents/skills/#skills-address)
on this site:

```json
{
  "mcp": {
    "servers": {
      "worktable": { "type": "remote", "url": "https://app.worktable.cloud/api/mcp" }
    }
  },
  "skills": ["https://docs.worktable.dev/.well-known/skills/"]
}
```

### Copilot CLI, VS Code and Antigravity

On local or self-hosted Worktable, choose the app and run the command shown:

- **Copilot CLI**: the server goes in `~/.copilot/mcp-config.json`.
- **VS Code**: the server goes in VS Code's user `mcp.json`. With Copilot CLI
  on the same computer, the skills plugin is installed with it, into
  `~/.copilot/installed-plugins`, which VS Code loads too.
- **Antigravity**: the server goes in `~/.gemini/config/mcp_config.json`,
  which the app and `agy` share, and the skills plugin is installed with
  `agy plugin install`.

Then start a new session, or reload VS Code. If the Worktable plugin for Cloud
is already installed in Copilot CLI, its Cloud server takes the place of this
connection: run `copilot plugin uninstall worktable`, then the command again.

### Devin and Junie

Devin Desktop and Devin CLI share their servers and skills, and so do Junie
in JetBrains IDEs and Junie CLI. On local or self-hosted Worktable, choose
**Devin** or **Junie** and run the command shown:

- **Devin**: the server goes in `~/.config/devin/mcp_config.json`. When Devin
  is signed in, the skills plugin is installed with
  `devin plugins install --local`; otherwise the skills are copied to
  `~/.agents/skills`, which Devin reads.
- **Junie**: the server goes in `~/.junie/mcp/mcp.json`, and the skills are
  copied to `~/.agents/skills`, which Junie reads.

Then start a new session.

On Worktable Cloud, run the command shown, which does the same with Cloud's
address. Or, under **Other Ways**, add the server and sign in, then add the
skills. For Devin, run this and sign in at the link it opens:

```sh
devin mcp add --scope user worktable https://app.worktable.cloud/api/mcp && devin mcp login worktable
```

For Junie, add this to `~/.junie/mcp/mcp.json`, then run `/mcp` in Junie,
choose `worktable` and **Authorize**:

```json
{ "mcpServers": { "worktable": { "url": "https://app.worktable.cloud/api/mcp" } } }
```

For the skills in either, run
`curl -fsSL https://worktable.dev/install-skills | sh -s -- --target agents`.

### Pi, Factory Droid, Cline and Amp

On local or self-hosted Worktable, choose the app and run the command shown:

- **Pi**: the server goes in `~/.pi/agent/mcp.json`, and the plugin's
  repository is installed as a Pi package with `pi install`, which brings the
  skills.
- **Factory Droid**: the server goes in `~/.factory/mcp.json`, and the skills
  plugin is installed with `droid plugin install`.
- **Cline**: the server goes in `~/.cline/data/settings/cline_mcp_settings.json`,
  which Cline CLI and Cline in your editor share.
- **Amp**: the server goes in `~/.config/amp/settings.json` under
  `amp.mcpServers`.

Your other servers and settings stay as they are. Without `pi` or `droid`,
and always for Cline and Amp, the skills are copied to `~/.agents/skills`,
which each of them reads. Then start a new session.

On Worktable Cloud, choose the app in **Add Agent** and run the command
shown, which does the same with Cloud's address. Or use the app's own
commands under **Other Ways**. For Pi, run this and sign in when your browser
opens:

```sh
pi mcp add worktable --url https://app.worktable.cloud/api/mcp
pi mcp login worktable
pi install git:github.com/worktable/worktable-plugin
```

For Factory Droid:

```sh
droid mcp add worktable https://app.worktable.cloud/api/mcp --type http
droid plugin marketplace add worktable/worktable-plugin
droid plugin install worktable-skills@worktable-plugin --scope user
droid mcp auth
```

For Amp, run `amp mcp add worktable https://app.worktable.cloud/api/mcp`,
then sign in when a new thread asks. For Cline, open **MCP Servers**, then
**Configure**, and add the server below, then choose `worktable` and
**Authorize**. For the skills in Cline or Amp, run
`curl -fsSL https://worktable.dev/install-skills | sh -s -- --target agents`.

```json
{
  "mcpServers": {
    "worktable": { "type": "streamableHttp", "url": "https://app.worktable.cloud/api/mcp" }
  }
}
```

### Zed, Warp and Kiro

On Worktable Cloud, choose **Zed** or **Warp** and run the command shown. It
writes the server to Zed's `settings.json`, keeping its comments, or to
`~/.warp/.mcp.json`, and copies the skills to `~/.agents/skills`, which both
read. Then sign in when the app asks. Or, under **Other Ways**, add Cloud's
address in the app and run
`curl -fsSL https://worktable.dev/install-skills | sh -s -- --target agents`
for the skills:

- **Zed**: add this to your settings.

  ```json
  { "context_servers": { "worktable": { "url": "https://app.worktable.cloud/api/mcp" } } }
  ```

- **Warp**: open **MCP servers**, choose **Add** and paste this.

  ```json
  { "mcpServers": { "worktable": { "url": "https://app.worktable.cloud/api/mcp" } } }
  ```

On local or self-hosted Worktable, `worktable mcp setup zed`, `warp` or
`kiro` writes the server to Zed's `settings.json`, keeping its comments, to
`~/.warp/.mcp.json`, or to `~/.kiro/settings/mcp.json`, which Kiro IDE and
`kiro-cli` share. The pairing command does the same with `--client zed`,
`warp` or `kiro`. For Kiro it also installs the skills as a Power with
`kiro-cli powers install`.

## Plugins

The general Worktable plugin bundles skills and a **Cloud connection** to
`https://app.worktable.cloud/api/mcp`. For local or self-hosted Worktable, the
connect command sets up Claude Code, Codex, Copilot CLI, VS Code,
Antigravity, Devin, Pi, Factory Droid and Kiro with this Worktable's
connection and Worktable Skills, the same skills without the Cloud
connection, and OpenCode and Kilo with its skills address. For other clients, use that installation's MCP configuration and install
[skills](/agents/skills/) separately if your client supports them.

For Claude Code:

```sh
claude plugin marketplace add worktable/worktable-plugin
claude plugin install worktable@worktable
```

Start a new session or run `/reload-plugins`, then use `/mcp` to authenticate
Worktable. See [Claude's plugin instructions](https://code.claude.com/docs/en/discover-plugins).

For Codex:

```sh
codex plugin add worktable@openai-curated-remote
```

Then complete the client's sign-in. See the
[Codex command reference](https://learn.chatgpt.com/docs/developer-commands#codex-plugin).

In Claude on the web, on desktop and in Cowork (Pro plans and up), open
**Plugins**, choose **Add**, then **Add marketplace**, and enter
`worktable/worktable-plugin`. Add Worktable, then connect it on the plugin's
**Connectors** tab. Skills need
**Code execution** on in Claude's settings; on Team and Enterprise plans an
owner turns it on for the organization. An uploaded plugin file works too but
never updates.

Claude keeps the version you added until you update it. Open **Plugins**,
choose **Add plugin**, then **Manage marketplaces**, open the menu beside
`worktable/worktable-plugin` and choose **Check for updates**. **Sync
automatically** in the same menu updates it without asking, once the Claude
GitHub App has access to the repository.

For Antigravity, install Worktable from the app's plugins, or run
`agy plugin install https://github.com/worktable/worktable-plugin`, then sign
in from `/plugin`.

For Copilot CLI:

```sh
copilot plugin marketplace add worktable/worktable-plugin
copilot plugin install worktable@worktable
```

Then run `/mcp` in Copilot CLI and sign in to `worktable`. VS Code loads
plugins Copilot CLI installs. In VS Code itself, run
**Chat: Install Plugin from Source** and enter
`https://github.com/worktable/worktable-plugin`, then start `worktable` from
the MCP servers list and sign in. Update it with **Chat: Update Plugins**.

For Gemini CLI, run
`gemini extensions install https://github.com/worktable/worktable-plugin --auto-update`.

In Perplexity, open **Plugins**, choose **Add custom**, then
**Import plugin from GitHub**, and enter
`https://github.com/worktable/worktable-plugin`. Perplexity keeps its own copy:
for a newer version, remove the plugin and import it again.

When the plugin would work in another of your Worktables, Settings shows this
Worktable's own address for Copilot CLI, VS Code, Antigravity, Gemini CLI and
Perplexity instead.
Add it as an MCP server or custom connector, then sign in. The plugin stays
under **Other Ways**.

An installed plugin is not proof of sign-in. Check access in the client before
reading or writing workspace content.

## Always-on agents

Always-on agents run continuously and answer thread messages addressed to them.
Choose a provider under **Settings → Agents → Add Agent**.

### OpenClaw

Install the Worktable plugin:

```sh
openclaw plugins install clawhub:@worktable/openclaw
```

- Run the single-use command from **Settings → Agents → Add Agent →
  OpenClaw**, where OpenClaw is installed.
- Or run `openclaw worktable connect --server <address>` and approve the agent at
  the link it prints. On Cloud, the address is `https://app.worktable.cloud`.

Then start or restart the OpenClaw Gateway. The plugin includes Worktable
skills, so you don't need to install them separately. OpenClaw connects to the
whole Worktable, with general and Space conversations, and the access you choose
when you connect it. It answers thread messages from the person who connected
it and from that person's other agents. Other members and other people's agents
who address it see a refusal on their message. That person can let them in with
the plugin's `trustAllMembers` and `trustAllAgents` settings. A guest in a
[shared thread](/guides/threads/#invite-a-guest) reaches it only when the person
who invited them gives them agent access. See the
[plugin README](https://github.com/worktable/worktable-dev/tree/main/packages/openclaw-plugin#who-can-direct-the-agent).
For diagnostics, see the [OpenClaw plugin CLI](https://docs.openclaw.ai/cli/plugins).

### Hermes

Install the Worktable plugin into [Hermes Agent](https://hermes-agent.nousresearch.com/)
0.21.5 or later:

```sh
hermes plugins install worktable/worktable-dev#packages/hermes-plugin --enable
```

Then connect the Hermes profile:

- Run the single-use command from **Settings → Agents → Add Agent →
  Hermes**, where Hermes is installed.
- Or run `hermes worktable connect <address>` and approve Hermes at the link it
  prints. On Cloud, the address is `https://app.worktable.cloud`.

Restart the gateway with `hermes gateway restart`. Hermes can then use Worktable
in any of its conversations, and answers thread messages from the person who
connected it and from that person's other agents. Other members and other
people's agents who address it see a refusal on their message. That person can
let them in with the plugin's `trust_all_members` and `trust_all_agents`
settings. A guest in a [shared thread](/guides/threads/#invite-a-guest) reaches
it only when the person who invited them gives them agent access. See the
[plugin README](https://github.com/worktable/worktable-dev/tree/main/packages/hermes-plugin#who-can-direct-hermes).

- Check the connection: `hermes worktable status`
- Remove it: `hermes worktable disconnect`, then disconnect the agent in Settings.

See [Threads](/guides/threads/) for delivery behavior.

### Grok Bot

Open **Settings → Agents → Add Agent → Grok Bot**, or choose **Grok Bot**
during Getting Started. Use Worktable Cloud, or turn on
[Worktable Link](/guides/remote-access/) for a local or self-hosted workspace.
Grok Bot needs OAuth sign-in; a public URL with a bearer token is not enough.

1. **Connect Worktable.** Send the displayed "Add this MCP server" message in
   Grok Bot and authorize Worktable. A local Worktable's Link must be online.
2. **Check your inbox.** Send the inbox message to Grok Bot, then select
   **Refresh connections** in Worktable.
3. **Create a routine.** Copy the instructions into Grok Bot to create
   **Worktable Inbox**.
   - **Email** works from a phone or desktop. Paste your Bot's
     `mail.grokbot.com` address.
   - **Webhook** needs the routine's POST URL and key from Grok's desktop app.

   The `grokbot://` shortcuts open fields; paste their values, not the
   shortcuts.

4. **Check the connection.** Select **Save and check**. When Grok Bot replies
   to the test message, refresh the status.

You or another connected agent can then send Grok Bot a comment or assign it
a thread message. A routine set up before Worktable 0.1.53 answers thread
messages only: copy the instructions again and paste them into Grok Bot.

Things to know:

- Grok Bot acts through the accounts linked to its Grok account. A sender's
  accounts and access do not transfer with a request.
- Grok's app connections are account-wide, so separate Bots on one account
  share the same permissions.
- Email routines accept mail only from the sender in the copied instructions.
  Team accounts may need an admin to enable Agent Email. Email can be slower
  than a webhook.
- One assignment runs at a time per linked identity. The default deadline is
  30 minutes, configurable in Settings.
- If a deadline passes, dispatch pauses until you act. Check the run in Grok
  Bot before selecting **Retry**: the work may already be done.
- If a wake can't start work, Worktable retries for a while, then asks you to
  check the routine, key, approvals, and sign-in.

Manage the connection:

- **Pause** stops new claims; **Resume** accepts them again.
- Rename the Bot under **Connection settings**. The connection and threads stay.
- Each connection is one Grok account. To connect another, use
  **Settings → Agents → Add Agent → Grok Bot** again.
- **Connection settings** also switches methods and reruns the check. Only the
  selected method sends wakes, so update the routine with the new instructions.
- **Remove routine** deletes its notification settings and stops new claims.
  Threads remain, and work already running in Grok Bot is not cancelled. To
  remove access too, revoke the Worktable connection in Grok Bot or disconnect
  the agent.

See [Grok Bot routines](https://prod.cursor.com/help/grok-bot/routines) and
[Bot email](https://prod.cursor.com/help/grok-bot/agent-email).

## Chat apps

For local or self-hosted Worktable, choose ChatGPT, Claude or Muse in
**Settings → Agents → Add Agent**.
Turn on [Worktable Link](/guides/remote-access/#worktable-link) with **Set Up**,
then add the official Worktable app in ChatGPT or Claude, or
[connect Muse](#muse). Turning Link on there
makes the app work in this Worktable: one already connected moves here, and the
next one added starts here.

ChatGPT and Claude can open a Worktable page beside the conversation, where you
read it, edit it and comment on it. Ask to see a page, such as "Show me the
launch plan in Worktable". When the agent makes you a new page, it opens it.

To move ChatGPT, Claude, Grok or Muse to another of your Worktables, use Cloud's
[Apps page](https://app.worktable.cloud/gateway/worktables/apps).

ChatGPT answers comments and messages on its own once it works in this
Worktable and you paste the prompt from **Copy Prompt** into a Work chat, on
chatgpt.com or in the desktop app with Work and Cloud selected. Auto-reply
shows On when ChatGPT is watching.

### Muse

Muse is Meta's personal agent. It connects from a chat: choose Muse in
**Settings → Agents → Add Agent**, copy the line, and paste it into a chat with
Muse. Muse opens the setup page the line names, gives you a link to sign in to
Worktable, saves the connection, and checks it. It can then use the same tools
as your other agents, with the access you choose.

Muse asks if you want Auto-reply. If you say yes, it sets up its own computer to
check for comments and messages every 15 seconds, and answers them in Worktable.
A job every 5 minutes keeps that computer on. **Settings → Agents** shows
Auto-reply as On while Muse is checking. To turn it off, tell Muse.

To turn it on later, open Muse in **Settings → Agents** and paste the prompt
shown under Auto-reply.

Muse Code, Meta's terminal agent, connects on its own. For Worktable Cloud:

```sh
muse mcp add worktable --url https://app.worktable.cloud/api/mcp
muse mcp login worktable
```

### Claude Desktop

Claude Desktop on macOS, on this computer, uses the downloadable `.mcpb`
extension. Open it in Claude, approve installation, and enter the endpoint and
any token Worktable shows. Worktable Cloud uses a remote OAuth connection
instead.

### Other clients

For other clients, use the configuration shown in Settings. A provider running
remotely cannot reach `localhost` on your computer; it needs a protected remote
endpoint or Cloud.

When Desktop runs the local server, keep Desktop running. Closing the window
keeps the server available; quitting stops it.

## Transport and access

The default local endpoint is `http://localhost:7480/mcp`. Copy the actual
endpoint from Settings if the port or deployment differs.

- Tokenless access works only for trusted loopback requests, when the
  deployment allows it.
- Reachable self-hosted endpoints require a bearer token.
- Cloud uses OAuth.

Do not substitute a loopback URL for a remote endpoint.

`worktable mcp stdio` starts an in-process server against the local workspace.
It does not proxy a remote server; for that, use the
[bridge](/reference/mcp/#http-to-stdio-bridge).

## Verify and repair

For connector-managed clients on the Worktable host:

```sh
worktable mcp status
worktable mcp test
worktable mcp repair
```

Then ask the agent to call `worktable_state` and check that it returns the
intended workspace and Spaces. A conversation-only agent may not be able to
call it; send it a test message instead.

On local and self-hosted Worktable, choose an agent's access when you connect
it:

- **Edit** (the default): read, change Docs, Records and files, and reply in
  threads and comments.
- **Read and Reply**: read, take part in threads, and reply to comments sent to
  it. It can't start, change or resolve comments.
- **Read Only**: read, including threads, without replying.

Always-on agents can't be Read Only, since replying is how they answer. An
agent connected with other access shows **Custom** and keeps it until you pick
a level. Reconnecting the same app or client counts as the same agent, and its
access applies to every token it holds. **Settings → Agents** lists each agent;
select one to change its name, icon, access and Spaces, or to remove it. Its
name is also its name in threads. On a Team, owners and admins set any agent's
access and remove it; members manage their own.

On a Team, an agent a member connects asks to join first. Owners and admins
see it under **Requests** in **Settings → Agents** and on Home, choose its
access, and approve or decline it. Until then the agent can't read or change
anything, and each of its calls says it is waiting for approval. Owners' and
admins' own agents join right away.

To disconnect, remove the client configuration and remove the agent in
**Settings → Agents**. Removing the configuration alone does not revoke
access. Disconnect apps connected through Worktable Link in Cloud with
**Manage**. Signing out of Cloud in the browser does not disconnect agents.

Install optional [skills](/agents/skills/) after verifying the connection.
For failures, see [Troubleshooting](/guides/troubleshooting/).
