"""Pure helpers that describe a claimed Worktable delivery."""

from __future__ import annotations

import hashlib
import re
from typing import Optional
from urllib.parse import unquote, urlsplit


def location(delivery: dict) -> dict:
    return delivery.get("location") or {"kind": "worktable"}


def is_comments(delivery: dict) -> bool:
    """A page of comments sent to this agent, rather than a thread message."""
    return delivery.get("kind") == "comments"


def conversation_id(delivery: dict) -> str:
    """One Hermes chat per Worktable thread and conversation identity, or per commented page."""
    if is_comments(delivery):
        # Keyed on the page's id when Worktable gives one, so a renamed page
        # keeps its chat and a retried batch its saved answer.
        page = delivery["page"]
        return f"{page['spaceId']}/comments/{page.get('id') or page['path']}"
    where = location(delivery)
    thread = delivery.get("thread") or {}
    thread_id = delivery["threadId"]
    if where.get("kind") == "space":
        base = f"{where['spaceId']}/{thread_id}"
    else:
        base = f"worktable/{thread_id}"
    identity = next(
        (item for item in thread.get("identities") or [] if item.get("id") == delivery.get("identityId")),
        None,
    )
    return base if identity and identity.get("default") else f"{base}/{delivery['identityId']}"


def event_id(delivery: dict) -> str:
    if is_comments(delivery):
        # A batch keeps its id across retries, so a retried page finds the
        # answer Hermes already gave it. Without one, the same comments make
        # the same event.
        batch = delivery.get("batchId") or hashlib.sha256(
            ",".join(sorted(comment["requestId"] for comment in delivery["comments"])).encode()
        ).hexdigest()[:22]
        return f"{conversation_id(delivery)}/{batch}"
    turn = delivery.get("turn")
    if turn:
        # A turn keeps its id across retries, so a turn handed back finds the
        # answer Hermes already gave it, even if a line left it.
        return f"{conversation_id(delivery)}/{turn['id']}"
    return f"{conversation_id(delivery)}/{delivery['messageId']}"


INTERRUPTED_NOTE = (
    "You started on this before and were stopped before you finished. Check in Worktable what "
    "you already did, and don't repeat anything that's done."
)
QUIET_NOTE = (
    "Nothing here asks you to answer. Reply only if you have something useful to add; otherwise "
    "reply NO_REPLY."
)
# A person replied to the agent: they get a response, even a short one.
REPLY_NOTE = "A person replied to you. Answer them, even if only to say what you can't do from here."


# What an agent replies to say it has nothing to add.
NO_REPLY = "NO_REPLY"


def says_nothing(reply: str) -> bool:
    """An empty reply, or the agent saying it has nothing to add."""
    return not reply.strip() or reply.strip() == NO_REPLY


def quiet_allowed(delivery: dict) -> bool:
    """Nothing in the turn asks for an answer, and no person replied to the agent, so it may end
    without one."""
    turn = delivery.get("turn")
    return bool(turn) and not turn.get("asks") and not turn.get("personReplies")


def whole_turn(delivery: dict) -> bool:
    """A turn read as a whole: more than the one message that asks."""
    turn = delivery.get("turn")
    return bool(turn) and not (len(turn.get("messages") or []) == 1 and len(turn.get("asks") or []) == 1)


def turn_text(delivery: dict) -> str:
    """A turn as the agent reads it: who wrote what, and what asks it."""
    turn = delivery["turn"]
    asks = set(turn.get("asks") or [])
    replies = set(turn.get("personReplies") or [])
    lines: list[str] = []
    if delivery.get("interrupted"):
        lines += [INTERRUPTED_NOTE, ""]
    for message in turn.get("messages") or []:
        author = speaker(delivery, message)
        mark = " (asks you)" if message.get("id") in asks else " (replies to you)" if message.get("id") in replies else ""
        lines += [f"{author['name']}{mark}:", message.get("body") or "", ""]
    if asks and replies:
        lines.append("Answer what asks you, and the person who replied to you.")
    else:
        lines.append("Answer what asks you." if asks else REPLY_NOTE if replies else QUIET_NOTE)
    return "\n".join(lines)


def moved_text(messages: list[dict], asks: bool) -> str:
    """Others wrote before the agent's answer was posted: what they said."""
    lines = ["Your answer wasn't posted: others wrote in this thread first.", ""]
    for message in messages:
        lines += [f"{message.get('from') or 'Someone'}:", message.get("body") or "", ""]
    lines.append(
        "Reply with your answer as you'd post it now."
        if asks
        else "Reply with what you'd post now, or NO_REPLY to post nothing."
    )
    return "\n".join(lines)


def answers_in_turn(delivery: dict, reply: dict) -> bool:
    """Whether a kept answer still answers a message of this turn as it came
    back. A message can leave a turn between tries, say once it stops asking."""
    target = reply.get("responseTo") or reply.get("inReplyTo")
    turn = delivery.get("turn")
    if reply.get("comments") or not target or not turn:
        return True
    return any(message.get("id") == target for message in turn.get("messages") or [])


