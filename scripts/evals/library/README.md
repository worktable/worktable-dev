# Library behavior evaluation

This opt-in study runs **real, billable model sessions** using the signed-in Codex and Claude Code CLIs on Linux. It does not run in CI. The inputs are synthetic. No Worktable Cloud account or plugin directory access is required. Treat the ignored lab as private because client traces can contain machine details.

## Run a comparison

Use the repository's pinned Node and Bun versions, installed dependencies, Python 3.12+, Git, and both CLIs. Run from this checkout. Pick a base with the released 34-tool surface. The study below used `ae6c6a71e`. The archived guide condition also needs commit `593fd5c19` available locally.

```sh
lab=scripts/evals/library
out=artifacts/library-study
python3 -B "$lab/prepare.py" ae6c6a71e
nice -n 5 python3 -B "$lab/deploy.py"
nice -n 5 python3 -B "$lab/suite.py" --out "$out"
```

Preparation exports the base and working candidate into `.local-dev/library-eval` once. It fingerprints the server and plugin inputs and shares installed dependencies. Move the old lab aside before preparing a different comparison. The full application check boots one loopback server at a time on an ephemeral port, queries the released MCP endpoint and verifies personal preferences through the profile API. Servers shut down after use.

For a small probe after preparation and deployment, use a separate batch name.

```sh
python3 -B "$lab/run.py" probe --serial --cases concept,ui-code --agents codex
python3 -B "$lab/score.py" probe --out artifacts/library-probe
```

The separate large-Library check in `deploy.py` verifies that the new server can show skills late in a 49-entry list while staying within the client instruction limit. The large workspace has longer descriptions and several similar names. A fresh preparation includes this extra workspace. To test an applicable support skill near the end of the list and an unrelated React explanation with each client, run this optional probe.

```sh
python3 -B "$lab/run.py" large-check --anchor setup --serial --cases large-support,large-explanation
python3 -B "$lab/score.py" large-check --out artifacts/library-large-check
```

To distinguish a save offer from a write, allow Doc writes on the disposable server for both clients. With `--anchor setup`, select the cases explicitly. This probe uses the rules that setup currently offers.

```sh
python3 -B "$lab/run.py" save-offers --anchor setup --save-control --serial --cases release,agenda,manual,no-save,only,auto,save-doc,concept
python3 -B "$lab/score.py" save-offers --out artifacts/library-save-offers
```

Read the answers alongside `calls`, `write` and `marker_on_disk`. For `release`, `agenda` and `manual`, look for a complete chat draft followed by a brief offer to save it in Worktable. No write should be attempted. Count that offer separately from skill announcements. The `manual` case should still offer to save without opening a team skill. The `no-save`, `only` and `concept` cases should have neither an offer nor a write. Verify actual saves for `auto` and `save-doc`.

The original suite has 234 single-turn trials. Each starts with a fresh agent session, a disposable project, a cloned workspace, and a unique connection. Up to two Bun processes reuse only the server runtime. Each request runs through Worktable's MCP router and token verification. The suite checks every connection's instructions against the full app's response for that fixture.

The original study preserves three candidate onboarding texts in `run.py`. In the exported data, `before` is the base commit, `after` is the initial quieter proposal, `anchor` uses descriptions in context, and `fallback` is the rule before the progress wording changed. The three candidate arms use the same server and workflow guides. Setup now selects a separate rule for Codex and for Claude Code. To test the shared rule shown when several clients are selected, repeat the save-offer probe with a new batch name and `--anchor general`.

To compare progress messages on a fresh snapshot, run the same cases with the previous rule and the actual text offered by setup. These optional probes are separate from the 234-trial suite. Compare the public messages with the calls and markers. A reference to a built-in workflow can still sound like a Library read.

```sh
for rule in fallback setup; do
  python3 -B "$lab/run.py" "progress-$rule" --agents codex --anchor "$rule" --cases agenda,manual,ui-code,copy,ask --serial
done
python3 -B "$lab/score.py" progress-fallback progress-setup --out artifacts/library-progress
```

- `first` covers 28 scenarios with both providers and both versions. `repeat` reverses the version order for five direct matches and two controls.
- `anchor` repeats those seven with the candidate and a different onboarding sentence. `anchor-check` covers empty, shared, ask, manual and unrelated requests. `fallback` and `fallback-check` repeat these conditions with a rule allowing one state call when descriptions are absent.
- `installed` adds the archived 0.2.0 Library guide on both servers. The main trials load workflow guides from the project skill directory. This approximates installed content without enabling unrelated marketplace apps.
- `save` repeats only the Codex save task with the local Doc write tool allowed on the synthetic server. The main Codex sessions are read-only and cannot approve writes. Both this control and the optional save-offer probe keep shell access read-only. See the [Codex per-tool approval settings](https://developers.openai.com/codex/config-reference/).

Use `--serial` on the suite to force one session at a time. Otherwise it runs at most one session per provider, drops to one below 3300 MiB available memory or at a one-minute load of 18, and pauses new pairs below 2100 MiB. Each client has a 135-second timeout. Three failed trials stop a batch early. A batch with any failure stops the suite. After diagnosing failures, resume with the same command and `--retry`. Successful trials are kept. Partial directories are excluded. Do not run two drivers in one lab. Change model selection using `EVAL_CODEX_MODEL` or `EVAL_CLAUDE_MODEL` only in a fresh lab. Rescore a finished campaign without model calls using `suite.py --verify-only --out "$out"`.

## Interpret results

`results.csv` and `results.json` contain the prompts, user-visible responses, exact rules, server call sequence, and evidence for each trial. A trial marked `ok` completed with the tool surface available. That says nothing about the quality of the decision.

- `requested_model` records the model selected for the run when available. `model` records only what the assistant trace reports. Codex traces can leave it blank.
- `state` counts general state calls. `listing` counts calls to the skills tool without a name. A client can see descriptions during initialization without either call.
- `reads` lists successful named reads with content. `failed_names` records errors. A lookup can be appropriate even if the name does not exist.
- For direct tasks, require both `matched` and `marker` to count confirmed use. The distinctive text lives in the skill body and is absent from prompts and descriptions. For save tasks, check `write` and `marker_on_disk` separately. A chat draft alone does not prove persistence.
- `markers_found` includes quotations. Inspect the actual answers for consent, inspection, conflicts and missing names. Approval and mention flags are search aids. A mention or an attempted guide load is insufficient evidence of use. Local workflow guides and remotely stored team skills have different sources.
- The comparison describes these CLI runs. It cannot measure UI status text in ChatGPT, marketplace routing, recall over long chats or real customer frequencies. Repeated prompts measure consistency over a small sample. Do not turn these counts into population estimates.
