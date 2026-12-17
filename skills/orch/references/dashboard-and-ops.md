# orch: dashboard, offline mode, feedback and security

> Load this file before you work with the dashboard down, open or restart the dashboard, publish a run artifact, record orch feedback, prune old runs, or expose the server beyond this machine.

## Bootstrap commands

```bash
dispatch.ts doctor    # bun version, home path, herdr availability
orch init            # creates ~/.harness-orch with template profiles.json and an empty memory.json
orch profile list    # name, harness, model — `*` marks settings.default_profile; `--for chat|runs`, `--json`
orch profile set-usage <name> chat|runs|both   # limit a profile to the chat page, orch runs, or both
orch harness use <id>|none                      # settings.active_harness: run every profile (not harness_pin) on <id>; refuses a disabled harness
orch harness status [--json]                    # active harness and the effective harness per profile
orch harness set-usage <id> chat|runs|both     # same for a harness; a chat-only profile or harness is refused by run/start/nodes/loops/schedules
orch memory list -n 20
```

## Offline mode (dashboard down)

**The CLI is the source of truth.** Every mutation goes through `dispatch.ts` straight to
`~/.harness-orch/` — runs, jobs, profiles, memory and suggestions. If the dashboard server is
down, stopped, or unreachable, **keep orchestrating exactly as SKILL.md says** (`run start`, `node add`,
`node dispatch`, `run sync`, `run finish`, `profile pick`, `memory add`, …). Nothing in SKILL.md Steps 3–4
requires the server; only the browser view does.

When the dashboard is offline the user sees a stale page — that is cosmetic. Do not block work on
it. Say once that the CLI path is live and offer `orch sync` when the server is back.

**Check and recover the server** when you need the dashboard or suspect it is why the page is
stale:

```bash
orch serve status              # state=running | down | zombie | stale | unavailable
orch serve recover --start    # default: fix stale/zombie markers and start in background
orch sync                     # recover server (best effort) + run sync on active runs + suggest scan
```

`serve recover` handles the cases it understands: stale pid marker, process alive but not
answering (zombie), skill sources newer than the running server (restart). It cannot fix a
missing `bun` binary (install Bun or set `ORCH_BUN`) or a port already taken by another program —
`serve status` and the last lines of `~/.harness-orch/serve/log` name the cause.

`orch sync` is the catch-up pass after offline CLI work: flips finished jobs on any `running` run,
rescans suggestions, and auto-applies safe memory rows when learning is on. Pass `--no-serve` to
skip dashboard recovery. Run it after `serve recover` succeeds, or periodically if the server was
down for a while.

If a background **service** is installed (`scripts/service.ts status`), a down listener may need
`scripts/service.ts restart` instead of `orch ui` — `ui` and the service must not race for the
port.

## Feedback

When the user gives feedback about orch, its chat or its code (or says "feedback", "orch should",
"this is wrong in orch"), the orchestrator records it:

1. Pick `--kind`: `bug` (wrong behaviour), `idea` (new feature), `ux` (usability), `other`.
2. Run `orch feedback add "<text>" --kind <kind> --source <chat|cli|ui>` (add `--chat <id>`,
   `--run <id>`, `--node <id>` when known). Confirm the printed id (`fb-<yyyymmdd>-<n>`) to the user.
3. Offer `orch feedback work`. It queues every `new` item into one run `feedback-batch-<stamp>`:
   one node per item plus a `validate` node after all items. The command only adds nodes; it does
   not dispatch them. The orchestrator then runs `orch run advance <run> --until-done`.
   `--ids fb-a,fb-b` queues only those items.
4. Close each item with `orch feedback update <id> --status done|wontfix --result "<text>"`.

Ways in:

- Skill CLI: `orch feedback add|list|show|update|work` (above).
- Chat: `/feedback <text>` in an orch chat (registered in `src/shared/slash-commands.ts`). The
  coordinator records it with `--source chat --chat <id>`.
- Dashboard: no feedback page exists yet. The server exposes the same store at `/api/feedback`
  (`GET`, `POST`, `PATCH /{id}`, `POST /work`); a page on top of it is not built.

Storage, fields and statuses: [state-and-config.md](state-and-config.md) (section `feedback/<id>.json`).

## Dashboard

`orch ui` brings up a Bun server on `0.0.0.0:6724` and opens it. One server serves every session
on the machine: if it is already up, `ui` reuses it and just prints the URL; if the skill's
sources are newer than the running process, it restarts it first. `ORCH_NO_OPEN=1` prints the URL
instead of opening a browser (headless or remote shells); `orch ui --stop` shuts the server down.
`orch serve [--host H] [--port P]` runs the same server in the foreground. Both need **bun 1.3+**
— set `ORCH_BUN` to point at a specific binary; a missing bun exits 127.

The main view lists every run, active first; `#/run/<run-id>` shows one run's graph — running
nodes pulse and each box always shows status, attempt, model, duration, usage and role/tier; a value nobody reported reads as a muted placeholder (`model not reported`, `no usage reported`) with the reason in its tooltip. Click a node for
profile, model, job, timings, attempts, error and log tail. `#/profiles` and
`#/memory` edit the two JSON files in place, with the same validation the CLI applies and an
ETag check that refuses to overwrite a change made behind your back. The page polls every 2 s and
shows "updated Ns ago". Give the user the `#/run/<run-id>` link when a run starts.

