import pytest

from worktable_hermes import pairing


def serve(monkeypatch, polls):
    def fake_request(url, body=None, token=None):
        if url.endswith("/api/pairing/requests"):
            return {"code": "BCDF-GHJK", "pollToken": "poll-secret", "approvalUrl": "http://w/connect?code=BCDF-GHJK", "interval": 1}
        return polls.pop(0)

    monkeypatch.setattr(pairing, "_request", fake_request)


def test_pairs_with_the_cloud_workspace_its_owner_approved(monkeypatch):
    approved = {"status": "approved", "code": "T83PD-NSQDP", "server": "https://app.worktable.cloud/w/ws_1/"}
    serve(monkeypatch, [{"status": "pending"}, approved])
    assert pairing.request_approval(
        "https://app.worktable.cloud", "hci_test_install", "studio", None, lambda *_: None, sleep=lambda _: None
    ) == ("T83PD-NSQDP", "https://app.worktable.cloud/w/ws_1")


def test_pairing_stops_before_a_token_goes_to_another_host(monkeypatch):
    # The approval names a workspace on another host, a look-alike or without encryption.
    for elsewhere in (
        "https://elsewhere.example/w/ws_1",
        "https://worktable.example.elsewhere.example/w/ws_1",
        "http://worktable.example/w/ws_1",
    ):
        serve(monkeypatch, [{"status": "approved", "code": "T83PD-NSQDP", "server": elsewhere}])
        with pytest.raises(pairing.PairingError) as error:
            pairing.request_approval(
                "https://worktable.example", "hci_test_install", "studio", None, lambda *_: None, sleep=lambda _: None
            )
        assert error.value.code == "ADDRESS_MISMATCH"

    # The redeemed pairing names an MCP endpoint on another host. Worktable
    # hears that its token was dropped.
    calls = []

    def answer(url, body=None, token=None):
        calls.append((url, (body or {}).get("event")))
        return {"token": "wt_secret", "mcpUrl": "https://elsewhere.example/api/mcp"}

    monkeypatch.setattr(pairing, "_request", answer)
    with pytest.raises(pairing.PairingError) as error:
        pairing.redeem("https://worktable.example", "T83PD-NSQDP", "studio", "hci_test_install")
    assert error.value.code == "ADDRESS_MISMATCH"
    assert calls[-1] == ("https://worktable.example/api/pairing/progress", "failed_no_config")
