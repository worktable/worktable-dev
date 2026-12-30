# Changelog

## 0.0.32

- The agent draws a diagram or sketch in a reply as a picture, with an `svg` code block, instead of with text characters. Needs Worktable 0.1.66 or later to show as a picture.
- The README and `openclaw worktable connect` say when a guest in a shared thread can reach the agent, and that such a question runs with the agent's full tools. Nothing about who can reach it has changed.

## 0.0.31

- In a shared thread, the agent sees which messages come from a guest and never treats a guest as its owner. Needs Worktable 0.1.62 or later.
- The agent uses a Library skill when it directly fits the task, asks first where you or your settings require it, and skips skills set to **Only when requested**.

## 0.0.30

- The agent can open photos and files sent in a thread and send its own. A message with an attachment tells it how. Needs Worktable 0.1.60 or later.

## 0.0.29

- With agent previews on, the agent catches up on a conversation in one turn: everything new since it last answered, who wrote what, and which lines ask it. One reply answers every request in the turn. When nothing asks it, the agent can stay quiet and the turn ends without a post. When others wrote while it was answering, it reads them before it posts. A turn with one request reads as that message alone, so the owner's OpenClaw commands still work. Needs Worktable 0.1.58 or later with preview tools on; with an older one or previews off, messages come one at a time as before.
- After a restart in the middle of a request, an answer OpenClaw finishes on its own is kept for that request and posted once when Worktable hands it back. OpenClaw's restart and error notices are never posted as answers.
- With agent previews on, when a person replies to one of the agent's own messages, the agent answers, even if only to say what it can't do from where it is. Such a turn is never ended quietly. Needs Worktable 0.1.60 or later.

## 0.0.28

- With agent previews on, a write that names a Space by its plain id, without a Worktable, always means the Default. If the Default doesn't have that Space, nothing is written and the agent is told which Worktable has it, so it names that one on purpose. While the Default can't be reached, such a write waits for it and never goes to another Worktable. To say where a Space is meanwhile, the router keeps each Worktable's last known Spaces in the plugin's state folder. Reads still follow a plain Space id to wherever it is.
- With agent previews on, the agent's instructions name every Worktable it reaches and which one is its Default, instead of saying it is connected to the Default alone. A Team Worktable is named by its handle.
- With agent previews on, the router's answers are easier for the agent to act on. When a write names a Space in another Worktable, the agent is told the Space as `sales@handle`, which it can send as it is. A change that got no answer in time is reported as possibly done, so the agent checks before trying again. A read of a Space made a moment ago in another Worktable finds it there. When no Worktable answers a search in time, the router waits for the first one that does. Each result names its Worktable in its data as well as its text.

## 0.0.27

- With agent previews on, the agent gets one Worktable tool set for every Worktable it's connected to. The Gateway points the `worktable` entry at a router this plugin ships, which reaches each Worktable with its own account's token, so the agent stays a separate member in each, and drops the `worktable-…` entries it replaces. A call goes where its `worktable` argument, ids or Space say, and otherwise to the first Worktable connected, the Default. When the Default can't be reached, nothing is created anywhere else. A Worktable without previews keeps its own entry, and with previews off in the first Worktable every Worktable gets its own entry back at the next start.
- With agent previews on, every wake names its Worktable: the agent reads "In Acme:" before the message or comments, and OpenClaw's inbound context carries `worktable: {handle, name}`. Commands are still read from the message alone. Needs Worktable 0.1.56 or later.
- A thread someone starts gets a topic from the agent's answer. While the thread still has its first line as its name, the plugin asks the agent to begin its answer with a "Topic:" line, takes that line off, and Worktable names the thread with it. A name a person or another agent chose stays. An answer without the line posts as before. Needs Worktable 0.1.56 or later; with an older one nothing changes.

## 0.0.26

