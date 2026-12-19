# orch: loops, monitors, ghosts and schedules

> Load this file before you start, stop or debug a loop, watch, ghost runner or schedule, or attach one to a dashboard chat.

## Loops and monitors

Two detached tools for work that repeats or waits. Both run without this session, so they cost no
tokens while they run. Each prints an id.

**Loop:** runs a target every interval, fixed-rate (10s minimum). A slow iteration skips the ticks it
covered. Five failures in a row set the loop to `failed`; failures back off (interval × 2^n, capped at
1 hour) until then. A loop stops by itself after `--max-runtime` (default 24h).

```bash
orch loop start --every 10m --max 20 --until 'gh pr checks 123 --json state | grep -q SUCCESS' \
  --profile claude-default "Check the open PR, fix any failing check"
orch loop list | stop <id> | resume <id> | tail <id> [-n N]
```

Every loop is also an orch run with the loop's id: each tick is a node (`i1`, `i2`, …, the newest 50 kept), the tick's
output is in the node's handoff dir (`output.txt`), and the run closes with the loop (`done` on `--max`, `--until` or the
runtime limit, `error` after five failures, `cancelled` on stop). So the run list, the run graph and `node digest` show
loops like any other work.

`--session` picks what each iteration sees. `fresh` (default) is a new session each tick, so context never
grows. `resume` keeps one session across ticks (claude and copilot targets only). `<id>` resumes a session
you already have, for any target that can resume (opencode: `--session ses_…`). Into a live opencode session,
`--when-idle` is on by default: before each tick orch reads the newest message (a finished assistant message is idle),
waits up to one interval for it to finish, then skips the tick and counts it (`skipped`). Pass `--no-when-idle` to send
regardless. It prints a warning at start, because the prompt lands in a conversation someone may be using. `loop resume <id>` restarts a
`failed`, `stopped` or lost loop with a fresh failure count and runtime limit.

The loop ends on `--max`, when `--until` exits 0, when the agent writes `STOP` to the file named in
its prompt, or on `loop stop`. `--until` runs as your shell command, so quote it like a cron entry.

A loop runs a model each tick. For a pure status check, use a watch (`orch watch start --every 30s "<cmd>"`): it costs no tokens. Never word a loop prompt as "do nothing else" or "just reply OK": the agent may take that as permission to write `STOP` and end the loop early, which already happened. Give a loop real work, and check `orch active` rather than assuming it still runs.

**Monitor (watch):** runs a command and keeps only the lines that matter, as events. The agent reads
events, never the raw log.

```bash
orch watch start --name ci "gh run watch <run-id> --exit-status" --match 'FAIL|Error' --until 'completed'
orch watch start --name api --every 2m "curl -s localhost:8080/health" --match 'down' \
  --on-match "The API is down. Diagnose it." --profile claude-default
orch watch wait <id> --timeout 600 --max-lines 20   # blocks; prints only new events
orch watch events <id> [--since N] | list | stop <id>
```

- `--match` and `--ignore` are ERE (bash `[[ =~ ]]`), applied per line. With `--every`, an event fires
  when the filtered output changes.
- `watch wait` exit codes: 0 new event, 3 ended with no new event, 124 timeout. Each wait moves a
  cursor, so the next wait shows only what it has not shown yet.
- `--on-match` starts one job per event at most every 60s, with the matched lines in its prompt.
- Limits: `--max-runtime` (default 24h), events capped at 2000 characters each, the newest 500 kept,
  scheduled output capped at 10 MB per run, 10 active watches at most. A streaming watch stops its
  source command when it ends.

**Summary:** `orch active` prints one line per running loop or watch, plus any that failed or lost their
process (marked `[failed]` or `[lost]`). `orch active --json` returns the same data. Check it at the
start of a turn, not by polling. The dashboard shows the same data: a header pill on every page and a
"Loops and monitors" strip on the Runs page, from `GET /api/active`, with a Stop button per card
(`POST /api/active/<id>/stop`, after a confirm dialog).

