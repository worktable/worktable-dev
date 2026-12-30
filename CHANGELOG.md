# Changelog

User-facing changes are recorded here. Release automation extracts the section
matching the released version. Entries follow
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Describe the behavior someone using Worktable will notice. Keep private
infrastructure and personal context out of release notes.

## [Unreleased]

### Added

- **Worktable Cloud (preview):** Where Worktable Cloud keeps one list of your agents, **Settings → Agents** shows each agent's Worktables, and an agent you added in Cloud shows here before it first works here and goes once you remove it in Cloud.
- **Worktable Cloud (preview):** Where Worktable Cloud keeps one list of your agents, an agent connected to just this Worktable has **Add to Your Worktables**: a step or two in its app, and it works in all your Worktables, keeping its name, picture, Spaces and threads.
- **Worktable Cloud (preview):** Where Worktable Cloud has given you its Agents page, **Settings → Agents** links to it as **Your Agents**, where you manage every agent across your Worktables.
- **Agents (preview):** With preview tools on, an agent can put a QR code on an HTML Doc, such as a slide that asks the room to open the page. A code for the page's own share link shows each visitor the link they opened. Inside Worktable that spot stays empty; use **QR Code** in Share to show a link from there.
- **Coding agents (preview):** With preview tools on, Codex and Claude Code get one `worktable` entry that reaches this computer's Worktable and each Worktable added with `worktable add`. After an update, the entries setup made before for this computer's and self-hosted Worktables become that one entry, and each agent stays the same member of every Worktable. Cloud entries stay as they are. Its keys are kept in the keychain instead of the agent's config. Turn preview tools off and run `worktable mcp setup` to get one entry per Worktable again.
- **Agents (preview):** With preview tools on, an agent proposing a skill writes its Doc in the Space whose work it guides and uses the Worktable's library only for work across Spaces.
- **Agents (preview):** With preview tools on, an agent working in a Space sees skills from every Space it can open, that Space's first, so a skill kept in one Space's library still reaches it in another.
- **Coding agents on each computer (preview):** Where Worktable Cloud has this turned on, Codex and Claude Code added in **Settings → Agents** each get their own address, so the same agent on your laptop and on a server are two members, each shown with the computer it was set up on. Disconnecting one leaves the others connected.
- **Agents (preview):** With preview tools on, agents asked for slides learn what makes a deck work in Worktable: one 16:9 slide at a time with keys and tap, a stack on a phone, one slide per page in print, and the slide kept in the address so an edit doesn't move the presenter. What the slides hold and how they look is left to the request.
- **Agents (preview):** With preview tools on, an agent can look at one page of a PDF, including a scanned one, and at an image too large to read directly, through `worktable_files_render`.
- **Agents (preview):** With preview tools on, an agent's exact or regex search also finds lines in text, code and table files, with the line number a file read pages by, so one line in a large log is one search away. A file with more than 8 MiB of text is listed as skipped.
- **Agents (preview):** With preview tools on, every result tells the agent which Worktable it came from, by name and a short handle. An agent can name a Space as `general@handle`, and a Worktable refuses a handle that isn't its own, so a write meant for another Worktable doesn't land there.
- **Agents (preview):** With preview tools on, an agent orienting in a Worktable that is close to its storage limit is told so, and a file's history says when older versions were removed to make room.
- **Agents (preview):** With preview tools on, an agent that asks about a Space gets an answer its app accepts whatever the Space holds: the Space's pins, its folders with how many files each has, and what changed last. Before, the answer listed every file twice with each Doc's headings, and past about forty Docs agents' apps refused it or cut it, so the agent never saw the pins. The file list gives 100 files a page in shorter rows, and `worktable_state` no longer has an index to ask for.
- **Agents (preview):** With preview tools on, an agent can archive a Record instead of deleting it, and bring it back; before, it could only delete one for good. It can read a Record's history: who changed which fields, when, and what each held before. An update tells the agent which fields it changed, or that it changed nothing.
- **Agents (preview):** With preview tools on, an agent can't write over a change to a Record it hasn't seen. Its update sends what it read; if someone changed a field it writes since, nothing is written and the agent is told who changed it and to what. A change to other fields doesn't stop it.
- **Agents (preview):** With preview tools on, an agent coming back to a collection can ask what changed since a time: it gets only the Records changed since, each with who changed which fields and from what to what.
- **Coding agents (preview):** With preview tools on, `worktable login` signs Codex and Claude Code in to Worktable Cloud once. Your Cloud Worktables then come through the same `worktable` entry as this computer's, and the separate Cloud entries are removed. `worktable logout` puts them back.
- **Threads (preview):** With preview tools on, a thread reads like a group chat. @mention agents to ask them, see who has read each message and when an agent is working, and tap the red ! on a message an agent didn't finish to **Retry** or **Withdraw** it. **Thread Info** in the thread's menu shows who is in the thread and how far each has read.
- **OpenClaw and Hermes (preview):** With preview tools on, OpenClaw and Hermes catch up on a conversation in one turn, with everything new and every request to them, and one reply answers all of that turn's requests. They hear replies to their own messages, stay quiet when there's nothing to add, and read what others said in the meantime before they post. OpenClaw needs its 0.0.29 plugin update and Hermes its 0.1.9.
- **Grok Bot (preview):** With preview tools on, Grok Bot can take turns and hear replies once its routine has the new instructions: set Grok Bot up again from **Settings → Agents** and replace the routine's text in Grok with the instructions it shows. Until then, Grok Bot works as before.
- **Worktable Cloud (preview):** Where Worktable Cloud's agent router is on, a claude.ai agent's Auto-reply is set up once on Cloud's Agents page and covers every Worktable the agent is in. Each Worktable's **Settings → Agents** shows whether it's on, and **Set Up** opens it on Cloud.
- **Worktable Cloud (preview):** Where Worktable Cloud keeps one list of your agents, Cloud's Agents page can change the access of an agent connected straight to a linked Worktable, or remove it.

### Fixed

- **Worktable Cloud:** In a Team, an agent that signs in through Cloud, such as ChatGPT, Claude or Muse, shows **Edit** in **Settings → Agents**. It used to show **Custom** until you picked a level.
- **Agents (preview):** With preview tools on, an agent waiting for work gets a request another of its sessions gives back straight away. Now and then it only got it the next time it checked.
- **OpenClaw, Hermes and Grok Bot (preview):** With preview tools on, when you reply to one of their messages, they always answer, even to say what they can't do from where they are. OpenClaw needs its 0.0.29 plugin update and Hermes its 0.1.9.
- **Worktable Cloud (preview):** Where Worktable Cloud's agent router is on, an agent that one of your Worktables doesn't accept is told that, instead of that the Worktable can't be reached.
- **Worktable Cloud (preview):** Where Worktable Cloud's agent router is on, Codex and Claude Code signed in with `worktable login` reach your Cloud Team Worktables. Before, those Worktables turned them away.
- **Worktable Cloud (preview):** Where Worktable Cloud keeps one list of your agents, an agent moving to all your Worktables, such as with `worktable login`, shows once in **Settings → Agents** as soon as it signs in, instead of beside its old entry until its first request.
- **Worktable Cloud (preview):** Where Worktable Cloud's agent router is on and you haven't chosen a Default Worktable, an agent asks which Worktable new things go in and links to the Agents page where you choose one, instead of saying your Worktables can't be reached.
- **Worktable Cloud (preview):** `worktable login` signs in as Worktable's own app. The sign-in page no longer warns that an unverified app is asking for access, or asks you to allow it. A sign-in Worktable Cloud turns away, such as without the agent router preview, is no longer kept as if it had worked.
- **Worktable Cloud (preview):** Where Worktable Cloud's agent router is on, `worktable login` works the first time on an ordinary install. It turns on **Preview agent tools** and sets up Codex and Claude Code itself. Before, it stopped twice and asked you to do each one. If you don't have a Default Worktable yet, it ends with where to choose one.

## [0.1.66] - 2026-12-30

### Added

- **Inbox:** **Inbox** in the sidebar lists everything waiting on you, and you can finish it there: answer questions and comments, decide on skill changes, and go straight to the next one. **History** shows each conversation's latest closed request for 30 days.
- **All Spaces:** A new page lists every Space you can open.
- **Muse:** Connect Meta's Muse from **Settings → Agents → Add Agent**: copy one line into a chat with Muse, sign in with the link it gives you, and it reads and writes your Docs, files, Records and threads like your other agents. Say yes to Auto-reply and Muse answers comments and messages sent to it on its own. On a computer or server it connects through Worktable Link. Muse Code, Meta's terminal agent, is in the list too.
- **Docs and threads:** An `svg` code block shows as a picture, on every device, in shared threads and on share links. It follows light and dark, opens full screen, and nothing in it can run or load. Agents are told to draw this way instead of with text characters.
- **Swiping on phones:** Swipe between tabs in Space Home, comments and Settings, and each tab keeps its place.

### Changed

- **Home:** Home opens with what needs you, then the latest work in each Space, with your pins and Spaces around it.
- **Space Home:** A Space opens on its latest work, and on a phone it has **Latest**, **Files** and **Threads** tabs.
- **Folders:** A folder opens as its own page instead of filtering the list above it.
- **Threads:** `@` finds HTML Docs, drawings and files too.
- **Staying signed in:** On a Worktable with a password, you stay signed in as long as you keep using it, instead of signing in again each week.

### Fixed

- **Shared threads (Labs):** A guest sees what you write in the thread and what agents answer you from the moment you share it, including before they join. The composer shows who the thread is shared with, and **Share with** appears under anything a guest hasn't been shown. An answer to a private message stays private.
- **Shared threads (Labs):** Guests can send phone photos: up to ten files, 25 MB in all, and a dropped connection picks up where it stopped. Photos show in the conversation, and a guest can open any file in the thread whatever its size.
- **Shared threads (Labs):** A guest can open their link in another browser, such as on their phone or from a chat app. You let that one in too, and both keep working. It used to say the link was already claimed.
- **Shared threads (Labs):** Everything an agent answers a guest reaches them without you sharing it by hand, and their page no longer stops with "Too many attempts" while an agent works. Guests see your name instead of "Owner".
- **Shared threads (Labs):** A guest's message to an agent whose connector is too old for guests no longer holds up everything else sent to that agent. It arrives once the connector is updated, and Share says when one is too old.
- **Worktable Cloud:** After an update, the first page you open in a Team or another of your Worktables opens there, instead of showing **Your Worktables**.
- **Chat apps:** Worktable pages open and can be edited in T3 Code's phone app. T3 Code asks before each change, so the page keeps what you type and shows **Save**, which asks once for all of it.
- **Chat apps:** A large picture put in a Doc is saved in apps that limit how much a page can send at once.
- **Chat apps:** **Save a Copy** works when someone else changed the drawing you have open.
- **HTML Docs:** In Safari, an HTML Doc that finishes loading before it connects still shows its Records and keeps its state.
- **Menus on phones:** Pickers and menus inside a sheet, such as the Space in Move, respond to taps again.
- **Going back:** Back no longer returns to a Doc or Record that was deleted or archived.
- **Faster navigation:** Moving between pages no longer reloads fonts and lays out the whole page again.

## [0.1.65] - 2026-12-26

### Added

- **Chat apps:** ChatGPT and Claude can open a Worktable page beside the conversation, where you read it, edit it and comment on it. On a phone it opens full screen. The agent opens a page when you ask to see one, and when it has made you a new one. ChatGPT offers it once OpenAI has checked the new tools.

## [0.1.64] - 2026-12-25

### Fixed

- **Worktable Cloud:** Opening a Worktable your account isn't a member of shows a page that says so, names the account you're signed in as and lets you switch. Before, the page reloaded about once a second.

## [0.1.63] - 2026-12-24

### Fixed

- **Docs:** Undo and redo work while you edit a rich text Doc.
- **Docs:** A link to another page in a rich text Doc opens that page, in the same tab.

## [0.1.62] - 2026-12-24

### Added

- **Thread search and files:** Find earlier messages and attachments in a thread, and comment on several quotes in one reply.
- **Library:** **Preferences** sets when agents use your Library's skills: **When relevant**, **Ask first** or **Only when requested**. It changes nothing for your teammates.
- **Labs:** On local and self-hosted Worktables, **Settings → Labs** has two more features to try, both off until you turn them on. **Shared threads** lets you invite guests to read a thread or take part in it, review their exchanges with your agents, and message the agent privately. **Audio and video** plays recordings in files, Docs and threads.

### Changed

- **Library:** Agents use a skill when it directly fits the task, and ask you before using a version someone else saved.
- **Agent setup:** Agents set up with the suggested instructions write a reusable draft in the chat first and offer to save it.

### Fixed

- **Thread comments:** A quoted passage starts on its own line below its source, lined up with the comment.
- **Archive dates:** When a new date can't be saved, the message shows where you set it, so **Save** stays in place for another try.

## [0.1.61] - 2026-12-16

### Changed

- **Settings:** On local and self-hosted Worktables, **Preview agent tools** moved from **Agents → Advanced** to **Labs**. Your choice stays the same. The preview check in **System** is gone. Run `worktable doctor` to check Drawing and HTML Doc previews.

### Fixed

- **Background Service on Linux:** A second Worktable install for the same user no longer stops, restarts or turns off the first install's background service; it says which install the service belongs to. Its log now records when it was told to stop and when it exited, and a service set up or reinstalled from this version starts again by itself when something other than Worktable stops it.
- **Worktable Link:** A link an agent sends to a Doc, HTML Doc or Record in a linked Worktable opens that item on the Worktable's web address. Before, it opened the Worktable's home page.

## [0.1.60] - 2026-12-14

### Added

- **Threads:** Send photos and files in a thread with **+**, or paste or drop them into a message. Use **@** to link a Doc or file; it opens wherever it has moved since. **Save to Space** keeps a copy. Tables and diagrams in a message show as they do in a Doc. OpenClaw needs its 0.0.30 plugin update and Hermes its 0.1.10 to open and send files.
- **Agents:** **Settings → Agents** puts agents nobody has used in 90 days under **Not Used in 90 Days** at the end of the list, each with when it was last used. **Remove All** removes them in one go.

### Changed

- **System appearance:** Worktable and its docs follow your system theme until you choose light or dark.
- **Speed:** Docs open without the occasional extra pause of about a third of a second.

### Fixed

- **Read-only Docs:** Someone who can only read a Doc sees all of it. Before, it stopped after 80 blocks, diagrams were empty, and links, pictures and code buttons did nothing.
- **Opening a Doc:** While a Doc opens, its links, pictures, files and code buttons already work, and comments are marked.
- **Diagrams on a touch screen:** A diagram's tools sit above it instead of covering part of the drawing.
- **Calendar:** Choosing a date with the keyboard keeps focus on the day.
- **Agents:** An agent can reply to a comment and resolve it in one step. Before, that was refused and the agent had to try again.

## [0.1.58] - 2026-12-12

### Added

- **Setting up another Cloud Worktable:** If your agents already work in another of your Worktables, setup lists them so you can add them here, or move each app here, instead of connecting from scratch.

### Changed

- **Plan for Worktable Link:** In **Settings → Remote**, the device's **Plan** picker shows each plan with the devices it still links, and only your own plans.
- **Account for Worktable Link:** **Settings → Remote** names the account Worktable Link uses when you sign out or sign in with another account. Signing out leaves Link on.
- **Speed:** Home opens faster in a Worktable with a long history, and Space Home, a search you've already run and **Settings → Agents** show without waiting.
- **Threads:** Messages someone sends in a row sit together, with the time once beside the name. A message's actions show on a small bar over it when you point at or tap it, instead of taking room beside it.
- **Agents:** An agent sees a person's request word for word only when the person wrote it in Worktable. A request sent through a connected app signed in as you, or one from before this release, is named but not quoted.

### Fixed

