# Session overview facts

`overview.json` uses schema version `1`. Consumers ignore unknown fields. This boundary never accepts or renders node identifiers, node lists, or node-specific usage.

Required fields: `schemaVersion`, `id`, `title`, and `status`.

Optional fields:

- `description`, `startedAt`, `finishedAt`, and `generatedAt` are nullable ISO-8601 strings.
- `usage` contains nullable numeric `usd` and `tokens`, plus `models` entries with `name`, nullable `usd`, and nullable `tokens`.
- `repos` contains `name`, optional `path`, `defaultBranch`, repo usage, `commits`, and `pullRequests`.
- Each commit contains `sha`, `subject`, and optional `at` and `url`.
- Each pull request contains `url` and optional `number`, `title`, `state`, `ci`, and `deploy`.
- `skills` contains `{ "name": "code-gen", "loads": 2 }`. The count is the number of recorded skill-load events in the session. Orch collectors may count one normalized read of each skill from each job log as a legacy fallback.
- `waiting` contains blocked work labels and reasons. `stalled` also permits an ISO-8601 `since` value.
- `timeline` entries contain `kind`, ISO-8601 `at`, `title`, and optional `detail` and `repo`.
- `questions` contains `question`, optional `answer`, and optional ISO-8601 `askedAt` and `answeredAt` values.

Usage comes from harness cost records and bound session totals. It is reported, not estimated. The model split uses harness-reported per-model cost slices. Unknown cost or token values remain `null`.

The summary is deterministic. Its headline starts with the normalized session status, then reports merged PRs, open PRs, failing PRs, and unanswered questions. It adds default-branch commits when PR evidence provides only merged delivery. Attention takes at most three items in this priority order: failing checks, open PRs waiting for review or merge, unanswered questions, then stalled or waiting work. Repository item links use PR URLs; session item links use stable section anchors. The summary exposes no node identifiers or node-level data.
