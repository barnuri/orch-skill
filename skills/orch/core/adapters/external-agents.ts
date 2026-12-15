/**
 * Argv of the opt-in external worker agents (sandbox only, signed in by the owner).
 * Kiro: `kiro-cli chat --no-interactive` is the documented headless mode (kiro.dev/docs/cli/headless,
 * read 2026-12-15). `--trust-all-tools` lets it edit inside the cloned workspace; text output because
 * the stream-json schema is unverified here. Devin: `devin -p` with a workspace-trust bypass and
 * `--permission-mode dangerous`, only inside the sandbox pod (docs.devin.ai/cli/reference/commands).
 * Neither takes `--model`: the free plans pick the model.
 */
export function kiroArgv(prompt: string): string[] {
  return ["chat", "--no-interactive", "--trust-all-tools", prompt];
}

export function devinArgv(prompt: string): string[] {
  return ["-p", prompt, "--respect-workspace-trust", "false", "--permission-mode", "dangerous"];
}

/** cursor-agent headless flags for the sandbox: no prompts for commands, workspace trusted. */
export function cursorHeadlessFlags(): string[] {
  return ["--force", "--trust"];
}
