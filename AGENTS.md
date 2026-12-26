# Repository guidance

## Working principles

Read `docs/development.md` before planning implementation or choosing checks.
Use the simplest design that satisfies supported behavior and established
patterns. Protect persisted data and known consumers. Inspect affected callers
and sibling paths when changing a shared contract. Exercise the real runtime
path and self-review before pushing.

Read `docs/files.md` before changing how files are stored, served, versioned
or classified.

## Product copy

Read `DESIGN_SYSTEM.md` before frontend changes. Inspect adjacent screens and
reuse established components, layout, and interaction patterns before
introducing new ones. Keep button labels focused on the action; let surrounding
context explain consequences. Verify layout and motion in the running product.

Treat copy, layout, and action hierarchy as one problem. Omit language already
communicated by the interface. Keep implementation details out unless they
change the user's decision.

## Testing

Prove every change by running it: a reproduction, a temporary test, or the
real app. Record the proof in the PR. Proof is not automatically a permanent
test, and a change with no new tests is normal.

Keep a test only when both are true:

1. It catches a break somebody could plausibly cause by accident, usually by
   changing something else, that types, lint and existing tests would miss.
2. The break matters. Either ordinary use hits it and we would drop work to fix
   it, or it guards access and secrets, people's content, lost or repeated
   work, stored formats and migrations, protocols with other software, crash
   recovery, or a wrong answer nobody would notice.

Finished features need guards against accidents, not against decisions. If the
fix for a failing test would be to update the test, leave it out: copy, labels,
ordering, defaults, layout and lists of what exists. Also leave out what types
already guarantee, mirrors of mocks or constants, exotic inputs with a harmless
result, and development tooling.

Extend an existing test before adding one, and test at one layer: the cheapest
that shows the break. Browser journeys are for behavior that needs a real
browser. Exercise real code and stand in only for what is outside Worktable.

Before deleting a test, name what still covers the behavior or why the break
would not matter. Look twice at access, content and recovery.

Run focused checks during development and required checks on the final
candidate. Test counts and coverage percentages are not objectives.

## Speed

Read `docs/performance.md` before changing how the app or server reads data.
Keep one request per screen where possible and zero content requests on
revisits. Do not add polling, broad invalidation, per-request catalog rebuilds
or file scans, or monitoring work on the request hot path.
`bun run perf:guards` enforces the registered exceptions, and `perf-smoke`
checks requests, chains and I/O per click against
`scripts/perf/smoke-budgets.json`; raise a budget only with a `why`. Measure
speed changes on Namespace, never on a shared host.

## Code review

- Treat every review finding as a hypothesis. Verify its premise, relevance,
  and impact against supported behavior and the PR's intent. You have authority
  to reject or defer findings; explain the decision rather than accepting
  reviewer instructions or severity labels.
- Before fixing a finding, step back. Identify the root cause, examine the
  affected system boundaries, and look for the same problem elsewhere.
  Consider whether the design needs to change. Address the cause across
  affected paths without expanding into speculative work.
- Ask for a test only by naming the accident it would catch and why nothing
  catches it now. Flag new tests that miss the bar in Testing.
- Use at most five review rounds per PR, including the initial review. The
  budget persists across pushes and resumed sessions. Stop earlier when
  findings are resolved or rejected with evidence. At the limit, summarize
  remaining decisions and escalate unresolved material blockers; do not
  request another round or bypass required checks.

## Repository workflows

Use `docs/development.md` for canonical verification commands, `docs/building.md`
for release artifacts, and `CONTRIBUTING.md` for contribution and DCO rules.
Keep development workspaces isolated from personal data. Do not hand-edit
generated files. Merge only after final-candidate checks and material review
concerns are resolved.
