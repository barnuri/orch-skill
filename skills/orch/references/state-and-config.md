# State and Config Reference

- Read `serve-and-cli.md` before you change `serve.json`, HTTPS, `chats.db` or the Serve API, or need a subcommand's full grammar.

Everything lives under `${HARNESS_ORCH_HOME:-~/.harness-orch}`:

```
profiles.json          settings + named profiles (from templates/profiles.json on first use)
serve.json             dashboard bind address, port and auth policy (from templates/serve.json on first use)
cli.json               global CLI command name and bin dir (written by install.ts; default name: orch)
memory.json            measured outcomes used by learned profile routing — [] on first use
lessons.json           evidence-backed repository lessons managed by `lessons`
health/status-sources.json  registered external health endpoints
feedback/<id>.json     feedback items (`orch feedback`)
runs/<run-id>/state.json
runs/<run-id>/prompts/<node-id>.md   stored task prompts written by `plan apply`
runs/<run-id>/messages.jsonl         the run's mailbox (`msg send|read`)
jobs/<job-id>/{adapter,profile,pid,log,exit_code}
serve.token            bearer token for the dashboard, 0600, minted on first `serve`/`ui`
serve/host             bind host of the running server
serve/port             its port
serve/pid              its pid — truncated (never deleted) on a clean stop
serve/log              stdout+stderr of a backgrounded server, 0600
.trash/<utc-stamp>/    prune fallback when `trash` is not on PATH
.*-migrated            one-time profiles.json migration markers (e.g. .bench-local-migrated)
```

## profiles.json

```json
{
  "settings": {
    "default_profile": "claude-default",
    "disabled_harnesses": [],
    "max_parallel": 4,
    "max_attempts": 5,
    "max_nodes": 12,
    "planner_profile": "claude-planner",
    "retention_days": 7,
    "budget_threshold": 85,
    "learning": {
      "auto_record_memory": true,
      "auto_scan_on_finish": true,
      "auto_apply_safe": false,
      "min_samples": 3,
      "recency_days": 30,
      "dismiss_ttl_days": 30
    }
  },
  "models": {
    "local-qwen3.6-35b": {
      "slug": "llama_swap/qwen3.6-35b",
      "harnesses": ["claude", "copilot", "local-llm", "pi"],
      "behaves_as": "claude-haiku-4-5-20251001",
      "description": "Local default: 15/15 in the 2026-10-04 local-llm benchmark final matrix",
      "cost": "free",
      "quality": "standard",
      "speed": "balanced"
    }
  },
  "profiles": {
    "claude-llm-hub": {
      "harness": "claude",
      "model": "local-qwen3.6-35b",
      "allowed_models": ["llama_swap*"],
      "parallel_ok": false,
      "fallback": "copilot-llm-hub",
      "flags": ["--dangerously-skip-permissions", "--bare", "--strict-mcp-config"],
      "env": {
        "ANTHROPIC_BASE_URL": "${LLM_HUB_URL}",
        "ANTHROPIC_AUTH_TOKEN": "${LLM_HUB_KEY}",
        "ANTHROPIC_MODEL": "${PROFILE_MODEL}",
        "ANTHROPIC_DEFAULT_SONNET_MODEL": "${PROFILE_MODEL}",
        "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1"
      },
      "auth": ["LLM_HUB_URL", "LLM_HUB_KEY"]
    }
  }
}
```

