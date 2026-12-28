# Serve and CLI Reference

The dashboard server config, its chat store and API, and the full subcommand grammar. State files and schemas: [state-and-config.md](state-and-config.md).

## serve.json

```json
{ "host": "0.0.0.0", "port": 6724, "require_token": false, "allow_remote": false }
```

| Field | Meaning |
|---|---|
| `host` | bind address for `orch serve`, `orch ui` and the optional background service |
| `port` | TCP port (default 6724) |
| `require_token` | when `true`, loopback peers must present the bearer token too |
| `allow_remote` | when `true`, non-loopback peers need no bearer token |

A browser request whose `Origin` differs from its `Host` needs the token even when the peer would otherwise need none,
so another web page cannot drive the server. A reverse proxy in front of orch must keep `Origin` and `Host` consistent.

### Optional HTTPS listener (opt-in)

HTTP on `port` is the default and stays that way. Every internal caller (dashboard to `dispatch.ts`, watchdog,
CLI socket, service status, `/api/build`, tests, verify scripts) uses `http://127.0.0.1:<port>`; nothing redirects
to https, no HSTS, no `upgrade-insecure-requests`, no cookies. A second listener starts in the same process only
when `https_port` is non-zero, so a page can run in a secure context (microphone, clipboard, install to home screen).
Same app, routes and auth rules as HTTP. If it cannot start (certificate error, port busy) HTTP still runs and
`serve status` says why.

| Field | Meaning |
|---|---|
| `https_port` | `0` or missing = off (default). `6725` is the conventional port: `serve config https_port on` |
| `tls_mode` | `auto` (tailscale, then mkcert, then `localca`), `tailscale`, `mkcert`, `localca`, `selfsigned`, `files` |
| `tls_cert`, `tls_key` | absolute paths, `files` mode only |
| `secure_link_hint` | `true` (default): the dashboard may show a quiet, dismissable "Open the secure link" hint on a non-local http page after the microphone or clipboard was tried. `false` turns it off |
| `sandbox_terminal_url` | http(s) URL of the agent-sandbox web terminal. The Sandbox menu shows a **Terminal** link to it (new tab); empty or missing hides it. `serve config sandbox_terminal_url <url>` applies without a restart |

Certificates are made lazily on the first start of the HTTPS listener, under `<home>/tls/` (keys 0600, never logged
or served): `tailscale.crt/key` (from `tailscale cert`; needs HTTPS Certificates enabled in the Tailscale admin
console, DNS page), `mkcert.crt/key` (uses the existing mkcert CA only), `ca/ca.crt` + `ca/ca.key` and `leaf.crt/key`
(local CA mode: ECDSA P-256 root, 10 years, pathlen 0; 90-day leaf with serverAuth and SANs for localhost,
127.0.0.1, ::1, the hostname, `<hostname>.local`, the MagicDNS name and local IPs; re-issued when the IPs or names change),
`selfsigned.crt/key`. Renewal runs at boot and hourly (under 20 days left, or the name set changed) and hot-swaps
the HTTPS listener only. `serve tls renew` forces it and signals the server (SIGHUP).

Public routes on every listener, no token: `/ca.crt` (PEM, `application/x-x509-ca-cert`), `/ca.mobileconfig` (iOS
profile, `com.apple.security.root`), `/trust` (steps for iOS, Android, macOS, Windows and a QR of the secure URL).
They expose only the public CA. `GET /api/server-info` reports the HTTPS state (`https_url` is informational; no
generated link uses it, links keep the origin the user is on).

CLI: `serve config https_port 6725|on|off`, `serve config tls_mode <mode>`, `serve tls info` (source, expiry, CA
SHA-256, Tailscale hint), `serve tls renew`, `serve tls trust-help`. `serve status` and `service.ts status` print
`http: ...` and `https: off` or `https: <url> (cert: <source>, expires ...)`. `serve config set` keeps these keys.

`orch serve config show|get|set` reads and writes this file. `service.ts install` updates it;
`service.ts restart` (or `orch serve --stop` then `orch serve`) picks up edits. CLI
`--host`/`--port` on `orch serve` override for one shot only.

## chats.db (chat history)

Projects, chats, messages and attachment rows live in `<home>/chats.db` (SQLite, WAL, foreign keys on),
written **only by the dashboard server** through `bun:sqlite`, never by `dispatch.ts`. History is kept
forever: nothing prunes or deletes it; chats and projects are archived (`archived_at`), not removed.
Schema changes are numbered migrations recorded in `schema_migrations` and run at startup.

