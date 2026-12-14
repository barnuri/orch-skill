# Agent sandbox integration

Orch can run as the dashboard and worker coordinator for an external agent dispatcher. The dispatcher owns task intake, secrets and GitHub operations. Orch owns runs, chats, profile selection, worker dispatch and observable state.

## Worker runtime

The root `Dockerfile` builds the headless serve image (port 6724, `orch serve --host 0.0.0.0`). Build and run steps: [README.md](../../../README.md#serve-container-image).

`local` is the default worker runtime. Set `ORCH_WORKER_RUNTIME=k8s-job` to pass the complete `SpawnJob` to an external Kubernetes Job spawner through `setK8sJobSpawner(...)`.

- A node dispatch keeps the selected profile, prompt, environment, model and run metadata in one job object.
- `k8s-job` fails with exit code 2 when the embedding process does not install an external spawner hook.
- Orch does not create the Kubernetes Job itself. The dispatcher or embedding process installs the spawner and owns the Job lifecycle.

## External task intake

`POST /api/intake` creates either a chat or a run and returns its dashboard URL. Authentication and the normal host policy apply to this route.

Every request carries `issue`, `repo`, `trace_id`, optional `source`, and optional `data_policy` (`no-train` or `may-train`).

A chat request also supplies `title`, `prompt`, `harness`, `profile`, optional `project_id`, `model_id`, `cwd`, `subfolder` and `effort`. A run request supplies `title`, `prompt`, and optional stable `id`.

The server preserves the task metadata with the created resource. Run intake does not replace the dispatcher's trusted-input or credential checks. The external boundary owns those checks.

## Routing and data policy

Use `profile pick --policy free-only` to select only profiles marked `free: true` or `cost: free`.

- `--learn` restricts learned selection to free profiles and uses Thompson sampling over measured success, failure and partial outcomes.
- `--data-policy no-train` excludes a harness-native `may-train` source. A hub route remains eligible because orch forwards the task policy to llm-hub.
- A run or node `data_policy` becomes `ORCH_TASK_DATA_POLICY`. Hub routes send it as `X-LLM-Hub-Data-Policy`. The header is a routing input, not a global permission block.
- `routing_policy` can be attached to a run or node. `run advance` applies it when it chooses a profile automatically.

The profile fields `route` (`hub` or `native`), `source`, `data_policy`, `free` and `cost` are routing metadata. They do not grant model access and do not store credentials.

## Health sources and harness login

`GET /api/health/dashboard` combines dashboard, harness, llm-hub provider quota and external endpoint health. Manage external sources through `GET`, `POST`, `PATCH /api/health/sources`, and `DELETE /api/health/sources/{id}`.

A source stores an endpoint and named environment variables for request headers. Orch resolves secret values at probe time. The registry and API never return or persist header values.

Harness login is a separate short-lived Kubernetes Job flow:

1. `POST /api/harnesses/login` starts `<harness> login` with `harness-logins/<harness>` mounted read-write.
2. `GET /api/harnesses/login/{id}` returns the current state and output.
3. `GET /api/harnesses/login/{id}/events` streams output and state with SSE.
4. `POST /api/harnesses/login/{id}/stop` stops and removes the Job.

The Job stops after login succeeds or after its ten-minute timeout. These endpoints support Kubernetes operations. Unit tests do not simulate a real cluster login.

## Outcomes and lessons

`POST /api/learning/outcomes` records an external measured outcome in `memory.json` through `dispatch.ts`. The same evidence feeds learned `profile pick`.

Orch stores repository lessons in `lessons.json`:

- `GET /api/learning/lessons?repo=...` lists them.
- `POST /api/learning/lessons` creates an evidence-backed lesson. New lessons apply by default.
- `POST /api/learning/lessons/{id}/apply` activates a lesson.
- `POST /api/learning/lessons/{id}/revert` deactivates it while keeping its evidence and history.

The CLI equivalents are `lessons list`, `lessons add`, `lessons apply` and `lessons revert`.

## GitHub connector boundaries

The dashboard uses a fine-grained personal access token as the recommended GitHub access mode. Token validation is request-scoped. The server never saves or returns the token. It reports the account, visible repositories, endpoint permissions, and extra permissions. Orch validates the submitted token directly because dispatcher `/status` reports only its stored-token health. GitHub does not expose fine-grained PAT write grants. Orch marks Contents, Issues, and Pull requests write access as unverified until the owner confirms those grants in GitHub token settings.

GitHub App setup remains an advanced explicit mode. The GitHub server modules build an App manifest and exchange the manifest code. They also perform the user OAuth or device flow, list installation repositories, and check rulesets. App credentials stay in protected server state. The dashboard cannot read them.

GitHub has no permission that allows branch pushes and pull request creation while blocking merges. The agent-sandbox dispatcher never calls merge operations. The dispatcher also pushes only `agent/<issue>-<slug>` branches and rejects workflow-file changes before push. A person merges pull requests.

The generated repository ruleset requires pull requests and resolved review threads. It blocks deletion and non-fast-forward updates. It has no bypass actor and does not merge pull requests. The `owner-gate` approval environment and automatic merge flow are not part of the connector. Ruleset creation is optional where the repository plan and GitHub endpoint support it. Consumers apply the generated `ghx` commands with suitable host credentials.

## Updating the sandbox stack

`GET /api/sandbox/update/status` and `POST /api/sandbox/update` (owner only, others get 404) drive the Update button of the Agent Sandbox host. `StackUpdateRunner` (`src/server/sandbox/update/`) runs `bun scripts/update-stack.ts plan|apply` from the installer checkout `~/.agent-sandbox/repo` (fast-forwarded to origin/master first). The orch dir is this server's repo, the llm-hub dir is `ORCH_SANDBOX_LLM_HUB_DIR` or `~/sandbox/private/llm-hub`. The script compares each image's source sha with origin/master, rebuilds only the images that are behind, loads them with `minikube image load`, runs `helm upgrade`, waits for the rollout and runs `helm rollback` on failure. A running worker Job blocks it unless the request sets `confirmRunningTasks`. State and history are in `<home>/sandbox-update/` (`state.json`, `history.jsonl`).
