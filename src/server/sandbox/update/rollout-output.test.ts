import { describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ownerPaths } from "./owner-paths";
import { rolloutOutput } from "./rollout-output";
import { UpdateOwnerLock } from "./update-owner-lock";

describe("rollout child exit barrier", () => {
  for (const mode of ["stack stdout", "installer stderr", "broken pipe"] as const) {
    test(`${mode}: drain both pipes and hold the lease until controlled exit`, async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), "exit-barrier-")));
      const paths = ownerPaths(home, "win32", join(home, "common", "owner.lock"), home);
      const owner = new UpdateOwnerLock(paths);
      const observer = new UpdateOwnerLock(paths);
      expect(owner.acquire()).toBe(true);
      const exit = Promise.withResolvers<number>();
      const failure = new Error("output failed");
      const drained = new Set<string>();
      const pipe = (name: string): ReadableStream<Uint8Array> => {
        let remaining = 8;
        return new ReadableStream({
          pull(controller) {
            if (mode === "broken pipe" && name === "stderr") {
              controller.error(failure);
            } else if (remaining-- > 0) {
              controller.enqueue(new TextEncoder().encode(`${name}\n`));
            } else {
              drained.add(name);
              controller.close();
            }
          },
        });
      };
      const fail = (): never => { throw failure; };
      const proc = { stdout: pipe("stdout"), stderr: pipe("stderr"), exited: exit.promise };
      const result = rolloutOutput(proc, mode === "stack stdout" ? fail : () => {}, mode === "installer stderr" ? fail : undefined)
        .finally(() => owner.release()).catch((error: unknown) => error);
      try {
        await Bun.sleep(1); // Let the stream jobs finish without resolving proc.exited.
        expect(drained.has("stdout")).toBe(true);
        if (mode !== "broken pipe") { expect(drained.has("stderr")).toBe(true); }
        expect(observer.inspect().state).toBe("live");
      } finally {
        exit.resolve(0);
      }
      expect(await result).toBe(failure);
      expect(observer.inspect().state).toBe("free");
    });
  }
});
