import pytest

from worktable_hermes.client import WorktableError, WorktableTools, parse_envelope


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


def test_reads_the_result_when_notices_follow_it_in_the_joined_text():
    # Hermes joins a result's text blocks when it has no structured content.
    envelope = {"ok": True, "result": '{"delivery": null}\nFrom the Worktable: 2 comments wait for you.'}
    assert parse_envelope(envelope) == {"delivery": None}


@pytest.mark.parametrize("result", ["", "From the Worktable: 2 comments wait for you."])
def test_a_result_with_no_leading_json_is_invalid(result):
    with pytest.raises(WorktableError) as raised:
        parse_envelope({"ok": True, "result": result})
    assert raised.value.code == "INVALID_RESULT"
