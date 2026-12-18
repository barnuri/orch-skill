import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { TempHome } from "../test-support/temp-home";
import { startBackground } from "./supervisor";

const FAKE = resolve(import.meta.dir, "fixtures/dying-worker.ts");

async function until(ok: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

test("a supervisor worker that is killed is restarted", async () => {
  const home = TempHome.create();
  const workers: Worker[] = [];
  const OrigWorker = globalThis.Worker;
  globalThis.Worker = class extends OrigWorker {
    constructor(url: string | URL) {
      super(url);
      workers.push(this);
    }
  } as typeof Worker;
  const lines: string[] = [];
  const bg = startBackground(home.path, (l) => lines.push(l), { workerUrl: FAKE, minDelayMs: 10, staleMs: 600_000 });
  try {
    await until(() => workers.length === 1);
    workers[0]!.terminate();
    await until(() => workers.length === 2);
    expect(lines.some((l) => l.includes("restart"))).toBe(true);
  } finally {
    bg.stop();
    globalThis.Worker = OrigWorker;
    home.dispose();
  }
});

test("a supervisor worker with no heartbeat is restarted", async () => {
  const home = TempHome.create();
  let spawns = 0;
  const lines: string[] = [];
  const bg = startBackground(home.path, (l) => lines.push(l), { workerUrl: FAKE, minDelayMs: 10, staleMs: 150, checkMs: 30, onSpawn: (n) => (spawns = n) });
  try {
    await until(() => spawns >= 2);
    expect(lines.some((l) => l.includes("heartbeat stale"))).toBe(true);
  } finally {
    bg.stop();
    home.dispose();
  }
});
