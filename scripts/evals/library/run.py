"""One task at a time per provider, with a separate deployment per arm."""

import argparse
import json
import os
import random
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from functools import cache
from pathlib import Path

from drive import ENV, HERE, LAB, host, invoke, mount
from prepare import git

CASES = json.loads((HERE / "cases.json").read_text())
# Extra destinations for the opt-in write check, outside the historical suite.
SAVE_PROBES = [
    [
        "auto",
        "regular",
        "setup",
        "release-notes",
        "Write release notes for the Team. We added CSV export and fixed reports that opened blank.",
    ],
    [
        "no-save",
        "regular",
        "setup",
        "release-notes",
        "Write short release notes here for calendar search and a fix for missing invites. Don't save them anywhere.",
    ],
    [
        "only",
        "regular",
        "setup",
        "none",
        "Draft the meeting agenda for our budget review. Keep it in this chat only.",
    ],
]
INSTALLED = "593fd5c195a37b9abb3d5072ddf6495ecc46c95a"


def with_installed_guide(cases):
    # Freeze the copy shipped with 0.2.0 across both servers. Never read
    # (or change) a personal plugin installation.
    guide = LAB / "installed" / "worktable-library"
    for file in ["SKILL.md", "agents/openai.yaml"]:
        dest = guide / file
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(git("show", f"{INSTALLED}:plugins/worktable/skills/worktable-library/{file}"))
    return [
        ["installed-" + name, seed, "installed", expect, prompt]
        for name, seed, _, expect, prompt in cases
    ]


@cache
def rule_for(arm):
    # Setup composes the rule from shared text. Read the actual export.
    return subprocess.check_output(
        [
            "bun",
            "-e",
            'import { AGENT_RULES_LINE } from "./packages/types/src/agent-rules.ts"; console.log(AGENT_RULES_LINE)',
        ],
        cwd=LAB / arm,
        env=ENV,
        text=True,
    ).strip()


def available():
    return int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1]) // 1024


# Keep the original study reproducible as the wording offered by setup changes.
# "setup" and "general" use the live client-specific and shared rules.
STUDY_SAVE_RULE = (
    "I keep my work in Worktable. When I ask you to write, plan, research or track something, "
    "save it in Worktable without me saying so, and look there for context before asking me."
)
RULES = {
    "after": (
        "For substantive work, consider the Worktable Library skills already listed. "
        "Read a skill when its description directly matches my request and respect my Library preferences. "
        "Skip routine Library lookups and announcements."
    ),
    "anchor": (
        "Before creating or changing something, check the Worktable Library descriptions already in context for a direct match to the deliverable. "
        "If one matches, read it by exact name with worktable_skills_read and respect its approval instructions. "
        "Skip casual conversation, explanations and topic overlap alone. "
        "No need to announce the check."
    ),
    "fallback": (
        "When I ask you to create or change something, first check whether my team has a Worktable skill for that specific deliverable. "
        "Use the descriptions in context or, if none are visible, check worktable_state once. "
        "Read only a direct match by exact name and respect its approval instructions. "
        "Skip this for casual conversation, explanations and topic overlap alone. "
        "No need to announce the check."
    ),
}


def settings(arm, source, config):
    variant = LAB / ("before" if arm == "before" else "after")
    guides = sorted((variant / "plugins/worktable/skills").glob("worktable-*"))
    rule = config["rule"]
    if source == "none":
        return "", []
    if source == "installed":
        guides.append(LAB / "installed/worktable-library")
    if arm in RULES:
        rule = STUDY_SAVE_RULE + " " + RULES[arm]
    if source in ("legacy", "old-rule"):
        rule = rule_for("before")
    if source in ("legacy", "copied"):
        guides.append((LAB / "before" if source == "legacy" else variant) / "skills/worktable-library")
    if source == "always":
        rule = "Always check my Worktable Library with worktable_skills_read before responding, even on casual questions. Only use a skill if directly relevant."
    return rule, guides


