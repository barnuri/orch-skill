# Adapter Contract

`scripts/dispatch.ts` dispatches to a target harness through a small set of shell functions named
`adapter_<name>`, defined in `core/adapters/*.ts`. This is the contract every adapter follows,
how profiles feed into them, and the steps to add a new one.

## Script layout

| File | Holds |
|---|---|
| `scripts/dispatch.ts` | Entrypoint: constants, symlink-safe self-resolution, `main`, classify, budget-check, job plumbing (`run`/`start`/`status`/`tail`/`wait`/`list`). Dispatches to `core/commands/*.ts`. |
| `core/adapters/*.ts` | `resolve_prompt`, the `adapter_*` functions, `adapter_dispatch`, `dispatch_with_profile` |
| `core/state/*.ts`, `core/commands/config.ts` | Config home (`~/.harness-orch`), `init`, settings, `profile_load`, `profile`/`memory` subcommands |
| `core/runs/*.ts`, `core/commands/run.ts` | Run/node state, `node dispatch`, `prune` |
| `core/commands/serve.ts` | Dashboard server lifecycle: `serve` (foreground `exec`) and `ui` (start-or-reuse, restart on newer sources, `--stop`) |

The dashboard server and browser client are not part of the skill: they live in `<repo>/src/` so loading the skill never pulls in their code. `core/commands/serve.ts` finds them there.

| Path | Role |
| --- | --- |
| `<repo>/scripts/typecheck.ts` | Type gate for the TypeScript half: bundles the dashboard, then `tsc` over browser and server sources. Exits 0 with a SKIP line when bun is absent |
| `<repo>/src/server/` | The Bun HTTP server: `main.ts` entrypoint, `app.ts` routes, plus `routes/`, `validation/`, `documents/`, `runs/`, `files/`, `http/`, `schedules/` |
| `<repo>/src/snapshot/` | `index.html` shell and the `src/` browser modules it bundles |
| `<repo>/src/shared/` | Types shared by the server and the dashboard |
| `shared/types/` | Interfaces used by both halves — types only, no runtime code, no `Bun.` |

Libs are sourced, never executed, and contain no top-level side effects beyond defining functions
and constants.

## Function signature

```
adapter_<name> <prompt> [pass-through args...]
```

- `$1` is the fully-resolved prompt text (never an `@file` token — `resolve_prompt` already read
  the file before an adapter sees it).
- Remaining args are appended verbatim to the underlying CLI/request. When a profile is in play
  they arrive already prefixed by the profile's model flag and `flags` (see below).
- Output: the harness's response on **stdout**; progress/diagnostics on **stderr**. `run` streams
  both live; `start` redirects both into the job's `log`.
- Exit code: propagate the underlying CLI/request's. `127` = required binary not on PATH,
  `1` = request/transport failure, `2` = bad arguments.
- Retry resume: when `ORCH_RESUME_SESSION` is non-empty, an adapter that supports session resume
  must continue that session instead of creating a new one. Current mappings: `claude` uses
  `--resume <id>`, `copilot` uses `--session-id <id>`, `opencode` uses `--session <id>`, and
  `cursor-agent` uses `--resume <chatId>` when orch has a real Cursor chat id. Adapters that
  cannot resume ignore the variable. `ORCH_SESSION_ID` is still the id written to the new job's
  `session` file; on resume it is set to the same value as `ORCH_RESUME_SESSION`.

## Existing adapters