| Table | Holds |
|---|---|
| `projects` | `id, name, path (nullable), description, created_at, archived_at` |
| `chats` | `id, project_id, title, harness, profile, model_id (null = the profile's model), session_id, status idle\|running, created_at, updated_at, archived_at` |
| `messages` | `id, chat_id, role user\|assistant\|system\|tool, content, status pending\|streaming\|done\|error\|stopped, error, model_used, input_tokens, output_tokens, cost_usd, started_at, finished_at, created_at` |
| `attachments` | `id, chat_id, message_id (null until sent), filename, mime, size, sha256, rel_path, created_at` |
| `messages_fts` | FTS5 index of finished message text (search) |

- Ids are `<prj\|chat\|msg\|att>-` plus 16 base32 characters: 10 of millisecond time, 2 of a per-ms counter,
  4 random. They sort in creation order as plain strings, which is what cursor paging uses.
- An assistant message is written while it streams (`status: streaming`, `content` grows). At server
  start every message still `streaming` becomes `error: "server restarted"`.
- Uploaded files are stored content-addressed at `<home>/chats/files/<sha256[0:2]>/<sha256>` (identical
  content is stored once; the row keeps the original filename). Limits: 25 MB per file, 100 MB per
  message. The agent reads them through `<home>/chats/links/<att-id>/<filename>` symlinks.
- Harness, profile and model of a chat are fixed once it has a message. One live agent session per
  active chat is kept for 30 minutes of idleness; the stored `session_id` resumes it afterwards.
  Only `claude` is persistent (one `claude -p --input-format stream-json` process per chat); other
  harnesses run `dispatch.ts run --profile P` per message with `ORCH_RESUME_SESSION`.
- Test hooks (tests only): `ORCH_CHAT_CLAUDE_BIN` replaces the `claude` binary, `ORCH_CHAT_DISPATCH` the
  `dispatch.ts` path used by the per-message fallback.

API: `GET /api/chat-options`, `/api/projects*`, `/api/chats*`, `/api/attachments/{id}`. The request and
response schemas are the zod classes in `src/shared/dto/chats.ts` and the OpenAPI document at
`/api/openapi.json` (interactive page: `/api/docs`; committed copy: `docs/openapi.json`, refresh with `bun run openapi`). `GET /api/chats/{id}/events` is Server-Sent Events; event ids are
`<message id>.<text length>`, and `Last-Event-ID` replays what was missed from the database.

## Serve API

The dashboard is a Bun server (`orch serve` / `orch ui`, configured via `serve.json`) reading the
state files in [state-and-config.md](state-and-config.md) directly — there is no generated data to keep in sync. Everything under `/api/`
requires `Authorization: Bearer <serve.token>`; the `?token=` in the URL only unlocks the page,
which then sends the header. A `Host` header naming neither the bind address, the machine's
hostname nor `localhost` is refused with 400.