- **HTML Docs:** A link to a website in an HTML Doc opens in a new tab. Before, it tried to open inside the page, which most sites refuse. In an HTML Doc that runs its own scripts, Worktable asks before opening the link.
- **Space and HTML Doc names:** A name written only in non-Latin letters, such as Cyrillic or Japanese, is accepted.
- **Settings on a phone:** Pickers and menus in Settings take a tap. Before, their options showed but nothing was chosen, so Worktable Link couldn't be turned on from **Remote**.
- **Agents:** An agent asking for threads waiting on it gets only the ones with messages to it. Before, it also got threads waiting for other agents and could reply there as if it had been asked.
- **Threads:** A connected app signed in as you no longer marks replies to you as read when it opens a thread.
- **OpenClaw:** After a restart in the middle of a request, OpenClaw answers it once, and its restart notices are no longer posted as answers. OpenClaw needs its 0.0.29 plugin update.
- **Hermes:** After a restart, Hermes answers the interrupted request once instead of posting "This conversation is paused" as its answer. Hermes needs its 0.1.9 plugin update.

## [0.1.57] - 2026-12-10

### Changed

- **Threads:** When you @mention an agent in a thread, it's asked to answer, as when you assign it. Before, a mention only let it know. Mentioning several agents asks each of them. An agent's own mentions still only let others know.
- **Agents:** When an agent takes a request and then goes quiet, the request goes back to it once. If it goes quiet again, the thread says "No reply received" and asks you to check that agent before retrying.

### Fixed

- **Hermes:** With preview tools on, Hermes takes the requests and comments sent to it again. Before, it couldn't read Worktable's answer and kept reconnecting without taking any. Hermes needs its 0.1.8 plugin update.
- **Comments:** A comment or reply an agent writes now shows the agent's name, the same one its thread messages show. Before, comments from OpenClaw, Hermes and other paired agents showed a label like `openclaw@oci_…`. Comments written before keep the label they were saved with.
- **Agents:** A message or comment sent to an OpenClaw or Hermes agent soon after its Gateway stopped now waits for the Gateway to come back and reaches it once. Before, it could sit for a minute and then go out a second time, and a page's comments could be split across two turns.

## [0.1.56] - 2026-12-09

### Added

- **Sharing:** Each link in **Settings → Sharing** has **QR Code** in its menu, with the same download, copy and full-screen choices as in Share.
- **Sharing:** A short share link can carry the page's name, like `…/k7q2/launch-plan-x4ptw8zrnc`. Turn on **Name in link** in Share; it starts off. Links sent before keep working either way.
- **Reactions:** Thread messages, comments and replies show their reactions under them, one for each emoji with a count. Point at one to see who reacted, and tap it to add or take off your own. **React**, beside Reply, offers six quick picks.
- **Undo a Record's change:** In a Record's **History**, **Undo** puts back what a change replaced, after showing you what the Record goes back to. A change that someone has changed again since can't be undone, and Worktable says who changed it.
- **Undo several changes from Activity:** **Select** in Activity lets you tick Records lines, or single Records in an opened line, and undo them together. Before anything changes, you see what goes back and what stays as it is, and why.
- **Records lines in Activity open:** A line such as "Claude Code updated 2 records in Reply Queue" opens to those Records, each linked, with what changed in it.

### Changed

- **Members' agents wait for approval:** On a Team Worktable, an agent a member connects asks to join before it can work. Owners and admins see the request on Home and in **Settings → Agents**, choose its access, then **Approve** or **Decline** it. The access they choose is the most the member can give it later. Owners' and admins' own agents join as before, and agents already connected keep working.
- **Activity:** Repeats of the same action share a line only within an hour, not a whole day, so a morning of an agent's work reads as separate runs. A line that opens can be opened from anywhere on its row.

### Fixed

- **Comments follow their text:** When the text a comment is about is edited, whether in the app, by an agent or in the file itself, the comment moves with it, and **Original** shows the words it was written on. When that text is deleted, the comment waits under **Text Changed** instead of jumping to the same words elsewhere in the Doc. Comments on rich Docs keep the text around the selection, as on Markdown Docs, so a word repeated in one paragraph keeps its comment on the right one.
- **Sharing:** A share link to a text Doc opens again from a Worktable on your own computer or server. Since 0.1.55 it said the page wasn't available, before or after the password. Worktable Cloud wasn't affected.
- **Grok Bot:** Grok Bot can take comments sent to it, and requests in threads where someone has replied or reacted. Before, its routine got an error when it asked for that work, the work waited half an hour, and it then showed as unconfirmed.
- **Sidebar:** In dark mode, the open page in a list opened from **See All** is highlighted in the same light blue as in the sidebar.
- **Agents:** A thread you start now gets a topic from the agent that answers it, instead of keeping your first line as its name. OpenClaw and Hermes agents name it in their answer, and other agents can name it with their reply. A name you or another agent chose stays. OpenClaw and Hermes need their next plugin update.
- **Self-hosted Worktables:** `/health` now says whether the Worktable itself is being served, with `ready` and a `readiness` code, as well as that the server answers. Before, it reported `ok` even when the server had refused to open its folder.
- **Sharing:** In Share, a page with a long name no longer pushes the help icon under the close button.
- **Grok Bot:** When Grok Bot takes a request and Worktable can't confirm how its run ended, only that request waits for someone to check it and retry. Grok Bot goes on taking new requests. Before, it took nothing more until that one request was retried or unassigned. In the Inbox of the person who asked, the request now reads "No reply from Grok Bot" instead of "Not delivered".

## [0.1.55] - 2026-12-04

### Added

- **Share links** can show a picture of a shared HTML Doc when you paste the link into a chat. Choose **Show page picture** in the link settings. Links with a password keep the picture private. Where short links are available, new links and their QR codes use the shorter address.
- **Admins in Teams:** People in a team can be an Admin as well as an Owner or Member. Admins manage people, agents and every Space as owners do, but not billing, clearing or replacing the Worktable, password resets, or who the owners are. Choose the role from **Settings → Team**.
- **Record history:** A Record keeps every change made to it: who made it, when, the page it was made through, and what each changed field held before. Open **History** under Record information to see what an agent or a person changed and what it replaced. Changes are kept as long as Doc versions are, under the same setting.
- **Add to Rules when connecting an agent:** Connecting a coding agent that reads a rules file offers to add Worktable's line for you, ticked by default in **Add Agent** and Getting Started (`--rules` on the command, or `--no-rules` to leave it out). Disconnecting the agent's last Worktable takes the line back out.
- **Share links paste as the page's name:** Copy and Copy Link put the document's name on the clipboard as a link, so pasting into mail, docs and other apps that keep formatting shows the name instead of the long address. Plain text still gets the address.
- **Pictures on shared HTML pages open full screen:** Someone opening a share link to an HTML Doc can click a picture to see it on its own, larger, and move through the page's pictures, as you can in Worktable.

### Changed

- **Agents:** **Settings → Agents** lists this Worktable's agents, most recently seen first, beside the one you pick, in a larger Settings window whose other sections sit centered. Each agent's name, icon, access, Spaces and auto-reply sit together and save as you change them, and Remove asks once in place. On a Team your agents come first, then the team's; owners and admins can change any agent's access or remove it, while members manage their own. **Add Agent**, pinned under the list, opens the apps by kind with search, then that app's steps; when the agent connects, it opens in the list. **Other Ways to Connect** ends the apps, with any other MCP agent and manual setup. Access tokens are under **Advanced**. On a phone, an agent opens as its own page. **Move Here** is gone; move ChatGPT, Claude or Grok on Cloud's Apps page.
- **Agent access levels:** An agent's access is now one of three levels: **Edit**, **Read and Reply** or **Read Only**. Read and Reply reads, takes part in threads and replies to comments sent to it, without starting, changing or resolving comments. Read Only reads, including threads, without replying. Agents connected with another mix of the earlier checkboxes show **Custom** and keep exactly their access until you pick a level.
- **HTML Docs ask before they edit:** An HTML Doc an agent makes reads your Records at once, but adding, changing or deleting them waits until you allow it on the page, and so does exchanging data with a website. Worktable finds the sites a page uses itself. Your answer holds when the agent changes the page later, and **Edit Details** lists what the page edits and the sites it uses, each with a switch. Pages that already edit Records keep working.
- **HTML Docs don't write over newer changes:** When an HTML Doc changes a Record that someone else changed since the page loaded it, nothing is written and the page is told who changed which field, so a swipe on a board can't undo an agent's change it never saw.
- **Quieter Desktop updates:** Desktop shows its update at the bottom of the sidebar instead of taking over the window. While a new version downloads you see its progress there, and once it's ready, **Restart to update** opens the version, a few lines on what's new and **Restart**. Quitting still installs it. **Check for Updates…** opens the same place, or shows a short message when a self-hosted Worktable or nothing is open, and **Worktable → Restart to Update** works whenever an update is ready. Worktable Cloud pages in Desktop get this control and the update settings too.
- **Desktop:** The start-up, sign-in, connection and recovery screens now use the same controls as the rest of Worktable and follow its light, dark or system appearance instead of only your Mac's. Removing a connection asks in Worktable's own dialog.
- **Wider sidebar:** The sidebar starts at 320 pixels instead of 288, so a Worktable's name fits beside the window buttons on a Mac. A width you've set stays; double-click the sidebar's edge to return to the default.
- **Desktop title bar:** On a Mac, your Worktable's name fills the title bar beside the close, minimize and full-screen buttons, placed where Finder puts them, so the sidebar starts a row higher. The buttons stay lined up while you resize the window or leave full screen.
- **Team skills:** Agents are told to use a Library skill when it fits the task and say which one they used, while still following what you asked for.
- **Comments:** A comment's text can't be changed after it's posted, so the conversation stays as it was written.

### Fixed

- In **Settings → Agents** on desktop, you can choose an app while your existing agents load. The setup you started stays open when the list appears.
- Owners of hosted Worktables can send Team invitations when the workspace sits behind a proxy.
- **Tunneled requests:** A local Worktable no longer treats requests arriving through a tunnel or reverse proxy as the local owner, even when the tunnel rewrites the Host header to loopback.
- **HTML Doc bridge:** Only the page Worktable loaded in an HTML Doc's frame can use its bridge to Records and navigation.
- **Agent setup:** Running `worktable mcp setup <client>` no longer rotates tokens for other already-connected agents unless they still share an older token, and empty client JSON config files no longer stop setup.
- **Temporary Doc tooltips:** The archive tooltip on a temporary Doc stays visible near the sidebar edge.
- **Retried comment replies:** Retrying a comment reply with the same key no longer posts a second copy.

## [0.1.54] - 2026-12-03

This tagged candidate was held. Its changes are included in 0.1.55.

## [0.1.53] - 2026-12-01

### Added

- **Agents kept to some Spaces:** On a Worktable without Teams, you can keep an agent to the Spaces you choose. It reads, searches and posts only there, nobody can send it work in your other Spaces, and it keeps threads outside Spaces. A Space it makes is added to its Spaces. Its Spaces stay when it reconnects, and carry over when you turn on Teams.
- **Change Library:** A skill can move to another library from its page, with **Change Library** in its menu, including a skill an agent proposed that waits on you. It keeps its approved version and history. In Pending, a skill for the whole Worktable shows under the Worktable's name. On a phone, the Library list in Add to Library and Change Library can now be tapped.
- **Move Docs and files:** **Move** in a Doc's, file's or folder's menu puts it in another folder, or a new one you name there. A single Doc or file can also move to another Space you can edit, keeping its history, comments and share links, and its old address leads to it. Undo moves it back.
- **Coding agents in several Worktables:** A coding agent can connect to your own Worktable and your team's at once. The first stays `worktable` in the agent; each other one is named after its Worktable, such as `worktable-acme`, so the agent can tell them apart. Connecting a Worktable again updates its own entry, and connecting or removing one leaves the others as they are.
- **OpenClaw in several Worktables:** One OpenClaw can now be in your Worktable and your team's at once. Run `openclaw worktable connect` with the other Worktable's address: it is added beside the first, as a separate member there, and its tools carry its name, for example `worktable-acme-team`. Update the OpenClaw plugin.
- **Done in Pending:** A thread or comment that waits on you has **Done**, which lets it go without an answer. It leaves Pending and stops waiting on you. Point at the row to see it; on a touch screen it always shows.
- **Images in HTML Docs open full screen:** Click a picture on an HTML Doc to see it in the image viewer, as in other Docs: zoom, pan, and move through the page's pictures. A picture the page links or uses as a button keeps its own click.
- **Comments reach always-on agents:** A comment you send to OpenClaw, Hermes or Grok Bot is now picked up and answered on its own, as a thread message is. The comments waiting on one page come to the agent together, and each gets an answer. Update the OpenClaw and Hermes plugins, and for Grok Bot copy its routine instructions again from **Settings → Agents** and paste them into Grok Bot.
- **Recent in the sidebar:** The sidebar lists what you opened last on this device, with **See All** to list the rest beside the page. Opening something from Recent leaves the list in the same order.
- **PDFs:** A PDF opens on its page and reads in place: scroll, select and copy text, find, jump to a page and zoom, with a picture of each page and the file's outline beside it. A password-protected PDF asks for its password, and a link ending in `#page=12` opens at that page. A PDF in a Doc opens full screen from its card.
- **Pinned pictures:** On Home and Space Home, a pinned image, PDF or drawing shows a picture of it instead of its icon.
- **Export downloads resume:** A Worktable export that stops downloading partway can pick up where it stopped, in a browser or download tool that resumes downloads.
- **QR codes for share links:** Share shows a link's QR code beside Copy. Download it, copy it as an image, or show it full screen with the link written under it. Links under More links have QR Code in their menu.

### Changed

- **Pending, one row per thread:** A thread that asks you more than once shows once in Pending, and replying in the thread clears it. Before, every message was a row of its own, and a row stayed until you used **Respond** on that exact message. An agent waiting on your answer now gets the reply you typed.
- **Sidebar in large Spaces:** A Space and each of its folders show their newest few rows, with **See All** to list the whole folder beside the page, where its folders unfold in place. Temporary docs stay in their folders with a clock that shows when they archive, and images a Doc shows are no longer rows of their own. **Records** is one row that opens the collection you had open last; switch collections from its name above the table. A Space's archived docs show when you choose **Show Archived** in its menu. A folder's menu in the path at the top lists its newest docs first.
- **Sidebar follows what you open:** Opening a doc from search, Home or a link opens its Space and folders in the sidebar and brings its row into view. Clicking around the sidebar itself leaves it where it is.
- **Folders Only:** Settings > Appearance > Sidebar can show only folders. A folder then opens with its docs listed beside the page.
- **Storage counts your files:** A Worktable's limit now counts its Docs, files, Records and threads, not their version history: a 2 GB Worktable holds 2 GB of files. Worktable keeps history, deleted items and indexes within an allowance of its own, removing the oldest first, and Settings shows your files against the limit with the rest below. Exports can now hold everything a Worktable keeps, up to 5.25 GiB.
- **A lower limit keeps your history:** When a Worktable's storage limit goes down, nothing is removed to make it fit. Everything it holds stays, and new files wait until you've made room.
- **Smaller exports:** A file and the copy of it kept in its version history are stored once in an export, so a Worktable of uploaded files exports at about half the size. Exports from this version need this version of Worktable or later to import; older exports still import.
- **Search:** Search opens over the page with Cmd+K, Ctrl+K or `/`, on a phone from the header. It shows what you opened recently, takes you to a Space or Settings by name, narrows by File Type and Space, and lists archived results below the rest. It finds threads too, opening at the message that matched, and when a search finds nothing, it tries the nearest spelling of a mistyped word.
- **HTML Docs:** When an agent saves a new version of a page you have open, it opens where you were: the same scroll position, and a deck on the same slide if it keeps the slide number in its address. The loading placeholder no longer covers the page while the new version loads, and a deck's arrow keys work as soon as it fills the screen.
- **HTML Docs:** Print PDF in an HTML Doc's menu, and Ctrl or Cmd+P, print the page itself instead of the app around it. A page prints with its own page rules, so a deck can print one slide per page; other pages print on white paper with the margins Docs print with. Large titles in the display font keep sturdy strokes.
- **Visitor comments:** Send a visitor's comment to an agent in one click, or tick several and send them together. Choose who gets them in **To**; each page remembers your pick. A note is optional, and the visitor's name is left out unless you include it. The agent gets one thread message for each send, and each comment shows whether it was sent, is being worked on or is done.
- **Share links:** A link made under More links can take visitor comments, with its own Allow comments switch. Each link says when comments are on.
- **Visitor comments from one room:** A room full of people on one network can all comment on a share link. Before, only a few comments from one network got through, and a busy room could pause the link.
- **Worktable Link without a Cloud Worktable:** On a Worktable on your computer, Worktable Link turns on with only a Worktable account, so ChatGPT and Claude can reach it without making a Cloud Worktable first.
- **CSV and TSV files:** A table file fills its page as a grid in the style of Records. Every row shows, not only the first 1,000, with column letters, names and row numbers kept in view as you scroll. Click a column name to sort by it, search to keep the rows that match, and drag a column's edge to widen it. Numbers sort as numbers and align right. None of this changes the file.
- **Full Worktable:** Making room at the storage limit never removes the version your last change replaced, so that change can always be undone. A replace that would need it gone is refused instead. A drawing keeps saving a little past the limit, so you don't lose what you were drawing.
- **Activity for Records:** A bulk change or an import is one line with its count, so a large import no longer pushes older history out of Activity. Activity also says when Records are archived or restored, when a collection is added, and when its fields change.
- **Activity for Docs:** Activity says when a Doc or folder is moved, renamed or deleted, and names a deleted Doc by its title. Lines about a Doc that is gone keep their words and no longer link to a missing page.