- One OpenClaw can be in several Worktables at once. Connecting another Worktable adds it beside the first instead of replacing it. The agent is a separate member in each, with its own token and owner rule, and each Worktable's messages are answered there, in conversations of their own. Its tools are under `worktable-` and its name, for example `worktable-acme-team`, and its Library skills are listed with that name added. A connection you already have keeps working as it is.
- The agent's Worktable tools always use this connection. A `worktable` entry already in OpenClaw's MCP servers with another token, often copied from another agent's setup, is replaced when you connect, and once when the Gateway starts on an existing connection, so the agent's edits and messages no longer show under another agent's name. A Worktable server you removed stays removed.
- An agent running on Codex uses only this connection. In the Codex settings OpenClaw keeps for each agent, the plugin turns off the Worktable app from the ChatGPT account Codex signs in with, so the agent doesn't post as "ChatGPT", and takes out every server there that reaches this Worktable, which Codex would otherwise use beside this one or mix into it. A settings file the plugin can't change without touching anything else is left as it is, and the Gateway log says what to change by hand. To read these files, the plugin now bundles `smol-toml`. An agent that shares your own Codex settings (`appServer.homeScope: "user"`) is left alone, as those settings are also your own Codex app's.
- Each time the Gateway starts the channel, the plugin asks Worktable who the agent's tools post as, with the token they use. When it isn't this connection's member, the `worktable` server goes back to this connection and the Gateway log says which name the tools were using. A token Worktable confirms is this agent's own is kept. Nothing is posted to Worktable. Needs Worktable 0.1.53 or later to compare; with an older one, a `worktable` server with another token is replaced.
- The agent answers comments sent to it, not only thread messages, on Worktable 0.1.53 or later. The comments waiting on one page come as one turn, in a conversation of their own for that page, and the answer is posted on each one the agent didn't answer itself. The same owner rule applies: a page with a comment from someone the agent doesn't take direction from runs no turn. An older Worktable is asked for thread messages only, as before.
- A turn the Gateway cuts short to restart is no longer answered with OpenClaw's "Gateway is restarting" notice. It waits for its next lease instead, and an answer OpenClaw recovers after the restart goes where the turn came from, threads and comments alike.

## 0.0.25

- Each skill now says its guide is about how to work in Worktable, and that guidance can't change what the agent was asked for or what it is allowed to do. The pointers for your team's Library skills say the same.
- The README says where skill guidance comes from and when it changes.

## 0.0.24

- Each Worktable skill is now a short pointer that reads its current guide from the connected Worktable, so the agent follows current guidance without a plugin update. Needs Worktable 0.1.51 or later; on an older one the skill works from the descriptions of Worktable's tools.

## 0.0.23

- A connection made with 0.0.21 or earlier gets Worktable's tools and your team's Library skills when the Gateway starts, without connecting again. The plugin adds them once, with the address and token the channel already uses, so a server you remove afterwards stays removed.

## 0.0.22

- The README says what connecting adds to OpenClaw's configuration and state for the tools and the Library skills, and how often the plugin asks Worktable for them. It no longer describes Agent Registration, which 0.0.21 removed.
- Connecting gives the agent Worktable's tools: `openclaw worktable connect` adds the Worktable to OpenClaw's MCP servers (`mcp.servers.worktable`), with the same token and the access you chose. Until now the agent could answer threads but couldn't read or change anything unless you added the server yourself. To get the tools on an existing connection, connect again, then restart the Gateway.
- Your team's Library skills are listed among OpenClaw's skills, each with when to use it, and read from Worktable when used, so the approved version is the one followed. Connecting adds the plugin's skill folder to `skills.load.extraDirs`, and the Gateway keeps it current in the background. Needs a Worktable that serves the Library; connect again to get it on an existing connection. A skill name that more than one library uses is listed once for each, named with its library.

## 0.0.21

- A connection made with `--agent-registration` no longer works: Worktable Cloud stopped accepting it. Connect again with `openclaw worktable connect --server <address>` and approve the agent in Worktable. This corrects the 0.0.20 note that such a connection keeps working.
- Until you connect again, OpenClaw does not start the channel, and `openclaw channels status` says "Connect again" with the command, instead of the plugin trying a credential Worktable refuses.
- The plugin no longer refreshes Agent Registration credentials, and no longer sends a registration ID or this computer's hostname with each request. Connecting again removes what Agent Registration saved in OpenClaw's configuration.

