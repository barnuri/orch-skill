# orch: run commands, retries and node messaging

> Load this file before you add nodes with metadata or `node batch`, use `orch goal` or a planner, retry, merge, carry, cover or stop a run, or message between nodes and herdr panes.

## Single task

**Native Tier**
1. `Bash(run_in_background: true)`: `orch run --profile <name> "<prompt>" > <file> 2>&1` — the
   harness owns the backgrounding, so the script runs synchronously and streams. Redirect to a
   file you choose; what you keep is the **path**, not the answer.
2. Attach `Monitor` to the returned task; filter for progress **and** failure signatures only —
   never a raw log tail, or the node's output streams into your context line by line.
3. On completion the exit code is the harness's own. Read the file only if you must decide
   something from it, and then read a bounded slice (`head`, `grep`), not the whole thing. If the
   answer is input for another task, pass the path instead of the text.

**Fallback Tier**
1. `orch start --profile <name> "<prompt>"` → prints a job-id (self-backgrounds via `nohup`).
2. `orch status <job-id>` across turns, or block once: `orch wait <job-id> --timeout 300`
   (exit 124 = still running).
3. `orch tail <job-id> -n N` for a bounded look — always pass `-n`. `orch list` shows every job
   with its profile.

## Node metadata, batches and model selections