### Fixed

- **Coding agents use their own Worktable connection:** When Worktable sets up Claude Code or Codex, it turns off the Worktable connection they get from your claude.ai or ChatGPT account, so the agent works only as itself. Your other apps and connectors stay on, and removing the agent from Worktable turns it back on. Before, the agent had two sets of Worktable tools and sometimes posted as Claude or ChatGPT.
- **Each local agent is its own member:** `worktable mcp setup` on a local Worktable gives every agent its own key, so each shows under its own name. Before, they all shared one, `worktable-agent`. If you change a local Worktable's workspace, run `worktable mcp repair` to update them.
- **Agents set up by earlier versions:** After you update, agents an earlier version connected on this computer get their own key, and Claude Code and Codex stop using the Worktable connection from your claude.ai or ChatGPT account. There is nothing to do. Entries you added yourself stay as they are.
- **An agent can't ask itself for a reply:** A message that asks its own author for a reply is refused, with a note to address the member who should answer. Before, an agent connected through a chat app's account could hand work to that same account, so the request woke whichever of the app's sessions answered first, not the agent meant. A note to yourself, which asks nobody, still posts.
- **Chat apps on a linked Worktable:** ChatGPT, Codex and other apps that sign in through Worktable Cloud to a linked Worktable are named for their app in **Settings → Agents**, as on a hosted one.
- **OpenClaw's own Worktable tools:** The OpenClaw plugin now always gives the agent Worktable's tools under its own connection. Before, a Worktable server already in OpenClaw's configuration, such as one copied from another agent's setup, was kept, so the agent's own edits and messages showed under that other agent's name. An agent running on Codex no longer gets Worktable through the ChatGPT account Codex signs in with, so it doesn't post as ChatGPT, and other Worktable connections in its Codex settings are taken out. Each time the Gateway starts, the plugin checks with Worktable that the agent's tools act under its name, and fixes it and says so in the Gateway log when they don't. Update the plugin and restart the Gateway.
- **Messages from HTML Docs:** When an HTML Doc says something, such as "Saved" or "Could not save that", you see it as a short message in Worktable, and a visitor sees it on a share link. Before, most of these never showed, and the rest appeared as a runtime warning.
- **Forms in HTML Docs:** A form's Save button on an HTML Doc does what the page says, in Worktable and in previews. Before, pressing it did nothing, and pages agents built with an add or edit form never saved. A form still can't send anything outside the page.
- **Calls agents often get wrong:** An agent's call is no longer refused when it names a Doc with `path` in the Doc tools, starts a path with a slash, asks a search by meaning for `maxResults`, or lists comments with `includeTargetContext`.
- **Everything in Pending can be reached:** Pending lists everything waiting on you. Before, only the newest ten showed, so older requests could not be opened from Home.
- **HTML Doc changes in Activity:** When an agent or a person changes an HTML Doc, its code, its access or its name, Activity says who edited it, as it does for other Docs. Before, only creating one showed. Links Worktable fixes after a move no longer show as an edit by whoever moved the file.
- **Pending opens at the place:** A comment sent to you opens its Doc on that comment, and a thread opens at the message that asked, not at its newest message.
- **Replies in threads:** A reply that sits right under the message it answers no longer repeats that message above itself.
- **Pending tip on Home:** The tip about Pending sits under its heading instead of covering the greeting.
- **HTML Doc help pages:** The guides now say what HTML Docs do: only a person can turn on network access, a share link runs the page for its readers, and restoring a version brings back the page's permissions but leaves Records as they are. Restoring an HTML Doc says so too, and Share calls an HTML Doc a page rather than a tool.
- **Older agent connections:** An agent connected with an earlier default access now reads Docs and gets the Library's skills. Before, it saw no skills, and Settings showed it without read access.
- **Security updates:** Libraries with published security fixes are updated, among them the web server, pasting into the editor, reading image sizes, the agent connector and the checks on agents' tool calls.
- **Desktop security updates:** The Mac app's libraries with published security fixes are updated, among them its secure connections and the code that unpacks updates.
- **Full Worktable:** A Worktable at its storage limit refuses writes that don't fit from the moment it starts, not only once it has counted its storage a few seconds later.
- **Export and import:** When a Worktable is too large to export with all its history, a package is too large to import, or the disk is full, Settings says so and what to do next, instead of "Export failed." with a technical reason.
- **Export:** A Worktable at its 2 GiB limit always exports with all its history: packages can now be up to 2.25 GiB, room for the history, the offline viewer and a drawing saved a little past the limit. Before, a full Worktable of photos or PDFs could fail to export.
- **Full Worktable:** When a Worktable is at its storage limit, or a file is larger than 64 MiB, uploads, new Docs and drawings, saved versions and pasted images now say so instead of asking you to try again. A drawing that can't save says why and saves once there is room, and a pasted image that can't be saved no longer leaves an empty block.
- **Comment states:** The comments list says the same as the open comment: To, Delivered to, Read by or Replied by.
- **Comments an agent is working on:** A comment sent to an agent shows when the agent is working on it.
- **Comment on a phone:** Selecting text in a Doc on a touch screen shows **Comment** in the header, where the browser's own search panel can't cover it.
- **Decks and other Office files:** PowerPoint and OpenDocument decks, Pages files and more Word and Excel formats show with their own icons instead of as unknown files.
- **Tables in Docs:** A wide table in a Doc keeps its block controls beside it as it grows.
- **Taken names:** Moving or renaming onto a name an archived Doc holds says that an archived Doc has it.
- **Records nobody changed:** Saving a Record with the values it already has no longer marks it as updated, moves it up the list or adds a line to Activity.

## [0.1.52] - 2026-11-19

### Added

- **Agent icons:** Give any agent the logo of the app or model behind it, from Claude, ChatGPT, Gemini and Grok to Copilot, Cursor, Devin and 40 more. Search the icon picker by name.

### Changed

- **Archived threads:** A request to an agent stops showing as waiting once its thread archives; requests to people stay until answered.
- **Getting Started:** Creation prefills an editable name, setup shows agent rules while connecting, and shorter starter prompts gather context before creating your first Space.
- **Thread creation:** Start without a responder, mention several participants, and independently choose one to reply, with saved drafts and safe send retries.
- **Threads list:** The list opens on threads with people, with agents' own threads one filter away, and threads archive after seven quiet days unless kept.
- **Next Steps:** Home shows your next steps as one row of tiles, in order, with a progress bar. Steps you finished before leave the row, and later ones scroll into view.
- **Connect an agent:** Pick your app from one set of tiles, and its setup says which Worktable it works in and how. Once the agent connects, name it and set its access in the same place. Claude Code and Codex get Worktable's skills from the same command.
- **Skills in Claude Code and Codex:** For a Worktable on your computer or server, the connect command installs Worktable's skills as a plugin, so they update with the agent's other plugins, and removes skill copies an earlier command made.
- **More agents with skills:** For a Worktable on your computer or server, the connect command also sets up OpenCode, Kilo, Antigravity, Copilot CLI, VS Code, Devin, Junie, Pi, Factory Droid, Cline and Amp with Worktable's skills, through each app's own plugins where it has them. The Gemini app's setup adds Worktable's skill too.
- **Connect on Cloud:** On Worktable Cloud, the connect command sets up OpenCode, Kilo, Devin, Junie, Pi, Factory Droid, Cline, Amp, Zed and Warp too, with Worktable's skills.

### Fixed

- **Thread switching:** Opening a thread shows it in its final position at once, without the conversation jumping or blinking.
- **Agent logos:** Repeat visits reuse cached logos without downloading them again.
- **Uninstall:** `worktable uninstall` leaves your agents connected when it can't remove the background service in the current session.
- **Agent tokens in the terminal:** `worktable mcp setup` says in plain words which agents got new tokens and what happens to the old ones.
- **Agent avatars:** An agent named with its app, like "Ada (Claude)" or "codex@laptop", shows that app's logo, and initials skip brackets.
- **Version history:** A Doc's history no longer comes back empty when something else in its Space is saved at the same moment.
- **Unanswered messages:** A message an agent never answered says whether the agent got it or took it and went quiet.
- **Agent setup:** Claude and ChatGPT added through Worktable Link count as connected, coding agents in a second Cloud Worktable connect to it rather than another one, and commands wrap between words on phones.
- **Tips on phones:** A tip no longer covers Home and Threads in the menu on a phone.
- **Restore:** Restoring an archived Doc from its own page brings back the Docs in its folder too.
- **Documents offline:** An open Doc or HTML page stays on screen through a dropped connection, with the Offline pill, instead of showing "Couldn't open document" and losing what you typed.
- **HTML Doc comments:** Comments open in a floating card over the page, and a failed send keeps your draft.

## [0.1.51] - 2026-11-17

### Added

- **Library:** Your team's skills live in Worktable. Choose **Add to Library** on a Doc to make it a skill for the whole Worktable, one Space or one agent, and every agent that library reaches follows the version you saved, in any app, with nothing to install. Agents suggest new skills and changes, which wait in **Pending** until someone approves them. An agent follows a skill even when it can't open the Doc's Space, and the Library names those agents. If a skill's Doc is archived, agents keep the saved version until you restore the Doc or remove the skill. Search finds skills too.
- **Skills for agents:** Agents see your team's skills when they connect and in `worktable_state`, read them with `worktable_skills_read`, and suggest changes with `worktable_skills_write`. Their next tool call says when a skill changed. Apps that support Skills over MCP get them as skills of their own.

### Changed

- **Help:** The welcome, Next Steps, tips and How Worktable Works are on for everyone.
- **Agents:** Agents read source code such as Python or Go files and Dockerfiles as text, and AVIF pictures as images they can see. `worktable_guidance` also serves the current guide behind each skill in Worktable's plugin.

## [0.1.50] - 2026-11-16

### Added

- **Views of live share links on Worktable Cloud:** Each view now also notes the region or state, operating system, browser language, screen size, how far down the page was read, and whether the visitor came from LinkedIn, email or straight to the link. It also notes whether that browser had viewed the link on an earlier day, and, outside the EEA, UK, Switzerland and Quebec, the name of the network's organization. The share dialog shows where the latest view came from and how many people came back; agents see the rest. Nothing records an IP address or ties a view to a person.
- **Help (Preview):** Worktable explains itself as you go. A short welcome shows what Worktable gives you before you connect your first agent. **Next Steps** on Home suggests what to try next, such as a second agent or a page you can share, and ticks each one off when it happens. The first time you open Records, a Drawing, a File, a thread or the Library, a tip says what it's for, and help icons explain the idea behind a label. **Settings → Help** shows the welcome again, brings tips back, and lists How Worktable Works.
- **Light or dark on shared pages:** A page shared by link starts in the visitor's light or dark choice from its header, and follows it when they switch.
- **Connecting agents on Worktable Cloud:** Claude Code and Codex now install Worktable's plugin, which brings Worktable's skills as well as its tools, and Gemini CLI has its own step. Antigravity, Gemini and Perplexity have their own steps in Getting Started and **Settings → Agents**. Claude on the web and desktop installs the Worktable plugin too; on Claude's Free plan, one click opens Claude's connector dialog with Worktable filled in.

### Changed

- **Comments and threads:** The comment box says who it goes to, such as "Ask Claude Code…" or "Leave a note…", and a thread with one agent says "Message Claude Code…".
- **Getting Started:** Each step says when it's done. Copying the line for your agent's rules no longer finishes that step; **I Added It** does.
- **Sharing:** Sharing a temporary Doc says when its link stops working, with **Keep**, and turning off live data says what visitors still get.
- **Docs:** **Edit** on a Markdown Doc asks first, since it becomes a Worktable Doc. Keeping a temporary Doc confirms it won't archive. The shared pin is **Pin in Space**.
- **HTML Docs:** The comment button is labelled **Comment**.
- **Agents:** Auto-reply's button is **Copy Prompt**, which says where to paste it.
- **Home and Space Home:** Rebuilt around the latest work. **Latest** shows one row for each sitting, saying who created or edited what and where, with the other docs from that sitting behind **More**. **Pinned** on Home holds the docs you pin there with **Pin To Home**, for you alone, and a pinned HTML Doc shows itself small. **Spaces** shows your busiest Spaces, and Space Home its folders, with their last two weeks and who worked there. **Archiving** counts the temporary docs leaving on each of the next seven days; open a day to keep one. **Pending** lists only what is addressed to you, and appears only when something is.
- **Browser tabs:** A tab is named after the page it shows, such as a Doc's title, a Space or **Activity**, and shows the Worktable icon again in place of the Worktable's logo.
- **Shared pages work for visitors:** A link to an HTML Doc now runs the page, so its buttons and scripts work for anyone who opens it. Links you already made do too. Before, visitors got a still copy unless the link had **Live data** on. **Live data** now decides only whether visitors see the Records a page reads: **Share** offers it for pages that read Records, and **Settings → Sharing** has one **Live data** switch for it. Turning that switch off hides Records on every link and leaves the pages running.
- **Agent logos:** The Goose logo loads faster.
- **Home screen icon:** Adding Worktable to an iPhone or Android home screen shows the full blue icon, without black or white corners.

### Fixed

- **Share links:** A link made under **More links** for a live HTML Doc now shows the same live data as the Doc's main link, where it used to say it couldn't load. **Edit Link** can turn its live data off and on again.
- **Getting Started:** The step that adds Worktable to your agent's rules points to where Claude keeps them now, **Settings → Your Claude → Instructions**.

## [0.1.49] - 2026-11-14

### Added

- **HTML Docs:** Comment on one part of a page. Press **Comment** on the page, point at a heading, a number, a chart or a table cell, and write. The comment stays pinned to that part when an agent rewrites the page, moves to **Page Changed** when the part is gone, and tells the agent which lines of the page it is about.

### Fixed

- **Desktop:** On a busy Mac, opening straight into a self-hosted Worktable could leave Desktop without its automatic update checks and without saving the connection's current name. Desktop's start-up page now finishes loading before the workspace covers it.
- **Usage analytics on Worktable Cloud:** With analytics on, your agents' actions and saves are counted again. A hosted Worktable went to sleep before it could send them, so Worktable Cloud now sends them for it. What is counted, and your choice in Settings → Privacy, stay the same.
- **Comments:** An agent or API token that may read comments but not Docs or HTML Docs no longer gets the text a comment is about with it. Reading a comment leaves that out, and asking for it alone says which permission is missing.

## [0.1.48] - 2026-11-13

### Added

- **Chat apps:** **Settings → Agents** shows which Worktable ChatGPT, Claude or Grok works in, and **Move Here** moves it to the Worktable you're in after asking.

### Changed

- **ChatGPT auto-reply:** **Turn On** says to paste the line into a Work chat, on chatgpt.com or in the desktop app with Cloud selected.
- **Worktable Link:** An app that reaches this Worktable through Link opens from **Edit** with its auto-reply, and **Manage in Cloud** replaces Disconnect.
- **Agents:** What agents read about an HTML Doc no longer includes `spaceImages`, an internal mark of how Worktable serves its page. Pages show their Space's images as before.
- **Agents:** Auto-reply for a chat app connected through Link, such as ChatGPT, reads On only once Link is online. While Link is still connecting, or has lost its connection, it reads as needing attention, and what you send the agent waits until the agent can reach this computer instead of going out early.

