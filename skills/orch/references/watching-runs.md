# orch: watching and babysitting runs

> Load this file before you handle a `run wait` or health event (stalled, dead, unowned, needs-user, held), or work a run as an ultracode-style graph.

## Mistakes to avoid

Mistakes to avoid (see [lessons.md](lessons.md)):

- Never mark a node running unless something is doing the work, and name the owner. `run sync` prints `unowned:` otherwise.
- Never discard a command's output (no `>/dev/null`, no `2>/dev/null`). Read the result of `node add`, `update` and `report`.
- A carried run's finished nodes live in the origin run: `node add --after X` accepts them.
- Verify with `run status` after you change the graph.
- Set a node back to `waiting` only with `node update waiting`: it resets the node. Remove a mistaken node with `node remove`.

## Babysitting

Every running run gets a `health:<run-id>` monitor (`run start` starts it; `run health --ensure-monitors` restores lost ones). It runs `run health <run> --json` every 30 s (`settings.health_every_sec`), and records an event only on a change: a node finished, nodes became ready, a node stalled, died, lost its owner or recovered.
- Start every agent with a node and its FULL session id as owner (`--owner ses_…`), never a prefix.
- Run every node that can run, in parallel up to `max_parallel`. `run health` lists `ready` nodes and free `slots`.
- When a node finishes, re-check `ready` at once and start those nodes. React to the monitor's change events (kind `health` in the run's activity feed) instead of polling. Without a monitor, run `run health <run>` every 5–10 min.
- `stalled` (no session activity for 15 min, `ORCH_STALL_MIN`): the monitor nudges opencode sessions (once per node per 30 min; `settings.auto_nudge: false` turns it off; `run health --nudge` does it by hand). If the session stays stalled, respawn the node. `dead`: respawn it. `unowned`: bind an owner or restart the node. `no-report`: read the session and record the result.
- `cli-source`: a CLI or source runtime error (for example `ReferenceError`, `TypeError`, `SyntaxError`, `Cannot find module`, `is not defined`, or a failure in `usage.ts` or `dispatch.ts`) is not a blind infra retry. The watchdog flags it, sends `node tell <run> coordinator` with the error, and leaves the node for the main orchestrator. The orchestrator fixes or replaces the source node, verifies the fix, and retries the failed work.
- A node added before its deps were known: `node update <run> <node> --after a,b` (or `--after '*'` for a gate that waits on every other node). A node that waits on the user: `node update <run> <node> --needs-user "<reason>"` (`--clear-needs-user` when answered). `run health` then never lists it as ready, and shows it as `needs-user`.
- A ready node you hold back on purpose (for example until load < 4): `node update <run> <node> --hold "<reason>"`. `run health` then never lists it as ready, and shows it as `held`; the card says `held: <reason>`.
- Release the hold: `node update <run> <node> --clear-hold` (setting the node `running` clears it as well). In `node batch`: `"hold":"reason"` / `"clear_hold":true`.
- Never leave a node `running` with no activity. Ask the user only about nodes that truly need them, and keep the rest running meanwhile.

## Orchestrator wake-up

`orch run wait <run>` blocks until the run needs you, then prints one line per event and exits 0: a node status change (`a running->done`), `ready: b,c`, `q needs-user: <reason>`, a node `stalled` (no session activity for `--stall-min`, default `settings.stall_minutes` or 15), `dead` (owner session gone), `no-report` (owner idle, node not reported), a dead health monitor (restarted for you), `run ended: <status>`. Exit 3 = nothing running or ready, 124 = `--timeout` passed with no change. A cursor in the run keeps what was already reported, so nothing between two waits is lost and nothing is reported twice. `--json` prints one object per event. Never write your own polling script for this.


After each wake, handle every event (start ready nodes, respawn dead or stalled ones, ask about needs-user), then restart the wait. Stop when it reports `run ended`.

Never watch a run with a harness `prompt` automation that wakes a large session every N minutes (an opencode automation, a cron prompt). Each wake re-reads the whole context: 106 wakes of a 500-790k-token session cost $62 in one day. Use `orch run watch` or `orch run wait` instead; they run no model.

Block in the foreground when the next event is a short wait you own: a service restart, or one test file under 2 minutes. Use `service.ts status` or `run wait <run> --timeout 120`. End the turn only while node work runs.

## Work like ultracode

Treat every substantive task as a graph, the way Claude Code's ultracode does: plan, fan out, cross-check, watch.

1. **Plan first.** Before any work: `run start`, then `node add` for every step. Give independent steps no `--after` link between them so they run in parallel. Set `--model` when you know it.
2. **Start and finish live.** `node update <run> <node> running` when work on the node begins, `done` or `error` the moment it ends. Never mark nodes in a batch afterwards: the dashboard duration would read seconds.
3. **Cross-check.** Add a `verify` node (`--role validation`, `--after` the nodes it checks) that reads their out dirs and tests the result. A failed check is an `error` on that node, then retry.
4. **Report what ran inline.** Work done in this session or by a subagent has no job to read usage from. Record it: `orch node report <run> <node> --model M [--input-tokens N] [--output-tokens N] [--cache-read-tokens N] [--usd X]`. Pass only numbers you know.
5. **Fan out.** Dispatch nodes with `orch node dispatch`; never do parallel steps yourself and never start foreground subagents.
6. **Stay free to monitor.** Use `run sync` and `node digest` instead of reading logs, and give the user the `#/run/<run-id>` link when the run starts.
