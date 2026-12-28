---
name: orch
description: >
  orch — orchestrate work across harnesses: route each task to a named profile (Claude Code on
  its own subscription or through an OpenAI-compatible gateway, Cursor's cursor-agent, opencode,
  a local model) by complexity, budget and remembered preferences; run multi-node DAGs in the
  background; watch them on a live dashboard. Use when asked to offload, farm out, split up, or
  route work to other agents/models, or to run something "on cursor" / "on the local model" /
  "with the hub profile". Triggers: "orchestrate this", "dispatch to", "run this on cursor",
  "offload to local llm", "use the cheap profile", "feedback", "orch should", "this is wrong in orch".
allowed-tools: Bash(bash *), Monitor, TaskOutput, Read, AskUserQuestion
---

# orch

The agent running this skill is the orchestrator. It decides *what* runs *where*, records every
state change with one short script call, and reports results. The dispatched harnesses do the work.

All mechanics live in `<skill-dir>/scripts/dispatch.ts` (`<skill-dir>` is this skill's base
directory, stated by the harness when it loads the skill). Below, `orch <sub>` is shorthand for
`bun <skill-dir>/scripts/dispatch.ts <sub>`. Never re-implement what the script does, and never
hand-edit the files it owns — every mutation goes through a subcommand so the dashboard stays true.

Everything user-facing lives in `~/.harness-orch/` (override with `HARNESS_ORCH_HOME`):
`profiles.json`, `memory.json`, `runs/`, `jobs/`, `serve.token`, `serve/`. Schemas:
[state-and-config.md](references/state-and-config.md). Full subcommand grammar:
[serve-and-cli.md](references/serve-and-cli.md).

## Local overlay

If `local.md` exists in this skill's folder, read it first, followed by every file it names,
before choosing a profile or model. Rules in the local overlay override this file.

## Read cut output in pages

A harness can cut a long tool result (opencode keeps the first 32,768 bytes). When a Read result
says it was cut or truncated, read the rest with `offset` before you act on the file.