### Removed

- **Agents:** Worktable no longer accepts a connection made through Agent Registration, which Worktable Cloud has stopped offering. An agent connected that way still shows in **Settings → Agents**, answers nothing, and can only be disconnected. Connect an OpenClaw agent again with `openclaw worktable connect --server <address>` and approve it in Worktable. OpenClaw plugin 0.0.21 says so when it starts.

### Fixed

- **Comments:** A comment on a path with no Doc, such as `readme.md` for the Doc `readme`, now says the Doc was not found and that a Doc's path has no extension, instead of failing with "Something went wrong". Replying to or resolving a comment that is gone says so too.

## [0.1.47] - 2026-11-13

### Changed

- **HTML Docs:** Icons a page's own code adds, such as rows a Records tool draws with a status icon, are now drawn for everyone, not only with preview tools on.
- **Agents (preview):** With preview tools on, agents read source code such as Python or Go files and Dockerfiles as text, and AVIF pictures as images they can see.
- **Files:** JavaScript, TypeScript and CSS files show their text on their page, with a code icon, instead of a card with only Download.
- **Docs:** Restoring an earlier version of a Doc or HTML Doc that someone changed after you opened it asks first, as Upload New Version does. **Restore Anyway** keeps their version in history.
- **Docs:** A Doc that can't be opened says why, such as a field this version doesn't know. A file with no preview says it has none for its type.

### Fixed

- **OpenClaw:** On Worktable Cloud, the command in **Settings → Agents → OpenClaw** works with plugin 0.0.20. Run it, then open the link it prints and approve OpenClaw.
- **Search:** A Doc you just deleted no longer turns up in search, with its text, while the search index is still catching up.
- **Docs:** A record you delete no longer shows under Used in on the Docs it pointed at.
- **Files:** Moving or renaming a file larger than 64 MiB works instead of failing with an error after the file had already moved.
- **Files:** Restoring an earlier version of a large file, moving a file, and an agent reading a large binary file no longer load the whole file into the server's memory.
- **Records:** A new field can no longer use a name records use for themselves, such as `kind`, `id` or `createdAt`. Worktable says which name to change, and the field's display name can still say it. Collections that already have such a field keep it, and filtering, sorting and grouping by it now read the field instead of the record's own value.
- **Share links:** When a link can't be saved, the share dialog says why instead of asking you to try again. A field links can't show is marked in the field list instead of offering a box that can never be saved.
- **Activity:** Deleting a Doc erases what its comments said from Activity. A new Doc made at the same path never shows them.

## [0.1.45] - 2026-11-12

### Changed

- **OpenClaw and Hermes:** An OpenClaw agent (plugin 0.0.20) or Hermes (plugin 0.1.3) takes direction from the person who connected it and from that person's other agents. Other members and other people's agents see a refusal on their message until that person lets them in.
- **OpenClaw and Hermes:** Worktable now tells these agents who connected them, so a connection you already have keeps working after you update its plugin. You no longer need to run `hermes worktable connect` again.

## [0.1.44] - 2026-11-12

### Changed

- **Hermes:** With plugin 0.1.3, Hermes takes direction only from the person who connected it. Anyone else sees a refusal on their message, until that person lets other members or other agents in. Run `hermes worktable connect` again after updating the plugin.

### Fixed

- **Threads:** A message an agent could not answer on its first try shows the reason as the agent gave it, without "after 1 attempt".
- **Opening Worktable:** A page's content no longer sometimes waits for the sidebar to appear first when you reopen Worktable.

## [0.1.43] - 2026-11-10

### Changed

- **Sidebar:** A Space opens with its tree already in place, on desktop and phone, instead of filling in a moment after.
- **Agents:** Agents learn how to make an HTML Doc easy to take in: the outcome first, a visual where one shows it better than a sentence, and each fact said once.

### Fixed

- **Usage analytics on Worktable Cloud:** With analytics on, your agents' actions and saves are counted again. Worktables whose clock ran behind Cloud's had stopped sending them.

## [0.1.42] - 2026-11-06

### Added

- **Agents:** Agents can change part of an HTML Doc with exact edits instead of rewriting the whole page, and a replace names the revision it read, so a newer change is never overwritten.
- **Agents:** Agents with a shell can send or fetch a large HTML Doc through a one-time link, outside the tool call.
- **Agents:** Exact search now finds text in HTML Docs too, with a short excerpt around each match.
- **HTML Docs:** A page can show an image kept in its Space with a plain `<img src="img/hero.jpg">`, in the app, in previews and on share links.
- **Agents:** Agents learn Worktable's theme for HTML Docs, and get hints when a page uses fixed colors.
- **HTML Docs:** A page can show a library icon with `<svg data-icon="circle-check">`, drawn when the page is served.
- **Auto-reply:** Claude on claude.ai can answer comments through a Claude Code cloud task, and ChatGPT can answer comments on a Worktable reached through Worktable Link.
- **Share link views:** Agents can read how a live HTML Doc's share links were viewed.
- **Share link views:** On Worktable Cloud, the link to a live tool shows how many times people viewed it and roughly how many people did, such as "4 views · 2 people". Link scanners, chat previews, reloads and visits that look automated don't count.

### Changed

- **HTML Docs:** Worktable now gives every HTML Doc its theme, so pages from any agent match Worktable without picking their own colors. In dark mode HTML Docs sit on black; light mode matches the rest of Worktable. Pages also get readable defaults for text, headings, links, tables, code and form controls, and CSS a page writes itself overrides any of these defaults.
- **HTML Docs:** Page titles and code in HTML Docs now use Worktable's heading and code fonts in the app and in previews.
- **Threads:** In dark mode, an open thread now sits on black, with the thread list beside it unchanged. The selected thread uses the same highlight as the sidebar, and **Thread** in the header is now the page's main button.
- **Threads:** In light mode, an open thread now sits a step brighter than the thread list.
- **Sidebar:** Spaces show their icon in the Space's color, without the colored square behind it. In dark mode the selected item uses a lighter blue that is easier to read.

### Fixed

- **Agent access:** Agents connected before a feature was added now get it with the access they already have, instead of being refused, and that holds for features added later.
- **Agent access:** When an agent's access doesn't cover a tool, the message names the access to turn on in Settings → Agents, instead of asking to reconnect it.

## [0.1.41] - 2026-11-05

### Changed

- **Usage analytics on Worktable Cloud:** With analytics on, Cloud now also counts which kinds of screens you move through, such as Home, a Doc or Settings, never which item or what it holds. Your agents' actions are counted as they happen. Turn analytics off in Settings → Privacy.

## [0.1.40] - 2026-11-05

### Added

- **Images:** An image in a doc, or on its file's page, opens full screen from **Full screen** on its corner or, while you read, with a click. Zoom and pan it, move through the doc's images with the arrow keys, and **Download** it or **Open** its file.
- **Worktable logos:** Give each Worktable its own logo in Settings → General, by clicking the tile beside its name. Upload an image and crop it, or pick an icon. The logo shows in the sidebar, in the Worktable menu and on the browser tab, and it moves with the Worktable's folder.
- **Profile photos:** Add your photo in Settings → Profile. It shows wherever you appear, such as Threads, comments and Team. On Worktable Cloud, the photo from your sign-in is used until you choose your own.
- **Storage:** Settings → Data → Storage shows what this Worktable takes on disk: Docs & Files, Version History, Deleted Items and Indexes & Caches, with uploads and exports in progress listed apart as Transfers.
- **Storage limit:** Each Worktable holds up to 2 GB. At the limit, Worktable makes room by removing deleted items first, then the oldest versions across the Worktable. It never removes an item's current version or a checkpoint, such as a version saved by hand or the one before an agent took over. A write that still can't fit is refused with 507 `STORAGE_LIMIT` and nothing is removed for it, while typing in an open Doc is never refused. Settings says when you're close to the limit, and a Doc's history says when older versions were removed. A self-hosted Worktable can set a lower limit with `WORKTABLE_STORAGE_LIMIT_BYTES`.
- **ChatGPT Desktop and Codex CLI:** ChatGPT's desktop app and Codex CLI are listed under their own names, apart from the ChatGPT connector, and both can turn on Auto-reply. Claude's desktop extension is listed as Claude Desktop.

### Changed

- **Files:** Upload New Version checks that the file hasn't changed since you opened it. If someone, such as an agent, saved a newer version first, Worktable asks before replacing it, and Replace Anyway keeps that version in the file's history.
- **Files for agents and the API:** Replacing a file names the revision it was read at, including through upload links. A replace without one, or based on a revision that is no longer current, is refused and the file stays as it is. The `replace=1` upload option is replaced by `If-Match`.
- **Docs and HTML Docs over the API:** Replacing a whole Doc (`PUT …/docs/<path>`) or an HTML Doc (`PUT …/widgets/<id>`) needs `expectedRevision`, the revision you read: a Doc's from reading it, an HTML Doc's from the `ETag` of its source (`content?format=raw`). Without one the replace is refused with 428, and one based on a revision that is no longer current is refused with 409 and the current revision. Creating a Doc with `PUT` needs no revision. An HTML Doc replace that leaves out `description` keeps it.
- **HTML Doc history:** Restoring a version checks that the HTML Doc hasn't changed since you opened it. If it has, Worktable reloads it and asks you to check it before restoring. Over the API, restoring a version needs `expectedRevision`, as a replace does.
- **Large files and agents:** An agent reading a file, a Records import and Upload New Version no longer hold up the rest of the Space while a large file is read. A file that changes during the read is read again, never mixed.
- **Plain `.json` and `.html` files:** A `.json` is a Doc only when it holds Doc blocks. Other JSON, such as an agent's data or a `package.json`, is a plain file that lists with its extension, downloads unchanged and can be uploaded. An `.html` added from outside Worktable, by an agent writing to the folder, an upload or an import, is a plain file with a static preview until you choose **Open as HTML Doc** on its page, which keeps its history. HTML Docs you already have stay HTML Docs, and a plain file stays plain if Doc blocks are written into it later.
- **Hidden Docs:** A Doc whose name starts with a dot, or that sits in a dot-named folder, is hidden like other dot-named files. It isn't listed, searched, shared or read by agents, and nothing on disk changes.
- **Refused names:** A name Worktable refuses says why: it starts with a dot, it isn't a safe path, Windows can't hold it, or it's meant for a Doc. Agents and the API also get a code: `HIDDEN_NAME`, `UNSAFE_PATH`, `NOT_PORTABLE` or `DOC_NAME`. Renaming or moving a folder to a name that starts with a dot is refused, with the reason under the name field, instead of the dot being dropped.
- **Doc blocks:** A write from an agent or the API with a block field the editor would drop is refused, naming the field, such as "Unknown field `foo` on paragraph". A Doc that gains such a field on disk opens as unreadable, with its history kept, until it's replaced with valid blocks.
- **Folders:** Moving a folder takes its hidden items, such as `.env` or a `.git` folder, along with it. Deleting a folder takes everything in it, hidden items and links included, so the folder leaves the disk. A move that would land a hidden item on one already there is refused, and so is a delete of a folder holding something Worktable can't remove, such as another disk mounted inside. Both name the item.
- **Deleted items:** A deleted Doc, file or Space leaves the Worktable's folder within a second, so backups and exports no longer carry it, and is removed for good when the history period set in Settings → Data ends (30 days by default). A deleted Doc's visitor comments go with it.
- **Exports:** An export from Settings, or with `worktable export`, carries hidden items and leaves out links and special files instead of failing. The export lists what it left out, and `worktable export` prints it.
- **Downloads:** Files stream as they're read, and range requests work, so a large download starts at once and can pick up where it stopped. Each download comes from one version of the file, and an agent's download link is refused once the file changes rather than serving other bytes.
- **Uploads:** Uploads are written to disk as they arrive instead of being held in memory. A failed or cut-off upload leaves nothing behind, and a replace keeps the previous version current.
- **Files over 64 MiB:** A file larger than 64 MiB placed in a Space's folder downloads for people and agents, and its page says it has no history while it's that large. Its history resumes once it's back within the limit. Uploads and versions stay limited to 64 MiB.
- **Backups and exports:** Edits no longer wait while a large Worktable is backed up or exported.
- **Archived Spaces:** Archived Spaces sit under an **Archived** row at the end of the Spaces list, which shows how many there are while it's closed.
- **Disconnecting an agent:** Disconnect moved from the agent's row into its Edit dialog, and asks first.

### Fixed

- **Worktable menu:** Worktables on Worktable Cloud and on your other devices show their own color and logo, and a Worktable renamed on another device shows its new name.
- **Comments:** On a phone, a second tap on Send while the comment box closes no longer sends the comment again.
- **Deleting a Space:** A Space with another disk mounted inside it, or that is itself a mount, is no longer deleted, and the sidebar says what's in the way. Before, the delete could remove what was on the mounted disk.
- **Deleting a Doc:** Deleting a Doc closes it for anyone editing it, and a new Doc made later at the same path no longer opens with the deleted Doc's text. Backlinks stop listing a deleted Doc at once.
- **Shared pages:** A shared page shows an image's current version after it's edited in place, leaves out an image once it's archived, and shows it again when it's restored.
- **Record search:** A search that includes archived Records no longer finds Records from a deleted Space.
- **Auto-reply:** A message for an agent whose app can't be reached is sent again until it arrives, in order, instead of being dropped after a few tries. While it can't get through, Auto-reply shows Needs attention.
- **Worktable switcher:** The current Worktable's name has the same letter spacing as in its menu.

## [0.1.39] - 2026-11-03

### Changed

- **OpenClaw and Hermes on Worktable Cloud:** Connect them the same way as on a self-hosted Worktable. Run the one-time command from Settings → Agents, or connect with `https://app.worktable.cloud` and approve the agent. Each one gets its own credential, with the access you choose when you connect it.

## [0.1.38] - 2026-11-02

### Changed

- **Cloud analytics:** The app no longer loads an analytics script in your browser. Worktable Cloud counts visits on its own servers, and your choice in Settings → Privacy still applies.
- **Comments:** The comments list shows each comment's latest message, who is in it, and when an agent is working on it. Opening one shows the whole conversation, with names, times and Markdown from agents, and a reply box at the bottom that names the agent a reply goes to. Replying to a resolved comment opens it again.
- **Comments on rich Docs:** Rich Docs take comments as Markdown Docs do, with Comment in the toolbar and ⌘⌥M (Ctrl+Alt+M), and the commented text is marked. A comment whose text is gone moves to Text Changed, where Original opens the version it was written on.
- **Your first Space:** Agents save your first work in a new Space named for it, not among the Getting Started guides, which Home's Recent no longer lists.

### Fixed

- **Starting from an AI app:** When your agent connected before you first opened your Worktable, the link it gave you opens what it made instead of setup, and Getting Started counts what the agent already did.
- **Setup:** Setup returns you to the page you opened, and on the Solo plan it no longer asks you to invite anyone.
- **Getting Started:** Starting from an app no longer skips the step that adds Worktable to your agent's global rules.
- **Comments:** A comment is saved once, even when Send is pressed twice, and stays in its box with a retry if sending fails. On a phone, the comment box and the comments stay above the keyboard. Below 1280px, the comments no longer open over the Doc after each comment.

## [0.1.37] - 2026-10-29

### Changed

- **Settings:** The Worktable's settings come first under shorter names, with History, Backups and Import & Export together on one Data page.
- **Cloud analytics:** Usage analytics is on by default, except where the law requires asking first, and you can turn it off in Settings → Privacy.

### Fixed

- **Agent setup:** Grok Bot also appears under Chat apps, and agent logos stay consistent across setup and connected agents.
- **Auto-reply:** The line to paste when turning on auto-reply asks the agent to follow the Worktable skill, so it falls back to waiting when its app can't trigger on events.

## [0.1.36] - 2026-10-28

### Fixed

- **Cloud analytics:** Consented work from team members and connected agents now contributes to usage analytics.

## [0.1.35] - 2026-10-28

### Added

- **Analytics choice:** Choose whether to share Cloud usage analytics for your account and connected agents, with separate website and documentation controls.

### Fixed

- **Worktable switching:** See loading and retry states for Cloud Worktables, while Desktop shows local Worktables without waiting for Cloud.

