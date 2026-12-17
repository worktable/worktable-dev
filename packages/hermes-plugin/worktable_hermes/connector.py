"""Claims messages addressed to this agent, runs them in Hermes, and posts the replies."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, replace
from typing import Awaitable, Callable, Optional, Protocol

from . import delivery as deliveries
from .access import Access, Ownership, Refusal, member_id, resolve_ownership
from .client import WorktableError, WorktableTools
from .store import DeliveryStore

HEARTBEAT_SECONDS = 15
MAX_CONCURRENT_TURNS = 4
# Kept for callers that still pass it: Worktable hands an interrupted turn
# back, and the plugin runs it then rather than waiting for Hermes to resume.
RESUME_WAIT_SECONDS = 300
SHUTDOWN_DRAIN_SECONDS = 5
# Times the agent reads what others wrote before its answer is posted.
MAX_MOVED_ROUNDS = 3

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Turn:
    conversation_id: str
    message_id: str
    thread_id: str
    thread_title: str
    body: str
    sender: dict
    group: bool
    attempt: int = 1
    # Ask the agent for a topic line: nobody has named the thread yet.
    name_thread: bool = False
    # A Hermes chat command of the plugin's own, such as /discard.
    control: bool = False
    # Whether the message needs an answer. False lets the agent stay silent
    # (NO_REPLY) on a turn that asks nothing; None leaves it to Hermes.
    reply_expected: Optional[bool] = None


class _Quiet(Exception):
    """The turn asked nothing and the agent had nothing to add."""


class TurnError(Exception):
    """A turn that ended without a reply. Retryable turns run again later."""

    def __init__(self, code: str, message: str, retryable: bool = True) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable


class Dispatcher(Protocol):
    async def dispatch(self, turn: Turn) -> str:
        """Run one turn and return Hermes' final reply."""

    async def resumed_reply(self, turn: Turn, timeout: float) -> Optional[str]:
        """Wait for the reply to a turn Hermes resumed after a restart."""


def _code(error: BaseException) -> str:
    code = getattr(error, "code", None)
    return code[:100] if isinstance(code, str) and code else "HERMES_DISPATCH_FAILED"


async def _unknown() -> bool:
    return False


def _refusal(access: Access, ownership: Ownership, authors: list[dict], name: str) -> Optional[Refusal]:
    """The first author this turn may not run for. A page of comments is one
    turn, so a refused author's words would reach it alongside the rest."""
    for author in authors:
        judged = (
            replace(ownership, author_owner=member_id(author["connectedBy"]))
            if "connectedBy" in author
            else ownership
        )
        refusal = access.refusal(judged, author, name)
        if refusal:
            return refusal
    return None


def _public_message(code: str) -> str:
    return f"Hermes could not complete this message ({code})."