| Route | Methods | Notes |
|---|---|---|
| `/` | GET | the dashboard shell + its bundled chunks |
| `/api/health` | GET | `{ok, pid, home, version}` |
| `/api/health/dashboard` | GET | aggregate dashboard, harness/login, provider-quota and external-source health |
| `/api/health/sources` | GET, POST | list or register external status endpoints |
| `/api/health/sources/:id` | PATCH, DELETE | update or remove one status endpoint; secrets stay as env-var names |
| `/api/intake` | POST | creates a chat or run from external issue/repository metadata and returns its dashboard URL |
| `/api/learning/outcomes` | POST | records a measured task outcome for learned profile selection |
| `/api/learning/lessons` | GET, POST | lists or stores evidence-backed repository lessons |
| `/api/learning/lessons/:id/apply`, `/api/learning/lessons/:id/revert` | POST | changes a stored lesson's active state |
| `/api/runs` | GET | `{generated_at, runs:[summary…]}` with `counts: {waiting, running, done, error, skipped}` |
| `/api/runs/:id` | GET | `{generated_at, run:<state.json>}`; 404 for an id outside `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` |
| `/api/runs/:id/retry` | POST | dispatches `run retry <id>` |
| `/api/runs/:id/nodes/:node/retry` | POST | dispatches `node retry <id> <node>` |
| `/api/runs/:id/nodes/:node/reap` | POST | dispatches `node reap <id> <node>` (finished-but-alive node) |
| `/api/profiles` | GET, PUT | envelope adds `harnesses`, `issues`, `limits`; PUT validates before writing |
| `/api/harnesses/active` | GET, PUT | body `{"active_harness":"<id>"\|null}`; runs `dispatch.ts harness status --json` / `harness use <id>\|none`; 400 for an unknown, unwired or disabled harness |
| `/api/profiles/{id}/usage`, `/api/harnesses/{id}/usage` | PATCH | body `{"usage":"chat\|runs\|both"}`; runs `dispatch.ts profile\|harness set-usage` |
| `/api/chat-options?use=runs` | GET | chat pickers list only chat-allowed profiles (`not_for_chat` names the left-out ones with the reason); `use=runs` lists the runs side (Schedules page) |
| `/api/harnesses` | GET | live probe per adapter (`dispatch.ts harness list --json`); `enabled` reflects `settings.disabled_harnesses` |
| `/api/harnesses/login` | POST | starts a Kubernetes-oriented `<harness> login` Job |
| `/api/harnesses/login/:id` | GET | returns login state and output |
| `/api/harnesses/login/:id/events` | GET | streams login output/state as SSE |
| `/api/harnesses/login/:id/stop` | POST | stops and removes the login Job |
| `/api/memory` | GET, PUT | same shape with `outcomes` |
| `/api/hosts` | GET, POST | list registered remote orch hosts or add one |
| `/api/hosts/:id` | DELETE | remove one host and its token file |
| `/api/hosts/:id/test` | POST | probe the remote `/api/health` route |
| `/api/remote/:id/:path` | GET, POST, DELETE | proxy to the registered host through the local auth gate |

### Remote hosts

The host registry lives at `<home>/hosts.json`. Each token lives in `<home>/hosts/<id>.token` with mode 0600. Host responses expose `token_file` as the server-side path. They never expose token contents.

Register a host through the CLI or HTTP API:

```text
dispatch.ts hosts add --id desk --name "Desk" --url https://desk.example.ts.net --token TOKEN
POST /api/hosts
{"id":"desk","name":"Desk","url":"https://desk.example.ts.net","token":"TOKEN","allow_lan":false,"tls_fingerprint":"AA:…:AA"}
```

**Built-in Agent Sandbox hosts.** `GET /api/hosts` also lists `agent-sandbox` (flag `builtin`, label `inside the sandbox cluster`, url `http://127.0.0.1:6743`): the orch that runs in the agent-sandbox cluster, reached through the autostart's port-forward. Plain http is allowed only for that exact address and port, and it needs no token. It is owner-only: for anyone else it is not listed and its routes answer 404. The id is reserved (POST is refused, DELETE answers 400). When it does not answer, the error names the fix (`launchctl kickstart -k gui/$(id -u)/com.barnuri.agent-sandbox`). A registered host that lists its own built-in `agent-sandbox` (and whose `/api/remote/agent-sandbox/api/health` answers) is listed too, as `<host id>--agent-sandbox` named `<host name> Agent Sandbox`. It is reached through the two-hop path `/api/remote/<host id>/api/remote/agent-sandbox/api/...`: the target policy applies to the first hop only. A remote without a sandbox lists nothing. The Updates page labels these hosts and turns Update off, because they update with the sandbox image.

The registration endpoint uses `POST /api/hosts`. The request accepts `id`, `name`, `url`, `token`, optional `allow_lan`, and optional `tls_fingerprint`. The server derives `id` from the URL hostname when `id` is absent. The `tls_fingerprint` field contains the colon-separated SHA-256 fingerprint of the leaf certificate.

```text
GET /api/hosts
{"items":[{"id":"desk","name":"Desk","url":"https://desk.example.ts.net/","token_file":"/home/user/.harness-orch/hosts/desk.token","added_at":"2026-12-10T00:00:00.000Z","allow_lan":false}]}

POST /api/hosts/desk/test
{"id":"desk","status":"ok","http_status":200,"latency_ms":42,"remote_version":"1.0","message":"remote orch server is healthy"}
```

The proxy accepts only registered host ids. It sends the registered token as `Authorization: Bearer <token>`. It removes browser `Authorization`, `Cookie`, proxy, connection, and upgrade headers. It removes `Set-Cookie` and hop-by-hop response headers. It follows no redirects.

Targets use HTTPS. Tailscale IPv4, Tailscale IPv6, and `*.ts.net` targets are allowed by default. `allow_lan` permits registered RFC 1918 or IPv6 unique-local addresses. Loopback, link-local, metadata, and other public or unapproved DNS results remain blocked. The server resolves and validates every outbound request to limit DNS rebinding.