**Restarts:** a loop whose process died (reboot, kill) is restarted by `orch sync`.
Ticks missed while it was down are skipped, and an iteration cut off mid-call is counted and recorded as
`interrupted`. A signal records a watch `stopped`, and one whose process is gone (SIGKILL, reboot, or
its pid reused by another process) is recorded `dead` with the reason and an event by the next
`watch list`, `active`, `watch wait` or `orch sync`. `orch sync` then restarts a scheduled watch that is
still wanted (not stopped by a user, not past `--max-runtime`, and any run named in its command still
running), with a `restarted` event naming why it died. A streaming watch cannot resume mid-stream and
stays dead. `run health --ensure-monitors` recreates a dead `health:<run>` monitor. `orch prune` also
removes ended loops and watches past the retention window.

Without a background shell or a Monitor tool (opencode, pi), the same commands work as written.
Call `watch wait` once per turn instead of a Monitor.

## Ghost loops and runners

A runner is an orch process: `loop __run`, `watch __run`, `job-run`, or `serve`. A ghost is a runner whose home
(`HARNESS_ORCH_HOME`) or record (`loops/<id>/state.json`, `watches/<id>/state.json`, or the job dir) no longer says
it should run. Ghosts keep ticking and cost CPU and disk scans (Microsoft Defender scanned about 200k files per runner).

- `orch ghosts [--json] [--kill]` lists runners with a verdict and reason: `home-missing`, `record-missing`,
  `record-not-running`, `pid-mismatch`, `run-finished`, `temp-test-home` (home under the temp dir matching
  `orch-t-`, `wdpill-` or `orch-test`, older than 30 min). A runner that records `running` with its own pid and a
  state file touched within 5 min is never a ghost. `--kill` sends SIGTERM, waits 5 s, then SIGKILL, for ghosts only.
- Each runner checks its own record every tick: home, record, status `running`, pid. Three misses (retries after 1 s,
  4 s, 16 s) make it log `ghost: <reason>` and exit 0. A missing record means stop: the runner never rescans for it.
  A temp home is capped at 15 min of runtime; every runner stops at its `--max-runtime`.
- `orch sync` and the dashboard watchdog report `N ghost runners`. Killing is opt-in: `settings.auto_kill_ghosts`
  defaults to `false` (also in the template `profiles.json`). When `true`, sync kills only `home-missing`,
  `record-missing` and `temp-test-home`. Anything uncertain is never killed: a process of another uid is skipped,
  a runner whose `HARNESS_ORCH_HOME` cannot be read or parsed is unknown, a job whose dir cannot be resolved is not
  judged. Every kill (auto and `--kill`) re-judges first: the same reason must hold after 2 s (temp home) or after
  2 s and 6 s (any other home, three looks in all). A changed reason or a live record cancels it. A job with
  `exit_code` whose process still runs is killed only by an explicit `orch ghosts --kill`. Job liveness comes from
  the job dir `pid` file.
  `orch active` marks ghosts `[ghost]`.

## Schedules

A schedule runs a prompt (through a profile) or a shell command on a cron timetable. Unlike a loop,
it needs no open session: the dashboard server (`scripts/service.ts`) calls `schedule tick` every
30 s and starts whatever is due.

```
orch schedule add --name "morning summary" --cron "0 9 * * 1-5" --profile opencode-smart-auto --prompt @brief.md
orch schedule add --name "pull repo" --cron "*/15 * * * *" --command "git -C ~/repo pull" --workdir ~/repo --timeout 5m
orch schedule list [--json]     # id, on/off, cron, kind, last status, next run
orch schedule show <id>         # full record with the last 30 runs
orch schedule edit <id> [--name N] [--cron C] [--prompt TEXT|@file] [--profile P] [--command CMD] [--workdir DIR] [--timeout DUR]
                                # change only the given fields; history, id and on/off state stay
orch schedule run <id>          # fire now, outside the timetable
orch schedule log <id> [index]  # output of a run, 0 = newest
orch schedule disable|enable|remove <id>
orch schedule next "<cron>"     # check an expression before saving it
```

- Cron: five fields (`m h dom mon dow`) with `*`, lists, ranges and `/step`, or `@hourly @daily @weekly
  @monthly`. Times are the machine's local time. When both day-of-month and day-of-week are set, either
  one matches, as in standard cron.
