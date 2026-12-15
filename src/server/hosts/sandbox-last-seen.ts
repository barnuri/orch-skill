import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** When each sandbox host last answered, by host id (epoch ms). Server-written, like the schedule claim files. */
export interface SandboxLastSeen {
  get(hostId: string): number | null;
  set(hostId: string, at: number): void;
}

export class MemoryLastSeen implements SandboxLastSeen {
  private readonly seen = new Map<string, number>();
  get(hostId: string): number | null {
    return this.seen.get(hostId) ?? null;
  }
  set(hostId: string, at: number): void {
    this.seen.set(hostId, at);
  }
}

/** Keeps the times in `<home>/hosts-sandbox-last-seen.json`, so a server restart does not forget a host that was up. */
export class FileLastSeen implements SandboxLastSeen {
  private readonly file: string;
  private readonly seen = new Map<string, number>();

  constructor(home: string) {
    this.file = join(home, "hosts-sandbox-last-seen.json");
    try {
      if (!existsSync(this.file)) return;
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, unknown>;
      for (const [id, at] of Object.entries(parsed)) if (typeof at === "number" && Number.isFinite(at)) this.seen.set(id, at);
    } catch {
      this.seen.clear();
    }
  }

  get(hostId: string): number | null {
    return this.seen.get(hostId) ?? null;
  }

  set(hostId: string, at: number): void {
    this.seen.set(hostId, at);
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.seen)));
      renameSync(tmp, this.file);
    } catch {
      // The in-memory value still serves this process.
    }
  }
}