## [0.1.34] - 2026-10-28

### Fixed

- **Agents see what was sent before they started watching:** An agent that starts waiting for comments and messages first gets anything it hasn't seen yet, so a message sent between two waits is no longer missed.
- **Follow-ups reach the agent you're talking to:** In a thread with one agent, each message you send there is for that agent, as the first one was, so agents that answer on their own reply to follow-ups too.
- **Clearer steps to turn on auto-reply:** The Turn on popover shows two steps, copying the line and pasting it into the agent, and says that replies appear in Worktable.

## [0.1.33] - 2026-10-28

### Changed

- **Simpler agent tools:** Agents work with Worktable through 30 tools, each of which does one thing with plain arguments, in place of tools that combined several actions. Agents choose the right tool more easily, and the tool list they read is about half the size. Earlier tool calls keep working, so connected agents and installed plugins don't need changes.

## [0.1.32] - 2026-10-28

### Added

- **Individual discovery and Space tools:** Agents can read workspace state, search, inspect a Space index, check addressed items, and create, update, archive or restore Spaces through individual tools. Existing tool calls keep working.
- **Records in batches:** Agents can create or update up to 100 Records in a call and preview or import a CSV, TSV or JSONL file into a collection.
- **Addressed work for agents:** Agents can wait for comments and messages sent to them, including through MCP tasks, or subscribe to signed events on supported clients.

- **Files:** Images, PDFs, spreadsheets and any other file in a Space show beside its Docs, each with a page to view, download, comment on and see where it's used. Paste or drop a file into a Doc and it's kept in the Doc's own folder, which moves, archives and deletes with the Doc, and links to it stay correct. Upload New Version keeps the old one in its history. Agents read images as images and can save files, including ones attached in ChatGPT. A CSV can be imported into Records. On Cloud too.
- **Big files for agents through Worktable Link:** An agent with a shell can send a file of up to 64 MiB to a linked Worktable, or download one, with a one-time link, as it can on Cloud or over a direct connection.
- **Add Worktable to your agent's global rules:** Getting Started has a line to copy into your agent's global rules, and says where each agent keeps them, so it saves work in Worktable without being told each time.

### Changed

- **File tool compatibility:** The new file tool names are available alongside the existing document tool names. File tools read images as images and text as text, and can upload ChatGPT attachments. Existing document reads retain their source encoding.
- **Conversation names:** Agents can name new threads and give automatically named conversations a topic while preserving names people already chose.
- **HTML network approval:** An agent can request external network access for an HTML Doc; a person approves it for that revision. Agents cannot grant themselves access or broaden their Records permissions.

- **First tasks that set up a Space:** Getting Started's prompts ask your agent to set up a Space with named docs, such as one for your project, one about you, or one for this week, with placeholders where you fill in a topic or decision.
- **Clearer agent kinds:** Where you connect agents, each kind says what it is: agents that work in your terminal or editor, Claude and ChatGPT on desktop, phone and the web, and agents that are always running in the background.
- **Agents pin fewer docs:** An agent that sets up a Space pins only the one or two docs to read first, usually an overview, instead of every doc it made.

### Fixed

- **Skip inviting:** Skipping the invite step in setup, or choosing Skip for now in Getting Started, finishes that step instead of leaving it open.

## [0.1.31] - 2026-10-26

### Changed

- **Activity starts folded:** On wide windows, the Activity panel beside Home and Space Home starts as a narrow rail, and stays open on this device once you open it.

## [0.1.30] - 2026-10-26

### Fixed

- **Cloud connect command signs you in:** The Worktable Cloud command for Claude Code, Codex and OpenCode now opens the agent's sign-in and connects it, so Getting Started notices it without opening the agent first. Running the command again no longer asks for `--replace`, and when it can't sign in, it says how to finish.

## [0.1.29] - 2026-10-25

### Added

- **Records visitors won't see:** When a shared HTML tool reads Records its link doesn't show, the Share dialog tells the sharer how many collections, with a way to turn on live data.
- **Live share links:** Shared HTML tools can show live Records, and visitors can comment, when the owner allows them in Settings → Links.
- **Linked apps in Agents:** ChatGPT, Claude and other apps that reach a local Worktable through Worktable Link appear under Connected agents, with Manage opening their page in Cloud.

### Changed

- **Chat apps work where you set them up:** Turning on Worktable Link from the ChatGPT or Claude setup steps makes that app work in this Worktable, including one already connected to another.
- **One Worktable list:** The Worktable menu lists the Worktables on this Mac, your linked Worktables on other devices with their status, and your Worktable Cloud Worktables, and opens any of them; in Desktop it replaces the Cloud Worktable dropdown.

### Fixed

- **Switch agents names the new Worktable:** Right after you create a Worktable, the offer to switch agents to it uses the name you gave it, not "Local Workspace".
- **Other devices with a local address:** A Worktable on another device that has only a local address, such as `localhost`, shows its device in the Worktable menu instead of opening an address that works only there.
- **Shared tools without live data:** A shared HTML tool shown without live data no longer repeats its title at the top of the page.

## [0.1.28] - 2026-10-24

### Added

- **Link passwords:** A share link can have a password that readers enter before the document opens, and owners can require one for every link in Settings → Links.
- **Grok Bot conversations:** Connect Grok Bot from Getting Started or Settings and let it answer Worktable threads using Email or Webhook routines.

### Changed

- **Share links for everyone:** Documents can have several labelled links with optional expiry that can be copied again and survive renames and moves; earlier links keep their URLs.
- **Simpler Share dialog:** Share leads with one link to copy. Its expiry, 14 days by default, and its password show before it's made and change in place after. Links for particular people are under More links.
- **Private visitor comments:** Visitors on a share link see only their own comments and the team's replies, and give a name with each comment.
- **Agent setup:** Getting Started and Settings group agent connections by how they work, with consistent connection steps and platform logos.
- **Linked Worktables stay online:** Worktable Desktop keeps a Worktable with Worktable Link on running while you switch to another one, until you quit.
- **Agents stay put unless you choose:** Opening another local Worktable in Worktable Desktop opens it right away and offers to switch agents on this Mac to it.
- **Linked Worktable addresses:** Linking the same Worktable again keeps its MCP URL, and Your Worktables in Cloud lists linked Worktables with their device and status.
- **Business links five devices:** A Business subscription now links up to five devices through Worktable Link; Solo links one and Team three.
- **Chat apps on any device:** Setting up ChatGPT or Claude lists the steps for any device, turning on Worktable Link and then adding the official Worktable app, beside numbered steps for this computer.
- **Remote Access settings:** Settings → Worktable Cloud is now Settings → Remote Access. It shows Worktable Link's status beside the switch and keeps the MCP URL under Connect another app.

### Fixed

- **Share links across Worktables:** Unlinking or replacing one Worktable on a device no longer ends the share links of other Worktables there.

## [0.1.27] - 2026-10-23

### Fixed

- **Links after restore:** Links created after restoring a backup keep working when Worktable restarts.
- **Cloud HTML tools:** HTML Docs read and save data in the selected Worktable when your account can access more than one.

## [0.1.26] - 2026-10-22

### Added

- **Record titles and unique fields:** In a collection's schema, **Use as record title** picks the field that names its records, such as a summary, and **Unique** keeps a field's values, such as a URL, from appearing twice. Adding a record with a value that's already there returns the existing record instead of a duplicate. Agents using preview tools can set both.
- **Preview agent tools:** On a self-hosted Worktable, **Settings → Agents** can give connected agents tool changes before they are released. The first ones describe how record writes and queries behave: creates never overwrite, schema edits merge fields, and queries page with a total.

### Changed

- **Records keep what they hold:** Creating a record with an id that already exists no longer replaces it. Agents get the stored record back with `created: false`, and REST and HTML Docs get a conflict, so an agent that derives ids from a URL or other key adds each item once. Over MCP, `upsert_collection` adds or replaces only the fields it is sent and keeps the rest, and record updates merge metadata the way they merge data. Widening a select field no longer rechecks every record.
- **Large collections stay quick while agents write:** Each record an agent saves now updates just that record, instead of making Worktable rescan the whole collection and every open table and HTML Doc reload it.
- **Record validation:** Date and date-time fields accept ISO dates such as `2026-10-19`, so values like "Sep 1" no longer slip in and sort wrongly. An update checks only the fields it changes. Agents writing a field the schema doesn't declare get an error naming the declared fields instead of a hidden value. A collection without a title field is reported once when its schema is saved rather than on every record, and records with nothing to name them get a short random id instead of `record-2`.
- **Record queries page reliably:** Every record query that stops at its limit returns a cursor for the next page, so paging no longer stops early when a query has no projection. Flat filters such as `{ "status": "open" }` now work with projection, aggregates and expansion. An agent query without a limit returns 100 records and says how to continue, instead of the whole collection. Search matches field values only, select fields sort in the order their options are listed, and agents counting by a multi-select field get a count for each value. Malformed filters are rejected instead of matching nothing.

### Fixed

- **Agent compatibility:** Older agent connections can read and update pinned documents using their existing tool definitions.
- **`worktable doctor` on servers without previews:** Previews that can't start are a warning, so `worktable doctor --check` passes on a server that runs everything else. When the preview browser is missing system libraries, `doctor` names them and, on Debian or Ubuntu, the command that installs them.
- **Edit keeps your place:** Pressing **Edit** on a Markdown Doc keeps the line you were reading where it was and puts the caret in it, instead of opening at the top. A rich Doc that opens while you scroll its preview keeps your place the same way.
- **Code languages:** A Doc whose code is marked with a language the editor doesn't list, such as `txt`, opens instead of showing an error. Common names for plain text are recognized, other languages show by their own name without highlighting, and code marked with no language stays unmarked, so a Doc converted to rich text and back keeps its code fences as written.

## [0.1.25] - 2026-10-20

### Added

- **Cloud plans:** Worktable Cloud has three plans per Worktable: Solo, free for one person, Team for up to 12 people and Business for up to 50, with unlimited agents on every plan. Pending invitations count toward a plan's people.
- **Setup:** A new Worktable takes three steps: name it, connect your agent and invite your team. Connecting groups agents by how they work, on demand or always on, and shows the command or address for the one you pick, then waits for it to connect. On a self-hosted Worktable with an owner password, setup asks for your email so teammates can join, and you keep signing in with the same password.
- **Getting Started:** New Worktables start with a Getting Started Space that everyone can see. Its home lists your own first steps: connect your agent, give it a task and, for the owner, invite your team. Each one ticks off when it happens. Guides cover what agents can make, prompts to try, reviewing with your agent, always-on agents and Records. It sits at the top of the sidebar, with a line on **Home**, until you remove it. Existing Worktables keep their Welcome Space.
- **Joining a team:** Members skip the owner's setup and open the Space they were invited to, with a short welcome. On self-hosted Worktables, the join page names the Worktable, who invited you and the Space.
- **Invitation email:** Worktable Cloud emails each team invitation, and **Settings → Team** shows whether it was sent, with **Copy link** and **Resend**.
- **Starting Space:** An invitation can name a Space that opens for the new member when they join, granting access if that Space is restricted.
- **Full plans:** Inviting more people than a plan holds says so where you invite and offers the next plan to the person who pays; on Solo it's where a paid plan starts, and the people you typed are invited once it's active.
- **Subscription settings:** **Settings → Subscription** shows the plan, how many people it holds and the next charge, and lets the person who pays change, manage or cancel it.
- **Payment reminders:** When a Cloud payment fails, owners see a banner straight away and members see one two days before access locks.
- **Your own groups and pins:** Organize the sidebar your way without changing it for anyone else. Pin a Space to keep it at the top, and sort Spaces into groups from **Change Group** in the Space menu or the **+** beside Spaces. Pinned, each group and your other Spaces show as sections you can collapse, and groups can be renamed or removed. Your arrangement follows you to your other devices. Anyone who can see a Space can pin it or group it. You start with the groups your Spaces already had.
- **Worktable menu:** The top of the sidebar shows your Worktable's name and opens a menu with where it lives and **Worktable Settings**. In Desktop, **Switch Worktable** there opens the Worktable chooser, as **Workspace → Change Connection** does.
- **You in the sidebar:** The bottom of the sidebar shows who is signed in and their role. Its menu opens your **Profile** and **Preferences**, switches the theme, and has **Sign Out** wherever you have a session, including for team members on Worktable Cloud and on self-hosted Worktables with an owner password.
- **Colors for Worktables, Spaces and people:** Each Space shows its icon on its own color in the sidebar, breadcrumbs, search and its page, the same for everyone. Choose it with **Icon and Color** in the Space menu. Your Worktable has a color too, chosen in **Settings → General**, and people get their own color behind their initials. New Spaces get a color unlike the others', and existing Spaces get one when you update.
- **Doc titles:** A new doc opens on its title, with its name in grey until you type one, and takes the title's name when you leave it. A rich doc without a title shows its name where the title goes; click it to add one.
- **Doc byline:** A line under each Doc's title shows who last edited it and when. Open it for the Doc's recent activity and **Version History**. Beside it, a count with an inbound arrow opens everything that links here: docs with the sentence each link sits in, records whose doc field names it, and HTML Docs with a button or link that opens it.

### Changed

- **Joining on Cloud:** A Worktable Cloud invitation link names the Worktable and who invited you before you sign in, and **Accept invitation** lets you create an account with the invited address or sign in to the one you have, then joins you without asking again.
- **Cloud invitations:** A Worktable Cloud invitation can be accepted only by an account with the invited email address.
- **Invitation status:** An invitation that wasn't emailed says why, in setup and **Settings → Team**, and offers **Send again** when trying again can help.
- **Who pays:** The person who pays for a Cloud Worktable stays an owner; they can't be removed or made a member.
- **Plan changes:** Upgrading or downgrading a Cloud plan asks you to confirm first and shows the new monthly price.
- **Team settings:** People and pending invitations share one list in **Settings → Team**. Change someone's role from the menu beside them, which says what Owner and Member allow. To invite someone straight into a Space, use that Space's access settings. On Cloud, **Switch Worktable** moved to the Worktable menu.
- **Worktable Link:** Linking a device asks for a Worktable rather than a subscription, and names how many devices its plan links.
- **Settings:** Sections are grouped into **You**, your Worktable and **Support**. Your display name moved to the new **Profile** section, and the Cloud **Account** section is now **Subscription**.
- **Sidebar:** Tapping a Space opens or closes it instead of going to its page, and **Space Home** is the first row inside. Folders show a folder icon instead of an arrow, in the sidebar and in the page menu on phones. The sidebar remembers what you left open on each device. On phones, each row has a single menu with **New** at the top, and menus for docs and folders say **Rename**, **Archive** and **Delete**.
- **Activity on a team:** Activity names other people. **You** means only you.
- **Rename:** Renaming a doc changes its title, starting from the name you see, and its file follows. Home, Space Home and Activity name docs by their title, as the sidebar does.
- **Archive date:** On a temporary Doc, the archive date now sits under the title, where it also shows on phones.
- **Version history:** Edits you or an agent make in a row are kept as one version until there is a 10-minute pause, so history shows meaningful steps. An edit by someone else, a restore or a checkpoint starts a new version.

### Fixed

- **Search:** The first search after Worktable starts is as fast as later ones, including when Spaces are added while it starts.
- **Rename:** Renaming a doc or folder to a name that's already taken says so in the dialog instead of failing, including when someone has the other doc open.
- **Small elements:** Elements meant to take no space, such as the anchor for the @mention menu in thread replies, no longer take up extra room.

## [0.1.24] - 2026-10-16

### Added