| Field | Meaning |
|---|---|
| `models` | catalog of callable models (`slug` → CLI); referenced by id from profiles |
| `models.<id>.slug` | value passed to the harness (`--model`, `-m`, or `LLM_HUB_MODEL`) |
| `harness` | adapter name: `claude`, `cursor-agent`, `opencode`, `local-llm`, `copilot`, `pi` |
| `model` | catalog **id** (not raw slug); resolved to `models[id].slug` at spawn |
| `allowed_models` | whitelist of catalog ids and/or slug prefix patterns (`llama_swap*`); omitted = all models for this profile's harness |
| `smart_auto` | optional hub policy: `include` and `exclude` are arrays of glob strings, `tier` is `efficiency`, `balance`, `intelligence` or `fast`, and `min_context` is a non-negative integer token count |
| `description`, `cost`, `quality`, `speed`, `risk`, `tags`, `strengths`, `avoid_for`, … | routing metadata for `profile pick` and the dashboard |
| `free` | explicit boolean used by `--policy free-only`; `cost: "free"` is also accepted |
| `route` | route class, such as `hub` or `native` |
| `source` | named provider or gateway behind the route, such as `llm-hub` |
| `data_policy` | provider-data tag, normally `no-train` or `may-train`; omitted values are treated conservatively by policy filtering |
| `flags` | appended verbatim after the model flag |
| `env` | exported at spawn time. A value that is exactly `${NAME}` is replaced by the caller's environment variable; anything else is a literal. Partial interpolation is unsupported on purpose. |
| `auth` | env-var **names** that must be non-empty before the profile may run. Values are never stored. |
| `settings.default_profile` | the `*` in `profile list`; what SKILL.md uses for a plain `claude` classification |
| `settings.disabled_harnesses` | harness ids hidden in the dashboard profile picker and skipped by `profile pick` (adapters remain in code). Template: none |
| `settings.active_harness` | string harness id, or unset. When set, every profile runs on this harness instead of its own `harness` (which stays the preferred one for when it is unset); profile `flags` are dropped on a swapped harness. The profile's model resolves through `models` (a model with tag `hub` serves any harness). A profile with `harness_pin: true` keeps its own harness. Set with `dispatch.ts harness use <id>\|none`, `PUT /api/harnesses/active` or the Active harness selector on the Harnesses page. Internal pickers (gap nodes, builder/verifier defaults, planner menu, retries) use the effective harness. Template: none |
| `settings.freehand_host_ok` | boolean. True lets Freehand run on the host without `ORCH_FREEHAND_CONTAINER=1` (owner opt-in). Also settable per profile as `freehand_host_ok: true`. Template: none |
| `profiles.<n>.harness_pin` | boolean. True keeps the profile on its own harness when `settings.active_harness` is set. |
| `settings.harness_usage` | map harness id to a non-empty array of `"chat"` and/or `"runs"`: where the harness may be used. Missing means both. Set with `dispatch.ts harness set-usage <id> chat\|runs\|both` or the Harnesses page. Template: none |
| `profiles.<name>.usage` | same array for one profile (also `defaults.usage`). Missing means both. A profile is available for a use only when the profile AND its harness allow it and the harness is not in `disabled_harnesses`. Set with `dispatch.ts profile set-usage <name> chat\|runs\|both` or the Profiles page. The committed template stays generic (both); the gitignored overlay may limit personal profiles |
| `settings.max_parallel` | nodes `run advance` keeps running at once (1–64; template 4) |
| `settings.limits` | optional spend and usage limits that pause a run: `node_usd`, `run_usd`, `session_usd` (numbers) and `profile_pct` (`{ "<profile>": 85 }`). Off when missing. Set with `dispatch.ts limits set`. See "Spend and usage limits" |
| `settings.max_attempts` | total dispatch tries before automatic retry stops (template 5; `1` disables automatic retry; `-1` allows unlimited retries) |
| `settings.max_nodes` | most tasks `plan apply` accepts from one plan (1–200; template 12) |
| `settings.planner_profile` | profile `orch plan` dispatches the planner on (template `claude-planner`) |
| `settings.llm_hub` | `{mode: "smart-auto"\|"off", harness, role_tiers: {role: tier}}`, written by `hub setup`/`hub off`. With `smart-auto`, nodes default to `<harness>-smart-auto` and get their tier from their role |
| `settings.retention_days` | auto-prune cutoff at `run start`; `0` disables |
| `settings.budget_threshold` | `budget-check` trip point (%); env `HARNESS_ORCH_BUDGET_THRESHOLD` overrides |
| `settings.auto_kill_ghosts` | `false` (default). `true` lets `sync` kill ghost runners whose home is missing, record is missing or home is a temp test home older than 30 min, after a three-look re-judge. `false` only reports them. See `references/loops-and-schedules.md` "Ghost loops and runners" |

### Local (llm-hub) profiles

