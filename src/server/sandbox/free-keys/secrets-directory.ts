import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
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

  /** The file names in the directory, or none when it does not exist yet. */
  names(): string[] {
    return existsSync(this.dir) ? readdirSync(this.dir).filter((name) => !name.startsWith(".")) : [];
  }

  read(name: string): string | null {
    const path = join(this.dir, name);
    return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
  }

  /** When the file was last written, in ms since the epoch, or null when it does not exist. */
  modifiedMs(name: string): number | null {
    const path = join(this.dir, name);
    return existsSync(path) ? statSync(path).mtimeMs : null;
  }

  remove(name: string): void {
    const path = join(this.dir, name);
    if (existsSync(path)) unlinkSync(path);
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