- **Worktable for Teams:** Share one Worktable with your team, on local, self-hosted or Cloud Worktable. Invite people from **Settings → Team** by copying an invitation link for each of them. On local and self-hosted Worktable, choose **Enable Teams** there first and create your account. No email service is needed, and your content and history are kept. Everyone then signs in with their own account, in the browser and in Desktop. Owners can open and manage every Space. Members can invite others and manage the Spaces they create.
- **Space access:** A Space is open to the whole team with **Everyone can read and edit**, or limited to **Only selected people and agents**, each with **Read**, **Read and edit** or **Manage access**. Change it from **Manage access** in the Space menu or in **Settings → Team**. New Spaces are open to the team. When you turn on Teams, existing Spaces stay restricted until an owner shares them. Threads follow their Space's access, and renaming, archiving or deleting a Space needs **Manage access**.
- **Agents on a team:** An agent you connect from **Settings → Agents** is yours and follows your Space access. You can limit it to some Spaces, but then it can't use Worktable threads. Owners register team agents in **Settings → Team**. A team agent has its own Space access, given by the people who manage each Space, and an owner chooses whether it can read or post in Worktable threads. Agents can't invite people or change access. Removing a member signs them out and disconnects their agents. On a team, connect agents from Settings rather than with `worktable mcp setup` or `worktable agent invite`, which are for one-person Worktables.
- **Password resets:** On a local or self-hosted team, an owner creates a **Password reset link** in **Settings → Team** for a member who forgot their password. The link works once, expires after 24 hours and signs that person out everywhere. Owners' and operators' passwords are reset on the machine Worktable runs on, where `worktable team reset-password <email>` prints a reset link.
- **Operators:** Owning a team Worktable doesn't give access to the machine it runs on. Operators can reach its files and make full backups, which keep people and their Space access. After a full restore, everyone signs in again and agents reconnect. An operator can make another member an operator from **Settings → Team**, and `worktable team operator grant <email>` does it on the machine.
- **Teams on Worktable Cloud:** After you sign in, choose a Worktable or create one. Each Worktable has its own subscription, and Desktop remembers the one you open. Billing stays with whoever pays: becoming an owner doesn't give access to billing, and **Your subscriptions** in **Your Worktables** manages billing even after you leave a team. Agents connected through the shared Cloud MCP address keep working with your default Worktable.
- **Worktable Link:** Choose which Worktable subscription a device uses when you turn on Worktable Link. Turning on Teams pauses Link. Turn it on again in **Settings → Worktable Cloud** to connect your Cloud account to your member account. AI apps connected through Link get that member's Space access.
- **Release channels:** A local or self-hosted service can follow the beta channel with `worktable update --channel beta` to get changes before they are released. Beta builds are published for Linux x64. **Settings → System** shows the channel and the commit the running version was built from.
- **Desktop beta updates:** Desktop can follow the beta channel too. Turn on **Settings → System → Beta updates**, or choose **Worktable → Beta Updates**, and Desktop installs signed beta builds as they are published, a few times a day at most.
- **New in folders:** A folder's **New** menu creates Drawings and HTML Docs as well as Docs.
- **Code blocks:** Every code block shows its language with Wrap and Copy buttons. Wrap applies to all code on this device.
- **Wide tables:** A table wider than the page can expand to fill the reading area.
- **HTML in Markdown:** Markdown Docs show formatting HTML such as `<details>`, `<kbd>`, `<sub>`, `<sup>` and `<mark>`. Scripts, styles, frames and forms are left out.

### Changed

- **One look for every Doc:** Markdown and rich text Docs now read the same, with more space between paragraphs, quieter quotes and tables, a lighter bold, and no rule under section headings. Share pages match.
- **Diagrams:** A diagram sits on the page without a card. Its name shows as a caption, and its controls appear when you point at it. A collapsed diagram is a single framed row.
- **Toggles:** Toggles open and close smoothly.
- **Opening a Space:** A Space shows its title, description and Activity right away. Its pins, docs and record collections load together instead of one after another.
- **Cards and dark mode:** Cards are quieter in light mode. In dark mode, drawings, diagrams and the editor use the same greys as the rest of the app, and the menu item you point at stands out.
- **Drawings:** New drawings start without a grid.
- **Updates:** If Worktable can't reach the release server, `worktable update` and the **Software update** panel keep the installed version instead of installing whatever is newest. When releases are paused, Worktable offers no new version until they resume.
- **Desktop updates:** Desktop installs only the release currently offered. When releases are paused, it offers no new version and doesn't install one it already downloaded. If it can't reach the release server before installing, it keeps the current app.
- **Private logs:** Worktable's logs no longer name your documents. Requests are logged by route, documents by an opaque id, and errors without their messages, unless you set `WORKTABLE_DEBUG=1`. When something goes wrong on the server, Worktable shows a short error ID that matches the log line.
- **Log rotation:** On local and self-hosted Worktable, each background service log rotates at 10 MB and keeps three older copies, so logs no longer grow without limit.

### Fixed

- **Cloud backups:** Backing up a Worktable with many files no longer fails.
- **Shared Docs:** Checklists and toggles display correctly, and wide tables no longer make the page scroll sideways on phones. Footnotes, links and table alignment in shared Markdown Docs are kept.
- **Opening rich text Docs:** Nothing moves when a Doc becomes editable. Its title stays put, and while it opens, its images, checklists, toggles, colors and tables already look as they will.
- **Block handles:** The add and drag handles beside a block line up with its first line of text, including headings.
- **Wide Markdown tables:** A table wider than the page scrolls inside its own box, and long links wrap, so a Markdown Doc no longer scrolls sideways.
- **Drawings:** Text you type in a drawing stays in view instead of wrapping onto a hidden line. Double-clicking inside a hollow shape edits its label, and the label stays where it is when you finish.
- **Annotations:** A new annotation starts blank, even on a block you annotated before. The **Annotate** button is the same size as the controls beside it.
- **Threads:** While you type a message, the cursor stays with your text instead of falling behind it or sitting on a different line. Sender names line up with their avatars, and the ChatGPT and Codex logos fill theirs.
- **OpenClaw:** Version 0.0.17 of the Worktable plugin loads on current OpenClaw releases.

## [0.1.23] - 2026-10-14

### Changed

- **Opening documents:** Docs and HTML Docs you've opened before appear right away, without waiting for the server. Others open sooner from the sidebar, Home, search and pins. Worktable checks the document in the background while showing it, and you can edit it once that check finishes. Edits made elsewhere, including outside Worktable, still appear.
- **Threads:** Long threads and the Threads list open faster, most of all on phones. A thread shows its newest messages first and adds earlier ones as you scroll up, so your browser's find covers only the messages shown so far. Opening a thread keeps your place in the Threads list, and on phones, going back returns to it.
- **Screens open sooner:** Once your workspace is open, Worktable loads the code for Spaces, documents, the editor and threads while the app is idle, so the first visit to each waits only for its content. It skips this when your browser asks to save data or the connection is 2G.
- **Settings → Agents:** Every section starts collapsed, including **Coding agents** and **Access tokens**.
- **Setup skill:** When Worktable isn't installed yet, the Worktable setup skill links to the install pages and asks you to run the installer yourself. Your agent no longer runs a downloaded script for you. OpenClaw gets this with version 0.0.16 of the Worktable plugin.
- **Sign-in:** The sign-in screen no longer shows a **Source code** link. It's still in **Settings → System**.

### Fixed

- **Documents in another Space:** Opening a document in another Space, for example from Recent on Home, no longer shows that Space's overview first.

## [0.1.22] - 2026-10-12

### Added

- **Hermes:** Connect Hermes Agent during onboarding or from **Settings → Agents → Hermes**. Hermes answers thread messages addressed to it and uses Worktable's tools and skills, with a pairing code on local or self-hosted Worktable or a sign-in on Cloud.
- **Agents in Settings:** Each connected agent shows its platform's logo, its name, and where it runs. Select **Edit** to rename it, pick an icon from the same library as Spaces, or change what it may do. Agents set up with `worktable mcp setup`, the **Claude and ChatGPT** and **Manual setup** panels, or a token made with an agent name appear there too. On local and self-hosted Worktable for now.
- **Approve an agent:** On local and self-hosted Worktable, `openclaw worktable connect --server <address>` and `hermes worktable connect <address>` work without a pairing code: they print a link where you check the agent's code and approve it with its name, icon, and access. The agent keeps waiting through a dropped connection or a Worktable restart. OpenClaw needs version 0.0.15 of the Worktable plugin.
- **Agent access:** Choose an agent's access when you connect it: **Threads**, **Read workspace**, and **Edit workspace**. All three are on by default, including for OpenClaw on local and self-hosted Worktable.
- **Row Height:** Choose how much of each value a records table shows with **Row Height** in the collection's **⋮** menu: **Single Line**, **Two Lines**, or **Full Text**. Each collection remembers its choice.
- **Reorder columns:** Drag a column header onto another to move it. The column settings still have arrows for keyboard and touch.

### Changed

- **Faster start:** Worktable shows your workspace sooner when you open or reload it, and HTML Docs open sooner. The difference is largest on phones and slow connections.
- **Version history:** Worktable now keeps 30 days of version history by default. **Settings → History** offers 30, 90 or 180 days, or the last 7 versions of each doc. Keeping everything is no longer offered. Workspaces that kept everything (the previous default) or the last 50 versions of each doc move to 180 days, and **Settings → History** shows a notice. Shortly after the update, versions older than 180 days are deleted, except each doc's newest version. To keep them, export your workspace with **All history** from **Settings → Import & Export** before updating.
- **Faster on large workspaces:** On workspaces with around a thousand documents, opening a document, the Spaces list, a Space's Docs, Recent, and threads take tens of milliseconds instead of half a second to a few seconds. Pending and Activity load several times faster, and Home and open Docs make far fewer background requests.
- **Search:** Search looks inside every document. Before, a large workspace searched the content of only some documents and matched the rest by title. Search right after an edit takes a fraction of a second instead of seconds.
- **Saving while you type:** A Doc saves at least every 10 seconds while you keep typing, so agents read your latest text. Before, it saved only once you paused.
- **Faster first load:** The app loads about a quarter less code before it first appears and serves its own fonts instead of loading them from Google Fonts and Fontshare. Share links open many times faster after their first view.
- **New versions:** After Worktable updates, an open tab loads the new version the next time you go to another page.
- **Local agents:** When Worktable is already running for the same workspace and doesn't require an MCP token, an agent connected with `worktable mcp stdio` works through it, so the open app shows the agent's changes as it makes them.
- **Desktop updates:** Desktop checks for updates every six hours while it runs, downloads them in the background, and installs them the next time you quit, or right away when you restart to update. If updating the app needs an administrator password, quitting leaves it unchanged, so restart to update instead. With a local workspace open, Worktable tells you when an update is ready, and **Settings → System** shows its progress with **Restart to update**. **Worktable → Check for Updates…** opens that page.
- **Connecting during onboarding:** Onboarding shows each agent's logo, walks through connecting it step by step, and lets you choose its name and access first.
- **Names in threads:** Renaming yourself or an agent updates the threads you are already in, so @mentions of the new name reach you or the agent there.
- **Editing records:** In edit mode, a text cell opens a field over the cell that wraps long values and grows as you type; Tab saves and moves to the next cell. The edit button reads **Done** while editing is on. In record details, text stays in place when you start editing, long values wrap, and every field in the schema is shown.
- **Grouped tables:** Groups follow the order of the field's options, collapse and expand from their headings, and hide the grouped column, since each heading already names it. Group headings show the record count and no longer show number totals.
- **Record details:** On the full record page, a record with no long-text or document fields shows its fields in the main column instead of beside an empty panel. **Copy Record ID** is in the record's menu.
- **Server logs:** The server logs only requests that fail or take longer than 500 ms. Set `WORKTABLE_DEBUG=1` to log every request.

### Fixed

- **New local workspaces in Desktop:** Creating a local workspace in Desktop finishes setting up the Welcome Space instead of stopping at "Welcome took longer than expected to finish."
- **Desktop recovery:** When your local data was saved by a newer Worktable, the recovery screen offers **Check for updates**. After a failed or interrupted update, **Try again** comes first, and the download link names the version it installs.
- **OpenClaw setup:** Settings and onboarding show the ClawHub install command from the documentation, so `openclaw plugins update worktable` keeps the plugin current.
- **OpenClaw on Worktable Cloud:** With version 0.0.15 of the Worktable plugin, connecting OpenClaw to Worktable Cloud shows the complete sign-in link and accepts the claim code as displayed, so the connection can finish.
- **ChatGPT desktop:** A token generated for ChatGPT desktop shows ChatGPT in **Settings → Agents** instead of Codex.
- **Workspace upgrade:** A workspace that still has annotations from deleted documents finishes upgrading instead of stopping at **Workspace upgrade needs attention**, and that screen now shows the Worktable icon.
- **Records table:** Selecting a row no longer nudges the rows below it.
- **Phones:** The sidebar no longer flashes open while the app loads.

## [0.1.21] - 2026-10-09

### Added

- **Activity:** Home and Space Home show what people and agents did as a timeline in a side panel, newest first, including agents replying right now. The Activity page in the sidebar lists everything, filtered by Space, by you, or by a single agent.
- **Pending:** Home and Space Home show thread messages assigned to you, agent replies to your open comments, and messages that could not be delivered.
- **Pinned in the sidebar:** A Space's pinned docs appear at the top of its sidebar tree.

### Changed

- **Home:** Opens with today's date and a New menu, then Pending, Recent docs with a Space filter, and the temporary docs that archive soonest, each with Keep.
- **Space Home:** Leads with the Space's description and pinned docs and their notes, then Recent and Temporary docs, its folders and record collections, and its Activity.
- **Pins:** "Start here" is now **Pinned**, and the document menu says Pin and Unpin. Agents read and set a Space's pins through the `pins` field of `worktable_spaces` and `worktable_discover`, which replaces `startHere`; existing pins are unchanged.
- **Search:** Sidebar search can include archived results. Home no longer has its own search panel.

## [0.1.20] - 2026-10-06

### Added

- **Mobile annotations:** On phones, select text and choose Annotate to leave a comment or instruction on that passage, with the note field ready to type.

### Changed

- **Agent plugin:** Updating the Worktable plugin in Claude Code or Codex brings the latest skill guidance. Set up Worktable is now a separate download from its page in the documentation.
- **Agent tool names:** Agent directories show each Worktable tool by name, and the Space tool is now called Manage Worktable spaces to match everything it does.

## [0.1.19] - 2026-10-05

### Added

- **Agent setup skill:** Agents can help install Worktable, connect to a workspace, and install the skills they need.
- **Breadcrumb navigation:** Breadcrumbs open the space, record collection, or thread list they name, and folders open a menu of their contents. Breadcrumbs now use the same names as the sidebar.
- **Page menu on phones:** On narrow screens, tap the page title to see where the page lives, browse its folders, and reach its actions. The header keeps only the page's main action.

### Changed

- **Documentation:** Reorganized user guides, agent guidance, workflows, and references, with downloadable skills and examples for the current product.

### Fixed

- **Record tables:** Sorting, filtering, and opening or closing record details keep your place in the table, with column headings available while results load or a search is empty.
- **Documentation interactions:** Sidebar navigation keeps its place, copy buttons behave consistently, and search keeps existing results visible until new matches are ready.
- **Agent-created Spaces:** Agents can use your own group names instead of a fixed list.
- **HTML data requests:** HTML Docs with network permission can fetch external data while external scripts and styles remain blocked.

## [0.1.18] - 2026-10-03

### Fixed

- **Drawing preferences:** Drawings keep their selected grid background after reopening and start with the selection arrow active.

## [0.1.17] - 2026-10-03

### Added

- **Find exact text in Docs:** Agents can find exact text or a regular expression across Docs, with line numbers and surrounding lines, and read long Docs in line ranges.
- **Find documents by pattern:** Agents can list documents whose path matches a glob, such as `plans/**/2026-*` or `**/*-review`, together with the folder, format, and lifetime filters.
- **Document diffs for agents:** Agents can compare a Doc or HTML Doc with an earlier revision or version and get only the changed lines, so resumed work starts from what changed.

### Changed

- **Lifetimes in HTML and drawing reads:** Agents listing or reading HTML Docs, or inspecting drawings, now see whether each one is durable or temporary and when a temporary one archives.
- **Agents edit Docs by exact text:** Agents change a Doc by replacing exact text copied from what they read, and everything they did not change stays as it was: formatting Markdown cannot show, block identity, and the comments anchored to that text. Markdown files keep every character outside the edit. Reading a Doc always returns Markdown with its current revision.
- **Agent edits no longer interrupt your typing:** When an agent edits or rewrites a Doc you have open, only the blocks it changes are updated, so what you are typing elsewhere in the Doc stays put. An agent working from an earlier read is refused only if you changed the same blocks.
- **Breaking for agents:** The `patch` action of `worktable_docs_write` is removed in favor of `edit`, replacing an existing Doc with `write` now requires the revision from the latest read, and Doc listings no longer include `readFormatHint`. Reconnect MCP clients and update installed Worktable skills.

