// Usage text printed by `dispatch.ts -h` and for an unknown subcommand.
import { USAGE as NODE_USAGE } from "./runs/node.ts";
import { NODE_DISPATCH_USAGE, NODE_RETRY_USAGE, RUN_FINISH_USAGE, RUN_RETRY_USAGE } from "./commands/dispatch.ts";
import { RUN_WAIT_USAGE } from "./commands/wait.ts";
import { RUN_WATCH_USAGE } from "./commands/run-watch.ts";
import { RUN_HEALTH_USAGE } from "./commands/health.ts";
import { RUN_STATUS_USAGE } from "./commands/run.ts";
import { RUN_GATE_USAGE } from "./commands/gate.ts";
import { RUN_ADVANCE_USAGE } from "./commands/advance.ts";
import { PLAN_USAGE, PLAN_APPLY_USAGE } from "./commands/plan.ts";
import { MSG_SEND_USAGE, MSG_READ_USAGE } from "./commands/msg.ts";
import { NODE_STARTED_USAGE, RUN_BACKFILL_TIMING_USAGE } from "./commands/timing.ts";
import { RUN_CARRY_USAGE } from "./commands/carry.ts";
import { RUN_MERGE_USAGE } from "./commands/merge.ts";
import { NODE_VERIFY_OWNERS_USAGE, NODE_BIND_OWNERS_USAGE, NODE_BRIEF_USAGE, NODE_ACTIVITY_USAGE } from "./commands/owners.ts";
import { NODE_SELECTIONS_USAGE } from "./commands/selections.ts";
import { NODE_TELL_USAGE, NODE_ASK_USAGE, NODE_INBOX_USAGE } from "./commands/inbox.ts";
import { ORCHESTRATOR_USAGE } from "./commands/coordinator.ts";
import { WATCHDOG_WAIT_USAGE } from "./commands/watchdog-wait.ts";
import { WATCHDOG_ACK_USAGE } from "./commands/watchdog-ack.ts";

const RUNS_SECTION = [
  "Runs and nodes (a run is a DAG of nodes; state lives under the config home):",
  "dispatch.ts run start \"<title>\" [--id ID] [--harness-session S]",
  RUN_CARRY_USAGE, RUN_MERGE_USAGE, NODE_USAGE.add, NODE_USAGE.update, NODE_USAGE.report, NODE_USAGE.batch,
  NODE_DISPATCH_USAGE, NODE_RETRY_USAGE, NODE_STARTED_USAGE, RUN_BACKFILL_TIMING_USAGE,
  RUN_WAIT_USAGE, RUN_WATCH_USAGE, RUN_STATUS_USAGE.replace(/^usage: /, ""), RUN_HEALTH_USAGE, RUN_FINISH_USAGE, RUN_RETRY_USAGE, RUN_ADVANCE_USAGE, RUN_GATE_USAGE,
  PLAN_USAGE, PLAN_APPLY_USAGE, MSG_SEND_USAGE, MSG_READ_USAGE,
  NODE_VERIFY_OWNERS_USAGE, NODE_BIND_OWNERS_USAGE, NODE_BRIEF_USAGE, NODE_ACTIVITY_USAGE, NODE_SELECTIONS_USAGE,
  NODE_TELL_USAGE, NODE_ASK_USAGE, NODE_INBOX_USAGE,
  ORCHESTRATOR_USAGE, WATCHDOG_ACK_USAGE, WATCHDOG_WAIT_USAGE,
].join("\n");

