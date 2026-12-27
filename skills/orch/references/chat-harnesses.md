# Chat memory per harness

- Read `chat-features.md` before you change browser profiles, agent questions, the message queue, artifacts, voice, installable apps, push notifications or schedules from a chat.

Dashboard chats run one process per message on every harness except claude (one live process).
Each chat stores the harness-side session id in `chats.session_id`. Code: `src/server/chats/sessions/turn-session.ts`.
`/api/chat-options` reports `persistent` (one live process) and `memory` (`process`, `session`, `replay`).

| Harness | Continue flag (from `--help`) | How the id is learned | `memory` | Fallback |
|---|---|---|---|---|
| claude | stream-json process, `--resume <id>` after idle | `system` event of the live process | process | none needed |
| copilot | `--session-id <id>` creates or resumes | the dashboard mints a UUID on turn 1 | session | lost id: fresh UUID + replay |
| pi | `--session-id <id>` creates or resumes, `--session-dir <dir>` | the dashboard mints a UUID; sessions live in `<home>/chats/pi-sessions` (`ORCH_PI_SESSION_DIR`, see `adapter_pi`) | session | a missing id is created, so it cannot be lost |
| cursor-agent | `--resume [chatId]`, `create-chat` | `cursor-agent create-chat` runs before turn 1 and prints the id | session | create-chat fails or id rejected: replay + warning |
| opencode | `--session <id>` (id must exist), `--continue`, `--title` | turn 1 gets `--title orch-chat-<chatId>` (`ORCH_SESSION_TITLE`); the id is read from `opencode session list --format json` by title | session | list unreadable or id rejected: replay + warning |
| codex | `exec resume <threadId>` | turn 1's `--json` stream yields `thread.started.thread_id`; subsequent turns resume it | session | missing or rejected id: replay + warning |
| freehand | `--resume <id>` | turn 1's `--json` events yield the session; read from `ORCH_ADAPTER_STREAM_FILE` | session | no id: history is replayed; rejected id: replay + warning |
| aider | none (`--no-stream --message`) | none | replay | history is sent in the prompt every turn |
| goose | `run --no-session` | none | replay | history is sent in the prompt every turn |
| kilo | `run --auto` | none | replay | history is sent in the prompt every turn |
| cline | `--json --auto-approve true` | none | replay | history is sent in the prompt every turn |
| antigravity | `agy -p <task> --output-format json` | none | replay | history is sent in the prompt every turn |
| local-llm | none (stateless `/chat/completions`) | none | replay | history is sent in the prompt every turn |

## Replay

Used by local-llm every turn, and by any turn that has no usable session id.
The prompt gets the newest finished user/assistant messages that fit 24,000 characters (about 6k tokens, `REPLAY_CHAR_BUDGET` in `sessions/history-replay.ts`), oldest dropped first.
A single message larger than the room left is cut from its start. When anything is dropped the reply row gets `context_truncated = 1`.

## Lost session

A resumed turn that exits non-zero with no output and an error that mentions a session or chat (`not found`, `invalid`, ...) is retried once with a fresh session and the history replayed.
The reply row gets a `warning` (shown by the dashboard, also in the SSE `done` event). `chats.session_id` is replaced by the new id.

## Unverified assumption

`opencode session list --format json` is assumed to print an array of `{ "id", "title" }` (or `{ "sessions": [...] }`). Not run against a real model; the fake in `src/server/chats/testing/fake-harness.ts` follows the same shape.

## Chat folders (working directory)

A chat can be attached to a folder; the agent process of every turn then starts with that folder as its cwd.

