from worktable_hermes.client import TURNS_REFUSAL_SECONDS, WorktableError, WorktableTools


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
