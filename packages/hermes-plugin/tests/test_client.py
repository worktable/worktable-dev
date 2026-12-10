import pytest

from worktable_hermes.client import TURNS_REFUSAL_SECONDS, WorktableError, WorktableTools, parse_envelope


async def test_asks_for_comments_until_a_worktable_refuses_the_option_then_claims_without_it():
    requests = []

    async def call(tool, arguments, timeout):
        request = arguments["request"]
        requests.append(request)
        if "comments" in request:
            raise WorktableError("WORKTABLE_ERROR", 'Invalid arguments: Unrecognized key: "comments"')
        return {"delivery": None}

    tools = WorktableTools(call)
    assert await tools.claim(0) is None
    assert await tools.claim(0) is None
    assert ["comments" in request for request in requests] == [True, False, False]


async def test_asks_for_turns_claims_without_them_from_a_worktable_that_refuses_them_and_asks_again_later():
    requests = []
    knows_turns = False

    async def call(tool, arguments, timeout):
        request = arguments["request"]
        requests.append(request)
        if "turns" in request and not knows_turns:
            raise WorktableError("WORKTABLE_ERROR", 'Invalid arguments: Unrecognized key: "turns"')
        return {"delivery": None}

    tools = WorktableTools(call)
    assert await tools.claim(0, now=1.0) is None
    assert await tools.claim(0, now=2.0) is None
    # Upgraded since: asked again once the refusal is old.
    knows_turns = True
    assert await tools.claim(0, now=1.0 + TURNS_REFUSAL_SECONDS) is None
    assert [request.get("turns") is True for request in requests] == [True, False, False, True]
    assert all(request.get("comments") is True for request in requests)


def test_reads_the_result_when_notices_follow_it_in_the_joined_text():
    # Hermes joins a result's text blocks when it has no structured content.
    envelope = {"ok": True, "result": '{"delivery": null}\nFrom the Worktable: 2 comments wait for you.'}
    assert parse_envelope(envelope) == {"delivery": None}


@pytest.mark.parametrize("result", ["", "From the Worktable: 2 comments wait for you."])
def test_a_result_with_no_leading_json_is_invalid(result):
    with pytest.raises(WorktableError) as raised:
        parse_envelope({"ok": True, "result": result})
    assert raised.value.code == "INVALID_RESULT"