- **Data.** `chats.cwd` (absolute real path, null when unset) and the existing `projects.path` (the project's default folder). The effective folder is the chat's own, else its project's, else a scratch folder (`<home>/chats/workspace`). `folder_use` remembers the last pick of each folder. Migration 4 adds both; history is never touched.
- **Subfolder.** `chats.subfolder` (nullable, migration 15) is a relative path inside the project folder. **Effective folder: `chat.cwd` when the chat has its own folder (it wins), else `<project.path>/<subfolder>` when a subfolder is set, else `project.path`, else the scratch folder.** Chats without a subfolder are unchanged. Every harness turn (claude, opencode, pi, local-llm), the workspace (`<cwd>/.orch/chats/<id>/`) and the browser profile folder use that effective folder; a change between turns replaces an idle session like a folder move. Rules (`src/shared/subfolder.ts`, `src/server/chats/subfolder.ts`): trimmed, duplicate slashes collapsed, trailing slash dropped; refused: absolute path, leading `~`, `.` or `..` segment, backslash, NUL, a name over 200 characters, more than 6 levels, a symlink that leaves the project folder (every existing level is resolved before anything is created), and a chat whose project has no folder (400 `subfolder needs a project with a folder`). The folder is created with mkdir -p when it is set and again before every turn; if that fails the turn runs in the project folder and the chat shows an amber warning. A new project path keeps the subfolder. API: `subfolder` on `POST /api/chats`, `PATCH /api/chats/{id}` `{subfolder}` (`null` or `""` clears), and on every chat read and list; `GET /api/chats/folders?depth=2` adds grandchildren named `parent/child`. UI: the folder chip reads `project / subfolder`. **Superseded by sub projects (migration 12 of chats.db adds `projects.parent_id`):** the Subfolder field is gone from the start page and the chat settings; the API keeps accepting `subfolder` for old callers.
- **Sub projects.** A project with `parent_id` set is a sub project of that project, one level deep (a sub project cannot have sub projects; the parent must exist (404) and be active (400)). It has its own folder and its own chats, and the sidebar and every project picker show it under its parent (`Parent / Sub`). `POST /api/projects {name, parent_id, path?}`: without `path` the folder is `<parent path>/<name>` (one folder name, created when missing; null when the parent has no folder). The project page lists its sub projects and has a **New sub project** field. Migration of old subfolder chats: `bun scripts/migrate-subprojects.ts [--home <dir>] [--dry-run] [--json]` (`src/server/chats/subprojects.ts`) moves every active chat with a subfolder into a sub project named after the subfolder, folder `<project path>/<subfolder>` (the folder it already ran in), one per project and subfolder, under the chat's top-level project. Chat id, history, session and `updated_at` stay; `subfolder` is cleared. It copies `chats.db` to `chats.db.bak-subprojects-<stamp>` (`VACUUM INTO`) before it writes, writes nothing when there is nothing to move, and a second run is a no-op. Archived chats and chats without a project keep their subfolder.
- **Roots.** `settings.chat_roots` in `profiles.json` (absolute paths, `~` allowed); default `["~/sandbox/private"]`. A folder is accepted only when it is absolute, has no `..` segment, exists, is a directory and its `realpath` (symlinks resolved) is inside a root. Otherwise the API answers 400 `folder: …`. The check runs again at every turn, so a folder swapped for a symlink that leaves the roots falls back to the scratch folder (the chat shows a warning).
- **API.** `GET /api/chats/folders?root=` (child folders of a root, recent first then by name, no dot folders or `node_modules`, at most 200), `PATCH /api/chats/{id}/folder` and `PATCH /api/projects/{id}/folder` with `{"path": "<dir>" | null}`, `cwd` on `POST /api/chats`. Chat reads and lists carry `cwd` and `effective_cwd`.
- **Turns.** claude, pi and the dispatch-based chats start their process with the effective folder as cwd; opencode also gets `--dir`. A running turn keeps its folder; the session manager replaces an idle session whose folder changed, so a move applies from the next message.
- **UI.** Folder chip in the chat header and chat list (a project-inherited folder is marked), a searchable picker with a free path field (server-validated; a bottom sheet on phones), and a project folder setting on the project page.

## Chat-only page (`/chat`)

The dashboard server also serves the Chats page alone, with no rail or other pages, for phones and a desktop app window.

- `/chat` opens the thread list; `/chat/<chat-id>` opens one thread; `/chat?project=<id>` opens a project; `/chat?folder=<path>` starts a new chat in that folder.
- Same auth as the dashboard: a loopback peer needs no token; anyone else opens `/chat?token=<t>` once (kept in `sessionStorage`, scrubbed from the address bar). The page HTML is public, `/api/*` stays guarded. The Chat tab's "Open chat-only" button opens a new tab with the token; "Copy link" copies it without.
- It is the same `ChatsPage` as the Chat tab, mounted by a thin `ChatShell` (`src/web/chats/ChatShell.tsx`); the dashboard mounts it in `AppShell`. A shell tells the page about itself through `ChatFrameContext`. The page takes its height from `--hdr` and `--tabbar-h`, which `AppShell` measures and `body.chat-only` sets to 0. Every chat feature therefore shows in both. `chat-shells.test.tsx` renders both shells and compares the controls.
- The sidebar is persistent from 900 px, a drawer (hamburger) below. A small dot shows when the server is offline.
- Installable: `<link rel="manifest">` plus `apple-mobile-web-app-capable` meta tags. The manifest is `src/web/chat.webmanifest` (name Orch chat, `display: standalone`, `start_url: /chat`, tokens' dark colours, icons `/chat/icon.svg` and `/chat/icon-dark.svg` from `src/snapshot/favicon*.svg`), also served at `/chat/manifest.webmanifest`. No service worker. Add to Home Screen opens it fullscreen; a remote device must sign in with the token once, since `sessionStorage` is not shared with the installed app.

## Chat message parts (tool cards, todos, reasoning, diffs)

A message row carries `parts` (JSON column, migration 5; `null` on old rows, which render their `content` as before). Types live in `src/shared/chat-parts.ts`: `text`, `reasoning`, `tool-call` (id, name, summary, input, state `running|done|error`, output, started_at, ended_at), `todo` (items: pending, in_progress, done), `file`, `diff` (path, before, after). Tool calls and reasoning are their own `tool` rows; a tool result updates the row and re-sends it as a `message` event.

| Harness | Stream | Parts produced |
|---|---|---|
| claude | stream-json: `tool_use` (+ `tool_result` in `user` lines), `thinking_delta` | tool-call with result, todo (`TodoWrite`), diff (`Edit`, `Write`), reasoning |
| opencode | JSON lines: `tool_use` with `state` (completed or error, input, output), `reasoning` | same; `todowrite`, `edit`, `write` |
| pi, copilot, cursor-agent, codex, aider, goose, kilo, cline, antigravity, local-llm | plain text | none: text only (no structured stream; Codex JSONL is reduced to final text by its adapter) |

Libraries (installed at the repo root, one adapter file each in `src/web/chats` so they can be swapped):

- `streamdown` (Vercel, streaming markdown): `Markdown.tsx`. Memoizes finished blocks and repairs unclosed markdown, so a streaming reply does not flicker; sets text direction per block. Used with `controls={false}` and our own `code`, `table` and `input` components, so the look comes from our tokens, not its Tailwind classes. Task lists render as checkboxes (`.task-box`, custom styled).
- `diff` (jsdiff, `diffLines`): `DiffView.tsx`, lazy-loaded, about 30 KB. Chosen over `react-diff-viewer-continued` (emotion runtime, large) and `diff2html` (needs patch text and its own CSS).
- Kept `highlight.js` (already bundled, lazy) instead of adding `shiki`: shiki grammars would add several hundred KB for no new feature.
- Not used: `@assistant-ui/react` and Vercel `ai-elements` (they assume Tailwind or shadcn and their own state model; our thread is virtualized and SSE-driven). `ToolCard`, `Reasoning`, `Todos` are small and use our tokens.

Bundle (`bun build src/web/index.html --splitting --target=browser`): entry chunk 1,882,856 to 1,883,502 bytes; the lazy Markdown chunk grew from 436 KB to about 1,008 KB (streamdown plus `diff`). First load is unchanged.

## Workspace per chat and per folder

Every chat has a workspace that stores artifacts, knowledge and memory, so the chat gets better over time. One `Workspace` class (`src/server/chats/workspace.ts`) serves two scopes; only the root differs.

| Scope | Root (chat has a folder) | Root (no folder) |
|---|---|---|
| `chat` | `<cwd>/.orch/chats/<chat-id>/` | `<orch home>/chats/data/<chat-id>/` |
| `folder` | `<cwd>/.orch/shared/` (all chats of the folder) | none: the folder scope answers 400 |

Layout of a root: `MEMORY.md`, `knowledge/`, `artifacts/`, and for the chat scope `chat.json` (id, title, created, harness, `moved_from`). It is created lazily by the first write or the first agent turn. `<cwd>/.orch/.gitignore` holds `*`, so the repository stays clean. `<cwd>/.orch/chats/index.json` lists the chats of the folder (id, title, updated); it is kept when a chat is created, renamed or moved (only when the index already exists, or when a workspace is created).

- **Agent.** `ChatService.workspaceInstructions` appends a block under 1,000 characters to the prompt of the first turn (per server run) and again when a `MEMORY.md` changed. It is not stored in the visible message. local-llm gets it every turn (no session). The block names both roots (shared first), the rule "write to the chat scope; write to the shared scope only for facts every chat of the folder should know, one short dated line each; never edit another chat's directory", and the project description as project instructions (cut to fit).
- **API** (`workspace.controller.ts`, DTOs in `src/shared/dto/workspace.ts`): `GET /api/chats/{id}/workspace`, `GET|PUT .../workspace/memory`, `GET .../workspace/files/{area}/{name}` (images and text inline, the rest downloads), `POST .../workspace/files/{area}` (multipart or `X-Filename`), `DELETE .../workspace/files/{area}/{name}` (moves to `.trash/`), `GET .../workspace/export` (zip). All take `?scope=chat|folder`. Limits: upload 20 MB, memory 200 KB. Names are bare (no separator, no leading dot); every file is checked to be a regular file inside the area after `realpath`; symbolic links are never read, written or served; an `.orch` link that leaves the folder is refused.
- **Move.** A chat that moves to another folder keeps its old workspace where it was; the new `chat.json` records `moved_from` and the panel shows a note. Nothing is copied.
- **UI.** A Workspace button in the chat header (also on phones) opens a side sheet (full screen on phones): scope switch (This chat, This folder), tabs Memory (editable, Save), Knowledge (upload) and Artifacts, preview, download, delete to trash, copy folder path and Download workspace (zip).

## Chat settings fold and effort

The harness, profile, model and effort row above the composer is folded into one summary line (`ChatSettings.tsx`, preference `orch.chat.prefs` in `localStorage`, closed by default, global). A badge on the summary shows a picker problem or a failed last reply (red) and a chat warning or an unset harness (amber).

Effort is stored per chat (`chats.effort`, migration adds a nullable column; null is Auto and passes nothing). Mapping, checked with `--help`:

| Harness | Levels | Argument |
|---|---|---|
| claude | low, medium, high, max | `--effort <level>` (the CLI also has `xhigh`) |
| opencode | low, medium, high, max | `-m provider/model#<level>` (variant names depend on the provider; not checked per model) |
| codex | low, medium, high, max | `-c model_reasoning_effort="<level>"` |
| copilot | none offered | the CLI has `--reasoning-effort`, but chat turns go through dispatch.ts, which has no pass-through |
| cursor-agent, pi, aider, goose, kilo, cline, antigravity, local-llm | none | no flag |

`/api/chat-options` lists `efforts` per harness. A change applies from the next turn; switching to a harness without the level clears it. The hub reads a requested effort from the request body (`reasoning_effort`), which opencode and claude set from these arguments, so the hub needed no change. Not done: showing `selected_effort` from `/api/smart-auto/history` in the message footer (the history is keyed by a salted worker hash the dashboard cannot derive).
