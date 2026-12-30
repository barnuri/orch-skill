# orch: requirements, delivery and delegation

> Load this file before you record a user ask in a run, mark a requirement implemented, deliver (commit, push, PR), finish a run, or run the plan-implement-review delegation workflow.

## Finish and learn

### Run retro

When a run becomes done (`run finish`, or `run carry` that closes it), orch writes `<run-dir>/retro.json`
and `<run-dir>/retro.md` and the run page shows them on its **Retro** tab (`?view=retro`). Build it at any
time with `dispatch.ts run retro <run> [--json] [--no-write]`. A retro problem never blocks or fails
`run finish`.

The data is deterministic code (`core/runs/retro.ts`, no LLM), built from `state.json`, `events.jsonl`,
`requirements.json` and the run's `rollout-queue.md` / `rollout-done.md`:

1. Timeline: wall time, paused time, time to first node, time to each requirement done, critical path
   (longest dependency chain by node durations).
2. Idle: every interval of 120 s or more with no `running`/`starting` node while the run was running
   (not paused) and work was open (a non-terminal node or an open requirement). Each interval gets one
   cause, checked in this order: `waiting-input` (an ask with no later word to or from that node),
   `waiting-quota` (a quota node status or status event; a note that only says "quota" gives `unknown`),
   `rollout-queue-unrolled` (more queue lines than done lines by then), `supervisor-dead` (only with proof: a
   shutdown-pause with no boot-resume after it), `held-no-action` (a watchdog held or open-requirements message
   opened the gap and nobody acted), `watchdog-ack-only`, `unknown` (a long gap or a quota-word note with no
   proof), else `no-next-round-queued`. A node in two requirements counts once in the second-round count. A
   false alarm is a reap note ("reaped:" / "auto-reap:"), not any text with the phrase. Percent idle is
   of running time (wall minus paused).
