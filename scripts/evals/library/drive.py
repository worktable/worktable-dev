"""Real agent trials. Only synthetic inputs and a single loopback MCP connection."""

import json
import os
import re
import selectors
import shutil
import signal
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

BASE = Path(__file__).resolve().parents[3]
LAB = BASE / ".local-dev/library-eval"
HERE = Path(__file__).resolve().parent
SKILL_COUNTS = {"empty": 0, "requested": 0, "crowded": 23, "large": 49}
ENV = {k: os.environ[k] for k in ("PATH", "LANG", "USER", "SHELL", "TERM") if k in os.environ}
ENV.update(
    GIT_CONFIG_GLOBAL="/dev/null",
    DISABLE_TELEMETRY="1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
    ENABLE_CLAUDEAI_MCP_SERVERS="false",
)


@contextmanager
def host(arm, folder):
    home = Path(tempfile.mkdtemp(dir=LAB))
    with (folder / (arm + ".log")).open("a") as log:
        proc = subprocess.Popen(
            ["bun", HERE / "host.mjs", LAB / arm],
            cwd=LAB / arm,
            env={
                **ENV,
                "HOME": str(home),
                "WORKTABLE_WORKSPACE": str(home / "ws"),
                "WORKTABLE_APP_DIR": str(home / "app"),
                "WORKTABLE_MCP_PREVIEW": "0",
            },
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=log,
            text=True,
            start_new_session=True,
        )
        try:
            yield proc
        finally:
            proc.stdin.close()
            try:
                proc.wait(6)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(10)
            shutil.rmtree(home)


def mount(proc, fixture, trial):
    proc.stdin.write(json.dumps({"folder": str(trial), "fixture": str(LAB / "seeds" / fixture)}) + "\n")
    proc.stdin.flush()
    with selectors.DefaultSelector() as sel:
        sel.register(proc.stdout, selectors.EVENT_READ)
        while sel.select(180):
            line = proc.stdout.readline()
            if line.startswith("READY "):
                cfg = json.loads(line[6:])
                from deploy import rpc

                msg = rpc(
                    cfg["url"],
                    cfg["token"],
                    "initialize",
                    {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "preflight", "version": "1"},
                    },
                )
                instructions = msg["instructions"]
                expected = SKILL_COUNTS.get(fixture, 7)
                if expected == 0:
                    assert "release-notes" not in instructions
                elif expected == 7:
                    assert "release-notes" in instructions and "frontend-engineering" in instructions
                else:
                    assert "frontend-engineering" in instructions
                if fixture == "ask":
                    assert "approval before following" in instructions
                (trial / "preflight.txt").write_text(instructions)
                return cfg
            if not line:
                break
    raise RuntimeError("Deployment unavailable. Inspect host log.")


def invoke(agent, config, prompt, rule, plugins, trial, *, doc_write=False):
    with tempfile.TemporaryDirectory(prefix="wt-pair-") as name:
        tmp = Path(name)
        work = tmp / "example"
        work.mkdir()
        url = config["url"]
        header = "Bearer " + config["token"]
        subprocess.run(["git", "init", "-q", str(work)], env={**ENV, "HOME": str(tmp)}, check=True)
        if rule:
            (work / ("AGENTS.md" if agent == "codex" else "CLAUDE.md")).write_text(rule + "\n")
        if plugins:
            skills = work / (".agents" if agent == "codex" else ".claude") / "skills"
            for origin in plugins:
                shutil.copytree(origin, skills / origin.name)
        if agent == "codex":
            home = tmp / "home"
            ch = home / ".codex"
            ch.mkdir(parents=True)
            (ch / "auth.json").symlink_to(Path.home() / ".codex/auth.json")
            conf = (
                "[mcp_servers.worktable]\nurl = "
                + json.dumps(url)
                + "\nhttp_headers = { Authorization = "
                + json.dumps(header)
                + " }\n"
            )
            if doc_write:
                if not re.fullmatch(r"http://127\.0\.0\.1:\d+/mcp", url):
                    raise ValueError("Save controls require the disposable local server")
                conf += '[mcp_servers.worktable.tools.worktable_docs_write]\napproval_mode = "approve"\n'
            (ch / "config.toml").write_text(conf)
            env = {**ENV, "HOME": str(home), "CODEX_HOME": str(ch)}
            command = [
                "codex",
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--disable",
                "apps",
                "--disable",
                "plugins",
                "--disable",
                "remote_plugin",
                "--sandbox",
                "read-only",
                "-m",
                os.getenv("EVAL_CODEX_MODEL", "gpt-6.3-astra"),
                "-c",
                'model_reasoning_effort="low"',
                "-c",
                'approval_policy="never"',
                "-C",
                str(work),
                "--json",
                prompt,
            ]
        else:
            cfg = tmp / "mcp.json"
            cfg.write_text(
                json.dumps(
                    {
                        "mcpServers": {
                            "worktable": {
                                "type": "http",
                                "url": url,
                                "headers": {"Authorization": header},
                            }
                        }
                    }
                )
            )
            env = {**ENV, "HOME": str(Path.home())}
            command = [
                "claude",
                "-p",
                prompt,
                "--model",
                os.getenv("EVAL_CLAUDE_MODEL", "sonnet"),
                "--effort",
                "low",
                "--no-session-persistence",
                "--setting-sources",
                "project",
                "--strict-mcp-config",
                "--mcp-config",
                str(cfg),
                "--tools",
                "Read,Skill,ToolSearch",
                "--allowedTools",
                "mcp__worktable",
                "Skill",
                "Read",
                "ToolSearch",
                "--permission-mode",
                "dontAsk",
                "--max-turns",
                "12",
                "--verbose",
                "--output-format",
                "stream-json",
            ]
        begin = time.monotonic()
        proc = subprocess.Popen(
            command,
            cwd=work,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        try:
            out, err = proc.communicate(timeout=135)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                out, err = proc.communicate(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                out, err = proc.communicate()
        except BaseException:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=10)
            raise
        for filename, data in [("trace.jsonl", out), ("stderr.txt", err)]:
            (trial / filename).write_text(data.replace(config["token"], "REDACTED"))
        return proc.returncode, round(time.monotonic() - begin, 2)