### Fixed

- **Agents can manage Spaces:** Agents with content access can rename, describe, archive, and restore Spaces and set their Start here pins, including on Worktable Cloud. Only you can delete a Space.
- **Clearer permission errors:** When an agent lacks the access an action needs, the error names the missing permission and says you can grant it by reconnecting the agent with broader access.
- **OpenClaw replies across restarts:** An OpenClaw agent's reply is no longer lost when Worktable restarts or is briefly unreachable during its turn; the reply is posted once Worktable is back, and an interrupted turn is retried instead of being reported as complete.

## [0.1.16] - 2026-10-02

### Added

- **Document lifetimes:** Documents are durable or temporary. A temporary document archives itself 7 days after its last edit, rename, or comment, or on a date you choose, and comes back durable when restored.
- **Start here:** Pin up to seven documents as a Space's starting points; pins follow renames and show when a document was archived.

### Changed

- **Agents choose a lifetime:** Agents must choose durable or temporary when they create a document, can change it later, and can list or search one folder at a time.
- **Home:** Home lists recent documents across Spaces, sorted by update or creation and filterable by Space, and orders Spaces by their latest document activity.
- **Space Home:** Space Home leads with Start here, then recent documents and temporary documents with their archive dates.
- **Creating documents:** Documents created in the app start temporary by default, and the Space's + menu remembers your choice. Files added on disk and documents created through the CLI or REST API stay durable unless you choose otherwise.
- **Space navigation:** Click a Space's name in the sidebar to open it; the arrow beside it expands its contents.
- **Quieter documents:** Documents no longer show who last edited them next to the title, stale markers, or a review status. Version history still shows who made each change.

### Removed

- **Automatic lint comments:** Worktable no longer adds broken-link, orphan, or length comments to documents, and resolves the ones it added before. Agents still get a warning when a write links to a missing doc.
- **Review and staleness fields:** Document reads, lists, and search results for agents no longer include review or staleness fields.

## [0.1.15] - 2026-10-02

### Added

- **Diagram viewer:** Open any Mermaid diagram fullscreen to zoom, pan, and download it, including on phones.
- **Record field editing:** Click a record's title or field in its details to edit it directly, on full pages and mobile drawers.

## [0.1.14] - 2026-10-01

### Added

- **Agent drawing tools:** Agents can inspect, create and edit diagrams, preview changes, and undo or redo their drawing edits.
- **Document previews:** Agents can view PNG previews of drawings and HTML documents, including focused crops and capture diagnostics.

### Changed

- **Drawing experience:** Drawings match Worktable’s colors and typography, stay editable while fonts load, and preserve local work during agent updates.

## [0.1.13] - 2026-09-30

### Changed

- **Drawings in every workspace:** New workspaces support drawing documents immediately, and existing workspaces upgrade automatically before editing resumes.
- **Workspace upgrades:** An upgrade screen keeps you informed while documents are prepared and offers a retry when an issue needs attention.

### Fixed

- **Preserved workspace data:** Upgrades, imports, and restores retain document identity, annotations, HTML state, and compatible history while keeping a rollback copy for an existing workspace upgrade.
- **Reliable document actions:** HTML titles, document moves, folder deletion, and interrupted-operation recovery work consistently after an upgrade.
- **Large workspace verification:** Repeated document and backup checks release file resources instead of eventually exhausting the process limit.

## [0.1.12] - 2026-09-23

### Changed

- **Clearer settings:** Desktop settings have more space, grouped navigation, readable labels and descriptions, and simpler Cloud and Import & Export layouts.

### Fixed

- **Faster settings opening:** Settings appears promptly while individual tabs load, and switching tabs preserves in-progress work.

## [0.1.11] - 2026-09-23

### Added

- **Clear workspace:** Remove workspace content and history from Settings with typed confirmation while keeping your workspace identity and preferences.

### Fixed

- **Workspace exports:** Excluded history no longer blocks exports, and incompatible history can be skipped explicitly without changing original files.

## [0.1.10] - 2026-09-22

### Added

- **Cloud workspace backups:** Save and restore whole-workspace backups from Settings, with hourly backups for changed workspaces and Undo after restoring.

### Changed

- **Worktable Link settings:** Sign in to Cloud locally, then pause or resume remote access while keeping your MCP URL and share links.

## [0.1.8] - 2026-09-22

### Fixed

- **Settings startup:** Update notifications and other shortcuts open Settings reliably while the sidebar is still loading.

## [0.1.7] - 2026-09-22

### Changed

- **Faster document opening:** Saved document content appears sooner while the editor prepares, with smaller initial downloads and faster large-document initialization.

### Fixed

- **Consistent loading:** Documents and HTML docs use coordinated loading states, with the opening status in the existing sync indicator and matching document spacing.
- **Document navigation:** Renamed documents and folders open reliably, and the editor preserves the reading position when it becomes ready.

## [0.1.6] - 2026-09-22

### Added

- **Linked devices:** A limited Cloud rollout connects AI apps and read-only document sharing to up to three local or self-hosted installations while online.

### Fixed

- **Local installation:** Installation links point to the supported CLI setup while signed Desktop downloads are unavailable in the current release.

## [0.1.5] - 2026-09-20

### Added

- **Open source:** Worktable source is available under AGPL-3.0-only, with source links in the app and existing component licenses retained.

### Fixed

- **Connector downloads:** Standalone agent connectors and Claude Desktop extensions retain application licensing, third-party notices, and the exact public source reference in public builds.

- **Local access controls:** Local browser access is restricted to Worktable, and scoped credentials and token revocation are enforced across REST and realtime connections.

- **Review attribution:** Agent changes retain agent attribution, and human review actions require the human owner.

- **MCP bridge shutdown:** Local bridge processes exit cleanly when their client disconnects.

- **OpenClaw connection recovery:** Connections recover after failed initialization, and stopping a connection cancels pending setup requests.

## [0.1.4] - 2026-09-13

### Changed

- **Agent thread guidance:** Marketplace plugins now distinguish mentions, assigned responses, and replies without triggering unintended reply loops.

### Added

- **Drawing documents:** Sketch alongside your docs with Quickdraw, automatic saving, PNG export, and agent access on Worktables using V2 document storage.

- **Unified document workflows:** Connected agents can browse, search, read source, create, edit, version, move, archive, restore, and delete supported document formats through shared tools.

- **Movable HTML docs:** File HTML docs into folders while bookmarks, agent reads, history, comments, and saved interface state follow the new path.

- **Movable document folders:** Rename folders containing both Docs and HTML Docs while bookmarks, history, comments, and open views follow the move.

- **Archived document folders:** Archive and restore folders containing both Docs and HTML Docs as one change from the sidebar or connected agents.

- **Permanent document folders:** Permanently delete folders containing both Docs and HTML Docs as one all-or-nothing change from the sidebar or connected agents.

- **Interactive folder homes:** Agent-built HTML docs can open supporting documents directly, with links that keep working when paths move.

- **Plain-file HTML docs:** V2 workspaces store HTML beside Markdown and rich-text documents, with safe default permissions for files added directly on disk.

### Fixed

- **Lighter editing cursor:** The document editor now uses the lighter code-accent blue for a softer cursor in dark mode.

- **Safer document changes:** Format conversion, moving, version restoration, and deletion now preserve document identity and recover cleanly if Worktable stops mid-change.

- **Rich document annotations:** Block handles remain available after adding or cancelling an annotation, so you can continue working without refreshing.

## [0.1.3] - 2026-08-22

### Changed

- **Unified artifact controls:** Documents, HTML docs, records, and threads now share consistent navigation, header actions, contextual panels, and responsive drawers.

- **Markdown editing:** Edit Markdown docs as rich text and save compatible rich docs back to Markdown.

### Added

- **Collaborative threads:** Threads now support group conversations, visible mentions, directed replies, and automatic replies from always-on agents in one-on-one threads.

- **Help in Settings:** Find support, documentation, privacy, and terms links in Settings, with policies matched to each deployment.

### Fixed

- **External link navigation:** Links to other websites from documents and thread messages now open in a new tab instead of replacing Worktable.

- **Reliable in-app updates:** Starting another update no longer reloads Settings early or leaves the completed update still appearing as available.

## [0.1.2] - 2026-08-12

### Added

- **Guided first setup:** New Worktables now collect names, connect multiple agents through deployment-appropriate steps, and offer a useful first prompt or OpenClaw Thread.

### Fixed

- **Reliable Cloud checkout:** Checkout now opens correctly and unpaid sessions return to the checkout action instead of waiting for a payment that has not started.

## [0.1.1] - 2026-08-10

## [0.1.0] - 2026-08-10

### Added

- **Cloud document sharing:** Share live, view-only Docs and safe HTML representations with an unlisted link.
- **Agent skill installation:** Install and manage Worktable skills for Claude, ChatGPT/Codex, and other compatible agents through plugin packages, Desktop, the CLI, a standalone installer, or automatically via OpenClaw.

### Changed

- **Clearer billing and setup:** Worktable now uses simpler language and stronger action hierarchy across billing, Desktop setup, recovery, and updates.
- **Smaller agent results:** Worktable keeps structured MCP results while sending a compact JSON text fallback.
- **Neutral agent discovery:** Worktable now exposes factual MCP metadata and technical format and runtime contracts while distributing optional workflow guidance as Agent Skills.

### Fixed

- **Polished desktop chrome:** Desktop toolbars now share the macOS title bar, align document breadcrumbs consistently, and preserve the intended cursor over interactive workspace content.

## [0.0.53] - 2026-08-05

### Changed

- **Reliable agent tool results:** Worktable now publishes and validates structured output contracts for every MCP tool.

### Fixed

- **Reliable first launch:** Worktable now handles a rare startup timing race without interrupting workspace setup.

## [0.0.52] - 2026-08-05

### Added

- **Official ChatGPT plugin:** use Worktable as ChatGPT Company Knowledge, create durable Docs, HTML workspaces, and Records, and exchange thread messages while ChatGPT is active.
- **Cloud support:** get account, billing, connection, and workspace help from a dedicated public support page.

### Changed

- **Cleaner sidebar header:** The sidebar now leaves theme controls to Settings → Appearance and gives the logo and workspace search more breathing room.
- **Calmer thread conversations:** Threads now preserve reading position and per-tab drafts while presenting Markdown, reply context, and delivery status more clearly.

### Fixed

- **Reliable agent disconnects:** Retrying a failed Cloud OAuth disconnect no longer restores access from the earlier authorization.

## [0.0.51] - 2026-08-02

### Added

- **Landing discovery:** public sites now provide crawler guidance, agent-readable summaries, structured metadata, and branded social previews.

### Changed

- **More useful first workspace:** new Worktables now open with a guided welcome, practical prompts, a Mermaid-backed rich document, connected Records, and an interactive board.
- **Privacy-focused analytics:** public sites now use cookieless anonymous measurement with Do Not Track support and a per-site opt-out.

### Fixed

- **Reliable local startup:** Worktable now waits for exact ownership proof when a valid local service is temporarily busy.
- **Consistent record queries:** Indexed and file-backed record queries now return the same stable order when sort values match.

## [0.0.50] - 2026-08-01

### Changed

- **Calmer Cloud setup:** new hosted workspaces now show a branded transition with clearer progress and recovery actions while Worktable gets ready.
- **Simplified legal information:** public sites now group legal links separately, with Worktable Cloud refund terms included in its terms of use.

### Fixed

- **OpenClaw plugin installation:** ClawHub installs now include the compiled plugin files required by OpenClaw.

## [0.0.49] - 2026-07-30

### Added

- **Native Worktable Cloud for Desktop:** sign in through the system browser, keep the rotating credential in macOS Keychain, and open the same hosted workspace without exposing tokens to its WebView.
- **Public legal and security policies:** review Worktable and Worktable Cloud terms, privacy, refunds, and vulnerability reporting from each site.

### Fixed

- **Reliable Desktop Cloud sign-in:** Worktable Desktop no longer rejects valid WorkOS sign-in requests when the Mac and gateway clocks differ slightly.

## [0.0.48] - 2026-07-30

### Added

- **Portable workspace packages:** export a compressed `.wtb` with selectable history and an offline browser, then safely replace another workspace while preserving its identity.

## [0.0.47] - 2026-07-30

### Fixed

- **Cloud checkout from Account:** Subscribe now opens secure checkout directly when a signed-in workspace still needs payment.

## [0.0.46] - 2026-07-29

### Added

- **Worktable Cloud subscriptions:** start a $7.99 monthly workspace through secure hosted checkout, manage billing from Account settings, and retain full workspace export if billing access is suspended.

## [0.0.45] - 2026-07-29

### Added

- **Cloud agent setup and management:** connect coding agents without copying tokens, see and disconnect OAuth or OpenClaw connections, and register always-on OpenClaw participants with conversation-limited access.
- **Signed Desktop updates:** Worktable Desktop checks for signed releases, asks before downloading and restarting, and keeps a signed manual recovery path if installation fails.

### Fixed

- **Reliable service restarts:** updates and Desktop restarts now recover when an older runtime lease mislabels a manager-owned background service.

## [0.0.44] - 2026-07-28

## [0.0.43] - 2026-07-27

### Added

- **Worktable-level threads:** general agent conversations now live in Worktable, shown alongside Space threads in one top-level Threads view.

### Changed

- **OpenClaw connects to the whole Worktable:** new pairings no longer require a Home Space.
- **Clearer agent setup:** Settings groups OpenClaw with always-on agents, separates verified connections from access tokens, and shows last use without implying live presence.

### Fixed

- **Cloud document syncing:** hosted documents reconnect and persist edits instead of remaining stuck on "Syncing."
- **Distinct Cloud agents:** separately authorized MCP apps now stay distinct in threads and agent-authored changes, even when they share your account.

## [0.0.42] - 2026-07-26

## [0.0.41] - 2026-07-25

### Added

- **Durable agent conversations:** exchange messages in Space threads, continue follow-ups with the same agent context, follow delivery progress, and catch up after disconnects.

## [0.0.40] - 2026-07-24

### Fixed

- **Accurate document authorship:** version history no longer occasionally labels agent edits as external file changes.

## [0.0.39] - 2026-07-22

### Added

- **Connect Worktable Desktop to your own server:** save multiple self-hosted Worktable origins, sign in with the server's owner page, and switch or forget connections without disturbing local workspaces.

### Changed

- **Calmer update notices:** release badges remain visible, each release is announced once while Worktable is in view, and Settings continues to open on General unless you explicitly choose Review update.
- **Agent setup reorganized into expandable panels:** Quick connect, Desktop apps, and Manual install now live in separate disclosures, with a compact Connections summary that opens automatically when you have one.
- **Cloud sign-out feels native:** confirm in-app before signing out, and land back on the Cloud homepage with a signed-out banner and a one-click way to sign in again.

### Fixed

- **Update checks recover consistently:** concurrent checks are combined, failed checks retry on a bounded schedule, and Worktable never offers a blind update when release information is stale or unavailable.
- **Cloud sign-out works again:** the sign-out button now completes through the gateway's confirmation step instead of failing.

## [0.0.38] - 2026-07-20

### Changed

- **Cloud sign-out now syncs across tabs:** signing out of Worktable Cloud in one tab signs you out of every other open tab too.
- **Install Worktable Desktop from a trusted Mac disk image:** Apple Silicon releases now include a Developer ID signed and Apple-notarized DMG.
- **Connected agents favor Worktable for durable work:** agents now default to keeping context and artifacts in your workspace, preferring HTML docs for visual or interactive results.

## [0.0.37] - 2026-07-20

### Highlights

- **Consolidated the MCP API:** replaced 37 operation tools with 13 capability focused tools (reconnect your MCP client to pick up the change).
- **Connect desktop AI apps without editing config files:** a new Desktop apps panel in Settings → Agents lets you install a Claude Desktop extension or copy a direct endpoint for ChatGPT desktop.
- **Closing the desktop window no longer quits Worktable on macOS:** your workspace and agent connections stay live; reopen from the Dock or use Quit to fully shut down.

