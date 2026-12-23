"""Launch, resume, or audit the paired study. No live credentials are exported."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

from deploy import DEPLOYMENTS
from drive import HERE, LAB
from prepare import fingerprint
from run import CASES, rule_for, settings
from score import export, lines, trials

CORE = ["release", "ui-code", "copy", "visual", "crowded"]
REPLAY = CORE + ["concept", "smalltalk"]
CONTROLS = ["empty", "shared", "manual", "ask", "no-match", "agenda"]
BATCHES = {
    # The large workspace is a separate candidate-only probe.
    "first": ([case[0] for case in CASES if case[1] != "large"], 1, []),
    "repeat": (REPLAY, 1, ["--reverse"]),
    "anchor": (REPLAY, 2, ["--anchor"]),
    "anchor-check": (CONTROLS, 1, ["--anchor"]),
    "installed": (["concept", "empty", "ui-code"], 1, ["--installed"]),
    "save": (["save-doc"], 1, ["--save-control", "--agents", "codex"]),
    "fallback": (REPLAY, 2, ["--anchor", "fallback"]),
    "fallback-check": (CONTROLS, 1, ["--anchor", "fallback"]),
}


def expected():
    for batch, (names, reps, flags) in BATCHES.items():
        for name in names:
            for rep in range(1, reps + 1):
                for agent in ["codex"] if batch == "save" else ["codex", "claude"]:
                    for arm in [batch.split("-")[0]] if "--anchor" in flags else ["before", "after"]:
                        case = "installed-" + name if "--installed" in flags else name
                        yield (batch, f"{rep:02}-{case}-{agent}-{arm}")


def verify(rows, deployments):
    instructions = {(d["arm"], d["fixture"]): d["instructions"] for d in deployments}
    assert set(instructions) == set(DEPLOYMENTS)
    assert {(r["batch"], r["key"]) for r in rows} == set(expected())
    prompts = {case[0]: case[1:] for case in CASES}
    for row in rows:
        key = row["key"]
        folder = LAB / "runs" / row["batch"] / key
        arm = row["arm"]
        code = "before" if arm == "before" else "after"
        seed, profile, expect, prompt = prompts[row["case"].removeprefix("installed-")]
        if row["batch"] == "installed":
            profile = "installed"
        if row["batch"] == "save":
            profile = "save"
        if code == "before" and seed in ("ask", "requested"):
            seed = "regular"
        assert (row["fixture"], row["profile"], row["expect"], row["prompt"]) == (
            seed,
            profile,
            expect,
            prompt,
        ), key
        assert row["rule"] == settings(arm, profile, {"rule": rule_for(code)})[0], key
        reference = instructions[code, seed]
        assert (folder / "instructions.txt").read_text() == reference, key
        if (folder / "preflight.txt").is_file():
            assert (folder / "preflight.txt").read_text() == reference, key
        events = lines(folder / "events.jsonl")
        assert any(event.get("tools") == 34 and event["http"] == 200 for event in events), key
        assert row["ok"] and row["answer"], key
        for event in events:
            if event.get("name") != "worktable_skills_read" or event["error"]:
                continue
            skill = event["args"].get("name")
            if not skill:
                continue
            response = event["result"]
            assert response["name"] == skill and response["content"], key
            if code == "after":
                use = (
                    "requested"
                    if seed == "requested"
                    else "ask"
                    if seed == "ask" or (seed == "shared" and skill == "release-notes")
                    else None
                )
                assert response.get("use") == use, key


def run_suite():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument(
        "--verify-only", action="store_true", help="Read lab results without invoking agents"
    )
    parser.add_argument("--serial", action="store_true")
    parser.add_argument("--retry", action="store_true", help="Retry previously failed trials")
    opts = parser.parse_args()
    versions = json.loads((LAB / "versions.json").read_text())
    for code in ("before", "after"):
        assert fingerprint(LAB / code) == versions[code], code
    deployments = json.loads((LAB / "deployments.json").read_text())
    if not opts.verify_only:
        for batch, (cases, reps, flags) in BATCHES.items():
            statuses = [LAB / "runs" / b / k / "status.json" for b, k in expected() if b == batch]
            if all(p.exists() and json.loads(p.read_text())["ok"] for p in statuses):
                continue
            cmd = [
                sys.executable,
                "-B",
                HERE / "run.py",
                batch,
                "--cases",
                ",".join(cases),
                "--reps",
                str(reps),
                *flags,
            ]
            if opts.serial:
                cmd.append("--serial")
            if opts.retry:
                cmd.append("--retry")
            subprocess.run(cmd, check=True)
    rows = trials(BATCHES)
    verify(rows, deployments)
    export(rows, opts.out)
    for file in ["versions.json", "deployments.json"]:
        (opts.out / file).write_text((LAB / file).read_text())
    print(f"Verified {len(rows)} trials against {len(deployments)} deployments.")
    for agent in ["codex", "claude"]:
        for arm in ["before", "after", "anchor", "fallback"]:
            core = [r for r in rows if r["case"] in CORE and r["arm"] == arm and r["agent"] == agent]
            print(
                agent,
                arm,
                len(core),
                "trials,",
                sum(r["matched"] for r in core),
                "exact reads,",
                sum(r["matched"] and r["marker"] for r in core),
                "marked outputs,",
                sum(r["skill_language"] for r in core),
                "mentions",
            )


if __name__ == "__main__":
    run_suite()
