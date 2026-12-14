import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SECRETS_DIR_ENV = "ORCH_SANDBOX_SECRETS_DIR";

/** `~/.agent-sandbox/secrets` (`%USERPROFILE%\.agent-sandbox\secrets` on Windows), unless the environment names another directory. */
export function resolveSecretsDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env[SECRETS_DIR_ENV]?.trim();
  return configured !== undefined && configured !== "" ? configured : join(homedir(), ".agent-sandbox", "secrets");
}

/** The agent-sandbox secrets directory of this host. Every file is written with mode 600 (a no-op on Windows). */
export class SecretsDirectory {
  constructor(readonly dir: string) {}

  has(name: string): boolean {
    return existsSync(join(this.dir, name));
  }

  /** The trimmed content of `<dir>/<name>`, or null when the file does not exist. Only the service reads it, never a response. */
  read(name: string): string | null {
    const target = join(this.dir, name);
    return existsSync(target) ? readFileSync(target, "utf8").trim() : null;
  }

  /** Removes `<dir>/<name>` when it exists. */
  remove(name: string): void {
    const target = join(this.dir, name);
    if (existsSync(target)) unlinkSync(target);
  }

  /** Renames `<dir>/<from>` to `<dir>/<to>`. The mode stays. */
  rename(from: string, to: string): void {
    renameSync(join(this.dir, from), join(this.dir, to));
  }

  /** Writes `value` to `<dir>/<name>` through a temp file with mode 600, so the value is never readable by others. */
  write(name: string, value: string): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const target = join(this.dir, name);
    const temp = join(this.dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
    try {
      writeFileSync(temp, value, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, target);
    } catch (error: unknown) {
      if (existsSync(temp)) unlinkSync(temp);
      throw error;
    }
  }

  /** Runs `use` with the path of a mode-600 temp file holding `value`, then removes the file. */
  withTempFile<T>(value: string, use: (path: string) => Promise<T>): Promise<T> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, `.patch.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(path, value, { mode: 0o600 });
    chmodSync(path, 0o600);
    return use(path).finally(() => {
      if (existsSync(path)) unlinkSync(path);
    });
  }
}