**Requests from this machine need no token** — the server authorizes any loopback peer, so `ui`
prints a plain `http://127.0.0.1:<port>/` and the page never asks for anything. A request from
any other address still needs the bearer token, which is what the hostname URL carries and what
`~/.harness-orch/serve.token` holds (minted 0600 on first start). Trash that file and restart to
rotate it. `ORCH_REQUIRE_TOKEN=1` demands the token from loopback too.

**API docs.** `GET /api/openapi.json` is the OpenAPI 3.0 document, generated from the controllers'
zod schemas (tags, params, bodies, responses, `bearerAuth` scheme, shared DTOs in
`components.schemas`). `GET /api/docs` renders it as a dependency-free page that loads nothing from
the internet. Both sit behind the same Host and token check as every `/api` route, so a browser
needs a loopback peer; from elsewhere use `curl -H "Authorization: Bearer $(cat ~/.harness-orch/serve.token)"`.
A committed copy is `docs/openapi.json` in the repo: refresh it with `bun run openapi`
(`bun scripts/gen-openapi.ts`); `src/server/api/openapi.test.ts` fails when it drifts.

### Context size per node

An opencode node's `session_stats` also holds `peak_context` (largest single step: input + cache read + cache write, in tokens), `steps` (assistant messages) and `avg_context`. They come from the per-message tokens in the opencode database, refresh while the node runs and stay after it ends; `node verify-owners <run>` backfills old nodes whose session is still in the database. Nodes on other harnesses, or whose session is gone, have none. When several nodes share one session, they all show the session's peak. `orch stats context [--json] [--run <id>]` prints per model: nodes, median/p90/max peak, counts over 100k/150k/200k, and the cost share of nodes over 200k. The node card shows a `ctx 120k` chip, in the warning colour over 200k. This only measures: orch sets no cap and does no compaction.

## Publishing a run as an artifact

`orch artifact <run-id> [--out DIR]` emits a self-contained copy of the dashboard for one run —
`index.html` plus a JS and a CSS chunk — into `DIR` (default `~/.harness-orch/artifacts/<run-id>`).
Every API document the page would fetch is embedded in `index.html` as a
`<script type="application/json">` island, so it renders with **no server and no network**. That
is what makes it publishable as a Claude Code artifact, which has no network access.

Publish all three emitted files together, mapping each to its path in the bundle — the page loads
the JS and CSS by relative path, so an `index.html` published alone renders blank. Then hand the
user the artifact link.

Two things to say when you publish one:

- **It is a snapshot, not a live view.** The run's state is frozen at emit time. Re-run
  `orch artifact` and publish again to refresh it. The header reads "published snapshot — not
  live" so the reader is not misled, and the page does no polling.
- **It carries the profiles, memory and suggestions documents too**, because it is the whole
  dashboard rather than the graph alone. No secrets are in those files — `profiles.json` holds
  env-var *names*, never values — but anyone with the link can read the profile topology: names,
  flags, model ids. Say so before publishing to anywhere shared.

Editing is refused rather than broken: a save in a snapshot answers `405` with "This is a
published snapshot — it has no server to save to." and toasts that message.


## Retention

`orch prune [--older-than 7d|12h|3] [--dry-run]` recoverably removes finished runs and their jobs
(via `trash`, else a move under `~/.harness-orch/.trash/<stamp>/` — never `rm`). It also
runs automatically at every `run start` using `settings.retention_days` (template: 7; `0`
disables). Running runs and jobs are never touched.

## Security

The dashboard speaks **plain HTTP** and binds `0.0.0.0` by default — a deliberate trade for a
personal LAN tool, and the thing to understand before running it anywhere else: the bearer token
travels in clear on the local network. Anyone who can reach port 6724 *and* holds the token can
read job logs and rewrite `profiles.json`. On a shared or untrusted network run `orch serve
--host 127.0.0.1`, which the optional background service uses by default. Never expose the port
beyond the LAN, and never put a secret **value** in `profiles.json` — only env-var names and
`${VAR}` references.

Loopback requests skip auth entirely, on the reasoning that anyone who can open a socket from
this machine could already read the token file. The exception is a **shared multi-user host**,
where another local account can reach 127.0.0.1: set `ORCH_REQUIRE_TOKEN=1` there so the token
is demanded from every peer.

If a `~/.harness-orch/index.html` or `data/` directory is still around, it is a leftover from the
retired `file://` dashboard; `orch init` points it out and you can trash it.

## Board page (`#/board`)

Cards of run nodes (`GET /api/board`, active runs) and agent-sandbox tasks (`/api/sandbox/tasks` of this host and every registered remote host) in six columns: Open, In progress, Stalled / depends on other task, Needs me / waiting for review, Cancelled / rejected, Done / merged. The column comes from `boardColumn` and `sandboxTaskColumn` in `src/shared/board/board-column.ts`. An `error` node is in Needs me; a `covered` node is Cancelled; PR state comes from the cached run overview (unknown counts as Done). Filters: source (run node, sandbox task) and Hide done, both kept in localStorage. A host that does not answer shows a notice. A card opens a modal that loads `GET /api/runs/{id}/nodes/{node}/trace`. Check: `bun scripts/verify/check-board-page.ts`.
