"""Deploy and check the full application server, one isolated loopback installation at a time."""

import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

from drive import ENV, LAB, SKILL_COUNTS


def rpc(url, token, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(
        url,
        body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "Authorization": "Bearer " + token,
        },
    )
    with urllib.request.urlopen(req, timeout=25) as response:
        result = response.read().decode()
    if result.startswith(("event:", "data:")):
        result = [x[5:].strip() for x in result.splitlines() if x.startswith("data:")][-1]
    doc = json.loads(result)
    if doc.get("error") or doc["result"].get("isError"):
        raise RuntimeError(str(doc)[:300])
    return doc["result"]


def check(arm, fixture):
    with tempfile.TemporaryDirectory(dir=LAB) as d:
        slot = Path(d)
        for part in ["ws", "app"]:
            shutil.copytree(LAB / "seeds" / fixture / part, slot / part)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        token = secrets.token_hex(24)
        url = f"http://127.0.0.1:{port}/mcp"
        env = {
            **ENV,
            "HOME": d,
            "WORKTABLE_WORKSPACE": str(slot / "ws"),
            "WORKTABLE_APP_DIR": str(slot / "app"),
            "HOST": "127.0.0.1",
            "PORT": str(port),
            "WORKTABLE_MCP_TOKEN": token,
            "WORKTABLE_MCP_PREVIEW": "0",
            "WORKTABLE_SKIP_STARTER_SEED": "1",
        }
        with (LAB / ("deploy-" + arm + ".log")).open("a") as logs:
            proc = subprocess.Popen(
                ["bun", "src/index.ts"],
                cwd=LAB / arm / "packages/server",
                env=env,
                stdout=logs,
                stderr=logs,
                start_new_session=True,
            )
            try:
                deadline = time.monotonic() + 180
                while proc.poll() is None and time.monotonic() < deadline:
                    try:
                        with socket.create_connection(("127.0.0.1", port), 0.5):
                            break
                    except OSError:
                        time.sleep(0.4)
                else:
                    raise SystemExit("Deployment failed. Check the local deployment log.")

                def call(method, params):
                    return rpc(url, token, method, params)

                if fixture in ("ask", "requested"):
                    req = urllib.request.Request(
                        url[:-4] + "/api/profile/setup",
                        json.dumps({"librarySkillMode": fixture}).encode(),
                        method="PUT",
                        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
                    )
                    with urllib.request.urlopen(req, timeout=10) as response:
                        assert json.load(response)["setup"]["librarySkillMode"] == fixture
                init = call(
                    "initialize",
                    {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "comparison", "version": "1"},
                    },
                )
                tools = call("tools/list", {})["tools"]

                def tool(tool_name, **params):
                    return call("tools/call", {"name": tool_name, "arguments": params})[
                        "structuredContent"
                    ]

                state = tool("worktable_state")
                read = tool("worktable_skills_read", name="release-notes") if fixture != "empty" else {}
                size = SKILL_COUNTS.get(fixture, 7)
                assert len(tools) == 34
                assert ("release-notes" in init["instructions"]) == (size > 0)
                assert len(state["skills"]) == size
                if read:
                    assert "Build ledger R47" in read["content"]
                if arm == "after":
                    assert read.get("use") == {
                        "shared": "ask",
                        "ask": "ask",
                        "requested": "requested",
                    }.get(fixture)
                if fixture == "regular":
                    expected = "Before a task" if arm == "before" else "Optional Worktable"
                    assert init["instructions"].startswith(expected)
                snapshot = {
                    "arm": arm,
                    "fixture": fixture,
                    "toolCount": len(tools),
                    "stateSkills": len(state["skills"]),
                    "readPolicy": read.get("use", "default") if read else None,
                    "name": read.get("name"),
                    "version": read.get("version"),
                    "instructions": init["instructions"],
                }
                print(arm, fixture, snapshot["stateSkills"], snapshot["readPolicy"], flush=True)
                return snapshot
            finally:
                if proc.poll() is None:
                    os.killpg(proc.pid, signal.SIGTERM)
                    try:
                        proc.wait(10)
                    except subprocess.TimeoutExpired:
                        os.killpg(proc.pid, signal.SIGKILL)
                        proc.wait()


DEPLOYMENTS = [
    (arm, fixture) for fixture in ("regular", "empty", "crowded", "shared") for arm in ("before", "after")
] + [("after", "ask"), ("after", "requested")]

if __name__ == "__main__":
    os.umask(0o077)
    results = [check(arm, fixture) for arm, fixture in DEPLOYMENTS]
    for a, b in zip(results[:8:2], results[1:8:2]):
        assert a["fixture"] == b["fixture"] and a["version"] == b["version"]
    (LAB / "deployments.json").write_text(json.dumps(results, indent=2) + "\n")
    # Keep this separate from the original ten deployments used by suite.py.
    if (LAB / "seeds/large").exists():
        large = check("after", "large")
        assert len(large["instructions"]) <= 4096
        assert all(
            f"- {name}:" in large["instructions"]
            for name in ("support-reply", "weekly-report", "welcome-email")
        )
        (LAB / "large-deployment.json").write_text(json.dumps(large, indent=2) + "\n")