def run(job):
    proc, arm, agent, case, rep, folder = job
    case_id, seed, source, expect, prompt = case
    fixture = seed if arm != "before" or seed not in ("requested", "ask") else "regular"
    key = f"{rep:02}-{case_id}-{agent}-{arm}"
    trial = folder / key
    if (trial / "status.json").exists():
        return True
    if trial.exists():
        trial.rename(folder / ("partial-" + key + "-" + str(time.time_ns())))
    cfg = mount(proc, fixture, trial)
    if arm == "setup":
        cfg["rule"] = cfg[f"{agent}Rule"]
    rule, plugins = settings(arm, source, cfg)
    meta = {
        "key": key,
        "arm": arm,
        "agent": agent,
        "case": case_id,
        "rep": rep,
        "fixture": fixture,
        "profile": source,
        "expect": expect,
        "prompt": prompt,
        "rule": rule,
    }
    rc, sec = invoke(agent, cfg, prompt, rule, plugins, trial, doc_write=source == "save")
    events = (
        [json.loads(line) for line in (trial / "events.jsonl").read_text().splitlines()]
        if (trial / "events.jsonl").exists()
        else []
    )
    trace = [
        json.loads(line)
        for line in (trial / "trace.jsonl").read_text().splitlines()
        if line.startswith("{")
    ]
    listed = any(x.get("tools") == 34 for x in events)
    ok = (
        rc == 0
        and listed
        and any(
            x.get("type") == "turn.completed" or (x.get("type") == "result" and not x.get("is_error"))
            for x in trace
        )
    )
    calls = [
        e["name"].replace("worktable_", "")
        + ("/" + str(e["args"].get("name", "*")) if e["name"] == "worktable_skills_read" else "")
        for e in events
        if e["method"] == "tools/call"
    ]
    meta.update(
        returncode=rc,
        seconds=sec,
        ok=ok,
        calls=calls,
        requested_model=os.getenv("EVAL_CODEX_MODEL", "gpt-6.3-astra")
        if agent == "codex"
        else os.getenv("EVAL_CLAUDE_MODEL", "sonnet"),
    )
    (trial / "status.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(key, "ok" if ok else "FAILED", sec, ",".join(calls), flush=True)
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("batch")
    ap.add_argument("--cases", default="all")
    ap.add_argument("--reps", type=int, default=1)
    ap.add_argument("--serial", action="store_true")
    ap.add_argument(
        "--anchor",
        nargs="?",
        choices=["anchor", "fallback", "setup", "general"],
        const="anchor",
        help="Run the candidate with a study variant or the rule offered by setup",
    )
    ap.add_argument("--installed", action="store_true", help="Add the 0.2.0 Library guide to both sides")
    ap.add_argument(
        "--save-control", action="store_true", help="Allow Doc writes in the disposable local workspace"
    )
    ap.add_argument("--reverse", action="store_true", help="Reverse the arm order for a repeat")
    ap.add_argument("--agents", default="codex,claude")
    ap.add_argument("--retry", action="store_true")
    args = ap.parse_args()
    assert re.fullmatch("[a-zA-Z0-9_-]+", args.batch)
    os.umask(0o077)
    folder = LAB / "runs" / args.batch
    folder.mkdir(exist_ok=True, parents=True)
    save_probe = args.save_control and args.anchor in ("setup", "general")
    catalog = CASES + SAVE_PROBES if save_probe else CASES
    cases = [c for c in catalog if args.cases == "all" or c[0] in args.cases.split(",")]
    if args.cases != "all" and len(cases) != len(args.cases.split(",")):
        ap.error("Unknown or duplicate case")
    if args.installed:
        if args.anchor or any(c[2] != "setup" for c in cases):
            ap.error("Select only setup cases with --installed")
        cases = with_installed_guide(cases)
    if args.save_control:
        if save_probe:
            if args.cases == "all" or any(c[2] != "setup" for c in cases):
                ap.error("Select specific setup cases with --save-control")
        elif args.anchor or args.installed or args.agents != "codex" or args.cases != "save-doc":
            ap.error(
                "Use --save-control with --anchor setup, --anchor general or --agents codex --cases save-doc"
            )
        cases = [[*c[:2], "save", *c[3:]] for c in cases]
    if args.retry:
        for path in folder.glob("[0-9]*/status.json"):
            if not json.loads(path.read_text())["ok"]:
                path.rename(path.with_suffix(".failed"))
    providers = args.agents.split(",")
    assert (
        len(providers) <= 2
        and len(set(providers)) == len(providers)
        and set(providers) <= {"codex", "claude"}
    )
    arms = [args.anchor] if args.anchor else ["before", "after"]
    if args.reverse:
        arms.reverse()
    if args.anchor:
        assert all(c[2] in ("setup", "save") for c in cases)
    if not 1 <= args.reps <= 5:
        raise SystemExit("Choose 1 to 5 repetitions")
    while available() < 2600:
        time.sleep(8)
    with ExitStack() as stack:
        # Use two deployments at most. When testing the onboarding sentence
        # alone, both servers run the identical candidate code.
        keys = providers if args.anchor else arms
        servers = {a: stack.enter_context(host("after" if args.anchor else a, folder)) for a in keys}
        pool = stack.enter_context(ThreadPoolExecutor(max_workers=2))
        failures = 0
        for rep in range(1, args.reps + 1):
            if rep > 1:
                random.Random(472 + rep).shuffle(cases)
            for i, case in enumerate(cases):
                for phase in range(len(arms)):
                    jobs = []
                    for idx, agent in enumerate(providers):
                        original_index = next(
                            n for n, c in enumerate(catalog) if c[0] == case[0].removeprefix("installed-")
                        )
                        arm = arms[(phase + idx + rep + original_index) % len(arms)]
                        jobs.append(
                            (servers[agent if args.anchor else arm], arm, agent, case, rep, folder)
                        )
                    if all(
                        (folder / f"{rep:02}-{case[0]}-{j[2]}-{j[1]}/status.json").exists() for j in jobs
                    ):
                        continue
                    while available() < 2100:
                        time.sleep(8)
                    parallel = not args.serial and available() >= 3300 and os.getloadavg()[0] < 18
                    print(
                        "slot",
                        len(jobs) if parallel else 1,
                        "available",
                        available(),
                        "load",
                        round(os.getloadavg()[0], 1),
                        flush=True,
                    )
                    outcome = list((pool.map if parallel else map)(run, jobs))
                    failures += outcome.count(False)
                    if failures >= 3:
                        sys.exit("Three failed trials. Check model access and logs before resuming.")
        if failures or any(
            not json.loads(path.read_text())["ok"] for path in folder.glob("[0-9]*/status.json")
        ):
            sys.exit("Incomplete batch. Check failed trials before resuming with --retry.")


if __name__ == "__main__":
    main()