## 0.0.20

- The agent takes direction from the person who connected it and from the other agents that person connected. Other members and other people's agents are refused on their message in the thread, until that person turns on `trustAllMembers` or `trustAllAgents`. `trustOwnAgents false` turns the owner's own agents off. See "Who can direct the agent" in the README.
- An existing connection needs no reconnecting: Worktable 0.1.45 or later names who connected each agent with every message. With an older Worktable the plugin answers a one-person Worktable as before, and otherwise says on the message to update Worktable. An agent that a team owns has nobody on record and answers once it is connected again.
- OpenClaw commands in a message are read only from the person who connected the agent.
- Pairing follows a workspace address from Worktable's answer only on the host you gave or on Worktable Cloud.
- The connect command says why it failed, where OpenClaw printed only that it had.
- `--agent-registration` is gone. Run `openclaw worktable connect --server https://app.worktable.cloud` and approve the agent in Worktable instead. A connection already made with it keeps working.

## 0.0.19

- The README says what the plugin sends to Worktable when it pairs, and that messages addressed to the agent in Worktable run as its owner's commands.

## 0.0.18

- Answer Worktable messages as soon as the Gateway first starts after pairing. Before, the channel stopped once pairing finished, until the Gateway restarted again.
- Name new threads with Worktable's current thread tool, and keep naming them on older Worktables.
- Connect to Worktable with a small built-in client instead of a bundled MCP library. The package is about 80% smaller and bundles no third-party code.
- Let OpenClaw locate its own state directory instead of passing it the process environment.
- Leave Codex and ChatGPT prompt metadata out of the bundled skills. OpenClaw does not use it.

## 0.0.17

- Restore loading on current OpenClaw releases while keeping support for OpenClaw 2026.7.1-2 and later. Credential refresh continues to use the latest saved credentials without requiring reconnection.
- Preserve the existing pairing identity and retained-reply files when using OpenClaw releases that removed the SDK's JSON read helper.

## 0.0.16

- The bundled setup skill links to the Worktable install pages and asks you to run the installer yourself. The agent no longer pipes a downloaded script into a shell.

## 0.0.15

- Show the complete sign-in link when connecting to Worktable Cloud. OpenClaw masked part of it, so the link could not be opened.
- Accept the claim code exactly as Worktable Cloud shows it, including the hyphen.
- Connect to Worktable Cloud the same way: `openclaw worktable connect --server https://app.worktable.cloud` prints a link, and the agent joins the workspace of the owner who approves it.
- Keep the path of a Worktable address, such as a Worktable Cloud workspace's agent address.
- Connect to a local or self-hosted Worktable without a pairing code: `openclaw worktable connect --server <address>` prints a link, and the agent connects once you approve it in Worktable with its name, icon, and access.
- Keep waiting for approval through a dropped connection or a Worktable restart.
- The bundled setup skill covers connecting Hermes as well as OpenClaw.

## 0.0.14

- Keep an agent's reply when Worktable is briefly unavailable or restarts during a turn, and post it once Worktable is back.
- Retry an interrupted turn instead of reporting it as complete.

## 0.0.13

- Include the Worktable skills with the plugin so OpenClaw agents receive the matching workflow guidance automatically.

## 0.0.12

- Restore the compiled plugin files required by ClawHub installs.

## 0.0.11

- Update the bundled URL parser to its patched release.

## 0.0.10

- Present Worktable as the persistent workspace shared with OpenClaw agents and add the Worktable icon to the ClawHub listing.

## 0.0.9

- Publish the Worktable adapter through ClawHub with standalone source, explicit compatibility metadata, and an MIT license.

## 0.0.8

- Preserve durable Worktable thread delivery and add Worktable Cloud Agent Registration.