The server verifies TLS normally. A `tls_fingerprint` pins the exact self-signed leaf certificate by SHA-256 fingerprint. The proxy and probe cap bodies at 32 MiB. A probe response cap is 1 MiB. The proxy preserves response streams, including Server-Sent Events.

Every GET carries a strong `ETag` over the payload only (never `generated_at`), so the 2 s poll
answers 304 while nothing changes. A PUT sends `If-Match`; a stale one is refused with 412 and
the current etag, which is what stops the dashboard from clobbering a CLI write. Bodies are
capped at 4 MiB (413) and must be `application/json` (415).

## Subcommand grammar

```
dispatch.ts init
dispatch.ts profile list | show <name> | pick "<task>" [--complexity …] [--kind K] [--learn] [--policy free-only] [--data-policy no-train|may-train]
dispatch.ts memory add --profile P --outcome success|failure|partial [--kind K] [--note "…"]
dispatch.ts memory list [--profile P] [-n N]
dispatch.ts hosts add --name N --url URL --token TOKEN [--id ID] [--allow-lan] [--tls-fingerprint SHA256]
dispatch.ts hosts list [--json] | remove <id> | test <id> [--json]
dispatch.ts lessons list [--repo R] [--json] | add --repo R --text T --evidence JSON [--pending] | apply <id> | revert <id>

dispatch.ts classify "<task>" [--complexity trivial|small|medium|large] [--prefer-local]
dispatch.ts budget-check

dispatch.ts run   (--profile <name> | <adapter>) <prompt|@file> [pass-through args…]
dispatch.ts start (--profile <name> | <adapter>) <prompt|@file> [pass-through args…]
dispatch.ts status <job-id> | tail <job-id> [-n N] | wait <job-id> [--timeout S] [--interval S] | list

dispatch.ts run start "<title>" [--id <run-id>]
dispatch.ts node add <run-id> <node-id> "<label>" [--after a,b] [--profile P] [--role R] [--tier T] [--model M] [--sa-include GLOBS] [--sa-exclude GLOBS] [--plan-backed] [--acceptance "<checks>"]
dispatch.ts node report <run-id> <node-id> [--model M] [--input-tokens N] [--output-tokens N] [--cache-read-tokens N] [--usd X] [--note "text"]
dispatch.ts node selections <run-id> <node-id>
dispatch.ts node dispatch <run-id> <node-id> [--profile <name> | <adapter>] <prompt|@file> [--sa-include GLOBS] [--sa-exclude GLOBS] [args…]
dispatch.ts node retry <run-id> <node-id> [--profile P | <adapter>] [--no-dispatch] [<prompt|@file>]
dispatch.ts node reap <run-id> <node-id> [--reason "<text>"] [--force]   # finished-but-alive: kill the job tree, keep the result, node done
dispatch.ts node update <run-id> <node-id> [<status>] [--job J] [--error "msg"] [--at <iso>] [--owner <text>] [--force] [--after a,b|'*'|""] [--needs-user "reason"|--clear-needs-user] [--hold "reason"|--clear-hold]
dispatch.ts node ping <run-id> <node-id> [--note "text"] [--progress "3/10"]
dispatch.ts node batch <run-id> [--file F] [--dry-run]   # NDJSON ops on stdin or in F, one per line:
    {"op":"add","id":X,"goal"|"label":T,"after":"a,b"|[..],"profile","role","tier","model","sa_include","sa_exclude","plan_backed":bool,"acceptance"}
    {"op":"report","id":X,"model","input_tokens","output_tokens","cache_read_tokens","usd","note"}
    {"op":"update","id":X,"status":S (optional),"job","error","at","owner","force":bool,
     "after":"a,b"|[..]|"*"|"","needs_user":"reason","clear_needs_user":true,"hold":"reason","clear_hold":true}
    # applied in order in one process under one run lock via the same code as add/report/update
    # (same state and events.jsonl lines); all ops are validated first, any invalid op applies none
    # and prints `line N: <error>` (exit 2); one `line N: … ok` summary per op; unknown fields rejected.
    # Common ops run as one jq program (a few process starts per batch); an op it cannot check
    # (a dependency finished in a continued-from run) falls back to the per-op path. ORCH_BATCH_FAST=0 forces it.
dispatch.ts node remove <run-id> <node-id> [--force]
dispatch.ts run sync <run-id> [--no-retry]
dispatch.ts run wait <run-id> [--timeout SECS] [--stall-min N] [--json] [--follow] [--include-notes]
dispatch.ts run status <run-id> [--json]
dispatch.ts plan <run-id> "<goal>|@file" [--profile P] [--node ID]
dispatch.ts plan apply <run-id> [--file plan.json]
dispatch.ts run advance <run-id> [--until-done] [--interval SECS] [--timeout SECS] [--no-finish]
dispatch.ts run retry <run-id> [--profile P] [--no-dispatch]
dispatch.ts run carry <run-id> [--title T] [--id NEW-ID] [--keep-skipped] [--keep-open]
dispatch.ts msg send <run-id> --to orch|all|<node-id> [--from <node-id>|orch] "<text>"
dispatch.ts msg read <run-id> [--for orch|<node-id>] [--since N] [--all]
dispatch.ts run finish <run-id> [--status done|error] [--force --reason T]   # refused while run verify fails; the reason is stored as run.force_finish_reason
dispatch.ts run verify <run-id>                                    # the final gate: numbered failures, exit 0 only when clean
dispatch.ts req add <run-id> "<user ask>" [--id R1] [--node n1,n2]  # ledger: <run>/requirements.json (written only by req *)
dispatch.ts req link <run-id> <req-id> --node n
dispatch.ts req evidence <run-id> <req-id> --note "<text>" [--file path] [--test "bun test ..."]
dispatch.ts req status <run-id> <req-id> open|in_progress|implemented|verifying|done|superseded|waived [--reason T] [--verifier node] [--by n1,n2] [--force]   # waived needs --reason; done needs an independent verifier (or --force --reason). Old names not|partly|handled still work.
dispatch.ts req verify <run-id> <req-id> [--profile P]               # creates the verifier node (not an implementer, not its profile)
dispatch.ts run autopilot <run-id> [--dry-run] [--force]                # idle autopilot pass: classify open requirements, verify, fix nodes, class D message
dispatch.ts req verdict <run-id> <req-id> pass|fail --node <verifier> [--note T] [--test "<cmd>" ...] [--gap "<missing>" ...]   # only the verifier; fail creates one gap node per --gap; each --test is recorded as evidence and re-run by delivery (no test: the delivery enqueue is refused with a ledger note)
dispatch.ts req list <run-id> [--json]
dispatch.ts req check <run-id>                                     # exit 1 unless every requirement is done, superseded or waived
dispatch.ts delivery enqueue <run-id> <req-id> --files a,b --test "<cmd>" [--repo <dir>]   # queue only these uncommitted files of an in_progress, implemented or done requirement
dispatch.ts delivery run [--run <run-id>] [--key <run/req/repo>] [--dry-run]               # commit or PR the queued entries; --dry-run writes nothing
dispatch.ts run list

dispatch.ts serve [--host H] [--port P] | serve --stop
dispatch.ts serve status [--json]
dispatch.ts serve recover [--start|--no-start]
dispatch.ts serve config show | serve config get <key> | serve config set [--host H] [--port P] [--require-token|--no-require-token] [--allow-remote|--no-allow-remote]
dispatch.ts ui [--stop]
dispatch.ts sync [--no-serve]
dispatch.ts feedback add "<text>" [--kind bug|idea|ux|other] [--source chat|cli|ui] [--chat <id>] [--run <id>] [--node <id>]
dispatch.ts feedback list [--status new|queued|working|done|wontfix] | show <id>
dispatch.ts feedback update <id> [--status <s>] [--result "<text>"] [--work-run <run-id>]
dispatch.ts feedback work [--ids fb-a,fb-b]
dispatch.ts prune [--older-than <N>d|<N>h|<N>] [--dry-run]
```

`run` is overloaded: `run start|finish|list|sync|advance` is run-state; any other second word is the v1
`run <adapter|--profile>` foreground dispatch. Adapter names never collide with those five words.

Exit codes: `0` ok · `1` environment/request failure · `2` bad arguments or unknown id ·
`124` `wait` timed out · `127` required binary missing.

## Sandbox update routes

`GET /api/sandbox/update/status` returns the plan (per image: running sha, master sha, missing commits), the running tasks, progress lines and the last 10 updates. `POST /api/sandbox/update` with `{confirmRunningTasks, images?}` starts an update (202, 409 when one runs). Both are owner only (404 for everyone else). A remote's sandbox host calls that remote's own orch through `/api/remote/<id>/api/sandbox/update*`; a 404 there means the remote is older.
