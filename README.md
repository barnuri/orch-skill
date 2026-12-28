# orch

![The orch dashboard: a task graph mid-run, per-profile node colours and harness glyphs, then one node's whole session with the command to resume it](docs/demo.gif)

An agent skill that routes work across the coding agents you already have installed — Claude
Code, Cursor's `cursor-agent`, opencode, or any OpenAI-compatible endpoint — runs multi-step
task graphs in the background, and shows them on a live dashboard.

> That recording is mock data — `orch demo seed` builds it and no harness is called, so nothing
> in it cost a token. See [Try it with mock data](#try-it-with-mock-data).

You keep talking to one agent. It decides which harness should do each piece of work, dispatches
it, tracks it, and remembers which profile handled that kind of task well last time.

```
you ──▶ your agent ──┬──▶ claude       (subscription, or via a gateway)
                     ├──▶ cursor-agent
                     ├──▶ opencode
                     └──▶ local model  (OpenAI-compatible)
                              │
                              ▼
                     live dashboard on :6724
```

## Sandbox pages

`#/sandbox` opens **Overview**, then Tasks, Chat and Setup. Overview reads one dispatcher call, `GET /api/sandbox/overview?offset=<minutes ahead of UTC>`, plus the dispatcher status, repos and shared folders. It shows the status strip, what needs the owner (pull requests to review, failed tasks with Retry, unanswered chats), live tasks, the last 7 days, and the guardrails. Token cost is not shown: llm-hub cannot attribute requests to the sandbox, so the page shows tokens per day from dispatcher metrics. Screenshots: `design-system/shots/sandbox-overview/`.

**LLM Hub.** When This PC is the selected host and the host is the sandbox owner, the Sandbox menu has an **LLM Hub** item after Setup, and Setup has a **Sandbox LLM Hub** card. Both open `http://127.0.0.1:6742` in a new tab: the web UI of the in-cluster llm-hub (models, usage, requests, settings), reached through the supervised port-forward of the agent-sandbox autostart (`ORCH_SANDBOX_HUB_PORT` moves the port). `GET /api/sandbox/llm-hub` (404 for non-owners) probes that port from the orch server and answers `ready` with the model count, `forward_down`, `cluster_down` or `ui_disabled`, each with a message and the exact restart command. The UI is not proxied through orch.

**Free model keys.** The owner's Setup page has a **Free model keys** card with one row per free provider (Groq, Google Gemini (AI Studio, may-train), Cloudflare Workers AI, OpenCode Zen, Cerebras, Mistral, OpenRouter `:free`, Kilo): logo, data policy (`no-train` or `may-train`), state from llm-hub `/api/free/status` (no key, ready, cooling), a "Get a key" link, numbered sign-up steps and a paste box. Save writes `<provider>-api-key` (mode 0600; Cloudflare also `cloudflare-account-id`) into `~/.agent-sandbox/secrets` (`%USERPROFILE%\.agent-sandbox\secrets` on Windows, `ORCH_SANDBOX_SECRETS_DIR` moves it), patches the Secret `llm-hub-provider-keys` and restarts only the in-cluster llm-hub. The key is never returned, shown or logged. Endpoints, owner-only (404 otherwise): `GET /api/sandbox/free-keys`, `PUT /api/sandbox/free-keys/:provider`. On a `<host> Agent Sandbox` host the same calls go through the two-hop proxy to that machine's own orch. Kilo needs no key. OpenRouter stays disabled in the chart until llm-hub can list only `:free` models, so its key is stored but unused.

## Dispatcher status token

The Sandbox pages call the dispatcher with a bearer token. Orch reads it from the environment variable named by the status source (default `AGENT_SANDBOX_STATUS_TOKEN`). When that variable is unset, orch reads `~/.harness-orch/secrets/agent-sandbox-status-token` (mode 0600, the raw token, no `Bearer ` prefix needed). The file survives a service restart, so a launchd or systemd start needs no environment setup.

## Agent Sandbox host

For the agent-sandbox owner the host switcher lists **Agent Sandbox**: the orch inside the sandbox cluster, reached at `http://127.0.0.1:6743` through the agent-sandbox autostart's port-forward. Open its Profiles, Harnesses, Runs, Health and Settings from there. Its Update button opens an update panel: it lists the commits of origin/master that each image (orch, llm-hub, dispatcher, worker) lacks, and Update rebuilds the images that are behind, loads them into minikube, runs `helm upgrade`, waits for the rollout and rolls back on failure. It asks to confirm while tasks run. Only the owner can use it (`POST /api/sandbox/update`, `GET /api/sandbox/update/status`); the work is the agent-sandbox script `scripts/update-stack.ts`. The history shows on the same page. A remote sandbox host asks that remote's own orch, and its button is off with the reason when that orch is older than this feature. If it is unreachable, run `launchctl kickstart -k gui/$(id -u)/com.barnuri.agent-sandbox`. A registered remote host that has its own sandbox shows as `<host name> Agent Sandbox`. Details: `skills/orch/references/serve-and-cli.md`.

## GitHub access for agent-sandbox

The Sandbox screen recommends one fine-grained personal access token owned by `barnuri`. Create that token manually in GitHub. Select only the task repositories and grant Metadata read, Contents write, Pull requests write, and Issues write. Do not grant Workflows, Actions, Administration, Secrets, or Webhooks.

The validation endpoint reports the account, visible repositories, endpoint permissions, and extra permissions. Orch does not save or return the token. It validates the submitted token directly with request-scoped GitHub probes. GitHub does not expose fine-grained PAT write grants, so the result marks Contents, Issues, and Pull requests write access as unverified until the owner confirms them in token settings. `AGENT_SANDBOX_URL` configures the agent-sandbox integration but does not substitute dispatcher status for submitted-token validation.

To add a **Terminal** link to the Sandbox menu, run `dispatch.ts serve config sandbox_terminal_url <url>` (an empty value removes it).

GitHub App setup remains available under **Advanced: GitHub App mode**. It is not selected when token mode is active. The agent-sandbox dispatcher merges a pull request only where you allowed auto-merge (Setup > GitHub > Auto-merge, default DENY). A GitHub permission cannot block merges while still allowing branch pushes and pull request creation, so the dispatcher enforces the policy in code.

## Requirements

| Needed for | Requirement |
|---|---|
| Everything | [Bun](https://bun.sh) 1.2+ (required, no fallback; `ORCH_BUN` overrides the binary). Install: `curl -fsSL https://bun.sh/install \| bash`. `dispatch.ts doctor` prints the bun version and home path. |
| Claude Code integration | the [`claude` CLI](https://docs.claude.com/en/docs/claude-code) |
| Headless install | a Bun-capable host; Claude Code is not required for the CLI or dashboard |
| `local-llm` adapter, budget check | `curl` |
| Recoverable deletes | `trash` (optional — falls back to a timestamped move) |
| Each adapter | that harness's own CLI on `PATH`, plus any required account or environment variables |

Nothing is installed into your project. The CLI (`skills/orch/scripts`) is TypeScript run by Bun and needs the selected harness CLIs. The dashboard server in `src/` also needs the npm packages (`hono`,
`@hono/zod-openapi`, `zod` and two decorator packages from GitHub, see `package.json`), installed
into this checkout's `node_modules` by `install.ts`, or on first `serve`/`ui` if you skipped it.

## Install

```bash
git clone https://github.com/barnuri/orch-skill.git
cd orch-skill
./install.ts
```

That registers this folder with Claude Code as a local directory-source plugin marketplace and
installs the `orch` plugin from it. Re-run `./install.ts` any time — it is idempotent, and after
a `git pull` it is also how you upgrade (a directory marketplace is read live from this folder).
For a headless controller that does not use Claude Code, skip the installer and call
`bun skills/orch/scripts/dispatch.ts` directly, then initialize the state directory as shown below.

### Serve container image

The root `Dockerfile` builds a headless image with the CLI and state only: no Claude Code
integration and no service. The image runs `orch serve --host 0.0.0.0` on port 6724 as user `bun`,
with state in `/home/bun/.harness-orch`.

```bash
docker build -t orch-headless .
docker run -d --name orch -p 6724:6724 orch-headless
```

Open `http://127.0.0.1:6724/`. Requests that do not come from the container's loopback need the
bearer token in `/home/bun/.harness-orch/serve.token`. The CI job `docker-smoke` in
`.github/workflows/ci.yml` builds this image, starts it, and fails unless port 6724 returns HTTP 200.

Want the dashboard running permanently too? `./install.ts --with-service`.

Then restart Claude Code and bootstrap the state directory once:

```bash
bun skills/orch/scripts/dispatch.ts init
```

Removing it: `./uninstall.ts` (add `--with-service` and/or `--purge-state`).

## Try it with mock data

Before pointing orch at real work, seed a state dir with runs that look real and click around:

```bash
export HARNESS_ORCH_HOME=/tmp/orch-demo      # keeps your real ~/.harness-orch untouched
bun skills/orch/scripts/dispatch.ts init
bun skills/orch/scripts/dispatch.ts demo seed
bun skills/orch/scripts/dispatch.ts ui      # dashboard on the seeded runs
```

That gives you four runs — one mid-flight, one clean, one failed, one with skipped work — across
every node status, several profiles and two harnesses, each node carrying a full mock transcript.
`demo advance` steps the live run forward one node; `demo reset` removes exactly what `seed`
created and leaves anything else alone. Seeding refuses the default state dir without `--force`,
so it cannot quietly add fake runs to the state you actually orchestrate from.

To re-record the GIF at the top of this file:

```bash
scripts/demo-gif.ts            # seeds, serves, drives a visible Chrome, writes docs/demo.gif
```

It needs `ffmpeg` and Chrome (or Chromium) and skips cleanly without them. The browser window is
deliberately visible — you can watch the recording happen — and the whole thing runs against a
scratch state dir that is trashed on exit.

## Using it

Talk to your agent normally. It reaches for orch when you say things like:

- "orchestrate this across a few agents"
- "run this one on cursor"
- "offload the tests to the local model"
- "use the cheap profile for this"

Underneath, everything is one script — usable on its own, without an agent:

```bash
orch() { bun skills/orch/scripts/dispatch.ts "$@"; }

orch profile list                              # what's configured, * = default
orch profile pick "fix this bug" --policy free-only --data-policy no-train
orch classify "rename a variable"              # -> which adapter should take this

# one task, backgrounded
job=$(orch start --profile cursor-default "summarise src/parser.ts")
orch status "$job"                             # running | done exit=0
orch tail "$job" -n 40

# a graph of tasks
run=$(orch run start "Add pagination")
orch node add "$run" plan   "Plan the change"
orch node add "$run" impl   "Implement"   --after plan  --profile claude-default
orch node add "$run" tests  "Write tests" --after plan  --profile local-llm-fast
orch node add "$run" review "Review"      --after impl,tests --profile cursor-default
orch run sync "$run"                           # per-node status + which nodes are ready now
orch node dispatch "$run" plan "Plan the change in detail"
orch run finish "$run"

# record what worked, so the next run picks better
orch memory add --profile cursor-default --outcome success --kind review --note "caught 2 real bugs"
```

`orch -h` prints the full subcommand grammar. Profiles carry `route`, `source`, `free`, and
`data_policy` metadata. `--policy free-only` limits selection to explicitly free routes, while a
`--data-policy` value is forwarded to the gateway for that task. llm-hub is one route among others;
the tag does not impose a global provider ban. With `profile pick --learn`, orch uses measured
outcomes to sample eligible profiles and can retain repository lessons through `orch lessons`.

External controllers can use orch as an intake and worker coordinator without moving secrets into
runs. See [Agent sandbox integration](skills/orch/references/agent-sandbox-integration.md). It covers
the intake API, Kubernetes worker hook, routing headers, health sources and learning API.

## Notification emoji

Notification titles use `<status emoji> <kind emoji> <name>: <short message>`.

| Type | Values |
|---|---|
| Status | waiting ⚪, running 🔵, done 🟢, error 🔴, stale 🟠, needs-user/question ❓, held ⏸️, skipped/cancelled ⚫ |
| Kind | run 🏃, node 🧩, task ✅, chat 💬 |

A node with `needs-user`, a node ask, or a chat turn that waits on the user uses the `question` status.
Unknown statuses use the waiting emoji. The shared map is in `src/shared/emoji.ts`. The CLI keeps an equal dependency-free copy in `skills/orch/core/emoji.ts`.

## Dashboard

```bash
bun skills/orch/scripts/dispatch.ts ui
```

Starts (or reuses) the Bun server and opens the tokenized URL. Runs are listed newest-first,
`#/run/<run-id>` draws one run's DAG with running nodes pulsing, and `#/profiles` / `#/memory`
edit the two JSON files in place with the same validation the CLI applies. The page polls every
2 s. `ORCH_NO_OPEN=1` prints the URL instead of opening a browser; `ui --stop` shuts it down.

**No token prompt for local use.** The server authorizes any request coming from this machine, so
the local URL is a plain `http://127.0.0.1:6724/` and the page opens straight into the runs list.
A request from any other address still needs the bearer token, read from
`~/.harness-orch/serve.token` (minted `0600` on first start) — that is what the hostname URL
carries when the server is bound to `0.0.0.0`. Trash that file and restart to rotate it.

**Stop a run.** A running run's page has a **Stop run** button. After you confirm, it does the
same as `dispatch.ts run stop <run-id>`: running jobs get `SIGTERM`, running nodes become errors
with the message `cancelled`, orch skips the waiting nodes, and the run status becomes `cancelled`.
Automatic retries do not touch a cancelled run. Use it also to close a run whose orchestrator
stopped and left it on `running`.

The shell has a left rail (runs, chats, profiles, harnesses, schedules, health, learning, memory,
suggestions). The Health page reports server, harness login, provider quota and registered external
status sources. The Learning page shows measured routing outcomes and evidence-backed repository
lessons.
When the running server is older than the sources, the header shows a **Server out of
date** pill; its **Restart and update** button restarts the installed service (it needs the
service; without it the panel shows the manual start command).

### Optional HTTPS (microphone and other secure-context features)

The dashboard is plain HTTP on :6724 by default and everything inside orch uses that. If you want the microphone or
clipboard on a phone, opt in to a second listener: `bun skills/orch/scripts/dispatch.ts serve config https_port on`
(port 6725; `0` turns it off), then restart (`scripts/service.ts restart`). `serve status` shows `https: off` or the
URL with its certificate source and expiry. With Tailscale and HTTPS Certificates enabled (admin console, DNS page)
the certificate is real and trusted with no step. Otherwise orch makes a local certificate authority: open
`http://<machine>:6724/trust` on the phone once and follow the steps (iOS profile, Android install, QR code).
`serve tls info|renew|trust-help` and the `serve.json` keys are in `skills/orch/references/serve-and-cli.md`.

## Herdr: watch every job in a pane

[Herdr](https://github.com/herdrdev/herdr) is a terminal multiplexer for coding agents. With the setting on,
every job that `start` starts (including each node of a run) runs in a pane of the main Herdr
session, so you watch its output live instead of tailing a log:

```bash
bun skills/orch/scripts/dispatch.ts herdr on       # writes settings.herdr = true
bun skills/orch/scripts/dispatch.ts herdr status   # the setting, and whether the herdr server runs
bun skills/orch/scripts/dispatch.ts herdr off
```

- All jobs go to one workspace labeled `orch`, which orch creates when it is missing.
- Each run gets its own tab, labeled with the run id. Jobs without a run share the `jobs` tab.
  Each job gets its own pane in that tab.
- The job is the same headless job as before. Its log, exit code, pid, cost sidecar and session
  id stay in `jobs/<id>/`, so `status`, `wait`, `tail`, retry, resume and the dashboard work
  unchanged. `jobs/<id>/herdr_pane` names the pane.
- The pane runs `jobs/<id>/herdr-launch.sh`. That file holds only the `ORCH_*` and
  `HARNESS_ORCH_*` variables, `PATH`, the working folder and the job's arguments. No other
  variable from your environment goes to disk.
- Herdr calls always go to the main session, also when orch itself runs inside another Herdr
  session.
- When the setting is off, `herdr` is not on `PATH`, or its server does not answer, jobs start
  detached as before.
- A finished job's pane stays open with its output. Close the panes yourself when you are done.
- Separately, `msg send` shows each run message as a Herdr notification when the sender runs
  inside Herdr.

## Claude Code mod: the run graph in a pane

![The orch-graph pane in Claude Code: a 13-node run drawn left to right from the orch node, boxes coloured by status, a harness glyph per node, each profile in its own colour, arrows into every node](docs/orch-graph-mod.png)

`mods/orch-graph/` is an optional Claude Code mod that draws the active run's graph in a side
pane with what the dashboard's run page shows: one column per stage, labelled `stage N · K
parallel`, the `orch` node with its session feeding the entry nodes, and an arrow into every node.
The header carries the run's status, id, start, elapsed time and node counts by status. Each box
shows a harness glyph (`✻` claude, `◆` cursor-agent, `◉` copilot, `❯` opencode, `▣` local-llm,
`◎` codex, `✦` gemini, `π` pi), the profile in its own colour, `status · model` (or the error),
the reported cost (dollars, or tokens when the harness priced it at zero), and
`attempt N/max` against `settings.max_attempts`. The border colour and icon give the status
(`✓` done, `●` running, `✗` error, `○` waiting, `⊘` skipped). A node in a cycle gets a `cycle`
badge, and an edge that skips a stage runs on its own lane under the boxes.

- `install.ts` registers it through `CLAUDE_CODE_PLUGIN_DIRS` in your user settings, and
  `uninstall.ts` removes it. Restart Claude Code once after installing.
- It opens by itself the first time the orch skill loads or a command starts or advances a run.
  A pane opened that way needs a terminal at least 144 columns wide. `/orch-graph` opens it at
  any width.
- `/orch-graph <run-id>` pins one run and `/orch-graph latest` follows the active run again.
- The header links the run's dashboard page. With the pane focused, `o` opens it in the browser
  (starting the dashboard first if it is down) and `r` retries the failed nodes, as the
  dashboard's "Retry failed nodes" does.
- It only reads `runs/*/state.json` and `profiles.json`, polling every 2 s. Other harnesses are
  unaffected.

To regenerate the screenshot:

```bash
scripts/mod-screenshot.ts      # seeds `demo seed --graph` in a scratch state dir, captures docs/orch-graph-mod.png
```

It draws the run with the mod's own graph code and captures it from a visible Chrome window. It
never calls a harness, and its state dir is trashed on exit.

## Optional: run the dashboard as a background service

By default the server starts on demand and dies with the machine. If you would rather have it
always up:

```bash
bun scripts/service.ts install          # macOS launchd, or Linux systemd --user
bun scripts/service.ts status
bun scripts/service.ts logs -n 50
bun scripts/service.ts restart
bun scripts/service.ts uninstall
```

| | |
|---|---|
| macOS | launchd agent `io.github.barnuri.orch` at `~/Library/LaunchAgents/io.github.barnuri.orch.plist`, `RunAtLoad` + `KeepAlive` |
| Linux | systemd `--user` unit `orch-dashboard.service` under `~/.config/systemd/user/`, `Restart=always` |
| Bind address | **`127.0.0.1` by default.** An always-listening service is a bigger exposure than an on-demand one, so LAN access is opt-in: `install --host 0.0.0.0` |
| Auth | none from this machine; the bearer token from every other peer. `install --require-token` demands it locally too |
| Port | `6724` — change with `install --port N` |
| State dir | `~/.harness-orch`, or `install --home DIR` |
| Log | `<state-dir>/serve/service.log` |
| Bun | resolved to an absolute path at install time, because a supervisor starts with a minimal `PATH` |

Options are baked into the generated unit, so `status`, `logs`, `restart` and `uninstall` read
them back rather than assuming the defaults. On Linux, `loginctl enable-linger $USER` keeps the
service alive while you are logged out. A restart does not kill running jobs (launchd
`AbandonProcessGroup`, systemd `KillMode=process`); `install` rewrites a unit written before that.

With the service installed, `dispatch.ts ui` finds the running server and just opens the URL. One
caveat: `ui` restarts the server when it notices the skill's sources changed — after editing
`src/`, prefer `scripts/service.ts restart` so the supervisor stays in charge.

## Adapters

| Adapter | Needs | Invocation |
|---|---|---|
| `claude-native` | nothing — a sentinel meaning "the calling agent does this itself" | — |
| `claude` | `claude` on `PATH` | `claude -p … --output-format text [--model M]` |
| `cursor-agent` | `cursor-agent` on `PATH` | `cursor-agent -p … --output-format text --force [--model M]` |
| `opencode` | `opencode` on `PATH` | `opencode run … --auto [-m M]` |
| `local-llm` | `LLM_HUB_URL` (an OpenAI-compatible base URL, with or without `/v1`); optional `LLM_HUB_MODEL`, `LLM_HUB_TIMEOUT` | `POST $LLM_HUB_V1_URL/chat/completions` (orch derives it from `LLM_HUB_URL`) |
| `pi` | `pi` on `PATH`, `LLM_HUB_URL`, a model; optional `LLM_HUB_KEY` | `pi --model hub/M --approve --no-session -p …` against llm-hub `/v1` |

A missing binary or unset variable fails fast with a clear message (exit 127 / 1) rather than
half-running. Adding an adapter: [`skills/orch/references/adapter-contract.md`](skills/orch/references/adapter-contract.md).

Not built, and why:

- **OpenHands**: its CLI is no longer actively maintained, and the replacement (Agent Canvas) is not a one-shot CLI.
- **Freebuff**: its terms forbid bots and unattended automation; the CLI is interactive only.
- **OpenCode Zen free models**: client-locked, so orch cannot route them.

## Profiles and memory

A **profile** is a named bundle of harness + model + CLI flags + env, so a task can be routed by
intent ("the cheap one", "the local one") instead of by remembering flags. Profiles live in
`~/.harness-orch/profiles.json`, seeded from
[`templates/profiles.json`](skills/orch/templates/profiles.json) on first `init` and never
overwritten afterwards.

Profiles hold env-var **names** and `${VAR}` references only — never a secret value. A profile
whose `auth` variables are missing refuses to run and says which one is unset.

The local (llm-hub) profiles run models that passed the 2026-10-04 local-llm benchmark:
`claude-llm-hub` (qwen3.6-35b, the local default), `claude-llm-hub-planner` (ornith-1.5-35b),
`copilot-llm-hub` (qwen3.6-35b), `opencode-llm-hub` (qwen3-coder-next, coding only),
`pi-llm-hub` (ornith-1.5-35b, the fastest pair) and `local-llm-fast` (ornith-1.5-9b, plain text,
no tools). Cursor cannot use a local model. Existing installs move to this set through a one-time
migration on the next `init` (marker `~/.harness-orch/.bench-local-migrated`).

**Memory** is a flat append-only log of what actually happened (`profile`, `task_kind`,
`outcome`, `note`). It is the second-highest input to routing, above the classifier: a profile
that succeeded at this kind of task before gets picked again.

### Editing the config from the checkout

`install.ts` leaves a `config` symlink at the repo root pointing at the live state directory, so
the files you actually edit are one hop away:

```bash
ls config/                 # profiles.json  memory.json  runs/  jobs/  serve.token
$EDITOR config/profiles.json
```

It is per-machine and absolute, so it is **gitignored** — never committed. Create it by hand if
you cloned without running `install.ts`:

```bash
ln -sfn "${HARNESS_ORCH_HOME:-$HOME/.harness-orch}" config
```

The dashboard's `#/profiles` and `#/memory` views edit the same two files with validation and an
ETag check, which is the safer route while a run is in flight.

Schemas, exit codes, and the full state layout:
[`skills/orch/references/state-and-config.md`](skills/orch/references/state-and-config.md). Subcommand grammar
and the Serve API: [`skills/orch/references/serve-and-cli.md`](skills/orch/references/serve-and-cli.md).

## Retention

```bash
orch prune --older-than 7d --dry-run
```

Finished runs and their jobs are removed recoverably — `trash` when available, otherwise a move
under `~/.harness-orch/.trash/<stamp>/`. Never `rm`. It also runs automatically at every
`run start` using `settings.retention_days` (default 7; `0` disables). Running runs are never
touched.

## Security

The dashboard speaks **plain HTTP**. On the machine's own loopback that is unremarkable; over a
LAN it means the bearer token travels in clear, and anyone who can reach the port *and* holds
the token can read job logs and rewrite `profiles.json`.

- **Loopback requests need no token.** Anyone who can open a socket from this machine could
  already read `serve.token`, so requiring it back would add friction without adding a barrier.
- **On a shared multi-user host, set `ORCH_REQUIRE_TOKEN=1`** (or install the service with
  `--require-token`). That is the one case where the bypass matters: another local account can
  reach `127.0.0.1` and would otherwise get in.
- Every non-loopback peer presents the bearer token unless you opt out with
  `dispatch.ts serve config set --allow-remote` (or `install --allow-remote`) and restart the server.
  Then anyone who reaches the port can run commands on the machine. A cross-origin browser request
  still needs the token.
- The background service binds `127.0.0.1` by default. Keep it that way unless you want LAN access.
- `dispatch.ts ui` binds `0.0.0.0` (it was built to be opened from a phone on the same LAN). Use
  `dispatch.ts serve --host 127.0.0.1` when that is not what you want.
- Never expose the port to the internet.
- Never put a secret **value** in `profiles.json` — only env-var names and `${VAR}` references.

## Development

Tests and typechecking, no install step required:

```bash
bun skills/orch/tests/run.ts               # fast tier (unit/, under 30 s)
bun skills/orch/tests/run.ts --changed     # fast tier + tests of changed files
bun skills/orch/tests/run.ts --full        # the full suite (final gate)
bun scripts/typecheck.ts        # bun bundle + tsc (skips cleanly if either is absent)
bun test --timeout 300000 --parallel=6 src   # TypeScript suite
bun scripts/test-all.ts         # all of the above at once
```

Repo layout and the invariants to respect when changing things: [CLAUDE.md](CLAUDE.md).

## License

[MIT](LICENSE)

## Isolated UI lanes

- Mock lane (no backend, no live state): `cd tools/ui-lanes && bun mock/serve.ts` serves the UI at http://127.0.0.1:5174 against in-memory fixtures.
- Integration lane (real server in Docker on a throwaway volume, host port 16724): `bun tools/ui-lanes/integration/run.ts`. Run `bun install` in the repo first; the container mounts the repo and bun's cache read-only.
- `bun test tools/ui-lanes/tests/isolation` proves neither lane references `~/.harness-orch` or port 6724.