def authors(delivery: dict) -> list[dict]:
    """Whose words start the turn; each must pass the owner rule."""
    turn = delivery.get("turn")
    if turn and not is_comments(delivery):
        # Every author in the turn, as on a page of comments; the message it
        # leads with comes first.
        found = [sender(delivery)]
        for message in turn.get("messages") or []:
            author = author_of(delivery, message)
            if any(seen["id"] == author["id"] for seen in found):
                continue
            if author["kind"] == "agent":
                author["connectedBy"] = (turn.get("connectedBy") or {}).get(author["id"])
            found.append(author)
        return found
    if not is_comments(delivery):
        return [sender(delivery)]
    found = []
    for comment in delivery["comments"]:
        author = comment.get("from") or {}
        found.append(
            {
                "id": author.get("id") or "",
                "kind": author.get("kind") or "unknown",
                "name": author.get("name") or author.get("id") or "Someone",
                # For an agent, who connected it: each author is judged on its own.
                **({"connectedBy": author["connectedBy"]} if "connectedBy" in author else {}),
            }
        )
    return found


def comments_text(delivery: dict) -> str:
    """The comments, as the agent reads them: where, what each says, and how to answer."""
    page, comments = delivery["page"], delivery["comments"]
    # The page by its path, not its title: anyone who can edit the page can
    # change the title, and the owner rule checks only the comments' authors.
    where = f"`{page['path']}` in Space `{page['spaceId']}`"
    lines = [
        f"A comment on {where} was sent to you in Worktable."
        if len(comments) == 1
        else f"{len(comments)} comments on {where} were sent to you in Worktable."
    ]
    for comment in comments:
        lines += ["", f"Comment {comment['annotationId']}, from {(comment.get('from') or {}).get('name', 'someone')}:"]
        if comment.get("quote"):
            lines.append(f"On the text: “{comment['quote']}”")
        # Only the words that asked: earlier replies may come from people the
        # owner rule never checked. Hermes can read them with its tools.
        lines.append(comment.get("body") or "")
    lines += [
        "",
        "Do what they ask with your Worktable tools. You can answer a comment in it yourself; "
        "what you answer here is posted on each comment you didn't answer.",
    ]
    return "\n".join(lines)


def speaker(delivery: dict, message: dict) -> dict:
    """Display the original guest after the forwarding grant has been checked."""
    guest = message.get("guestDelivery")
    if guest:
        return {"id": "guest:" + guest["guestId"], "kind": "human", "name": guest["name"] + " (guest)"}
    return author_of(delivery, message)


def sender(delivery: dict) -> dict:
    return author_of(delivery, delivery.get("message") or {})


def author_of(delivery: dict, message: dict) -> dict:
    thread = delivery.get("thread") or {}
    member_id = message.get("authorMemberId") or message.get("authorId")
    if not member_id:
        raise ValueError("Worktable delivery has no message author")
    identity = next(
        (
            item
            for item in thread.get("identities") or []
            if item.get("id") == message.get("authorIdentityId") and item.get("memberId") == member_id
        ),
        None,
    )
    member = next((item for item in thread.get("members") or [] if item.get("id") == member_id), None)
    name = (identity or {}).get("name") or (member or {}).get("name") or member_id
    # An author the thread does not list is neither a person nor an agent here.
    return {"id": member_id, "kind": (member or {}).get("kind") or "unknown", "name": name}


def reply_for(delivery: dict, body: str, idempotency_key: str, title: Optional[str] = None) -> dict:
    where = location(delivery)
    reply = {
        "location": where,
        "threadId": delivery["threadId"],
        "inReplyTo": delivery["messageId"],
        "responseTo": delivery["messageId"],
        "authorIdentityId": delivery["identityId"],
        "body": body,
        "idempotencyKey": idempotency_key,
    }
    if title:
        reply["title"] = title
    if where.get("kind") == "space":
        reply["spaceId"] = where["spaceId"]
    return reply


# A thread nobody has named yet carries its first message's words as its name.
# Hermes posts the agent's answer through this plugin, so the agent names the
# thread in that answer: a first line "Topic: ...", which the plugin takes off
# and sends as the reply's title. Worktable applies it only while the thread is
# still unnamed.

# Worktable's longest thread name (THREAD_TITLE_MAX_LENGTH), in UTF-16 code
# units as the server counts it: an emoji counts twice.
TITLE_MAX_LENGTH = 160

TOPIC_REQUEST = (
    'This thread has no topic yet. Begin your reply with one line: "Topic:" and a few words on '
    "what the thread is about. Worktable names the thread with it and leaves that line out of "
    "your reply."
)

_TOPIC_LINE = re.compile(r"^[\s>#*_]*topic[\s*_]*[:：][\s*_]*(.*)$", re.IGNORECASE)


def names_thread(delivery: dict) -> bool:
    """Whether to ask for a topic: Worktable says nobody named the thread.
    An older Worktable says nothing and takes no title on a reply."""
    return delivery.get("titleChosen") is False