- A command runs under `bash`, output kept per run, killed at `--timeout` (default 1 h, exit 142).
  A prompt run is a normal `start` job, so it shows in the run list and honours the profile.
- One run at a time per schedule: a tick that finds the previous run still going skips it.
  A time missed while the server was down fires once on the next tick, not once per missed minute.
- State is `<home>/schedules/<id>/schedule.json`. Only `dispatch.ts schedule …` writes it.
- Dashboard: the Schedules page (`#/schedules`) lists them with run history and output, and creates,
  pauses, runs and deletes them (`/api/schedules`). With no server running, nothing fires: use
  `orch schedule tick` from your own cron, or start the service.

### From a chat

A schedule, loop or monitor can belong to a dashboard chat. The result then returns to that chat's thread (`target: {kind: "chat", chat_id, mode}`), the chat list shows an unread dot, and a push with category `Schedules` is sent. The same engines run: `schedule`, `loop` and `watch` of dispatch.ts stay the only writers; the dashboard server adds the part only it can do, which is sending into a chat (`src/server/chats/automation.ts`).

```
orch schedule add --chat <chat-id> [--mode message|fresh] [--tz Asia/Jerusalem] [--once] --name N --cron C --prompt P
orch schedule list --chat <chat-id>
orch loop start --every 10m --max 20 --chat <chat-id> [--mode message|fresh] [--until-re RE] [--until-text TEXT] [--until CMD] [--label L] --profile <chat profile> "<prompt>"
orch loop list --chat <chat-id>
orch watch start --chat <chat-id> --meta '<json>' [--baseline] [--every 60s] [--match RE] --name N "<cmd>"
orch watch list --chat <chat-id>
```

