/**
 * Argv of the opt-in external worker agents (sandbox only, signed in by the owner).
 * Kiro: `kiro-cli chat --no-interactive` is the documented headless mode (kiro.dev/docs/cli/headless,
 * read 2026-12-15). `--trust-all-tools` lets it edit inside the cloned workspace; text output because
 * the stream-json schema is unverified here. Devin: `devin -p` with a workspace-trust bypass and
 * `--permission-mode dangerous`, only inside the sandbox pod (docs.devin.ai/cli/reference/commands).
 * CCode: `ccode -p` is the documented headless mode (ccode.si/docs/headless, read 2026-12-28). Without
 * `--mode bypassPermissions` it refuses shell commands headless.
 * None takes `--model`: the free plan or the CLI's settings pick the model.
 */
export function kiroArgv(prompt: string): string[] {
  return ["chat", "--no-interactive", "--trust-all-tools", prompt];
}

export function devinArgv(prompt: string): string[] {
  return ["-p", prompt, "--respect-workspace-trust", "false", "--permission-mode", "dangerous"];
}

export function ccodeArgv(prompt: string): string[] {
  return ["-p", prompt, "--output-format", "text", "--mode", "bypassPermissions"];
}

/** cursor-agent headless flags for the sandbox: no prompts for commands, workspace trusted. */
export function cursorHeadlessFlags(): string[] {
  return ["--force", "--trust"];
}