def split_topic(answer: str) -> tuple[Optional[str], str]:
    """The topic line an answer starts with, and the answer without it. An
    answer that is only a topic line, or starts any other way, stays as it is."""
    lines = answer.split("\n")
    first = next((index for index, line in enumerate(lines) if line.strip()), None)
    match = _TOPIC_LINE.match(lines[first]) if first is not None else None
    if not match:
        return None, answer
    # Blank lines go, the indentation of the first line kept (a code block).
    body = re.sub(r"^(?:[ \t]*\n)+", "", "\n".join(lines[first + 1 :])).rstrip()
    topic = _clean_topic(match.group(1))
    if not topic or not body.strip():
        return None, answer
    return topic, body


def _clean_topic(text: str) -> str:
    plain = re.sub(r"[*_`]+", "", text)
    plain = re.sub(r"\s+", " ", plain).strip()
    plain = re.sub(r"^[\"'“‘]+|[\"'”’.]+$", "", plain).strip()
    if _utf16_length(plain) <= TITLE_MAX_LENGTH:
        return plain
    # Room for the ellipsis, without splitting a character.
    cut, units = "", 0
    for char in plain:
        units += _utf16_length(char)
        if units > TITLE_MAX_LENGTH - 1:
            break
        cut += char
    space = cut.rfind(" ")
    return (cut[:space] if space > len(cut) // 2 else cut).rstrip() + "…"


def _utf16_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def thread_for_conversation(conversation: str) -> Optional[dict]:
    """The Worktable thread a Hermes chat id addresses, for messages Hermes starts itself."""
    parts = conversation.split("/")
    if len(parts) not in (2, 3) or not all(parts) or parts[1] == "comments":
        # A commented page's chat has no thread to post into.
        return None
    scope, thread_id = parts[0], parts[1]
    thread: dict = (
        {"location": {"kind": "worktable"}, "threadId": thread_id}
        if scope == "worktable"
        else {"location": {"kind": "space", "spaceId": scope}, "threadId": thread_id, "spaceId": scope}
    )
    if len(parts) == 3:
        thread["authorIdentityId"] = parts[2]
    return thread


_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
_LINK = re.compile(r"(\]\()?<?(https?://[^\s<>)\]]+)>?", re.IGNORECASE)


def _outside_inline_code(text: str, transform) -> str:
    output, start, index = "", 0, 0
    while index < len(text):
        if text[index] != "`":
            index += 1
            continue
        end = index + 1
        while end < len(text) and text[end] == "`":
            end += 1
        width, closing, matched = end - index, end, None
        while (closing := text.find("`", closing)) != -1:
            closing_end = closing + 1
            while closing_end < len(text) and text[closing_end] == "`":
                closing_end += 1
            if closing_end - closing == width:
                matched = closing_end
                break
            closing = closing_end
        if matched is None:
            index = end
            continue
        output += transform(text[start:index]) + text[index:matched]
        start = index = matched
    return output + transform(text[start:])


def _prose_only(markdown: str, transform) -> str:
    output, prose, fence = "", "", None
    for line in markdown.splitlines(keepends=True):
        content = line.rstrip("\n")
        opening = _FENCE.match(content)
        if fence is None and opening and (opening.group(1)[0] == "~" or "`" not in opening.group(2)):
            output += _outside_inline_code(prose, transform) + line
            prose, fence = "", (opening.group(1)[0], len(opening.group(1)))
            continue
        if fence is not None:
            output += line
            closing = re.match(r"^ {0,3}(`+|~+)[ \t]*\r?$", content)
            if closing and closing.group(1)[0] == fence[0] and len(closing.group(1)) >= fence[1]:
                fence = None
            continue
        if content.startswith(("    ", "\t")):
            output += _outside_inline_code(prose, transform) + line
            prose = ""
            continue
        prose += line
    return output + _outside_inline_code(prose, transform)


def portable_doc_links(body: str, space_id: str, worktable_origin: Optional[str]) -> str:
    """Rewrite absolute links to this Worktable's Docs as portable paths."""
    if not worktable_origin:
        return body
    known = urlsplit(worktable_origin)
    if not known.scheme or not known.netloc:
        return body
    origin = f"{known.scheme}://{known.netloc}".lower()

    def rewrite(match: re.Match) -> str:
        value, prefix, url_value = match.group(0), match.group(1), match.group(2)
        wrapped = bool(prefix) or value.startswith("<")
        trailing = "" if wrapped else (re.search(r"[,.;:!?]+$", url_value) or [""])[0]
        url_text = url_value[: -len(trailing)] if trailing else url_value
        url = urlsplit(url_text)
        if f"{url.scheme}://{url.netloc}".lower() != origin:
            return value
        doc = re.match(r"^/spaces/([^/]+)/docs/(.+)$", url.path)
        if not doc or (space_id and unquote(doc.group(1)) != space_id):
            return value
        suffix = (f"?{url.query}" if url.query else "") + (f"#{url.fragment}" if url.fragment else "")
        portable = f"/{doc.group(2)}{suffix}" if space_id else f"{url.path}{suffix}"
        return f"{prefix}{portable}{trailing}" if prefix else f"[{portable}]({portable}){trailing}"

    return _prose_only(body, lambda prose: _LINK.sub(rewrite, prose))