class Connector:
    def __init__(
        self,
        tools: WorktableTools,
        dispatcher: Dispatcher,
        store: DeliveryStore,
        *,
        access: Callable[[], Access],
        is_one_person_worktable: Optional[Callable[[], Awaitable[bool]]] = None,
        name: str = "Hermes",
        worktable_origin: Optional[str] = None,
        on_connected: Optional[Callable[[], Awaitable[None]]] = None,
        heartbeat_seconds: float = HEARTBEAT_SECONDS,
        resume_wait_seconds: float = RESUME_WAIT_SECONDS,
    ) -> None:
        self._tools = tools
        self._dispatcher = dispatcher
        self._store = store
        self._access = access
        # Asked only of a Worktable too old to say who connected its agents.
        # Unknown is no.
        self._is_one_person_worktable = is_one_person_worktable or _unknown
        self._name = name
        self._origin = worktable_origin
        self._on_connected = on_connected
        self._heartbeat_seconds = heartbeat_seconds
        self._resume_wait_seconds = resume_wait_seconds
        self._active: set[asyncio.Task] = set()
        self._thread_locks: dict[str, asyncio.Lock] = {}
        self.connected = False
        self.last_error: Optional[str] = None

    async def run(self, stop: asyncio.Event) -> None:
        backoff = 0.5
        while not stop.is_set():
            try:
                if not self.connected:
                    await self._tools.participants()
                    if self._on_connected:
                        await self._on_connected()
                    self.connected, self.last_error = True, None
                    logger.info("Connected to Worktable threads")
                if len(self._active) >= MAX_CONCURRENT_TURNS:
                    await asyncio.wait(self._active, return_when=asyncio.FIRST_COMPLETED)
                    continue
                claimed = await self._tools.claim()
                backoff = 0.5
                if claimed is None or stop.is_set():
                    continue
                task = asyncio.create_task(self.handle(claimed, stop))
                self._active.add(task)
                task.add_done_callback(self._active.discard)
            except asyncio.CancelledError:
                raise
            except Exception as error:  # Worktable or Hermes' MCP connection is unavailable.
                self.connected, self.last_error = False, _code(error)
                logger.warning("Worktable claim failed (%s); reconnecting", self.last_error)
                try:
                    await asyncio.wait_for(stop.wait(), timeout=backoff)
                except asyncio.TimeoutError:
                    pass
                backoff = min(backoff * 2, 10)
        if self._active:
            done, pending = await asyncio.wait(self._active, timeout=SHUTDOWN_DRAIN_SECONDS)
            if pending:
                logger.warning(
                    "Stopped with %d Worktable turn(s) running; Worktable will offer them again", len(pending)
                )

    async def handle(self, claimed: dict, stop: Optional[asyncio.Event] = None) -> None:
        message_id, lease_id = claimed["messageId"], claimed["leaseId"]
        conversation = deliveries.conversation_id(claimed)
        event = deliveries.event_id(claimed)
        lost_lease: Optional[BaseException] = None

        async def heartbeat() -> None:
            nonlocal lost_lease
            while True:
                await asyncio.sleep(self._heartbeat_seconds)
                try:
                    await self._tools.progress(message_id, lease_id)
                except WorktableError as error:
                    if error.code == "LEASE_LOST":
                        lost_lease = error
                        logger.warning("Lease for %s expired; its reply is posted when it is offered again", message_id)
                        return
                    logger.warning("Worktable heartbeat for %s failed (%s); the turn continues", message_id, error.code)
                except Exception as error:
                    logger.warning("Worktable heartbeat for %s failed (%s); the turn continues", message_id, _code(error))

        beating: Optional[asyncio.Task] = None
        try:
            # Before anything reaches Hermes: a refused author's words never
            # start a turn, and the refusal shows on their message.
            authors = deliveries.authors(claimed)
            access = self._access()
            ownership = await resolve_ownership(
                claimed.get("connectedBy"), access.owner_id, self._is_one_person_worktable
            )
            refusal = _refusal(access, ownership, authors, self._name)
            if refusal:
                logger.warning("Refused Worktable message %s from %s (%s)", message_id, authors[0]["id"], refusal.code)
                await self._fail(claimed, False, refusal.code, refusal.message)
                return
            await self._tools.accept(message_id, lease_id)
            await self._tools.progress(message_id, lease_id)
            beating = asyncio.create_task(heartbeat())
            if self._store.is_completed(event):
                await self._fail(claimed, False, "DUPLICATE_EVENT", "This message was already completed by Hermes.")
                return
            lock = self._thread_locks.setdefault(conversation, asyncio.Lock())
            async with lock:
                if stop is not None and stop.is_set():
                    # Dispatching now would replace the pending turn Hermes
                    # resumes after the restart.
                    return
                reply = self._store.retained(event)
                if reply is not None and not deliveries.answers_in_turn(claimed, reply):
                    # Kept for a message that has left the turn since: it
                    # answers nothing here, so the turn runs again.
                    self._store.discard_retained(event)
                    reply = None
                if reply is None:
                    # The turn may have waited behind another in its thread.
                    # The rule it meets is the one saved now.
                    refusal = _refusal(self._access(), ownership, authors, self._name)
                    if refusal:
                        logger.warning("Refused Worktable message %s after its wait (%s)", message_id, refusal.code)
                        await self._fail(claimed, False, refusal.code, refusal.message)
                        return
                    reply = await self._produce(claimed, conversation, event)
                if stop is not None and stop.is_set():
                    return
                if lost_lease is not None:
                    return
                if reply.get("comments"):
                    await self._tools.reply_to_comments(message_id, lease_id, reply["body"])
                else:
                    if claimed.get("thread", {}).get("version") == 3:
                        reply = {**reply, "deliveryLeaseId": lease_id}
                    await self._post(claimed, conversation, event, reply, ownership)
                self._store.complete(conversation, event)
            logger.info("Completed Worktable message %s in %s", message_id, claimed["threadId"])
        except _Quiet:
            # Nothing asked it, and it had nothing to add: the turn ends
            # without a post, and nothing shows as failed.
            self._store.complete(conversation, event)
            logger.info("Ended Worktable turn %s in %s with nothing to add", message_id, claimed["threadId"])
            await self._fail(claimed, False, "NOTHING_TO_ADD", "Nothing to add.")
        except TurnError as error:
            if stop is not None and stop.is_set():
                # Hermes resumes this turn after it restarts; the pending record
                # lets the next delivery wait for that reply.
                return
            if error.retryable:
                self._store.forget_pending(conversation, event)
            else:
                self._store.complete(conversation, event)
            logger.error("Worktable message %s failed (%s)", message_id, error.code)
            await self._fail(claimed, error.retryable, error.code, _public_message(error.code))
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if (stop is not None and stop.is_set()) or lost_lease is not None:
                return
            self._store.forget_pending(conversation, event)
            code = _code(error)
            logger.error("Worktable message %s failed (%s)", message_id, code)
            await self._fail(claimed, True, code, _public_message(code))
        finally:
            if beating:
                beating.cancel()

    async def _produce(self, claimed: dict, conversation: str, event: str) -> dict:
        if deliveries.is_comments(claimed):
            authors = deliveries.authors(claimed)
            first = authors[0]
            turn = Turn(
                conversation_id=conversation,
                message_id=claimed["messageId"],
                thread_id=f"comments:{claimed['page']['path']}",
                thread_title=claimed["page"]["path"],
                body=deliveries.comments_text(claimed),
                sender={"id": first["id"], "kind": first["kind"], "name": first["name"]},
                group=len({author["id"] for author in authors}) > 1,
            )
        else:
            message_body = (claimed.get("message") or {}).get("body") or ""
            turn = Turn(
                conversation_id=conversation,
                message_id=claimed["messageId"],
                thread_id=claimed["threadId"],
                thread_title=(claimed.get("thread") or {}).get("title") or "Worktable thread",
                body=deliveries.turn_text(claimed)
                if deliveries.whole_turn(claimed)
                else f"{deliveries.INTERRUPTED_NOTE}\n\n{message_body}"
                if claimed.get("interrupted")
                else message_body,
                sender=deliveries.speaker(claimed, claimed["message"]),
                group=len((claimed.get("thread") or {}).get("members") or []) > 2,
                name_thread=deliveries.names_thread(claimed),
                reply_expected=not deliveries.quiet_allowed(claimed) if claimed.get("turn") else None,
            )
            if "/threads/files/att_" in turn.body:
                turn = replace(
                    turn,
                    body=(
                        f"{turn.body}\n\nOpen attachments with worktable_thread_file_read using "
                        f"threadId {turn.thread_id} and the att_ ID in each link. To send a file, "
                        "include the Markdown from worktable_thread_file_upload in your reply."
                    ),
                )
        if deliveries.is_comments(claimed) and claimed.get("interrupted"):
            turn = replace(turn, body=f"{deliveries.INTERRUPTED_NOTE}\n\n{turn.body}")
        shape = self._reply_shape(claimed)
        # A turn handed back after a restart runs again here: Worktable is the
        # one that recovers it, not Hermes.
        attempt = self._store.begin(conversation, event, shape)
        try:
            body = await self._run(claimed, replace(turn, attempt=attempt))
        except TurnError as error:
            if error.code != "HERMES_PAUSED":
                raise
            # Hermes paused the chat for a turn lost in a restart, which
            # Worktable has handed back here. Drop the lost one and run it.
            await self._discard(turn)
            attempt = self._store.begin(conversation, event, shape)
            body = await self._run(claimed, replace(turn, attempt=attempt))
        if deliveries.says_nothing(body):
            if deliveries.quiet_allowed(claimed):
                raise _Quiet()
            raise TurnError("EMPTY_REPLY", "Hermes returned an empty reply", retryable=False)
        reply = self._reply(shape, body)
        self._store.retain(event, reply)
        return reply

    @staticmethod
    def _reply_shape(claimed: dict) -> dict:
        """What a retained reply needs, kept with the pending turn."""
        if deliveries.is_comments(claimed):
            return {
                "comments": True,
                "messageId": claimed["messageId"],
                "location": {"kind": "space", "spaceId": claimed["page"]["spaceId"]},
            }
        shape = {
            "messageId": claimed["messageId"],
            "threadId": claimed["threadId"],
            "identityId": claimed["identityId"],
            "location": deliveries.location(claimed),
        }
        if deliveries.names_thread(claimed):
            shape["nameThread"] = True
        return shape

    def _reply(self, shape: dict, body: str) -> dict:
        where = shape["location"]
        portable = deliveries.portable_doc_links(
            body, where.get("spaceId", "") if where.get("kind") == "space" else "", self._origin
        )
        if shape.get("comments"):
            # Posted on the page's waiting comments under the lease it comes back with.
            return {"comments": True, "body": portable}
        topic, portable = deliveries.split_topic(portable) if shape.get("nameThread") else (None, portable)
        return deliveries.reply_for(
            shape,
            portable,
            f"hermes:{shape['messageId']}:{shape['identityId']}:reply",
            topic,
        )

    async def _run(self, claimed: dict, turn: Turn) -> str:
        """Run a turn in Hermes. Finishing with nothing to say ends one that
        asks nothing quietly; on one that asks, it is a final empty reply."""
        try:
            return await self._dispatcher.dispatch(turn)
        except TurnError as error:
            if error.code in ("NO_REPLY", "EMPTY_REPLY") and deliveries.quiet_allowed(claimed):
                raise _Quiet() from None
            raise

    async def _discard(self, turn: Turn) -> None:
        """Lift Hermes' pause on a chat whose lost turn Worktable handed back."""
        try:
            await self._dispatcher.dispatch(
                replace(turn, body="/discard", message_id=f"{turn.message_id}/discard", control=True, name_thread=False)
            )
        except TurnError:
            pass

    def _trusted(self, claimed: dict, ownership: Ownership, author_id: Optional[str]) -> bool:
        """Whether words by this author may reach the agent, by the owner rule
        as it stands now: never one the thread didn't list."""
        if not author_id:
            return False
        author = deliveries.author_of(claimed, {"authorMemberId": author_id})
        if author["kind"] == "agent":
            author["connectedBy"] = ((claimed.get("turn") or {}).get("connectedBy") or {}).get(author_id)
        return _refusal(self._access(), ownership, [author], self._name) is None

    async def _post(
        self, claimed: dict, conversation: str, event: str, reply: dict, ownership: Ownership
    ) -> None:
        """Post the answer. If others wrote since the turn was handed out, the
        agent reads them, then posts again or, when nothing asked it, stays
        quiet; the turn never fails to be tried again for it."""
        for round_ in range(1, MAX_MOVED_ROUNDS + 2):
            try:
                await self._tools.reply(reply)
                return
            except WorktableError as error:
                details = error.details
                moved = details.get("messages")
                read_through = details.get("readThrough")
                if (
                    error.code != "CONVERSATION_MOVED"
                    or not isinstance(moved, list)
                    or not isinstance(read_through, int)
                    or round_ > MAX_MOVED_ROUNDS
                ):
                    raise
                quiet = deliveries.quiet_allowed(claimed)
                # The owner rule holds here as for the turn: words from an
                # author it refuses, or one the thread didn't list, never reach
                # the agent.
                moved = [message for message in moved if self._trusted(claimed, ownership, message.get("authorMemberId"))]
                if not moved:
                    # Nothing it may read: the answer it wrote from what it
                    # could read is posted as it is.
                    reply = {**reply, "readThrough": read_through}
                    continue
                try:
                    again = await self._dispatcher.dispatch(
                        Turn(
                            conversation_id=conversation,
                            message_id=f"{claimed['messageId']}/moved-{round_}",
                            thread_id=claimed["threadId"],
                            thread_title=(claimed.get("thread") or {}).get("title") or "Worktable thread",
                            body=deliveries.moved_text(moved, not quiet),
                            sender=deliveries.speaker(claimed, claimed["message"]),
                            group=len((claimed.get("thread") or {}).get("members") or []) > 2,
                            reply_expected=not quiet,
                        )
                    )
                except TurnError as error:
                    if error.code not in ("NO_REPLY", "EMPTY_REPLY"):
                        raise
                    again = ""
                if deliveries.says_nothing(again):
                    if quiet:
                        raise _Quiet()
                    # An ask still gets its answer: the one already written.
                    reply = {**reply, "readThrough": read_through}
                    continue
                answer = self._reply(self._reply_shape(claimed), again)
                answer["idempotencyKey"] = reply["idempotencyKey"]
                self._store.retain(event, answer)
                reply = {
                    **answer,
                    **({"deliveryLeaseId": reply["deliveryLeaseId"]} if "deliveryLeaseId" in reply else {}),
                    "readThrough": read_through,
                }

    def retain_resumed_reply(self, conversation: str, body: str) -> bool:
        """Keep a reply Hermes resumed on its own, for the message's next delivery."""
        return self._store.retain_for_conversation(conversation, lambda shape: self._reply(shape, body)) is not None

    async def _fail(self, claimed: dict, retryable: bool, code: str, message: str) -> None:
        try:
            await self._tools.fail(claimed["messageId"], claimed["leaseId"], retryable, code, message)
        except Exception as error:
            logger.warning("Could not report failure for %s (%s)", claimed["messageId"], _code(error))
