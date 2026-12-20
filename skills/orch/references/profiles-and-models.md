# orch: profiles, models and adapters

> Load this file before you map a classifier answer to a profile, pick a local or llm-hub model, start or rotate an orchestrator, turn on the advisor, or add an adapter.

## Classifier answer to profile

| classify prints | Use |
|---|---|
| `claude-native` | do the work in this session — SKILL.md Step 2 |
| `claude` | `profile pick` among the subscription tiers — `claude-haiku` (Haiku 5.5: trivial–small), `claude-default` (Sonnet: medium–large, default), `claude-planner` (Opus 1M, xhigh: planning), `claude-opus` (large); or `claude-llm-hub` when the user wants the LLM hub route |
| `cursor-agent` | `cursor-default` |
| `opencode` | `opencode-hub` by default; `opencode-default` for the harness-native route; `opencode-llm-hub-free` for the free hub group |
| `copilot` | `copilot-default` |
| `codex` | `codex-llm-hub-free` on the llm-hub route |
| `aider` | `aider-llm-hub-free` on the llm-hub route |
| `goose` | `goose-llm-hub-free` on the llm-hub route |
| `local-llm` | a [local profile](#local-models-llm-hub) — `claude-llm-hub` when the task needs tools, `local-llm-fast` for trivial plain text |

The classifier's policy (top rule wins): trivial/small **and** `budget-check` passes →
`claude-native`; `budget-check` fails (this Claude session near its subscription limit) → first
available of `cursor-agent` → `opencode` → `copilot` → `local-llm` → `claude-native` with a
warning; `--prefer-local` or medium with `LLM_HUB_URL` set → `local-llm`; otherwise
`claude-native`.

Use `profile pick --policy free-only` to limit selection to profiles with `free: true` or
`cost: free`. Quota and authentication errors rotate to another eligible profile that the task has
not attempted. Pass `--data-policy no-train` when a task requires that tag. That filter excludes a
harness-native profile whose `data_policy` is `may-train`. llm-hub profiles remain eligible because
the hub receives the task policy header on the same route.
`orch budget-check` is callable alone (exit 0 safe / 1 avoid); a missing, stale or
non-subscription snapshot always counts as safe. Profile selection excludes Freebuff because its
terms forbid bots and unattended automation. Antigravity is available only as a harness-native worker,
never as an llm-hub model proxy. OpenCode Zen free models are excluded because they are client-locked.
OpenHands has no adapter or profile because its CLI is no longer actively maintained.

`settings.herdr_space` (default `orch`; `off` or empty disables) names the Herdr desktop-app space where hc jobs show, one tab per run, through the labels `herdr.space=<id>` and `herdr.tab=<id>` (see [herdr.md](herdr.md)).

Harnesses listed in `settings.disabled_harnesses` are off: `profile pick` never returns their
profiles and the dashboard hides them. The template disables none and makes `claude-default`
(Claude Code, Sonnet) the default profile; when the classifier's answer maps to a harness the
user disabled, use `settings.default_profile` instead.

## Local models (llm-hub)

Each profile runs a model from the 2026-10-04 local-llm benchmark final matrix. Times are the
A/B/C task wall times for that harness and model pair.

| Profile | Model | Use it for | Bench evidence |
|---|---|---|---|
| `claude-llm-hub` | qwen3.6-35b (local default) | implement and bulk work with tools | 15/15, the fastest Claude pair (23/38/55 s) |
| `claude-llm-hub-planner` | ornith-1.5-35b | local planning and decomposition, large tasks | 15/15, the strongest planning model |
| `copilot-llm-hub` | qwen3.6-35b | the same work under Copilot CLI (BYOK); `claude-llm-hub`'s fallback | 15/15 (27/44/51 s) |
| `opencode-llm-hub` | qwen3-coder-next | coding only | 14/14, the best opencode pair (35/62/42 s) |
| `opencode-hub` | `free/auto` | default sandbox route through llm-hub | best available free model |
| `<harness>-llm-hub-free` | `free/auto` | endpoint-capable harnesses through llm-hub | one free-model route per harness |
| `pi-llm-hub` | ornith-1.5-35b | the fastest local agent | the fastest pair overall (17/40/32 s) |
| `local-llm-fast` | ornith-1.5-9b | trivial text: format, classify; no tools | the smallest model to pass 15/15 |

llama-swap holds one big model at a time, so the 35B profiles are serial (`parallel_ok: false`);
only `local-llm-fast` runs in parallel. Cursor cannot use local models: stock `cursor-agent`
cannot reach a local endpoint. orch derives `LLM_HUB_V1_URL` (the base with exactly one trailing
`/v1`) from `LLM_HUB_URL`; the claude profiles use `LLM_HUB_URL`, and every OpenAI-style client
(`local-llm`, `pi`, `copilot-llm-hub`, `opencode-llm-hub`) uses `LLM_HUB_V1_URL`.


## llm-hub native mode: setup and Smart Auto pools

- Setup, once: `dispatch.ts hub setup [--harness opencode|claude|copilot|pi]` (default opencode).
  It checks `$LLM_HUB_URL/healthz`, enables the harness, makes `<harness>-smart-auto` the default
  and planner profile, and turns the mode on. `hub off` turns it off.
- Give every node a `--role` (planning, investigation, implementation, validation, conversation)
  and no `--profile`. The role sets the tier from `settings.llm_hub.role_tiers` (planning →
  intelligence, implementation and investigation → balance, validation → efficiency, conversation
  → fast). Pass `--tier` only to override. Pass `--acceptance` so the hub learns from the result.
- `plan` gives the planner node role planning, and `plan apply` passes each task's `role`
  (default implementation).
- Each dispatch records `.hub.expected` (from `/api/smart-auto/resolve`). `run sync` records
  `.hub.actual` (the model the hub used) and posts `tests_passed` to
  `/api/smart-auto/outcome` for a node with acceptance checks that ended done. `hub resolve <tier> [<role>]`
  previews a pick.

Set `profiles.<name>.smart_auto` to constrain the hub's pool with include or exclude globs,
a tier, or minimum context. Use `--sa-include` and `--sa-exclude` on `node add` or `node dispatch`
for one node. Includes use environment, node, then profile precedence. Excludes are combined.
Dispatch refuses to start a job when the resulting Smart Auto pool is empty. See
[State and Config](state-and-config.md#local-llm-hub-profiles) for the policy fields.

## Orchestrator model and rotation
`coordinator` remains a compatibility alias for orchestrator commands.


Orchestrator sessions that orch starts use `settings.coordinator_model` in `profiles.json` (template
and code default: `llm-hub/copilot/claude-sonnet-5-5`, 200k). Start unrelated work in a separate session.
For dependent work that needs 1M, append `[1m]` to the active coordinator model and set
`settings.coordinator_allow_1m` to `true`. The same check applies at start and rotation.
With the advisor (E18) on, `orchestrator start` uses the advisor coordinator model instead (see Advisor below).
Start one with `orch orchestrator start <run>`. `orch orchestrator start <run> --dry-run` prints the
command with the model that the current settings select.

Keep the orchestrator context small. After each wake, check your context size. When it passes
`settings.coordinator_rotate_tokens` (default 100000), run
`orch orchestrator rotate <run> --tokens <N> --summary "<decisions, open questions, next steps>"`.
It writes a handoff to `runs/<run>/coordinator-handoffs/`, starts a fresh orchestrator with that handoff,
and you end your session after the current turn. Below the threshold it prints `ok` and does nothing.

A session a person started is never rotated. Past the same threshold, the watchdog compacts it instead (`/compact`,
through the shared opencode service or the session's terminal), at most once per 30 min, and tells the session.
Set `settings.coordinator_autocompact` to `false` to turn this off.

## Advisor (experiment E18)

E18 is off in the code and the template. Turn it on with `settings.advisor.enabled: true` in `profiles.json` (optional keys: `model`,
default `hub/smart-auto-intelligence` (llm-hub picks the model; the log records it as `served_model`); `coordinator_model`, default `llm-hub/copilot/claude-sonnet-5-5`;
`max_output_tokens`, default 600). With E18 on, `orch orchestrator start` runs the orchestrator on the advisor
coordinator model, and the orchestrator consults the advisor at two points only:

- Once per run, after the nodes are added and before dispatch: `dispatch.ts advise plan <run> [--plan FILE]`. Apply the advice.
- Once per finished node: `dispatch.ts advise review <run> <node>`. It prints `ACCEPT` or `REDO: <reason>`. On REDO, retry the node with the reason.

Each consult is one chat call with no tools and a capped output. Executor nodes never get an advisor. With E18 off,
both commands print a no-op answer. Each call is logged to `runs/<run>/advisor.jsonl` (tokens, usd, verdict) and the
run mode to `runs/<run>/advisor-mode.json`. `orch stats advisor [--json]` compares E18 on and off: full-verdict
share, retries per done node, advisor calls and cost, and cost per done node.

## Adapters

| Adapter | Needs | Invocation |
|---|---|---|
| `claude-native` | nothing — sentinel, SKILL.md Step 2 | — |
| `claude` | `claude` on `PATH` | `claude -p … --output-format text [--model M] [flags]` |
| `cursor-agent` | `cursor-agent` on `PATH` | `cursor-agent -p … --output-format text --force [--model M]` |
| `opencode` | `opencode` on `PATH` | `opencode run … --auto [-m M]` |
| `copilot` | `copilot` on `PATH` | `copilot -p … --silent [--model M] [flags]` — the template profiles pass `--allow-all-tools --allow-all-paths --allow-all --yolo --no-ask-user --autopilot` |
| `local-llm` | `LLM_HUB_URL` (OpenAI-compatible base); optional `LLM_HUB_MODEL`, `LLM_HUB_TIMEOUT` | POST `$LLM_HUB_V1_URL/chat/completions` |
| `pi` | `pi` on `PATH`, `LLM_HUB_URL`, a model (profile or `LLM_HUB_MODEL`); optional `LLM_HUB_KEY` | `pi --model hub/M --approve --no-session -p … [flags]` with a private agent dir whose `models.json` points provider `hub` at llm-hub `/v1` |

A profile supplies the model, CLI flags and env for its harness (e.g. `claude-llm-hub` points
`ANTHROPIC_BASE_URL` at `${LLM_HUB_URL}`). A missing binary or unset variable fails fast with a
clear message (exit 127 / 1) — report it, do not retry. Contract and how to add one:
[adapter-contract.md](adapter-contract.md).

Hub route profiles also send `X-LLM-Hub-Data-Policy` when the task sets `ORCH_TASK_DATA_POLICY`
or `ORCH_DATA_POLICY`. The value travels through each adapter's hub configuration or direct request.

Smart Auto metadata travels per harness. `claude` sends `x-llm-hub-smart-auto-worker`
(`<run>/<node>/<attempt>`), `-parent`, `-role` and `-tier` in `ANTHROPIC_CUSTOM_HEADERS`, keeping any
unrelated headers the environment already set. For hub models, `opencode` sends these headers
through its provider's `options.headers` on a private server, `copilot` uses
`COPILOT_PROVIDER_HEADERS`, and `pi` uses provider headers in its job's `models.json`.