### Changed

- **Desktop setup feels at home on macOS:** first run begins with connection selection, calmer workspace guidance, and persistent workspace controls in the native app menu.
- **Desktop and CLI share one local workspace:** Desktop detects an existing CLI or background service install and offers to attach instead of starting a duplicate server.
- **Simpler Desktop connection-trouble screen:** it now leads with one recommended action, with logs and other options tucked behind a "More options" disclosure.
- **Consistent brand icon everywhere:** the sidebar, favicons, desktop app icon, and installable app icons now all use the same Worktable mark.

### Fixed

- **Fixed a false setup error:** Desktop no longer showed a "couldn't connect" screen while a new workspace was still finishing initial setup.
- **Codex connection respects a custom `CODEX_HOME`:** connecting Codex now writes its config to the location Codex actually reads when `CODEX_HOME` is set.
- **Workspace folder picker opens where you'd expect:** in Desktop, choosing a workspace folder now starts at your current or previously selected location instead of the OS default.
- **Sidebar toggle lines up with content:** the header's sidebar toggle now aligns with the content gutter instead of sitting slightly offset.

## [0.0.36] - 2026-07-17

### Changed

- **Settings adapt to your deployment:** Worktable Cloud hides local-only controls like Workspace URL and update checks, showing only settings that apply to your install.
- **Darker desktop sidebar:** the sidebar now sits visually recessed behind the main content, with clearer text hierarchy for space and navigation labels.

### Fixed

- **Codex connections repair reliably:** connecting or repairing Codex could leave its config broken; setup now repairs and validates it every time.

## [0.0.35] - 2026-07-16

### Fixed

- **Safer agent pairing:** connecting a client now checks every selected client before writing any config, and rolls back all changes if a check fails.

## [0.0.34] - 2026-07-16

## [0.0.33] - 2026-07-16

### Added

- **Cloud sign-out:** Account settings now shows your Cloud sign-in status with a clear Sign out action, landing you on a plain page to sign in again.

### Changed

- **Toasts match the design system:** notifications now use consistent styling, status colors and icons, and typography across the app.

### Fixed

- **Fixed docs stuck on "Syncing":** opening a doc right as its workspace comes online no longer leaves it stuck; it now syncs without a manual refresh.
- **Fixed Desktop setup hang:** a fresh Desktop install could get stuck before reaching the Welcome space; it now completes reliably.

## [0.0.32] - 2026-07-15

### Changed

- **Cloud agent connections use OAuth:** Worktable Cloud's Agents settings now walk you through OAuth sign-in instead of local access tokens, which aren't available there.
- **Smoother Cloud first run:** setting up a new Worktable Cloud workspace now shows a live status page instead of reloading, and takes you in automatically once it's ready.

## [0.0.31] - 2026-07-14

### Highlights

- **Records get new capabilities:** document links, index health checks with a one-click reconcile, and gentle schema advisories for oversized or duplicate fields.
- **Records get a fresh look:** the detail view opens in a resizable panel or full page, and the table gained a compact toolbar and reorderable columns.

### Added

- **Portable workspace export and import:** the CLI can now export your workspace to a single snapshot file and import it as a new workspace.

### Changed

- **Flatter, more neutral controls:** buttons, inputs, selects, checkboxes and switches shed their raised bevel for a cleaner flat look, with clearer shadows on menus and dialogs.

### Fixed

- **Version history ordering:** docs and widgets with versions saved in the same millisecond now correctly show the latest one as current, not an older one.
- **Mobile navigation drawer polish:** the mobile sidebar no longer shows overlapping translucent panels against the dimmed background.
- **Installed app launch scope:** fixed an issue where the installed Worktable app could open outside its intended window scope.
- **More reliable restarts:** the app now waits for in-progress edits to save before restarting, so changes are no longer lost.

## [0.0.30] - 2026-07-13

### Added

- **Shareable links from agent replies:** when an agent creates or edits a doc or widget, it can now share a clickable link back to you in chat.

### Changed

- **Sharper HTML doc design guidance:** agent-generated HTML docs and widgets now follow stronger visual design and comprehension standards for more polished, easier-to-scan results.

### Fixed

- **Editor hang on internal doc links:** documents containing a link to another doc no longer freeze the editor.

## [0.0.29] - 2026-07-11

### Fixed

- **Sidebar search polish:** result rows now have clear spacing, pressing Enter opens the top result, and excerpts no longer show raw markdown or repeat the title.

## [0.0.28] - 2026-07-11

### Highlights

- **Filter, group, and customize records:** narrow and group the records table, show or reorder columns, and preserve the current filters and table arrangement in shareable links.
- **Edit records and schemas inline:** edit any cell in place, manage a record fully from the peek panel, and add, rename, retype, or delete collection fields, right in the UI.

### Added

- **Search from any page:** the sidebar now has a persistent search that finds docs and records across your workspace, with match excerpts and highlights.
- **Update notifications:** a dot on the Settings button and a one-time toast let you know when a new version of Worktable is available.

### Changed

- **Refreshed Settings navigation:** the settings dialog now highlights the active section with a sliding indicator and shows a short description for each one.

### Fixed

- **Renaming a doc no longer breaks its links:** old bookmarks and authored links to a renamed or moved document keep resolving to it instead of 404ing.

## [0.0.27] - 2026-07-11

### Added

- **CLI agent pairing:** `worktable agent invite` and `worktable agent connect` pair a remote agent straight from the command line, no client config to hand-translate.

### Changed

- **No more raw tokens in setup output:** `worktable setup` and `mcp setup` point you to agent pairing instead of printing a bearer token and connection snippet.

## [0.0.26] - 2026-07-11

### Added

- **Records grid:** browse a record collection as a sortable, searchable table with typed columns, and click into any row for full detail.
- **One-line agent connect:** Settings → Agents now leads with a single command that installs and pairs a remote agent, with live status as each step completes.

### Changed

- **Connections replace access tokens:** the Agents settings list shows connected clients and machines with a last-seen status, instead of raw token records.

## [0.0.25] - 2026-07-10

### Highlights

- **New Settings:** a unified two-pane dialog (tabbed drawer on mobile) covering General, Appearance, Editor, Agents, History, and System, replacing scattered configuration screens.

### Added

- **Agent access tokens:** mint, reveal once, and revoke tokens for connecting AI clients, with a paste-ready connection snippet.
- **Doc version-history retention:** choose how long doc versions are kept: everything, 90 days, 30 days, or the last 50 per doc.
- **Automatic update checks:** choose whether Worktable checks for updates in the background.
- **Resizable sidebar:** drag the sidebar's edge to resize it; your preferred width is remembered.

### Changed

- **`worktable mcp print-config`:** shows token guidance for every client when a reachable install has no token yet, instead of a snippet that would fail.

## [0.0.24] - 2026-07-09

_Maintenance release._

## [0.0.23] - 2026-07-08

### Highlights

- **Widgets are now HTML docs:** one kind of doc alongside markdown and rich text, living in the same sidebar tree, folders, and space overview.
- **Version history for HTML docs:** every change (yours, an agent's, or on disk) becomes a restorable version you can browse, compare, and restore.
- **Annotations and freshness on HTML docs:** the same comments, review state, and stale markers your other docs already have.

### Changed

- **HTML docs open in place:** full-bleed in the main pane with a fullscreen toggle, instead of a framed preview that launched a browser tab.
- **Folders for agents:** agents can file HTML docs into folders by creating them with slash-style ids (for example `plans/q3-redesign`).
- **Mermaid editor:** diagram blocks open with the source collapsed, and the editor follows your light or dark theme.

### Added

- **Copy HTML:** copies an HTML doc's full source from the header or its menus, ready to paste into a conversation or another tool.
- **Archived banner:** archived HTML docs show a banner with one-click Restore, matching docs.
- **Live sidebar updates:** agent changes to HTML docs (create, rename, archive, delete) appear in the sidebar immediately.

### Fixed

- **Mermaid in exports:** copying, exporting, or reading a doc no longer drops its Mermaid diagrams; they come through as code blocks.
- **Table colors:** cells with custom text or background colors keep that formatting when saved.
- **Block selection outline:** selecting a Mermaid, image, or file block no longer shows a misaligned double outline.

## [0.0.22] - 2026-07-07

### Added

- **Doc export:** download any doc as a `.md` file, or print and save it as a clean PDF, from the header's export menu.

### Fixed

- **Mobile topbar icon:** shows the Worktable app icon instead of a generic lightning bolt.

## [0.0.21] - 2026-07-05

### Added

- **Nameless doc creation:** leave the name blank and Worktable names the doc `untitled`, then adopts its first heading as the title.
- **Copy as Markdown:** copies the current doc as clean markdown, even when it started as a rich document.
- **Sidebar drag-and-drop:** reorder documents and folders; your custom order is saved and syncs across clients.

### Changed

- **Docs site redesign:** a cleaner, flatter look with Worktable branding and tabbed navigation (Documentation, Agents, Reference, Changelog).
- **Select-all scope:** Cmd/Ctrl+A selects only document content, not the sidebar or header.
- **Live sidebar titles:** titles and freshness indicators update as you type instead of lagging behind.

### Fixed

- **Breadcrumb alignment:** the title no longer appears indented relative to its siblings when not hovered.
- **Breadcrumb popover:** removed a redundant "reviewed" sentence.

## [0.0.20] - 2026-07-04

_Maintenance release._

## [0.0.19] - 2026-07-04

### Highlights

- **Doc freshness in the app:** every open doc shows who last touched it and how long ago, stale docs get a sidebar marker, and Mark Reviewed clears it.
- **Richer records:** new field types, typed relations between collections, and a far more capable query language, with existing collections and queries unchanged.
- **Reachable mode stays put:** a network-reachable Worktable now remains reachable across restarts, reboots, and updates instead of quietly falling back to local-only.

### Added

- **Record field types:** text, url, email, person, select and multi-select, typed relations (single or list), and numbers with units.
- **Record queries:** and/or/not filters, filtering through relations, multi-field sort, cursor pagination, expanded references, backlinks, and grouped counts, sums, and averages.
- **Relation integrity:** per-field delete policies block or clear references to a deleted record, and dangling references surface as collection warnings.
- **Widget query permissions:** widgets following relations or expanding references need read permission on those collections too.
- **Collection descriptions:** collections and fields carry descriptions agents can see, plus an optional well-known type hint (like schema:Person).
- **Update visibility:** `worktable status`, `update --check`, Settings, and a one-line post-command nudge all report when a newer release is available.

### Fixed

- **Read-only commands:** `status`, `doctor`, `paths`, and `mcp status` never rewrite your configuration.
- **Durable configuration:** the config file is written durably and backed up; if it is ever unreadable, Worktable restores the last good copy instead of resetting to defaults.
- **Linux service startup:** the background service starts after a reboot on headless machines, and leftover competing service definitions are cleaned up with a warning.
- **Review accuracy:** simply opening an agent-written doc no longer marks it reviewed; only actually editing or interacting with the content does.

## [0.0.18] - 2026-07-03

### Added

- **Unreadable record reporting:** collections report which record files could not be read (and why) to the app, to agents, and once to the server log.
- **`worktable completion install`:** sets up shell tab completion for bash, zsh, or fish; the shell is auto-detected from `$SHELL`.

### Changed

- **Automatic completions:** shell tab completion is installed with Worktable by default; skip with `--no-completions`.
- **Record index:** queries and record search are served from a background index (machine-local, auto-rebuilding, safe to delete); records stay plain YAML files.
- **Widget query validation:** malformed widget queries are rejected with a clear error, and the 1000-result limit applies to widgets too.
- **Forward compatibility:** workspaces written by a newer Worktable stay readable and writable, and edits no longer strip fields this version doesn't understand.

## [0.0.17] - 2026-07-03

### Added

- **Space Home:** opening a space shows a generated overview (docs by folder, backlinks, stale markers, a needs-attention strip); agents get the same index read-only.
- **Doc freshness signals:** doc reads and search results carry how recently a human touched a doc and whether it has gone stale; reviews record a human checkpoint.
- **Wiki lint:** broken links, orphaned docs, and over-long docs are flagged as annotations that update and resolve themselves.
- **Write guidance for agents:** agent doc writes return convention warnings (broken links, missing title, deep folders) without blocking anything.
- **Documentation site:** docs.worktable.dev, with install guides, concepts, and reference material.

## [0.0.16] - 2026-06-28

### Added

- **Software update flow:** Settings shows the running version and updates Worktable in place (downloads in the background, then restarts into the new release).
- **Records in search:** records now appear in workspace search results.

### Fixed

- **Record query types:** numeric and date fields sort and filter by value, and combined filters (like a date range) apply all their conditions.
- **Concurrent record writes:** simultaneous edits no longer overwrite each other, and same-title creates no longer collide.
- **Widget network permission:** widgets reach the network only when their network permission is enabled.

## [0.0.15] - 2026-06-28

### Changed

- **Brand refresh:** new Worktable brand mark and app icons.

## [0.0.14] - 2026-06-27

### Changed

- **Clean doc file names:** file names are slugs derived from the title (`Planning Onsite` becomes `planning-onsite`); lists show the doc's first heading as its title.

### Fixed

- **History survives rename:** renaming a doc no longer detaches its version history.
- **Docs with spaces:** names with spaces no longer produce duplicate copies during live editing.
- **Annotation anchors:** badges re-anchor to their quoted text when a doc is rewritten, and each annotation shows the text it refers to.

## [0.0.13] - 2026-06-27

<!-- Not published; its changes shipped in 0.0.14. -->

## [0.0.12] - 2026-06-27

### Added

- **Uninstall preview:** `worktable uninstall` shows exactly what it will remove, accepts `--yes`, and offers `--purge` to also delete the workspace folder.

### Changed

- **Default port 7480:** setup checks the port before writing configuration and asks for (or picks) a free one when it is taken; existing installs keep theirs.

### Fixed

- **Claude Code connect:** connecting during setup no longer fails with a "missing required argument" error.

## [0.0.11] - 2026-06-27

### Added

- **`wtb` alias:** a short alias for the `worktable` command, installed alongside it.

### Changed

- **Clearer setup and status:** setup explains each choice before asking, and `worktable status` says why an agent client isn't connected.
- **Simpler exposure gating:** reaching Worktable beyond your machine is gated by the owner password alone; the redundant `--insecure` flag is gone.

## [0.0.10] - 2026-06-27

<!-- Not published; its changes shipped in 0.0.11. -->

## [0.0.9] - 2026-06-26

### Added

- **Optional network access:** setup can make Worktable reachable beyond your machine (off by default), protected by an owner password and an agent token.

### Changed

- **Workspace adoption:** setup names the workspace it adopts, and refuses (with a clear message) folders that already hold unrelated files.

### Fixed

- **Workspace identity:** an unfamiliar or unreadable identity file is never overwritten, so an existing workspace keeps its identity across upgrades.

## [0.0.8] - 2026-06-21

_Maintenance release._

## [0.0.7] - 2026-06-19

### Fixed

- **One-liner install:** the `curl | sh` installer's prompts now read from your terminal, and no longer crash partway through on macOS.
- **Setup restart:** re-running `worktable setup` while the service is running restarts it, so updated settings take effect right away.

## [0.0.6] - 2026-06-18

### Added

- **Linux arm64 support:** the installer detects arm64 machines and installs the matching build (Raspberry Pi, Ampere, Graviton).

## [0.0.5] - 2026-06-18

### Added

- **Shell completions:** for bash, zsh, and fish, with an installer option to set them up for your current shell.

### Changed

- **CLI subcommands:** the `worktable` CLI is organized into clearer subcommands, easier to discover from `--help`.

### Fixed

- **Explicit update version:** `worktable update <version>` accepts an explicit version correctly.
- **Startup reliability:** a more dependable health check before treating a local server as running, and clearer errors when launch or service start fails.

## [0.0.4] - 2026-06-18

### Added

- **Service without systemd:** a portable fallback keeps Worktable running in the background on Linux hosts without a system service manager.

### Changed

- **Setup default:** press Enter to accept the suggested workspace location.

### Fixed

- **Service status:** the background service reports accurate running status and keeps running after you close the terminal that started it.

## [0.0.3] - 2026-06-17

- Early releases predate this changelog; see the GitHub releases page for history.