On a hub model route, `node add` and `node dispatch` accept `--sa-include GLOBS` and
`--sa-exclude GLOBS` as comma-separated lists. `node batch` add accepts `sa_include` and
`sa_exclude` as arrays or comma-separated strings. Dispatch stores these as node fields and
reuses them on retry. At dispatch, `ORCH_SMART_AUTO_INCLUDE` replaces the node include list,
which replaces the profile include list. An empty list clears the lower-priority include list.
Orch records a node warning when an override replaces a profile include list. Excludes from the
profile, node and `ORCH_SMART_AUTO_EXCLUDE` are combined. A node tier takes precedence over the
profile tier, then the model selector tier applies.

`hub resolve --profile P [<tier> [<role>]]`, `profile pick`, and Smart Auto dispatch send the
effective filters and minimum context to the hub's resolve API. The first two have no node
overrides. Dispatch refuses to start a job if the hub returns 409 for an empty pool.

The template ships `claude-llm-hub`, `claude-llm-hub-planner`, `copilot-llm-hub`,
`opencode-llm-hub`, `pi-llm-hub` and `local-llm-fast`, each on a model that passed the 2026-10-04
local-llm benchmark final matrix (choice guide: `profiles-and-models.md`, *Local models (llm-hub)*). Two env
references they rely on are filled in by orch, not by the user:

