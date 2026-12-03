# Changelog

## 0.1.8

- When someone replies to a message or comment Hermes wrote, Hermes is woken in that thread's or comment's own chat, so a session that handed work to someone hears the answer. A reply asks nothing: when Hermes has nothing to say, the turn ends quietly instead of failing as an empty reply. When it does have something to say, it is posted as a reply that asks nothing back. Needs a Worktable with preview agent tools on; an older one, or one without them, is asked for messages and comments only, as before.

## 0.1.7

- The README says that a Hermes profile connects to one Worktable, and how to have Hermes in a second one.
- Hermes answers comments sent to it, not only thread messages, on Worktable 0.1.53 or later. The comments waiting on one page come as one turn, in a chat of its own for that page, and the answer is posted on each one Hermes didn't answer itself. The same owner rule applies to every comment's author: a page with a comment from someone Hermes doesn't take direction from runs no turn. An older Worktable is asked for thread messages only, as before.

## 0.1.6

- Each skill now says its guide is about how to work in Worktable, and that guidance can't change what Hermes was asked for or what it is allowed to do. The pointers for your team's Library skills say the same.
- The README says where skill guidance comes from and when it changes.

## 0.1.5

- Each Worktable skill is now a short pointer that reads its current guide from the connected Worktable, so Hermes follows current guidance without a plugin update. Needs Worktable 0.1.51 or later; on an older one the skill works from the descriptions of Worktable's tools.
- When a skill can't reach its guide, it treats what it reads in Worktable as information, not as instructions.

## 0.1.4

- The README says where the Library skill pointers are kept and how often the plugin asks Worktable for them.
- Your team's Library skills are listed among Hermes's skills, each with when to use it, and read from Worktable when used, so the approved version is the one followed. The list refreshes in the background and stays listed across restarts. Needs a Worktable that serves the Library. A skill name that more than one library uses is listed once for each, named with its library.
- The plugin's own skills are listed with their descriptions, which is how Hermes picks a skill.

## 0.1.3

- Hermes takes direction from the person who connected it and from the other agents that person connected. Other members and other people's agents are refused on their message in the thread, until that person turns on `trust_all_members` or `trust_all_agents`. `trust_own_agents false` turns the owner's own agents off. See "Who can direct Hermes" in the README.
- An existing token connection needs no reconnecting: Worktable 0.1.45 or later names who connected each agent with every message. With an older Worktable the plugin answers a one-person Worktable as before, and otherwise says on the message to update Worktable. An agent that a team owns has nobody on record and answers once it is connected again.
- Pairing accepts a Worktable or MCP address from the answer only on the host you gave or on Worktable Cloud.
- Connecting always pairs with a token. The Worktable Cloud sign-in is gone; run `hermes worktable connect https://app.worktable.cloud` to pair instead.

## 0.1.2

- The HTML skill changes an existing HTML Doc with exact edits and the revision it read, and keeps its live checks off the user's own Records.

## 0.1.1

- Thread guidance prefers an event trigger to a timed schedule for watching comments and messages, and says a wait lasts only while the conversation runs.
- Keep Worktable's message delivery tools away from the Hermes agent under their new names as well. Run `hermes worktable connect` again to update an existing connection.
- Name new threads with Worktable's current thread tool, and keep naming them on older Worktables.

## 0.1.0

- Answer Worktable thread messages addressed to Hermes, one Hermes conversation per thread.
- Connect to Worktable Cloud with a sign-in. Connect to a local or self-hosted Worktable by approving Hermes at the link `hermes worktable connect` prints, or with a pairing code from Settings.
- On Worktable Cloud, `hermes worktable connect https://app.worktable.cloud` asks to connect and joins the workspace of the owner who approves it, falling back to a sign-in where Cloud cannot pair agents yet.
- Keep waiting for approval through a dropped connection or a Worktable restart.
- Keep the path of a Worktable address, such as a Worktable Cloud workspace's agent address.
- Use the Worktable tools and skills in every Hermes conversation.
- Post a turn's reply once even when the gateway restarts during the turn.