- **Schedules.** `mode: message` (default) sends the prompt into the chat as a user message `Scheduled: <name>` through the normal send path and queue: same session, it waits in the queue while a reply runs and never cuts it. `mode: fresh` runs the prompt in a new one-off session with the chat's folder, harness and effort and posts the final answer as an assistant block `Scheduled result: <name>` with a link. The cron is read in the schedule's own zone (`--tz`, default the machine's; DST: a time that does not exist is skipped, a repeated one fires once). A chat schedule is fired by the dashboard server (claim files make a fire happen once), not by `schedule tick`; `schedule run` refuses it (use `POST /api/chats/{id}/schedules/{sid}/run-now`). A run missed while the server was down fires once on boot inside the grace window (`settings.schedule_grace_hours`, default 6), otherwise it is recorded `skipped`. A failed run retries once after 5 minutes; 3 failures in a row pause it with `pause_reason` and an error notice in the chat. An archived chat pauses its schedules. At least 5 minutes between runs; at most 50 active chat schedules. `schedule record <id> --status ok|failed|skipped ...` is how the server writes a run (single writer).
- **Loops.** The chat's profile runs each iteration; the server posts every iteration into the chat with a quiet counter (`iteration 3 of 10`), then a closing line. Stops on `--max`, `--until` (command exits 0), `--until-re` (regex on the reply), `--until-text` (the agent judges it and writes `STOP`), Stop, or 3 failures in a row (a plain loop allows 5).
- **Monitors.** `--meta` carries `{spec, once, debounce, then}`; `spec.type` is `file`, `url`, `command`, `stream`, `run` or `git`. The check is a shell command the watch engine already runs (cksum for a file or folder, `curl` for a URL, `ghx run list` for CI). `--baseline` skips the first reading so only a change triggers. At most 20 active per chat; at least 10 s between local checks and 60 s for a URL; only http and https URLs, no credentials, and link-local and metadata addresses (169.254.0.0/16, fe80::/10, `metadata.google.internal`) are refused, also after DNS resolution, unless `settings.monitor_allow_link_local` is true. A trigger posts a short message and pushes; `then: {mode: "act", prompt}` also sends that prompt into the chat. `debounce` folds triggers into one message; `once` stops after the first.
- **Chat API.** `GET|POST /api/chats/{id}/schedules|loops|monitors`, `PATCH|DELETE .../schedules/{sid}`, `POST .../{sid}/run-now|pause|resume` (loops: `stop`, `resume`; monitors: `stop`, `pause`, `resume`, `run-now`), `GET .../{sid}/log` (last 20), `POST /api/chats/{id}/read` (clears the unread dot). The global Schedules and Active pages show these items with a Chat column.
- **Agent.** The first turn of a session gets one line: it may suggest a schedule, loop or monitor, must ask the user to confirm, and the user creates it with `/schedule`, `/loop` or `/watch`. No tool lets the agent create one alone.

## Reminders

A reminder is a schedule with `kind: "reminder"`. It fires at one fixed time (`at`), every fixed interval (`every`, stepped from an anchor so it never drifts) or on a cron. The "when" phrase is parsed once, at creation, to an absolute trigger; the stored value never moves. Default zone `Asia/Jerusalem`; "tomorrow" without a time means 09:00. Unparseable input is an error, never a guess.

```
orch remind "<when>" "<text>" [--chat ID] [--prompt] [--profile P] [--run-in chat|new] [--auto-run] [--channel push|slack]... [--tz ZONE] [--json]
orch schedule add --kind reminder --name N (--at ISO|EPOCH | --every DUR | --cron C) (--message TEXT | --prompt TEXT) ...
orch remind ... [--if-age FILE:PATH DUR | --if-cmd CMD [--if-cwd DIR] [--if-timeout DUR]]
orch schedule ack <id> [--done | --snooze 10m|1h|tomorrow|DUR]
```

- **Agent rule.** On "remind me ...", run `orch remind "<when>" "<text>"`, echo the resolved absolute time it prints, and add `--chat <id>` when you run inside an orch chat. Do not compute the time yourself.
- **Delivery.** The dashboard server delivers in-process, with no LLM and no spawned run. The fire always lands in the inbox (`<home>/reminders/inbox/`). It also posts into the attached chat when that chat exists; a gone chat is noted (`chat gone`) and the inbox keeps the fire. Extra channels: browser push (category `reminder`) and a Slack incoming webhook (`<home>/reminders/channels.json`, mode 0600). Discord is not supported.
- **Actions.** Done, Snooze (10m, 1h, tomorrow) and, for a prompt reminder, "Do it for me". Notification buttons and Slack links carry a single-use token (stored as a sha256 hash, valid 7 days). Action links work on the LAN or Tailscale only: set the base URL in the channels settings.
- **Prompt reminders.** `auto_run` runs the prompt at the fire; otherwise it waits for "Do it for me". The prompt runs in the attached chat when it exists, else in a new session with the default profile.
- **Condition (optional, no LLM).** Checked at each fire; `schedule add` and `POST /api/reminders` (`condition`) take the same fields. `--if-age FILE:PATH DUR` (`{type:"age",file,path,older_than}`): read the JSON file, take the newest date among the values at PATH (`links.groups[*].lastPostedAt`; ISO strings or epoch), fire only when now minus newest >= DUR. A missing file, path or date fires, and `last_check.detail` starts with `note:`. `--if-cmd CMD` (`{type:"command",cmd,cwd?,timeout?}`, timeout default 30s, `--if-timeout`): fire only on exit 0; a non-zero exit is `skipped`, a timeout or spawn error is `error` and does not fire. A skipped or error fire is not delivered and not put in the inbox; the schedule records `last_check {at,result:fired|skipped|error,detail}` and a run row, and a recurring trigger moves on to its next time. The Reminders page shows the condition and last check.
- **Catch-up.** A fire missed while the server was down is delivered once on boot, whatever its age. A claim file per fire (`schedules/<id>/claims/<next_at>`) stops a double fire. `schedule fired <id>` (written by the server) records the run and moves `next_at`; a one-shot disables itself.
- **API.** `GET|POST /api/reminders`, `GET /api/reminders/inbox`, `POST /api/reminders/inbox/{id}/action`, `GET|PUT /api/reminders/channels`. Page: `#/reminders`. Chat command: `/remind <when> <text>`.