export const USAGE = `dispatch.ts classify "<task description>" [--complexity trivial|small|medium|large] [--prefer-local]
    -> prints exactly one of: claude-native | local-llm | cursor-agent | opencode | copilot

dispatch.ts announce [--clear|--dry-run|--quiet|--run <id>|--ttl-sec N]
    -> shows running orch work in Herdr and the status line (see references/status-bridge.md).
       Mutating run/node commands call it automatically in the background.

dispatch.ts budget-check
    -> exit 0 = safe to route more work to Claude Code; exit 1 = avoid (near limit).
       Reason printed to stderr either way.

dispatch.ts limits show [--run R] [--json] | set <key> <value|off> [--run R] | clear [<key>] [--run R]
dispatch.ts limits resume <run-id> (--raise <value> | --ignore)
    -> optional spend and usage limits that pause a run: node_usd, run_usd, session_usd,
       profile_pct.<profile>. Off by default. Without --run: settings.limits in profiles.json.

dispatch.ts run   (--profile <name> | <adapter>) <prompt-or-@file> [pass-through args...]
    -> runs synchronously in the foreground. Exits with the harness's own exit code.
dispatch.ts start (--profile <name> | <adapter>) <prompt-or-@file> [pass-through args...]
    -> self-backgrounds (nohup), prints a job-id to stdout immediately, exits 0.
       When herdr is installed (and ORCH_HERDR is not 0) the job runs in a pane of the orch skill's
       own headless herdr instance (never your live session; one tab per run), same log and exit
       file. If that instance cannot start, or has 20 panes, the job starts detached as before.
       adapters: claude-native | claude | cursor-agent | opencode | local-llm | copilot | pi | codex | aider | goose | kilo | cline | antigravity | freehand | gemini | amp | grok | dsh | droid | qwen | kimi | crush | hermes | junie | mini | openhands | auggie | letta | roo
       --profile supplies harness + model + flags + env from profiles.json instead of <adapter>.

dispatch.ts status <job-id>       -> prints "running" | "done exit=<n>"
dispatch.ts tail <job-id> [-n N]  -> prints the last N (default 20) log lines
dispatch.ts wait <job-id> [--timeout SECS(default 300)] [--interval SECS(default 5)]
    -> polls status until done or timeout; exit 0 if finished, 124 on timeout.
dispatch.ts list                  -> job-id, status, profile — newest first.

dispatch.ts goal "<goal>|@file" [--id ID] [--profile P] [--node ID] [--dry-run]
                         [--interval SECS] [--timeout SECS] [--until-done] [--no-finish]
                         [--stop-on blocked|error|timeout|all]
    -> starts a run, adds the goal requirement, dispatches its planner, and advances it to finish.
       --dry-run validates and prints the plan settings without creating a run.

dispatch.ts init                  -> creates the config home (default ~/.harness-orch) with template
                                     profiles.json + empty memory.json; prints the path.
dispatch.ts profile list          -> name, harness, model per profile (* = default)
dispatch.ts profile show <name>   -> the profile JSON as written (env refs unresolved)
dispatch.ts profile pick "<task>" [--complexity trivial|small|medium|large] [--kind K]
    -> profile=…, model=…, reason=… (metadata + memory weighted pick)
dispatch.ts profile sanity [--profile NAME]
    -> JSON {generated_at, results:[{profile, ok, ms, harness, model_id, slug, exit_code, bytes, error}]}
dispatch.ts profile list [--for chat|runs] [--json]
    -> --for keeps profiles whose profile AND harness allow that use; --json adds usage and availability
dispatch.ts profile set-usage <name> chat|runs|both
dispatch.ts harness set-usage <id> chat|runs|both
dispatch.ts harness use <id>|none   -> sets settings.active_harness: every profile without harness_pin runs on <id>
dispatch.ts harness status [--json] -> active harness and the harness each profile runs on now
    -> limits a profile or harness to the chat page, orch runs, or both (settings.harness_usage)
dispatch.ts profile unset-env <name> <VAR>...
    -> drops the named env vars from one profile; the rest of profiles.json stays as written
dispatch.ts hosts add --name N --url URL --token TOKEN [--id ID] [--allow-lan] [--tls-fingerprint SHA256]
dispatch.ts hosts list [--json] | remove <id> | test <id> [--json]
    -> registers remote orch servers; credentials stay in 0600 files and never enter responses
dispatch.ts model list [--profile P] [--harness H]
dispatch.ts model sync-hub
    -> adds the llm-hub chat models to the catalog and to the provider config of every profile with allowed_models "*"
dispatch.ts harness list [--json]
    -> probes each adapter (CLI on PATH or env for local-llm); JSON includes enabled flag
       from settings.disabled_harnesses.
    -> model-id, slug, description, cost, quality (whitelist when --profile is set)
dispatch.ts demo seed | reset | advance [--run <id>]
    -> seeds (or clears) mock runs, DAGs and job transcripts for the dashboard. Never spawns a
       harness. Refuses the default state dir without --force: point HARNESS_ORCH_HOME at a
       scratch dir instead. \`advance\` steps one seeded run forward, for recordings.

dispatch.ts suggest scan | list [--pending] | apply <id> | dismiss <id>
    -> learning loop: scan runs/memory, surface pending suggestions, apply/dismiss

Loops and watches (detached; each prints an id; \`active\` summarizes all running ones):
dispatch.ts loop start --every <dur> [--max N] [--until CMD] (--profile P | <adapter>) <prompt|@file> [args...]
dispatch.ts loop list | stop <id> | tail <id> [-n N]
dispatch.ts watch start --name N "<cmd>" [--match RE] [--ignore RE] [--until RE] [--every DUR] [--on-match PROMPT --profile P]
dispatch.ts watch wait <id> [--timeout S] [--max-lines N] [--since N] | events <id> | list | stop <id>
dispatch.ts active [--json]
    -> one line per running loop or watch; --json for harnesses and the dashboard

Schedules (cron; each fires a prompt through a profile, or a shell command; the dashboard server ticks them):
dispatch.ts schedule add --name N --cron "<m h dom mon dow>" (--prompt TEXT|@file --profile P [--model M] | --command CMD [--workdir DIR] [--timeout DUR])
dispatch.ts schedule edit <id> [--name N] [--cron C] [--prompt TEXT|@file] [--profile P] [--model M] [--command CMD] [--workdir DIR] [--timeout DUR]
    -> changes only the given fields; keeps id, created_at, enabled and run history; --prompt/--command switch the kind
dispatch.ts schedule list [--json] | show <id> | enable <id> | disable <id> | mute <id> | unmute <id> (a muted schedule sends no notification) | remove <id> | run <id> | log <id> [index] | tick | next "<cron>"
dispatch.ts herdr on|off|auto|status|attach|ensure|stop|sweep | herdr health [--json] [--nudge]

${RUNS_SECTION}
`;
