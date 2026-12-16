# Harness adapters: owner events

A node's owner (`--owner agent ses_...`) can tell orch when it finishes. Both adapters call the
harness-neutral `orch owner event <id> <started|alive|finished|failed> [--note ..] [--harness ..]`.
It looks up `<home>/owners/<id>.json` (written when a node is set running with an owner) and ignores
unknown ids. A `finished` event sets the node `done` with `auto`, `unverified` and
`reported_by: owner-event:<harness>`: a finished owner is not a reviewed result.
`dispatch.ts` stores its own path in `<home>/.dispatch-path` (on `init` and on every `node update --owner`).

## opencode: `mods/opencode/orch-nodes.js`, linked to `~/.config/opencode/plugins/orch-nodes.js`
- `install.ts` links it (`scripts/install-opencode-plugin.ts`; a real file there is kept as `.orch-backup-<epoch>`).
- `session.idle` -> finished, `session.error` -> failed, `session.status` busy/retry -> alive (at most every 30 s).
- Checks the registry file first. A session that is not an orch worker spawns nothing.
- Inbox: after a tool call, when `runs/<run>/inbox/<node>/` holds a pending message (at most one look per
  5 s), runs `node inbox <run> <node> --json --via plugin` and appends the messages to the tool result.
  The node is the registry entry, else `ORCH_RUN_ID`/`ORCH_NODE_ID` of a dispatched opencode process.
- Usage: counts `tool.<name>`, `skill.<name>` and `subagent.<type>` per call and writes them with one
  `node usage --add` call on `session.idle` or every 30 s.
- Loads on the next opencode start. Undo: move the link away.
- Test: `bun test src/server/runs/orch-nodes-plugin.test.ts`.

## Claude Code: `SubagentStop` hook
- Script: `/Users/barnu/sandbox/private/skills/hooks/orch-owner-event.sh` (beside the other hooks), registered in `/Users/barnu/sandbox/private/skills/claude-user-scope/settings.json`.
- Reads the payload (`agent_id`, `session_id`, `last_assistant_message`), calls `owner event ... finished --harness claude`.
- Backup before the edit: `claude-user-scope/settings.json.orch-backup-<epoch>`. Undo: copy it back over `settings.json`.
- `~/.claude/settings.json` is a regular file here (not a symlink) and was not touched.
- Test: `bash /Users/barnu/sandbox/private/skills/hooks/orch-owner-event.test.sh`.

## Chat memory and effort

| Harness | Chat memory | Session argument | Effort levels | Effort argument |
|---|---|---|---|---|
| codex | session | `exec resume <thread-id>` | low, medium, high, max | `-c model_reasoning_effort="<level>"` |
| aider | replay | none | none | none |
| goose | replay | none (`--no-session`) | none | none |
| kilo | replay | none | none | none |
| cline | replay | none | none | none |
| antigravity | replay | none | none | none |
| freehand | runs only (`settings.harness_usage.freehand = ["runs"]`); `$ORCH_RESUME_SESSION` adds `--resume <id>` (the last part of the `result` event's `session` path); `$ORCH_CHAT_EFFORT` adds `--effort <level>` | none | none | none |
| gemini | replay (no session extraction) | none | none | none |
| amp | replay (no session extraction) | none | none | none |
| grok | replay (no session extraction) | none | none | none |
| dsh | replay (no session extraction) | none | none | none |
| droid | replay (no session extraction) | none | none | none |
| qwen | replay (no session extraction) | none | none | none |
| kimi | replay (no session extraction) | none | none | none |
| crush | replay (no session extraction) | none | none | none |
| hermes | replay (no session extraction) | none | none | none |
| junie | replay (no session extraction) | none | none | none |
| mini | replay (no session extraction) | none | none | none |
| openhands | replay (no session extraction) | none | none | none |
| auggie | replay (no session extraction) | none | none | none |
| letta | replay (no session extraction) | none | none | none |
| roo | replay (no session extraction) | none | none | none |

Codex reads its thread id from JSON lines. The other listed replay adapters send chat history in the prompt because they do not resume sessions.

## Owner binding and autofill

When a coordinator gives free-text owners ("agent ses_x (spawned)", or none), `node bind-owners` finds the session: (a) an id inside the text, (b) `<home>/owners/pending/<child>.json` written by the opencode plugin on `session.created` of a child of a running run's session (`{child, parent, title, created, created_ms}`; matched by title words, then by start time within -60 s/+180 s, closest wins, a tie stays unbound), (c) opencode `GET /api/session?parentID=<run.harness_session>`. Failure sets `owner_state: unbound` and `owner_reason`; no owner for 2 min (`ORCH_UNOWNED_SECS`) sets `unowned`. A bound session fills only empty `model`, `report` tokens/usd, `harness` and `last_activity` (`GET /api/session/<id>`), at most 5 nodes per pass. Switches: `ORCH_OWNER_BIND=0`, `ORCH_OWNER_FILL=0`, `ORCH_OWNER_BIND_SECS` (throttle, default 20). The plugin also sends `owner event <id> started` once, when the binding exists.

## Freehand (harness matrix entry)

| Field | Value |
|---|---|
| Binary / install | `freehand`; `uv tool install freehand-ai` (Python 3.10+; Linux, macOS, WSL2). Availability shows on the Harnesses page. |
| Headless | `freehand -p <task> --json [--resume <id>] [--effort none\|low\|medium\|high\|xhigh\|max]`; exit 0 ok, 1 error or usage limit, 2 cannot start, 130 interrupted |
| Providers | OpenAI (default), Anthropic, `openai-chat` for any compatible API such as llm-hub |
| Profiles | `freehand-hub` (through llm-hub, `--provider openai-chat`) and `freehand` (its own keys: `OPENAI_API_KEY`, ChatGPT sign-in) |
| Routing | strengths: long-horizon terminal tasks with a frontier model. avoid_for: free or weak models, tasks that need approval, host runs. risk: high. `min_complexity: medium`, `parallel_ok: false` |
| Safety | No sandbox, no approval. orch refuses (exit 126) unless `ORCH_FREEHAND_CONTAINER=1` or `freehand_host_ok: true` (profile or settings). The agent-sandbox worker sets it and runs Freehand inside the pod. |
| Chat | not offered (`harness_usage.freehand = ["runs"]`): its headless mode resumes by directory, not by a per-chat id |
| Credential card | `freehand-login` (Setup > Models, Harness logins) |

Sources (read 2026-12-15): https://microsoft.github.io/FreeHand/, and in https://github.com/microsoft/FreeHand
`docs/usage.md`, `config.md`, `gateway.md`, `acp.md`, `container.md`, `security.md`.
Weaker models do better with traditional harnesses, say the authors.