- `${PROFILE_MODEL}` is the profile's resolved model slug. The claude profiles pin every Claude
  Code model tier (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`,
  `CLAUDE_CODE_SUBAGENT_MODEL`) to it.
- `${LLM_HUB_V1_URL}` is derived from `LLM_HUB_URL` at profile load: trailing slashes and one
  `/v1` are stripped, then exactly one `/v1` is appended, so `LLM_HUB_URL` may be set with or
  without it. An `LLM_HUB_V1_URL` already in the environment wins. The claude profiles use
  `LLM_HUB_URL` (Claude Code appends `/v1/messages` itself); the OpenAI-style clients
  (`local-llm`, `pi`, `copilot-llm-hub`, `opencode-llm-hub`) use `LLM_HUB_V1_URL`.

Existing installs reach this set through a one-time migration guarded by
`~/.harness-orch/.bench-local-migrated`. It retargets `claude-llm-hub` to `local-qwen3.6-35b` only
while it still runs a retired model (`local-lfm-8b`, `local-lfm-2.6b`, `local-qwen3-4b`) or the
old `local-ornith-1.0-35b` default. It removes `cursor-llm-hub` (stock `cursor-agent` cannot
reach a local endpoint) and `local-qwen3`, and renames `local-qwen` to `local-llm-fast`, each only
while it still runs a retired model, and rewrites every reference to them. It seeds the new
profiles and catalog entries without overwriting your own, and takes `opencode`, `local-llm` and
`pi` out of `settings.disabled_harnesses`. Once the marker exists, later edits are never
reverted; delete the marker to run it again.

Errors: unknown profile → exit 2 listing the available names; bad harness → exit 2; unset env
reference → exit 1 `profile <p>: env <KEY> references unset ${NAME}`; missing auth →
exit 1 `profile <p>: required auth env var <NAME> is not set`. `profile show` prints `env` as
written — resolved secrets are never printed.

## memory.json

Flat array, appended by `memory add`, listed newest-first by `memory list`:

```json
{ "ts": "2026-09-02T18:00:00Z", "task_kind": "implement", "profile": "claude-llm-hub",
  "harness": "claude", "model": "sonnet", "outcome": "success", "note": "fast, clean diff" }
```

`outcome` ∈ `success | failure | partial`. `harness`/`model`/`model_id` are copied from the profile at add time. External controllers can add measured outcomes through `POST /api/learning/outcomes`. Learned `profile pick --learn` samples eligible profiles with Thompson sampling; `--policy free-only` is applied before scoring, so paid routes do not enter a free-only sample.

## lessons.json and health/status-sources.json

`lessons.json` has the shape `{ "lessons": [...] }`. Each lesson stores `id`, `repo`, `text`, `status` (`applied | reverted`), `evidence[]` (`type`, `id`, `detail`), `created_at`, `applied_at`, and `reverted_at`. The CLI manages it with `lessons list|add|apply|revert`; the Learning page and `/api/learning/lessons` expose the same lifecycle.

`health/status-sources.json` has the shape `{ "sources": [...] }`. A source stores `id`, `name`, `url`, `timeout_ms`, `enabled`, and `headers_from_env`, where each header value names an environment variable rather than storing its secret. `/api/health/dashboard` probes dashboard, harness-login, provider-quota and registered source health with bounded calls. `/api/health/sources` supports list, create, patch and delete.

## schedules/<id>/schedule.json

Written only by `dispatch.ts schedule`. `{id, name, cron, kind: "prompt"|"command", enabled, created_at,
updated_at, prompt, profile, model, command, workdir, timeout, next_at, last_run_at, runs[]}`. `model` is a
catalog model id the profile allows (`--model`), or null for the profile's default; a run passes it as
`ORCH_MODEL_ID`, the same override a chat turn uses. `updated_at` appears
after the first `schedule edit`, which changes only the fields it is given (checked as `add` checks them),
keeps `id`, `created_at`, `enabled` and `runs`, and recomputes `next_at`. Switching kind (`--prompt` on a
command schedule, `--command` on a prompt one) clears the other kind's fields. `next_at` is epoch seconds
(null when disabled). Each run is `{started_at, ended_at, kind, ref, status: running|ok|failed|lost, exit, model}` (`model`
as the run used it, null for the profile's default),
newest first, 30 kept. `ref` is a job id for a prompt run and a run directory (holding `command`, `out`,
`pid`, `exit`) for a command run.

## suggestions.json

```json
{ "generated_at": "2026-09-09T08:00:00Z", "suggestions": [ … ] }
```

Pending suggestions expire to `expired` after `settings.learning.dismiss_ttl_days` (default 30).
Mutate via `orch suggest scan|list|apply|dismiss` or `#/suggestions` in the dashboard.

## feedback/<id>.json

One file per item, written only by `dispatch.ts feedback …` and the `/api/feedback` routes
(`src/shared/types/feedback.ts`, `skills/orch/core/feedback.ts`).

```json
{ "id": "fb-20261117-1", "text": "Dashboard run list is slow", "source": "cli", "kind": "bug",
  "status": "working", "created": "ISO", "updated": "ISO", "work_run": "feedback-batch-20261117-191049Z",
  "result": null, "chat_id": null, "run_id": null, "node_id": null }
```

- `id`: `fb-<yyyymmdd>-<n>`, `n` = 1 + the highest number used that day (UTC).
- `kind`: `bug | idea | ux | other`. `source`: `chat | cli | ui`.
- `status`: `new` (added) → `queued` (`feedback work` put it in a batch run) → `working` (the batch
  run exists) → `done | wontfix` (set with `feedback update`). `work_run` and `result` are optional.
- Commands: `feedback add "<text>" [--kind K] [--source S] [--chat ID] [--run ID] [--node ID]`,
  `feedback list [--status S]`, `feedback show <id>`,
  `feedback update <id> [--status S] [--result "<text>"] [--work-run R]`,
  `feedback work [--ids a,b]`.
- `feedback work` with no `new` item prints `no new feedback`. It writes one run titled
  "feedback batch" with one node per item and a `validate` node after all items. It adds nodes
  only and dispatches nothing: the coordinator runs `run advance <run> --until-done`.
- Known gap: a `node add` that fails midway leaves the batch run on disk with partial nodes.
- The `/api/feedback` routes run `feedback work` through the CLI with `HARNESS_ORCH_HOME` set to the
  server home.

## runs/<run-id>/state.json

```json
{ "run_id": "20260902-193000-a1b2", "title": "…", "harness_session": "<agent_session_id>",
  "started": "ISO", "finished": null, "status": "running",
  "nodes": [ { "id": "n1", "label": "…", "status": "waiting", "profile": "claude-llm-hub",
               "adapter": null, "job_id": null, "started": null, "finished": null,
               "model": "claude-sonnet", "model_id": "claude-sonnet",
               "error": null, "log_tail": [], "prompt": "@/path/prompt.md",
               "dispatch_args": [], "attempts": [], "next_retry_at": null } ],
  "edges": [ ["n1", "n2"] ] }
```

- Run `status`: `running` until `run finish` sets `done` or `error`. `run sync` never finishes a
  run — the coordinator decides when it is complete.
- Node `status`: `waiting | running | done | error | skipped`. `started` is stamped on the first
  `running`, `finished` on any terminal status. `log_tail` = last 20 log lines, refreshed by
  `run sync`.
- `prompt` stores the inline prompt or `@file` reference from the last dispatch; `dispatch_args`
  stores only args that followed the prompt. Older runs may omit both.
- `model` stores the resolved model slug passed to the harness and `model_id` stores the catalog
  id when the node was dispatched through a profile. Direct adapter dispatches may leave both null.
- `attempts` archives each retry source attempt:
  `{job_id,error,finished,log_tail,profile,adapter,model,model_id,cost,session,reason,retry_mode,retry_session}`.
  `retry_mode` is `resumed` when the next launch continued the prior harness session, `restarted`
  when it resent the original task to a fresh/different session, and `null` for `--no-dispatch`.
  Older runs may omit it.
- `next_retry_at` is the earliest automatic retry time for an errored node. Backoff starts at the
  `run advance --interval` value (or the default interval for `run sync`) and doubles per archived
  attempt, capped at 5 minutes. Manual `node retry` / `run retry` ignore this delay.
- `edges` are `[from, to]` pairs from `node add --after` (or `node update --after`, which replaces
  the node's incoming edges; a cycle is refused). A node is *ready* when it is `waiting`, has no
  `needs_user` and no `hold`, every incoming edge's source is `done`, and, when `after_all` is true (`--after '*'`,
  a gate node), every other non-gate node is `done` or `skipped`.
- `needs_user`: a reason string while the node waits on the user (`node update --needs-user`), else
  null/absent. `run health` shows such a node as `needs-user` with the reason; it is never ready.
  Each change appends a `deps` or `needs-user` event.
- `hold`: a reason string while the coordinator holds a ready node back (`node update --hold`,
  `--clear-hold`), else null/absent. `run health` shows such a node as `held`; it is never ready.
  Setting the node `running` clears it. Each change appends a `hold` event.
- Visibility fields on a node: `created`, `updated` (heartbeat), `notes` (last 20 `{at,text}`), `progress`,
  `owner` (agent id, job id or `coordinator`), `backfilled` (finished without ever running). Every
  change appends `{at,kind,node,from,to,note,by}` to `runs/<id>/events.jsonl`. Allowed moves:
  waiting->running|done|error|skipped (done/error from waiting is recorded as backfilled),
  running->done|error|waiting|skipped, error->waiting|running|skipped, skipped->waiting|running,
  done->waiting only with `--force`. `waiting` clears started, finished, error, owner and job_id.
  `settings.stale_minutes` (default 10) marks a quiet running node stale. `run sync` prints `stale:`
  and `unowned:` lines.
- Finished-but-alive: a running node whose `node result` (or own `handoff.md`) is recorded for this
  attempt, whose job process still lives, and whose job log has not grown for
  `settings.stuck_after_result_min` minutes (default 5, 0 = off). Usual cause: the agent left a
  background shell job (`--watch`), and the harness does not exit while it lives. `run sync` prints
  `stuck-after-result: <node> idle <N> min (job <J>): dispatch.ts node reap <run> <node>`. The first
  sighting of a job sets `stuck_after_result: {job, since, idle_min, evidence, noted_at}` on the node
  (cleared when the log grows again) and sends one `msg send --to orch` naming the node, the idle
  minutes and the reap command. The watchdog flags it (rule `stuck-after-result`) and the dashboard
  shows a "stuck after result" marker with a Reap menu item.
- `node reap <run> <node> [--reason T] [--force]` kills only that node's job process tree, keeps the
  recorded result and handoff, sets the node `done` and stores `reaped: {at, job, reason, killed}`.
  It refuses (exit 1, `refused`; the API answers 409) a node with no result or handoff for this attempt unless `--force`.
  `settings.reap_after_result_min` (default 10, 0 = off, report only) makes `run sync` reap a
  finished-but-alive node idle that long by itself and print `reaped-after-result: <node>`.
- `node report` stores `report: {reported_by: "inline", model, input_tokens, output_tokens,
  cache_read_tokens, usd, note, at}` on the node (and `model`). An omitted flag keeps the earlier
  value, else `null`; nothing is estimated. `run sync` prints one `reported:` line per such node
  after `slots:`, and `node digest` prints it too. The dashboard shows it as the node's usage when
  the harness reported no `cost`.
- One opencode session bound to several nodes (`node bind-owners`, `owners_fill_run`) is counted
  once in the run total. Nodes in a row: each later node gets what the session added after the
  earlier node's final share (`session_stats.baseline`). Nodes at the same time: the first node
  (earliest `started`, then node order) gets the full session cost and the others get 0 while it
  is open. Once its final share is set, the others get only what the session added after it.
- Node options from `node add`: `role` (planning, investigation, implementation, validation,
  conversation), `tier` (efficiency, balance, intelligence, fast), `plan_backed` (boolean) and
  `acceptance` (free text). Each is `null` or `false` when the node was added without it.
- `start_reservation` is saved on a waiting node under the run lock before the job is spawned, and removed when the job is recorded. While the dispatching process lives, `node hold` and `node update --hold` are refused; a pause or `auto_dispatch false` set after it does not stop that start. Its `token` is also in `jobs/<id>/start_token`: a job that exited 0 before it was recorded is recorded by the next dispatch instead of starting again.
- `worker_identity` is `<run>/<node>/<attempt>` for a dispatch with `metadata_transport: "headers"`
  (Claude, OpenCode, and Copilot or pi on a hub route). Other harnesses record `preset-model`
  and no worker identity. `claude-native` records neither.
- Stored run/node routing fields include `routing_policy` (`free-only` or null) and `data_policy`
  (`no-train | may-train` or null). Intake, plan and embedding integrations can preserve them;
  automatic fallback reads them from the profile, node and run. `data_policy` is task policy, not
  a global provider ban: hub routes receive it and incompatible harness-native profiles are
  rejected during selection.
- `selection_history` holds the hub's selection events for the node, ordered by `seq` and capped at
  500. `last_event_sequence` is the highest stored `seq`, so `node selections` never re-appends an
  event. `requested_selector`, `main_model` (the model that served the latest solver stage) and
  `active_stages` (stages with no completion yet) are taken from the latest events.
- `node add` also reopens a finished (`done` or `error`) run: it sets the run to `running` and clears `finished`, so a done run can take more work.
- `node retry` and `run retry` reopen a finished run, reset failed nodes to `waiting`, archive
  their current fields into `attempts`, and redispatch unless `--no-dispatch` is set. Same-harness
  retries resume a recorded harness session when the adapter supports it. Manual retries are not
  blocked by `settings.max_attempts`; automatic retries are. Fallback/different
  harness retries restart from `prompt` with a note about partial work. `run sync`/`run advance`
  do the same automatically while attempts remain and backoff has elapsed.
- `run carry` moves the non-`done` nodes (and the edges between them) to a new run. Run fields:
  `continued_from` (on the new run: the old run id) and `continued_to` (on the old run: the new id).
  Node field `out_dir`: absolute handoff folder, set on a moved node whose folder already exists in
  the old run; absent otherwise. Moved nodes in the old run become `skipped` with
  `error: "moved to run <new>"`.
- Run ids: `YYYYMMDD-HHMMSS-<4 hex>` or `--id` matching `^[A-Za-z0-9._-]+$`.
- `plan` (planned runs only): `{node, profile, applied, summary, tasks}` — the planner node id,
  its profile, when `plan apply` added the tasks (`null` while the planner works), the plan's
  summary line and task count.

## Spend and usage limits

All optional and off by default. `settings.limits` in `profiles.json` holds the defaults; a run's
`state.json` `limits` overrides them (same keys; `null` turns a setting off for that run) and holds
`ignore` (hit keys to skip). Set them with `dispatch.ts limits set <key> <value|off> [--run R]`,
`limits clear [<key>] [--run R]`, `limits show [--run R] [--json]`, or `run start --limit run_usd=5`.

| key | reached when |
|---|---|
| `node_usd` | one node's usd (`nodeUsage`: harness cost, `node report --usd`, owner-fill session stats) is at or above it |
| `run_usd` | the sum of the nodes' usd is at or above it |
| `session_usd` | the opencode cost of the run's main session (`harness_session`) or coordinator session is at or above it |
| `profile_pct.<profile>` | the profile has a waiting, running or error node and its used percent is at or above it. Sources: the Claude usage snapshot behind `budget-check` (Claude subscription profiles); the llm-hub Copilot `premium_interactions` quota for the group `copilot`, which covers every copilot-harness profile (`limits set profile_pct.copilot 90`). The Copilot percent is `used/entitlement` from `LLM_HUB_URL` `/api/copilot/usage`, else the newest `quota_snapshots` row in `LLM_HUB_DB` (or `LLM_HUB_STORE_PATH`). Other profiles have no percent and never hit |

`run sync` (before automatic retries), `run advance` and `node dispatch` check the limits. Cost is
read from state and one read-only sqlite query, no spawn. On a new hit the run gets `paused: true`,
`auto_resume: false`, `limit_hit` (first hit: `key`, `kind`, `limit`, `value`, `source`, `at`) and
`limit_hits`; a `limit` event; a message to the orchestrator. A node over `node_usd` gets
`limit_reached` and is not retried or redispatched. Running nodes are never killed. The run page
shows a banner with Raise and Ignore; the CLI is `dispatch.ts limits resume <run> --raise <value> | --ignore`
(`POST /api/runs/<id>/limits/resume` `{ mode, value }`). Plain `run resume` clears `limit_hit`, and a
limit still reached pauses the run again at the next check.

## Usage limits (chat / runs)

Enforcement: `run`, `start`, node dispatch, loops, watches, schedules and `plan` refuse a chat-only
profile or harness (`profile X is chat-only (profiles.X.usage)` / `harness H is chat-only
(settings.harness_usage.H)`), exit 2. `profile pick`, the plan menu and the retry fallback skip them.
Chat turns run with `ORCH_USE=chat`, so they refuse runs-only profiles; `ORCH_USE=any` (sanity) skips the check.
Creating a chat or moving one to a runs-only profile answers 400. A chat already on a profile that
became runs-only keeps working and shows an amber warning. `profile sanity` adds `warnings` when
`planner_profile` or `default_profile` is not runs-enabled. `profile list [--for chat|runs] [--json]`,
`harness list --json` (`usage`).

### Push state (`<home>/push/`)

`vapid.json` (0600): the VAPID key pair, generated once with WebCrypto (ES256); only the public key is served (`/api/push/key`). `subscriptions.json` (0600): one record per device (endpoint, keys, label, user agent, app, categories, quiet hours, last success and error). Written only by the server. A 404 or 410 from a push service removes the record. Sending is hand-written (RFC 8291 aes128gcm, RFC 8292 VAPID, tested against the RFC vector) and goes only to the endpoint of the subscription; endpoints must be https (http only on loopback). Push works only on the HTTPS listener or localhost (see the HTTPS section above).

## Requirements ledger and closing a run

`<run>/requirements.json`: `{requirements:[{id,text,status,reason,nodes[],evidence[{note,file,test,at}],created,updated}]}`.
Status starts `not`. `run start` adds no gate node: the orchestrator runs `run verify`, then `run finish`. Runs started before 2026-11-25 may hold a `done-gate` node. A `done-gate` that never ran is read as skipped ("replaced by the orchestrator's verify and finish"). The watchdog, when every node is settled, tells a present orchestrator once and, for an absent one, runs `run gate` (verify, then finish on pass, or `needs_user`, `notice` and `review` on the run on fail).
`run verify` fails on: a node not done or skipped,
a done node with an empty handoff or marked `unverified`, a `validation` node that is not done, an open requirement,
a node with `needs_user` or `hold`, an unanswered ask in `inbox/orch`. `run finish` and `run advance` refuse while it fails.
