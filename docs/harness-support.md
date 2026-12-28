# Harness support (orch)

Status of every harness in `stack.md` section 1.2. Sources were read on 2026-12-15. "Hub" means the harness can use the llm-hub gateway; the llm-hub side is in llm-hub `docs/harnesses.md`.
Adapter code: `skills/orch/core/adapters/`. Flags that grant edit rights (`--dangerously-allow-all`, `--yolo`) are never baked in: put them in a profile in a sandbox.

| Harness | orch id | Status | Headless call | Resume | Hub route |
|---|---|---|---|---|---|
| Amp | `amp` | supported (native) | `amp -x --stream-json` | `amp threads continue <T-id>` | none. Talks to the Amp server only (`AMP_API_KEY`, `amp login`). |
| Grok Build | `grok` | supported | `grok -p --output-format json` | `-r <id>` | yes, inline `GROK_CONFIG` overlay |
| DeepSeek Harness | `dsh` | supported | `dsh --profile headless --json` | `--session-id` | yes, `DEEPSEEK_BASE_URL` and `DEEPSEEK_API_KEY`. No `--model` flag. |
| Cursor | `cursor-agent` | supported (existing) | `cursor-agent -p` | yes | none. Custom API keys exist only for named vendors in the IDE (cursor.com/docs/settings/api-keys), with no base URL setting. |
| Gemini CLI | `gemini` | supported (native) | `gemini -p --output-format json` | no | none. Only the Gemini API shape (`GOOGLE_GEMINI_BASE_URL`), and the hub has no `/v1beta` route. |
| Antigravity | `antigravity` | supported (existing) | `agy -p --output-format json` | no | none. No custom endpoint documented. |
| Kiro CLI | `kiro` | supported (existing) | see `external-agents.ts` | no | none |
| Devin | `devin` | supported (existing) | `devin -p` | no | none |
| CCode | `ccode` | supported | `ccode -p --mode bypassPermissions` | no | none. A Free key works only inside the CCode app. |
| Factory Droid | `droid` | supported | `droid exec -o json --auto high` | `-s <id>` | yes, `customModels` in `~/.factory/settings.json` |
| Qwen Code | `qwen` | supported | `qwen -p --output-format json -y` | `--resume <id>` | yes, `OPENAI_*` env |
| Kimi Code | `kimi` | supported | `kimi -p --output-format stream-json` | `-S <id>` | yes, `KIMI_MODEL_*` env |
| Crush | `crush` | supported | `crush run -q -y` | `-s <id>` | partly: config file only (no inline env) |
| Hermes | `hermes` | supported | `hermes chat -q --oneshot --yolo` | `--resume <id>` | partly: `~/.hermes/config.yaml` only |
| Junie CLI | `junie` | partly | `junie --task --trust-project` | `--session-id` | partly: model profile file. Needs a JetBrains auth option too (unverified without it). |
| mini-swe-agent | `mini` | supported | `mini -t -y` | none | yes, litellm env (`OPENAI_API_BASE` unverified in mini docs) |
| OpenHands | `openhands` | partly | `openhands --headless --json` | `--resume` | yes, `LLM_*` with `--override-with-envs`. Upstream says the CLI is no longer maintained. |
| Auggie | `auggie` | partly | `auggie --print` | `--session` | none found. Augment account only. |
| Letta Code | `letta` | partly | `letta -p --output-format json --yolo` | `--conversation` | unverified: local backend takes OpenAI-compatible endpoints, config path not documented |
| Roo Code CLI | `roo` | partly | `roo --print --output-format json` | none documented | none. Fixed provider list. |
| Terminus-2 | none | not supportable in orch | `harbor run -a terminus-2` | none | A benchmark runner that needs Docker and a dataset, not a coding agent CLI for a task prompt. |
| Warp (Oz CLI) | none | not supportable yet | `oz agent run --prompt` | unverified | none. Exit codes, approval flag and output shape are undocumented. |
| Muse Code | none | not supportable yet | unverified | unverified | none found. Headless flags are not in the docs read. |

"partly" means the adapter runs the CLI headless with its native login, but one of: the output shape, the resume flag or the custom endpoint is unverified or missing. Nothing was run against a real binary on this Mac. Live proof runs on the Windows PC sandbox.

## Sources (read 2026-12-15)
- Amp: ampcode.com/docs/cli/execute-mode, /streaming-json
- Grok Build: github.com/xai-org/grok-build, docs 11-custom-models.md, 14-headless-mode.md
- DeepSeek Harness: github.com/deepseek-ai/deepseek-harness, docs/cli-help.md, docs/user/guide/providers.md
- Cursor: cursor.com/docs/settings/api-keys
- Droid: docs.factory.ai/cli/droid-exec/overview, /cli/configuration/byok
- Qwen Code: github.com/QwenLM/qwen-code docs/users/features/headless.md, configuration/model-providers.md
- Kimi Code: github.com/MoonshotAI/kimi-code docs/en/reference/kimi-command.md, configuration/env-vars.md
- Crush: github.com/charmbracelet/crush internal/cmd/run.go
- Junie: junie.jetbrains.com/docs/junie-headless.html, /custom-llm-models.html
- Auggie: docs.augmentcode.com/cli/reference
- OpenHands: docs.openhands.dev/openhands/usage/cli/headless.md
- Roo: github.com/RooCodeInc/Roo-Code apps/cli/README.md, src/types/types.ts
- mini-swe-agent: github.com/SWE-agent/mini-swe-agent docs/usage/mini.md, models/local_models.md
- Warp: docs.warp.dev/agents/cli/oz-cli
- Letta: docs.letta.com/platform/cli/headless
- Hermes: hermes-agent.nousresearch.com/docs/reference/cli-commands, /integrations/providers
- Muse Code: dev.meta.ai/docs/muse-code
