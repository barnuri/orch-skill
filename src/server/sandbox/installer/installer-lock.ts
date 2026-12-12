import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * One install at a time, across server restarts. The lock file holds the pid of its owner. A file
 * whose owner is gone (or is this process while nothing here holds it) is stale and is taken over.
 */
export class InstallerLock {
  private held = false;

  constructor(private readonly file: string) {}

  /** Returns true when this call took the lock. */
  acquire(): boolean {
    if (this.held) return false;
    mkdirSync(dirname(this.file), { recursive: true });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        writeFileSync(this.file, String(process.pid), { flag: "wx" });
        this.held = true;
        return true;
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (this.ownerAlive()) return false;
        rmSync(this.file, { force: true });
      }
    }
    return false;
  }

  release(): void {
    if (!this.held) return;
    this.held = false;
    rmSync(this.file, { force: true });
  }

  private ownerAlive(): boolean {
    const pid = Number.parseInt(readFileSync(this.file, "utf8"), 10);
    return Number.isInteger(pid) && pid !== process.pid && alive(pid);
  }
}