| Adapter | Target | Invocation |
|---|---|---|
| `claude-native` | none — sentinel | Prints a notice, exits 0. `SKILL.md` handles this result before ever calling `run`/`start`; the function only exists so direct scripting against `dispatch.ts` gets defined behavior. |
| `claude` | `claude` CLI (headless) | `claude -p "<prompt>" --output-format json [--session-id <new-id> \| --resume <existing-id>] [args…]` |
| `cursor-agent` | `cursor-agent` CLI | `cursor-agent -p "<prompt>" --output-format text [--resume <chatId>] [args…]` |
| `opencode` | `opencode` CLI | `opencode run "<prompt>" --auto [--session <id>] [args…]` (`--auto`: no TTY to approve permissions) |
| `local-llm` | OpenAI-compatible HTTP | POST `{model, messages:[{role:user,content}], stream:false}` to `$LLM_HUB_V1_URL/chat/completions` (orch derives it from `$LLM_HUB_URL` with exactly one trailing `/v1`; an `LLM_HUB_V1_URL` already set wins); model from `$LLM_HUB_MODEL` (default `local-model`), timeout `$LLM_HUB_TIMEOUT` (default 120 s); prints `.choices[0].message.content`. |
| `copilot` | GitHub Copilot CLI | `copilot -p "<prompt>" --silent [--session-id <id>] [args…]` (`--silent`: stdout is just the answer, no stats footer; `--allow-all-tools` is a profile flag, not baked into the adapter — same reasoning as cursor-agent's `--force`) |
| `pi` | pi coding agent CLI, against llm-hub | `PI_CODING_AGENT_DIR=<private dir> PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 PI_TELEMETRY=0 pi --model hub/<model> --approve --no-session -p "<prompt>" [args…]`. The private agent dir (under `$ORCH_JOB_DIR` for `start`, else a temp dir moved to the Trash afterwards) holds a generated `models.json` defining provider `hub` at `$LLM_HUB_V1_URL` and links every other entry of the user's agent dir, so skills and extensions still load. Model from `$LLM_HUB_MODEL` (required). The hub key is never on the command line: `models.json` holds the literal `$LLM_HUB_KEY` (pi expands it from the environment), or `llm-hub` when unset. |
| `codex` | OpenAI Codex CLI | `codex exec "<prompt>" --json [args…]`; with `$ORCH_RESUME_SESSION`, `codex exec resume <id> "<prompt>" --json [args…]`. JSONL is parsed to the final agent message. `$ORCH_CHAT_EFFORT` adds `-c model_reasoning_effort="<level>"`. |
| `aider` | Aider CLI (headless) | `aider --yes --no-stream --message "<prompt>" [args…]`. |
| `goose` | Goose CLI (headless, stateless) | `goose run --text "<prompt>" --no-session [args…]`. |
| `kilo` | Kilo CLI | `kilo run --auto "<prompt>" [args…]`. |
| `cline` | Cline CLI | `cline --json --auto-approve true "<prompt>" [args…]`. |
| `antigravity` | Google Antigravity CLI (`agy`) | `agy -p "<prompt>" --output-format json [args…]`. Harness-native only; do not route it through llm-hub. |
| `freehand` | Microsoft Freehand (`freehand`) | `freehand -p "<prompt>" --json [--provider openai-chat --api-base $LLM_HUB_V1_URL --api-key-env LLM_HUB_KEY when the hub is set] [--resume $ORCH_RESUME_SESSION] [--effort $ORCH_CHAT_EFFORT] [args…]`. `--effort` is added only for none/low/medium/high/xhigh/max; caller `--resume`, `-c` or `--effort` args win. Stdout is reduced to the `result` event's `summary`; the raw JSON events go to `$ORCH_ADAPTER_STREAM_FILE` (tokens and cost in `usage`). **Refuses (exit 126) unless `ORCH_FREEHAND_CONTAINER=1`** or the profile or settings set `freehand_host_ok: true` (owner opt-in for host runs): Freehand has no sandbox and no approval prompt. Orch flags (`--role`, `--tier`, `--acceptance`, ...) are stripped before the argv reaches any non-opencode harness. Frontier models only. Source: Freehand `docs/usage.md` "Headless runs", read 2026-12-15. |
| `gemini` | Google Gemini CLI | `gemini -p "<prompt>" --output-format json [--model m] [args…]`; answer from `response`. Native only. |
| `amp` | Amp CLI | `amp -x "<prompt>" --stream-json [args…]`; resume `amp threads continue <T-id>`. Amp server only (`AMP_API_KEY` or `amp login`); add `--dangerously-allow-all` in a profile in a sandbox. |
| `grok` | Grok Build CLI | `grok -p "<prompt>" --output-format json [-r id]`; with the hub set, an inline `GROK_CONFIG` overlay defines the `llm-hub` model. |
| `dsh` | DeepSeek Harness | `dsh --profile headless --json [--session-id id] "<prompt>"`; with the hub set, `DEEPSEEK_BASE_URL` and `DEEPSEEK_API_KEY` carry it. No `--model` flag. |
| `droid`, `qwen`, `kimi`, `crush`, `hermes`, `junie`, `mini`, `openhands`, `auggie`, `letta`, `roo` | Batch 2 (see `core/adapters/batch2.ts` and `docs/harness-support.md`) | One headless call each, with resume where the CLI has one. Hub by env for `qwen`, `kimi`, `mini`, `openhands`. |

Use `dispatch.ts harness list --json` to check the adapters in the running checkout. A model or profile in the template does not guarantee that its harness is installed.

## Profiles → adapter arguments

`dispatch_with_profile <profile> <prompt> [args…]` calls `profile_load` (which exports the
profile's `env` and checks its `auth` names), then invokes `adapter_dispatch` with the profile's
`harness` as the adapter name and this argument order:

```
<model flag>  <profile flags…>  <caller pass-through args…>
```

| Harness | Model flag when `model` is non-empty |
|---|---|
| `claude`, `cursor-agent`, `copilot`, `codex`, `aider`, `goose`, `kilo`, `cline`, `antigravity`, `freehand`, `gemini`, `grok`, `droid`, `qwen`, `kimi`, `hermes`, `letta`, `mini`, `roo`, `crush`, `openhands` | `--model <model>` (the adapter renames it to `-m` where the CLI needs that) |
| `opencode` | `-m <model>` |
| `local-llm`, `pi` | none — exported as `LLM_HUB_MODEL=<model>` instead (`pi` turns it into `--model hub/<model>` plus a `models.json` entry) |

Profiles never store secret values; see `references/state-and-config.md` for the schema.

## Smart Auto metadata transport

A node's worker identity, parent run, role and tier reach llm-hub only through a transport the
harness can carry. Each adapter's transport is fixed here:

| Adapter | Transport | Sent | Node records |
|---|---|---|---|
| `claude` | `ANTHROPIC_CUSTOM_HEADERS` | `x-llm-hub-smart-auto-worker: <run>/<node>/<attempt>`, `-parent: <run>`, and `-role` / `-tier` when the node has them | `metadata_transport: "headers"`, `worker_identity` set |
| `copilot`, `opencode`, `pi` | none (preset model id only) | the profile's `hub/smart-auto-*` model | `metadata_transport: "preset-model"`, `worker_identity: null` |
| `claude-native`, `cursor-agent`, `local-llm` | not a Smart Auto transport | nothing | both `null` |

The Claude adapter merges into any `ANTHROPIC_CUSTOM_HEADERS` already in the environment, one
`Name: value` per line, and adds nothing outside a node attempt. The attempt number is the node's
archived attempts plus one, so a retry gets its own worker id. Only the Claude adapter sends the
headers; other harnesses are not claimed to carry them until their header support is verified.

## Adding an adapter

1. Write `adapter_<name>() { ... }` in `core/adapters/` following the signature above. Guard
   required binaries with `require_bin adapter_<name> <binary> || return $?` — it emits the
   uniform `<caller>: <binary> not found on PATH` line and returns 127.
2. Add one `case` arm in `adapter_dispatch()` mapping the name to the function, and add the name to
   `VALID_HARNESSES` in `core/adapters/spawn.ts` so profiles may target it.
3. If the harness takes a model flag, add a `case` arm in `dispatch_with_profile()`.
4. If `classify` should ever pick it, add a branch to `classify_cmd()` in `scripts/dispatch.ts`
   (and the adapter list in its `usage()`), then extend the `classify prints → Use` table in
   `references/profiles-and-models.md`.
5. Add tests under `tests/adapters/` (run with `tests/run.ts`): at minimum the "binary missing" path (strip its dir from
   `PATH` with `path_without`) and, via a fake CLI shim on a temp `PATH`, the exact argv shape.