3. Waste: attempts that died in under 60 s, retried nodes, covered gap nodes, duplicate labels, partial
   nodes that needed a second round, verifier refusals (and those from the implementer's own profile),
   rollout / load-throttle / quota / input waits, "finished but alive" false alarms.
4. Quality: first verifier verdict and verify rounds per requirement (verifier nodes are
   `verify-<R>[-n]`), first-attempt pass rate, rework rate, waived and superseded requirements.
5. Cost: USD and tokens per node and per requirement when known.
6. Findings `T1..T13` from the rules table `RETRO_RULES` (rule, value, evidence node ids and
   events.jsonl line numbers, fix), sorted by severity.

The learning part:
- The top 3 findings are saved as lessons (`lessons.json`, `dispatch.ts lessons list --repo <repo>`), once
  per repo and text. `run start` in that repo prints them, so the next run starts with them.
- A `retro-writer` job (`dispatch.ts start`, not a run node, so the run stays done) reads only
  `retro.json`, writes `<run-dir>/retro-next.md` and re-renders the retro; its text is the
  "What to change next run" section. Profile: `settings.retro.writer_profile`, else the first profile
  with `cost: "free"`, else `settings.default_profile`. Turn it off with `settings.retro.writer: "off"`
  or `ORCH_RETRO_WRITER=0`. `ORCH_RETRO_NOW` fixes the clock for a live run (tests).

### Review
Review finished runs for lessons: once a day, and after any long run (more than 2 hours) finishes.
For each run, find idle time: a node that sat `waiting` or `running` while its work was done, a wrong
status, a missed notification, a stalled job, a retry loop. Measure it in minutes, name the cause, and
fix the cause in the skill or the dispatcher, not only in the run. Record each lesson in
`agent-spec/<slug>/handoff.md` and, if it is a rule, in SKILL.md or the reference file it belongs to.

```bash
orch run finish <run-id>                    # auto-records memory + scans suggestions when learning is on
orch memory add --profile claude-llm-hub --outcome success --kind "implement" --note "fast, clean diff"
orch suggest list --pending                 # review before applying profile/metadata changes
```

`run finish` with default `settings.learning` auto-appends memory rows and scans for gaps.
Add one memory row per profile actually used, honest about the outcome — this is what SKILL.md Step 1
reads next time. Check `#/suggestions` for profile/model description and routing hints.

## Requirements and the done gate

A run cannot end on a false done. The ledger `<run>/requirements.json` holds every user ask, and `run verify` checks it.

1. The moment a user message arrives, record each ask: `dispatch.ts req add <run> "<ask>" [--id R1] [--node n1,n2]`.
2. Link nodes that serve it: `req link <run> <id> --node n`.
3. Add a delivery requirement for every repo feature. The implementation node writes code, tests and its handoff. A delivery node, or the orchestrator after the implementation passes, completes the repository's required commit, push, pull request or merge evidence. A commit alone is not delivery when the repo requires a PR.
4. Read the target repo's `CLAUDE.md`/`AGENTS.md` and the active harness rules before delivery. Repo instructions and explicit user rules take precedence. Follow the required path for that repo: commit locally, push a branch, open a PR, or complete a work-repo ticket and PR flow. Never rebase, force-push, stash, or rewrite another session's work. Use the repository's approved Git and PR command.
5. Record delivery evidence before marking the feature requirement implemented: commit SHA, branch name, PR URL/number and check state, or the exact documented reason delivery is blocked. A partial handoff never closes the requirement.
6. When a node finishes, record evidence: `req evidence <run> <id> --note "<what>" [--file path] [--test "<cmd>"]`, then `req status <run> <id> implemented`. Never mark it done yourself: `req verify <run> <id>` creates a verifier node on another profile; its `req verdict <run> <id> pass|fail --node <verifier> [--test "<cmd>" ...] [--gap "<missing>" ...]` closes it (each `--test` becomes delivery evidence; a pass with no test command anywhere is refused by the delivery queue, loudly) (done) or reopens it (in_progress) and creates one gap node per gap. Lifecycle: open -> in_progress -> implemented -> verifying -> done (superseded|waived close without work). `run heal` runs this flow for every requirement. Only a person closes one without a verifier: `req status <run> <id> done --force --reason "<why>"`.
7. After each user message, run `req check <run>`. It exits non-zero while any requirement is not done, superseded or waived.
8. Before the final answer, run `dispatch.ts run verify <run>` and the `done-verify` skill. Fix every numbered failure, including missing delivery evidence.
9. `run finish` refuses while verify fails. Use `--force --reason "<why>"` only when the user accepted the gap. The reason is stored on the run.

`run start` adds no gate node. A persistent goal is met only when every requirement is done, superseded or waived and `run verify <run>` passes. When every node settles, the orchestrator runs `run verify <run>`, then `run finish <run>`. Auto-dispatch runs `run gate <run>`, which verifies and checks gaps before it finishes. The watchdog keeps an open run alive: after 2 minutes it wakes the coordinator for ready nodes left undispatched, idle running nodes, open requirements without ready/running work, a missing live `run watch`, or unanswered asks. Each stall message contains the exact command to run. The watchdog repeats `requirements-unowned` and `zero-running-stall` only if the message changes. To silence these notices, use `watchdog wait <run> [--req <id>] --until <ISO-time|30m>` or `--event <name>`. Release an event with `watchdog signal <run> <name>`. Cancel one wait with `watchdog wait <run> [--req <id>] --clear`. Other nudges use backoff. Old runs with an unrun `done-gate` node read it as skipped.

### Idle autopilot (`run autopilot`)

A run is **idle with open work** when it is `running`, no node is `running`, `waiting` or `dispatching`, and a requirement is not done, superseded or waived. When the watchdog sees the same idle signature on 2 consecutive ticks, it runs `dispatch.ts run autopilot <run>` once. No LLM decides: the classes come from the ledger and node state only.

| Class | Data | Action |
| --- | --- | --- |
| A `needs-implementer` | `open` with no evidence, or `in_progress` with every node settled and no failed verifier | one fix node per implementer group |
| B `needs-verifier` | `implemented` with no live verifier | `req verify --profile P`: the run's `verify_profile`, or the next profile by name that no implementer used |
| C `needs-fix` | `in_progress`/`verifying`, every node settled, last verifier failed | one fix node per implementer group; the prompt embeds the requirement text, the verifier gaps (`out/<verifier>/evidence.md`, else the ledger fail note, else the handoff Gaps section) and the run rules |
| D `waiting-input` | a linked node `blocked-user`, a pending ask from a linked node, or the requirement marked `needs_user` | the only message: it lists only class D items |

- Fix nodes are `fix-<group>-a<attempt>` on the builder profile (`builder_profile` of the run, then of settings, then the profile most used by the group's implementers that finished done, then `default_profile`). At most `max_fix_nodes` (default 4) start per pass; the rest are logged as queued. Gap nodes (`gap-R*`) use the same builder profile.
- Each requirement gets at most 3 fix rounds (`idle_autopilot_state.attempts` on the run). Then it is marked `needs_user` with the reason and becomes class D.
- A node id that exists is never added again. Every action is an `idle-autopilot` event in `events.jsonl`.
- A `gap-R*` node that ended in `error` less than 60 s after it started is set `covered` by the requirement's verifier (`run advance` and `run autopilot`).
- Kill switch: `run set <run> idle_autopilot true|false`. Default: on for a run with `goal_file` set (`run set <run> goal_file <path>`), off otherwise. With it on, the watchdog no longer sends `requirements-waiting`. Other keys: `max_fix_nodes N`, `builder_profile P`, `verify_profile P`.
- `run autopilot <run> --dry-run` prints the class of every open requirement and the actions it would take, and changes nothing.
- The `finished but alive` report (`stuck-after-result`) is skipped while a child of the job is busy (CPU at least 5% or running, below the harness process) or a file in the node's out dir changed in the last 5 minutes.

## Delivery at safe points

Implementation is not done until it reaches the repository state that its own rules require.

- Read the target repository's `CLAUDE.md` and `AGENTS.md` before delivery.
- Follow the active harness rules and explicit user rules. They may require a local commit, a pushed branch, a pull request, or a ticket-linked branch and PR.
- If delivery needs user authorization, record a blocked result and ask through the question tool. Do not mark the feature implemented while required delivery is pending.
- Restart a locally served dashboard only when the target repository requires it, and never while a node is editing its source.

Store delivery proof in the requirement evidence: commit SHA, branch, PR identifier and check state, or the exact documented blocker. A test pass and handoff without the required repository delivery step are `partial`, never `full`.

## Delegate a change to a node

When the session must not edit a file itself (SKILL.md, "Delegate, never edit in the session"), it runs:

1. `orch node add <run-id> <node> "<label>" --profile <profile> --model <model> --role implementation`
2. `orch node dispatch <run-id> <node> --force @<prompt-file>` (the prompt names the worktree, the
   commit rules and the handoff path).
3. `orch req add <run-id> "<requirement>" --node <node> --id R<n>`
4. `orch run heal <run-id>` and `orch run watch <run-id>` keep it moving.

## Delegation workflow

Use this when a strong model should plan and review, and a cheaper model should write the code. The
run keeps the plan, the task list and the review findings in its `delegation` record. The orch session
relies on that record, not on its own context, after the context is trimmed.

Profiles, checked by `orch delegate` (not by convention):

- plan and review: a strong profile, `quality` high or best (template: `claude-default`).
- implement and fix: a profile below that quality (template: `local-llm-fast`).

Steps:

1. Start the run: `orch run start "<title>"` → prints `<run-id>`.
2. Plan: a strong node writes `plan.md` into its out dir. Store it with
   `orch delegate <run-id> plan @<out>/plan.md`, then add one task per unit of work:
   `orch delegate <run-id> task add <id> --stage implement --profile local-llm-fast --label "..."`.
3. Implement: a cheap node per implement task. Set `doing`, then `done`:
   `orch delegate <run-id> task set <id> doing|done`.
4. Review: a strong node runs `cr` and a bug search on the changed files and lists its findings. The
   session records each one: `orch delegate <run-id> finding add <task-id> "<text>"` → prints `F<n>`.
5. Fix: a cheap node per open finding. The session closes each one after the fix:
   `orch delegate <run-id> finding close F<n>`.

Before the session trims its context, run `orch delegate <run-id> show` (or `show --json`). Only what
the run stores survives the trim, so store the plan, tasks and findings before trimming.

Questions: a node sends its question with `orch msg send <run-id> --to orch "<question>"`. The session
reads it with `orch msg read <run-id>`, asks the user through the question tool (see "Asking the user" in SKILL.md),
then answers with `orch msg send <run-id> --to <node-id> --from orch "<answer>"`. A subagent returns its
question in its report, and the session asks it the same way.
