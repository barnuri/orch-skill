import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Single-writer lock for the sandbox update: one live process owns it; a dead owner's file is taken over. */
export class UpdateOwnerLock {
  private readonly id = randomUUID();
  constructor(private readonly path: string) {}

  private alive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  }

  acquire(): boolean {
    mkdirSync(dirname(this.path), { recursive: true });
    const body = JSON.stringify({ pid: process.pid, id: this.id });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { writeFileSync(this.path, body, { flag: "wx" }); return true; } catch { /* exists */ }
      try {
        const cur = JSON.parse(readFileSync(this.path, "utf8")) as { pid?: number; id?: string };
        if (cur.id === this.id) return true;
        if (typeof cur.pid === "number" && this.alive(cur.pid)) return false;
      } catch { /* unreadable: treat as stale */ }
      try { unlinkSync(this.path); } catch { /* raced */ }
    }
    return false;
  }

  release(): void {
    try {
      const cur = JSON.parse(readFileSync(this.path, "utf8")) as { id?: string };
      if (cur.id === this.id) unlinkSync(this.path);
    } catch { /* gone */ }
  }
}