For 1–5 tasks, work in this session unless the user requested dispatch or the work needs isolation,
a different environment, or independent review. See [Small runs](#small-runs-1-5-nodes).

## Step 0 — Bootstrap (once per machine, idempotent)

orch requires Bun. Check it first: `command -v bun`. If it prints nothing, tell the user: "orch requires bun: install it from https://bun.sh (curl -fsSL https://bun.sh/install | bash), then run this command again", and stop. `dispatch.ts` exits 127 with the same message when bun is missing.

Then run `dispatch.ts doctor` and `orch init` ([all bootstrap commands](references/dashboard-and-ops.md#bootstrap-commands)).

`init` never overwrites a profiles.json the user has edited. If `profile list` shows a profile
whose `auth` env var is missing on this machine, say so — do not try to supply credentials.
`profiles.json` holds env-var **names** and `${VAR}` references only; never write a secret value
into it.

## Hard rules for every CLI call

1. Run `orch profile pick "<task>" --complexity <c>` before every `node dispatch`. Choosing a profile by name or habit is forbidden unless the user named the target.
2. Run `orch profile list` first. Use only enabled profiles. If a dispatch fails with `harness "<h>" is disabled`, re-pick with `profile pick`. Never guess a replacement.
3. Never pipe or discard the output of `node add|update|remove|dispatch|run sync` (no `tail`, no `>/dev/null`). Read the exit code and the full error. Stop and fix on any non-zero exit before the next command.
4. `node update <run> <node> [status]` accepts only `--job`, `--error`, `--at`, `--owner`, `--force`, `--reason`, `--after`, `--needs-user`, `--clear-needs-user`, `--hold`, `--clear-hold`. It cannot change a node's profile: `--profile` fails with `unknown argument` (exit non-zero). To change a profile, `node remove` the node and `node add` it again. After each change, check the node with `orch node show <run> <node>`.
5. Check `--after` against the plan before `node add`. Fix a wrong link with `node remove`, then re-add the node.

## Step 1 — Choose a profile

Check the final hub model after overrides. Use a `<profile>/<model>` ID listed by the hub.
If a model is invalid, correct the mapping before retrying. Do not retry the same invalid-model 400.

Precedence, highest first:

1. **The user named a target** ("send this to cursor", "use claude-llm-hub") → that profile or adapter.
2. **Memory hint** — a `memory list` row whose `task_kind`/note matches this kind of task and
   whose outcome was `success` → its profile. Failures count against a profile for that kind.
3. **`profile pick`** — `orch profile pick "<task>" [--complexity …] [--kind K]` prints
   `profile=`, `model=` (catalog id), and `reason=` using metadata, memory and `budget-check`.
   Only use a `model` inside that profile's allowed catalog ids (`orch model list --profile P`).
4. **Classifier** — `orch classify "<task>" [--complexity trivial|small|medium|large] [--prefer-local]`
   prints one adapter; map it to a profile with the table in
   [profiles-and-models.md](references/profiles-and-models.md#classifier-answer-to-profile).

If the choice materially changes cost or risk and none of the three sources settles it, ask the user
(see "Asking the user" below). Dispatching to a paid CLI is not free to undo.

### llm-hub native mode (the hub picks every model)

When `dispatch.ts hub status` prints `mode: smart-auto`, do not pick models or profiles. llm-hub is
the model brain. orch runs the graph, loops and monitors. Setup, roles and pools:
[profiles-and-models.md](references/profiles-and-models.md#llm-hub-native-mode-setup-and-smart-auto-pools).

## Step 2 — `claude-native` means "here"

If the target is `claude-native`, stop and do the work directly in this session — nothing to
spawn. Inside a run (Step 4) still record it: `node update <run> <node> running`, then `done`.

## Step 3 — Probe capability, then pick the tier

Decide by **which tools exist in this session, never by harness name**:

> If this session's tool list includes a `Bash` tool that accepts `run_in_background` **and** a
> `Monitor` tool → **Native Tier**. Otherwise — opencode, pi, or a Claude session without those
> tools — **Fallback Tier**.

Targets are written `(--profile <name> | <adapter>)`; prompts may be inline or `@/path/to/file`;
anything after the prompt passes through verbatim to the underlying CLI. Single task (no run):
[run-commands.md](references/run-commands.md#single-task).

### Multi-node run (a DAG of tasks)

Emit one command per state change; the dashboard reads `state.json` live, so it is current the
moment a command returns — nothing to re-render. Shell state does
not survive between tool calls, so `run start` prints the run id — copy that literal `<run-id>`
into every following command (and hand the user its dashboard link, `#/run/<run-id>`).

```bash
orch run start "<title>"                                   # prints <run-id>; auto-prunes old runs first
orch node add <run-id> plan   "Plan the change"
orch node add <run-id> impl   "Implement"    --after plan --profile claude-llm-hub
orch node add <run-id> tests  "Write tests"  --after plan --profile local-llm-fast
orch node add <run-id> review "Review + fix" --after impl,tests --profile cursor-default
orch run sync <run-id>                     # prints id<TAB>status per node, then "ready: plan", "running: 0"
```

Loop until every node is terminal:
1. For each id in `ready:` — `orch node dispatch <run-id> <node-id> "<prompt>"` (uses the node's
   own `--profile`; pass `--profile P` or an adapter to override). It starts the job and marks
   the node `running`. A `claude-native` node is done inline (Step 2) with `node update` instead.
   End the prompt with a reference to [agent rule 12](references/agent-rules.md):
   write `$ORCH_NODE_OUT/handoff.md` and record the node result before exiting.
2. Native Tier: `Monitor` the dispatched jobs only for progress and failure signatures. Never
   tail a job log into the conversation. Fallback Tier: nothing to attach.
3. `orch run sync <run-id>` — flips finished jobs to `done`/`error`, prints the next `ready:`
   set. Use it to reconcile state after an event. Wait with `run watch` or `run wait`, not a poll loop.
4. When a node finishes and you need to judge it, `orch node digest <run-id> <node-id>` — status,
   exit code, size, and a head+tail excerpt. Never `tail` or `TaskOutput` the whole log.
5. Skip a node the plan no longer needs: `orch node update <run-id> <node-id> skipped`.

Keep orchestrator output short:
- Run `orch use <run-id>` once. Then pass `.` as the run id to `node update|report|batch` and
  `run sync` (for example `orch run sync .`).
- Do not repeat the shared subagent rules in each prompt. Write one line instead:
  "Follow `<skill-dir>/references/agent-rules.md`." Add only the rules that are specific to the task.
- Set the shell tool's working directory with its workdir argument. Do not prefix commands with
  `cd <repo> &&`. One measured run had 173 repeated shell preambles (153k chars) and 52 repeated
  rule blocks in prompts (178k chars).
- Every node follows `agent-rules.md` rule 14: it reads the user-scope instruction file, the repo's
  `CLAUDE.md` or `AGENTS.md`, and `dev-guidelines` for code. Do not repeat this in prompts. Do not
  run the full `code-gen` flow in a node. The run's nodes, requirements and `run verify` replace
  its plan and task files.
- After a node that changed code reports done, run the `guideline-checker` agent on its changed
  files. Fix every finding of 80 or more before you mark the requirement implemented.

### Passing work between nodes

Nodes pass **paths** through `$ORCH_NODE_OUT`, never content. The out dir, its env vars and
examples: [run-commands.md](references/run-commands.md#passing-work-between-nodes).

A prompt too long to sit in your own context goes in a file and is passed as `@/path/to/file`.

**The rule:** your context should not grow with a node's output. If you are about to read a whole
log, a whole answer, or a whole file a node produced, stop — pass its path to whoever needs it, or
read a bounded slice.

**Close every run whose work is done.** When no node is `waiting`, `running` or `blocked-user` and every requirement is closed, run `orch run finish <run-id> --status done --cover-stopped --reason "<why>"` in the same turn. `--cover-stopped` marks each stopped or errored node `covered`, so the run counter (`run status`, status line, dashboard: `handled/total`) reads N/N. A watchdog ping `run-finishable` means exactly this: close the run. Never answer a watchdog ping "stale" before `run status <run-id>` shows no unhandled node. A rule such as "never `run advance`, `heal` or `watch` on run X" does not forbid `run finish` or `node update … covered`.

## Keep the graph true

The dashboard shows what the graph says, not what is happening. Keep it honest:

- Start a node when the work starts (`node update ... running --owner <agent id|job id|orchestrator>`) and finish it when the work ends, never in a batch afterwards. Use `--at <iso>` for a real time that already passed.
- During long work, `node ping <run> <node> --note "..." --progress 3/10` at least every 10 minutes. A running node quiet for `settings.stale_minutes` turns `stale`.
- `node report` records model and tokens.
- Pass the real session id in `--owner ses_xxx`. If you cannot, `node bind-owners` (run by `run sync`) finds the session; a node it cannot bind shows `unbound` with the reason, and one with no owner for 2 min shows `unowned`.
- Start every agent with `orch node brief <run> <node>` and paste the output into its prompt: it tells the agent to ping, report, and end with `done` (verified) or `error`. `node verify-owners` (also run by `run status`, `run sync` and the dashboard) closes a node whose owner finished or vanished; such a node is `done` but unreviewed. Hook adapters: `references/harness-adapters.md`.
- orch announces running work to Herdr and the status line automatically. A background daemon (`orch announce --daemon`) keeps both fresh every 20 s: no `run sync` watch is needed for freshness (details in `references/status-bridge.md`).
- Never sleep without a live watcher: see [Never sleep without a watcher](#never-sleep-without-a-watcher). `run status <run>` is the one-liner for a progress update. Before any node status goes to the user, run `run status <run> --fresh`: its `fresh` line is read from `state.json` in that step, never from an earlier check.
- Every node records a one-line result right after its handoff (`node result <run> <node> --verdict full|partial|blocked --summary "..." --follow-up "..."`; inside a node the run and node come from its env). On a `run wait` transition, read the result on the line first (`[full] summary`, or `[partial] summary | follow_up: ...`; `node show <run> <node>` prints it in full). Open `handoff.md` only when the verdict is partial or blocked, the line has a follow_up, or the verdict is `unknown` (the node finished with no result, with a warning). `run verify` and the done-gate list partial or blocked nodes unless the follow_up is `none`; the dashboard shows the verdict chip. A node marked done with no non-empty `handoff.md` in its output dir prints `done without handoff` and is marked `unverified`.
- When a node ends, read the tail of its log or output as well as its report. Check that the run went well (no errors, no retries, no silent skips) and that the report matches the log. If the run or the report is poor, fix the cause in the orch skill (node prompt, profile, template or script) and rerun the node. Do not accept a good-looking report over a bad log.
- A node's `node result` is its last command: workers stop their background commands first and exit right after it. `run sync` terminates a job still alive `settings.result_grace_sec` (default 30) seconds after the result and raises no finished-but-alive flag during that grace.
- After you review a finished node (read its handoff, checked its evidence), mark it: `node reviewed <run> <node> --reason "<what you checked>"`. It sets `reviewed`, keeps the verdict, enqueues nothing, and moves the node out of "needs me" on the board. Never use `node result --verdict full` to mark a review: it overwrites the verdict and enqueues delivery.
- Mistakes to avoid: [watching-runs.md](references/watching-runs.md#mistakes-to-avoid).

## Finding intake and self-check

- Every complaint from the user about the run (a missed step, a wrong status, a false "settled" ping, a result that
  does not hold) is recorded at once: `dispatch.ts req add <run-id> "<complaint>"`. A complaint is not a requirement
  only when the user withdraws it.
- A false "all nodes settled" ping is logged by the watchdog as a finding (`run finding`, code `false-settled-ping`)
  in `<run>/findings.jsonl`. Run `dispatch.ts run retro <run-id>` to read them.
- On node end, `node result` runs a mechanical log check: a `full` verdict whose job log tail shows an error marker
  (`Exit code N`, `failed`, `ETARGET`, `Error:`) is downgraded to `partial`, and the matched line is the follow-up.
- At run end, the self-review compares each handoff's success claims with the recorded evidence and writes a
  `self-review` finding for every mismatch.

## Learn from runs, and keep them fast

How to review finished runs: [requirements-and-delivery.md](references/requirements-and-delivery.md#finish-and-learn).
Start each review with the run retro: `orch run retro <run-id>` (also on the run page's Retro tab, and
written to `<run-dir>/retro.md` when the run becomes done). Fix the top findings first.

Speed rules for the orchestrator:
- **No tests in the orchestrator.** The orchestrator never runs tests or typecheck, not even "one quick
  check". Only child nodes run tests, and only the targeted tests of the files they touched; one
  `verify` node runs the full suite once at the end. The orchestrator reads their reports.
- **Orch dispatches every node.** The orchestrator never starts a foreground subagent (the `task` tool or
  any call that blocks its turn). Add the node and run `orch node dispatch <run> <node>`; orch starts it
  in its own job with the pinned profile and records tokens and cost. Follow-ups go to the node with
  `node tell` or `node retry`, never by a blocking subagent call.
- Run the other deterministic work (commits, restarts, status reads, file checks) as plain commands in
  the orchestrator, not through an agent. Use `dispatch.ts` subcommands for state changes.
- Start every node whose dependencies are done at once. Never wait on a node that does not block the next one.
- Read `state.json` fresh before reporting a status.
- Check a node's output files before you accept `done`.
- **Grow the skill.** When a run shows something orch lacks (a missing flag, a warning with no way to
  silence it, a state the CLI cannot express, a repeated manual workaround), ask the owner with the ask
  tool whether to implement it in orch-skill. Offer "Implement it (Recommended)" and "Skip". On yes,
  implement it in a worktree of orch-skill with tests and a PR, and record it in the session's `tasks.md`.
  Never leave the gap as a prose note.

## Verifiers check origin/master

A verifier checks the requirement against `origin/master` in a clean worktree (`git fetch`, `git worktree add <tmp> origin/master`), never the deploy checkout or the implementer's worktree. The `req verify` prompt says so.

## Delegate repo work

The orchestrator does not edit files, run tests, run `playwright-cli`, or open PRs itself. Any step that needs more than 2 tool calls becomes a node on a cheap profile. The orchestrator only plans, dispatches, reads results, and reports.

## Never sleep without a watcher

The session only wakes on a user message or a background result. The user must be able to keep typing while a run works. Never wait for a node in the foreground. Never run a `sleep` command or a poll loop in a turn. Wait only through `run watch` or the watchdog wake.

- Temporary automation pause: `run automation-pause <run> <30m|2h>` turns `auto_dispatch` and `idle_autopilot` off for a bounded time (max 24 h). At expiry the watchdog restores only the switches that were on before the pause. A later manual `run set` of a switch wins over the restore. `--end` restores now. The pause is stored in the run state, so a restart does not lose it. While a pause is live or `auto_dispatch` is off, the service starts and retries nothing by itself; a person's dispatch still runs.
- Zero-running stall: the watchdog flags a nonterminal run with no running node even when both switches are off, when the coordinator has a route, after an ack, and when only held nodes remain. It runs `run advance` first unless an automation pause is live; during a pause it starts no node and only tells the coordinator. `run advance` skips held nodes. It then wakes or escalates with a bounded backoff (2, 5, 15, 30, 60 min). After 12 wakes for one signature the wakes continue hourly and are labelled ESCALATION: there is no silent permanent cutoff. Prefer a scoped hold on one node over a run pause.
- Node holds: `dispatch.ts node hold <run> <node> --kind stale|timed|dependency|manual|missing_input|quota --reason T --owner O --ttl 10m [--next-check 2m] [--input /abs/a,/abs/b]` (only a `waiting` node; one hold per node; ttl at most 7d; `--input` needs absolute paths and is required for `missing_input`). `timed` and `stale` release only at TTL expiry and only when no job is live or unknown. `dependency` releases when its edges settle, `missing_input` when every input file exists. `manual` and `quota` never release by themselves. Release by hand with `dispatch.ts node unhold <run> <node> --reason T`. The older `node update <run> <node> --hold "<text>"` hold is manual and is cleared with `--clear-hold`; `node dispatch` and `node retry` refuse it without `--force`. A node with a live bound job cannot be held.
- Before scheduling, the watchdog awaits `reconcileNodeHolds(runId, nowMs)` (static import from `core/runs/node-recovery.ts`, returns `Promise<number>` of hold events), then rereads state.json, so a hold that expires in a tick lets its node start in that same tick. A failure is logged and recorded in `actions.log` (rule `goal`, action `reconcileNodeHolds`), never ignored. A hold event never starts a node by itself: starting stays with `run advance`, so a hold release starts nothing outside the scheduler and cannot start a second verifier.
- After dispatching work, start `run watch <run>` (preferred persistent watch) or `run wait <run>` as a background command. When it ends, act on every event and restart it until every requirement is terminal and `run verify` passes. A finished watch means the run settled, so start a new one when you add nodes.
- Before you end any turn: (1) run `run status <run> --fresh`, (2) dispatch every `ready` node now, (3) make sure `run watch <run>` is running in the background for every open run, and (4) start a watcher for every other pending item (PR checks, deploys).
- Add nodes and dispatch them in the same turn, never "dispatch later". A run with `ready` nodes and no watcher is stalled. The watchdog treats a missing watcher as a goal stall and sends the coordinator the restart command.
- Write no "Next action" or "when X reports, I ..." line: the background wait already covers it. Reporting then does not depend on being asked.
- The dashboard watchdog (`GET /api/watchdog`) does the deterministic work (start ready nodes, liveness, done checks, retries) without any session.

Pick the form by what this session can do:
- **Background shell that tells you when a command ends** (opencode, Claude Code background Bash): run `orch run watch <run>` in the background. It restarts `run wait` after each batch of events and exits 0 when the run ends. When it ends, act on the events, then start it again at once. In opencode use a background shell command: it notifies the session when it ends, so the user can send new questions and tasks in the meantime.
- **A Monitor tool that streams a command's lines**: monitor `orch run wait <run> --follow` (it ends by itself when the run ends).
- **Neither** (pi and similar): call `orch run wait <run> --timeout 600` once per turn.

## Small runs (1-5 nodes)

If dispatch is necessary, do not start a separate orchestrator session. Add the nodes. Run `orch run advance <run> --until-done` as one background command and wait for its single notification. Use a full orchestrator only for 6 or more nodes.

## Short prompts and shell commands

Start each dispatched or subagent prompt with the one-line preamble in
[references/subagent-preamble.md](references/subagent-preamble.md); do not paste the rules. Use the `workdir`
tool argument instead of `cd`, the edit tool instead of python heredocs, and `scripts/o.ts`,
`scripts/run-nodes.ts`, `scripts/job-tail.ts` instead of inline `jq`/`o(){...}` one-offs.

## When nodes do not work, fix the harness first

If nodes fail or stall for a harness, profile or model reason (adapter refusal or guard exit code,
hub HTTP 4xx such as an unknown model, "folder not trusted" notice, auth error, a node that runs but
writes no handoff or worktree change), stop dispatching new nodes. Find the cause in the node log,
fix it in the main session (adapter, profile, model map), prove it with one smoke node, and only
then re-dispatch. Never open more nodes to fix a fault in the node machinery itself. This rule
overrides "Delegate, never edit in the session" for orch's own code. Before you reap a "finished
but alive" node, check its handoff age, worktree changes and child test processes.

## Delegate, never edit in the session

When an orch run is active, or the user asks for code, UI, docs or config changes that belong to a run,
the orch session never edits the files itself. It adds a node and dispatches it, on the node profile
the user chose (default: `opencode-chip-exec` with `hub-copilot-mai-code-2`. Flash remains selectable, but it fails more often). Then it records a
requirement for the node, so `run verify` can judge it:

Commands: [requirements-and-delivery.md](references/requirements-and-delivery.md#delegate-a-change-to-a-node).

Only the session's own reads (status, logs, diffs), run maintenance (heal, verify, advance, finish) and
the user's questions stay in the session. A change made directly in the session is a bug in the run:
it skips the requirement, the handoff and the done gate. If a node is blocked, the session replaces or
fixes the node. It does not take over the work.

## Node questions

Nodes never talk to the user. They ask with `node ask`, and the question arrives in the orchestrator session (through the herdr bridge, `run wait` or the notify log). The orchestrator triages each question: it answers a technical or plan question itself with `node answer <run> <node> <id> "<text>"` and a one-line reason. When the decision belongs to the user (preference, risk, cost, credentials, scope), the orchestrator asks the user through the question tool, with one option per node option and a recommended first option, and then relays the choice with `node answer`. The orchestrator answers within one turn: an unanswered ask holds a node for up to 600 s.

## Asking the user

Every question to the user goes through the session's question tool (`AskUserQuestion` in Claude
Code, the `question` tool in opencode). This is the default, not an option: a question written as plain
text ends the turn and stalls every parallel node until the user happens to reply.

- Open questions use the tool too (a name, a fact, who did what). The tool has a type-your-own-answer box, so the user can write plain text there. Offer 2-3 likely options plus "Don't know". This holds for the coordinator's final reply as well.
- Ask the moment a decision is needed, not at the end. Start every node that does not depend on the
  answer first, so work continues while the user answers.
- Group related decisions in one call. Put the recommended option first and label it
  "(Recommended)". Give each option a one-line consequence.
- Plain text is the fallback only where the harness has no question tool, and then it ends with one
  concrete question.
- The orchestrator decides routine steps itself. Do not ask about them. Routine steps are: dispatch
  a ready node, retry a failed node, stop a node that a newer node supersedes, restart the run watch,
  pick a profile and model by the rules in this skill, set `auto_dispatch` on a run the user approved,
  pick the next node in dependency order, merge a base branch into a PR branch (never rebase), and
  record evidence and results. Do them, then report what you did in one line.
- Ask only when one of these holds: the step deletes or overwrites data or work; it publishes
  outside the machine (push, PR creation, auto-merge, a message to people) and the user has not
  already approved that kind of step for this run; the choice changes cost or risk materially and no
  rule here settles it; or a secret or credential is missing. Anything else is decided, not asked.
- Once the user approves a run or a plan, that approval covers its routine steps and its normal
  publish steps (commit, push to the run's branch, PR, auto-merge) until the run finishes. Ask again
  only for a change of scope.
- A question that must be asked goes through the question tool, in the turn you first need it.
  Never write "shall I dispatch", "say yes and I will", or a "needs you" line in prose.
- A watchdog message `idle-held-blockers` means: no node runs, and only held or blocked waiting nodes remain. Run `dispatch.ts run status <run>`, then release a hold, answer the input, or start independent work. The watchdog never releases a hold. The message comes once for each set of blockers and again when the set changes.
- Never end a turn with a question in prose, and never wait on an answer while ready nodes sit idle.
- Main session only. Before it ends a turn or reports status, it lists every open item that waits on the user: a node with `needs-user`, a requirement that needs acceptance, a restart, a merge or a push that needs approval. Ask each one through the question tool in that same turn. A "Needs you" or "Open decisions" list in the report text is not a question. The user must never have to ask what the session waits for. A node never uses the question tool: it uses `node ask`, and the main session turns that into a question.
- Main session only. Make each question self-contained: state the full meaning of every code it names (a requirement id, node id, finding or PR number) and the evidence in the question text, or give the full path of a file that holds it. The user may not remember what a code means. If the meaning is not stored in a file yet, write it to a file first and cite the path.

## Reference files

Rules in these files are not repeated here.

- Read `references/profiles-and-models.md` before you map a `classify` answer to a profile, pick a local or llm-hub model, start or rotate an orchestrator, turn on the advisor, or add an adapter.
- Read `references/run-commands.md` before a single task, node metadata or `node batch`, `orch goal` or a planner, a retry, merge, carry, cover or stop of a run, passing work or messages between nodes or herdr panes, or this skill's tests.
- Read `references/requirements-and-delivery.md` before you record a user ask, mark a requirement implemented, deliver (commit, push, PR), finish or review a run, or delegate plan, code and review.
- Read `references/watching-runs.md` before you act on a `run wait` or health event (stalled, dead, unowned, needs-user, held).
- Read `references/loops-and-schedules.md` before you start, stop or debug a loop, watch, ghost runner or schedule.
- "Remind me ..." (a fixed time, interval or cron, delivered to the inbox, the chat, push or Slack): run `dispatch.ts remind "<when>" "<text>"`, echo the resolved time, add `--chat <id>` inside an orch chat. See the Reminders section of the same file.
- Read `references/dashboard-and-ops.md` before bootstrap, dashboard down or restart, a run artifact, orch feedback, pruning, or exposing the server.
- Read `references/state-and-config.md` before you read or change `profiles.json`, `memory.json` or run state.
- Read `references/serve-and-cli.md` before you change `serve.json` or the Serve API, or need a subcommand's full grammar.
- Read `references/agent-rules.md`, `references/subagent-preamble.md` before a node prompt.
- Read `references/herdr.md`, `references/status-bridge.md`, `references/chat-harnesses.md`, `references/chat-features.md`, `references/harness-adapters.md`, `references/adapter-contract.md` before you change herdr panes, announcements, dashboard chats or adapters.
- Read `references/lessons.md` before you change how runs are driven.