`node add` takes optional metadata for a node. `--role planning|investigation|implementation|validation|conversation`
states the kind of work, `--tier efficiency|balance|intelligence|fast` picks the Smart Auto tier,
`--plan-backed` marks a node that has a plan reference, expected files and acceptance checks, and
`--acceptance "<checks>"` records those checks as free text. Every option is optional and stored
on the node; `--role` and `--tier` are validated when the node is added. Claude nodes send the role,
tier and worker identity to llm-hub as headers; other harnesses get only the preset model id (see
Adapters in [profiles-and-models.md](profiles-and-models.md#adapters)).

For more than one node op, prefer one `orch node batch <run-id>` over separate calls: pipe one JSON
op per line on stdin (or `--file F`) — `{"op":"add","id":"x","goal":"…","after":["a"]}`,
`{"op":"report","id":"x","note":"…"}`, `{"op":"update","id":"x","status":"done","owner":"…"}` (fields
mirror the flags) — and they apply in order in one process under one run lock, with the same state
and events as the single commands. Every op is checked first; one bad op applies none and each
error names its line. `--dry-run` only validates. Still start and finish nodes live, not afterwards.

To see which model the hub actually picked for a node, run
`orch node selections <run-id> <node-id>`. It appends the hub's selection events for every attempt
of the node, skips any it already has, and leaves the node's `main_model` and `active_stages` current.

## One-command goal

Use `orch goal "<goal>|@file"` for the complete planner-to-finished-run flow:

```bash
orch goal "Ship the feature" --profile opencode-smart-auto --until-done --timeout 30m
orch goal @/path/to/goal.md --dry-run --interval 15 --timeout 30m --stop-on blocked
```

The command creates the run and requirement, dispatches the planner, applies the plan, and advances ready nodes. `--dry-run` validates without creating state. `--interval` sets scheduler polling. `--timeout` sets the maximum wait. `--stop-on blocked|error|timeout|all` declares the run stop condition. `--no-finish` leaves a completed run open.

## Planned run (a planner agent splits the work)

When the split itself is the hard part, hand it to the planner instead of writing nodes by hand:

```bash
orch run start "<title>"                     # prints <run-id>
orch plan <run-id> "<goal>"                  # or @/path/to/goal.md; dispatches the planner node
orch run advance <run-id> --until-done       # applies the plan, dispatches, finishes the run
```

- `plan` runs on `settings.planner_profile` (template: `claude-planner` — Claude Code on
  Opus with the 1M context and `--effort xhigh`). The
  planner writes `plan.json` — `{summary, tasks:[{id, label, profile, after, prompt}]}` — into
  its out dir. Tasks default to `settings.default_profile` (`claude-default`); the planner
  assigns `claude-haiku` to small isolated tasks.
- `run advance` is one scheduler step: `run sync`, apply a finished plan (`plan apply`
  validates ids, deps, cycles, `settings.max_nodes` and profiles, then adds the nodes with their
  stored prompts), and dispatch every ready node that has a stored prompt, up to
  `settings.max_parallel` running at once. Tasks with no dependency between them run in
  parallel. The dashboard graph shows each parallel stage and where the stages merge.
  `--until-done` loops and finishes the run. Exit 3 means blocked: a node errored or is waiting
  on a node with no stored prompt. Native Tier runs it in the background under `Monitor`;
  Fallback Tier calls `run advance` (without `--until-done`) once per turn.
- To plan it yourself, write the same JSON and run `orch plan apply <run-id> --file plan.json`.

## Retry and resume

Every dispatch stores the prompt reference/text and pass-through args on the node. A failed node
can be retried without rebuilding the prompt:

```bash
orch node retry <run-id> <node-id> [--profile P | <adapter>] [--no-dispatch] [<prompt|@file>]
orch run retry <run-id> [--profile P] [--no-dispatch]
```

`node retry` works for `error` and `skipped` nodes. It archives the failed attempt, clears the
node back to `waiting`, reopens a finished run, and redispatches unless `--no-dispatch` is set or
the node has no stored prompt. For old nodes that predate prompt storage, pass a prompt on
`node retry`; with `--no-dispatch` this only stores the prompt and leaves the node waiting.
`run retry` does that for every errored node with a stored prompt and obeys `settings.max_parallel`;
extra nodes stay `waiting` for `run advance`.

`run sync` and `run advance` automatically retry errored nodes with stored prompts until
`settings.max_attempts` is reached (template: `5`; set `1` to disable, `-1` for unlimited).
Automatic retries wait until the node's `next_retry_at`, using an exponential backoff of at
least the `run advance --interval` value (capped at 5 minutes), so unlimited does not spin.
Quota, rate, budget, auth and unknown-model failures move to another eligible profile: the
configured `fallback` first, then other free profiles. A paid profile is used only when it is that
`fallback` and the node is not free-only or sandbox. A local profile is never used. A node with its own
`--model` keeps its profile. Quota and budget failures do not use up `max_attempts`. A limited quota
group rests 30 minutes (or the retry time the error gives); when every eligible profile is limited, the
node waits until the earliest one is free again.
An early end (error `ended early without handoff`) is retried first as one resume of the same session,
with a message that asks the node to finish and write `handoff.md`. When the node has already been resumed
once after an early end, the automatic retry is a normal attempt.

**Profile breaker.** When 3 or more nodes of a run died in under 60 s after they started running (status
`error` or `stopped`, or the early-end error) on one profile within the last 60 minutes, that profile is
tripped for the run: `node dispatch` and `node retry` refuse it with the count, the node ids and the newest
error line, automatic retries skip the node, and the idle autopilot treats the profile as not runnable (it
picks the next profile or queues the action). Pass `--force` to dispatch anyway, or pick another profile.
The breaker clears by itself when the deaths fall out of the 60-minute window, or when a node on that profile finishes done after them (`core/runs/profile-breaker.ts`).

Retry continues when it can. If the same resumable harness is used and the node has a session id,
orch resumes that session and sends a short continuation prompt. If the retry switches harnesses
or has no resumable session, orch restarts from the stored original prompt with a warning that
partial work may already exist in the repo and `$ORCH_NODE_OUT`. The node output directory is
kept across attempts.

**Merge runs** with `orch run merge <source-run> <destination-run> [--nodes id,id]`.
It moves selected nodes, or every source node, to the destination. Moving a node preserves its status,
job id and owner fields. Requirements split along the same node selection. Owner records move to the
destination run. The command does not stop or restart jobs.

**Carry a run forward** with `orch run carry <run-id> [--title T] [--id NEW-ID] [--keep-skipped] [--keep-open]`.
It starts a new run and moves every node that is not `done` into it, with the edges between them.
Skipped nodes stay behind unless `--keep-skipped`. Running nodes move untouched: they keep their
job id, session and start time, and keep their handoff folder in the old run (`node out` in the new
run prints the old path). The old run marks moved nodes `skipped` (`moved to run <new>`) and closes
as `done`, unless `--keep-open`. `--title` sets the new title (default `<old title> (continued)`).
The new run records `continued_from`, the old run records `continued_to`. Prints the new run id.

**Cover a run** with `orch run cover <old-run> --by <new-run> [--note T] [--map oldNode=newNode]` when its unfinished work was copied into another run. The old run gets status `covered` (not `error`, never auto-dispatched, kept by `run finish`). `orch run uncover <run-id>` undoes it.

**Stop a run** with `orch run stop <run-id>`, or the dashboard's **Stop run** button. Running
jobs get `SIGTERM`, running nodes become errors with the message `cancelled`, waiting nodes are
skipped, and the run status becomes `cancelled`. Automatic retries skip a cancelled run. Use it
also for a run left on `running` after its orchestrator stopped.

Manual retry is always allowed, even after automatic attempts are spent. That one extra dispatch
is counted too, so the dashboard may show `manual retry 6` or `attempt 6/5`; automatic retries
still remain stopped after it fails.

**Talking between sessions.** Every run has a mailbox, `runs/<run-id>/messages.jsonl`. Planned
task prompts already tell the node how to use it, and `$ORCH_DISPATCH` points it at this script:

```bash
orch msg send <run-id> --to orch|all|<node-id> "<text>"   # inside a node, --from defaults to it
orch msg read <run-id> [--for orch|<node-id>] [--since N] [--all]
```

Message the orchestrator (main session) with `orch msg send <run-id> --to orch "<text>"` (a node) or `orch node tell <run-id> coordinator "<text>"` (a person or script). Delivery order: the shared opencode service, the terminal recorded by `orchestrator register`, the terminal of the session's own TUI process (found with `ps`), else the message stays pending in `inbox/orch` and the run page says why.

Check `msg read <run-id>` whenever `run advance` returns: that is where a node reports blockers
and scope changes. If `herdr` is on `PATH`, each message also triggers a herdr notification
(best effort; herdr is optional).

**Herdr panes (dedicated instance).** When `herdr` is installed, `start` (and so loops, schedule
runs and `node dispatch`) runs each job in a pane of a second, headless herdr server that only orch
uses, under `<orch-home>/herdr/`. It is never your live herdr session. One tab per run, one pane
per job, titled `<run> <node> <job-id>`. A pane closes 60 s after a successful exit; a failed job's
pane stays open (cap 20 panes). The job wrapper still writes the log and `exit_code`, so `status`,
`wait`, retry and resume work the same. If herdr is missing, the instance cannot start, or
`ORCH_HERDR=0` is set, the job starts detached as before. The dashboard never depends on it.
`orch herdr status` shows the state and the command to look at it (`orch herdr attach`); run it in a
separate terminal, never inside your own herdr pane. Details: [herdr.md](herdr.md).

**When herdr is active, fan out and let nodes talk.** Dispatch every independent ready node at once
(one `node dispatch` per node, no waiting between them) up to `max_parallel`; each gets its own pane.
`node dispatch` prints the node's pane id and instance `HOME` on stderr (the job dir also holds
`herdr_pane` and `herdr_home`). Tell each node in its prompt that it may message a sibling node
directly: `HOME=<herdr_home> herdr pane read <pane>` to see its output, and
`HOME=<herdr_home> herdr pane send-text <pane> "<text>"` then `send-keys <pane> Enter` to talk to it.
Use this for quick coordination (an interface both sides need, a file one is about to change).
Record every decision with `orch msg send` too: panes close after exit, the mailbox stays.

## Passing work between nodes

Nodes hand work to each other through the filesystem; the orchestrator moves **paths**, never
content. Each node owns `orch node out <run-id> <node-id>` — a directory created at dispatch and
exported to it as `$ORCH_NODE_OUT`. Every dispatch also exports `$ORCH_NODE_GOAL` (the node's task text) and `$ORCH_NODE_GOAL_FILE` (the same text in `goal.md` in the out dir). A prompt that only says "see node goal" gets a `## Your task` section with the goal appended.

```bash
orch node dispatch <run-id> impl "Implement the parser. Write your handoff into \$ORCH_NODE_OUT."
orch node dispatch <run-id> review \
  "Review the parser work. Read the handoff in $(orch node out <run-id> impl) first."
```

The out dir is the **handoff channel, not the work product**. A code node still edits the repo
directly; what goes in the out dir is the summary and anything the next node must read. It lives
under the run, so `prune` reclaims it with the run.

## Tests of this skill

- Tests of this skill (`bun skills/orch/tests/run.ts`), run by the node that made the edit: after an edit run `run.ts --changed` (fast
  tier plus the tests of the changed files). Before a commit run the fast tier (`run.ts`, under 30 s).
  Run `run.ts --full` once, at the end, in one node. A path-only or doc-only change runs the fast tier only.
  Add `--budget 300` to stop a run at 5 minutes. It prints the files that did not finish; rerun only those.
