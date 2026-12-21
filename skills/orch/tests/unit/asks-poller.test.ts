import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatAsk, pickNew, poll } from "../../../../scripts/asks-poller.ts";

test("pickNew dedupes by id+key and caps", () => {
  const asks = [1, 2, 3, 4].map((n) => ({ id: `f${n}`, key: "k" }));
  expect(pickNew(asks, { f1: "f1|k" }, 2)).toEqual({ send: [asks[1], asks[2]], held: 1 });
});

test("poll sends once, then nothing; failed send stays unseen", async () => {
  process.env.HARNESS_ORCH_HOME = mkdtempSync(join(tmpdir(), "ap-"));
  const srv = Bun.serve({ port: 0, fetch: () => Response.json({ asks: [{ id: "a", key: "1", title: "T", reason: "R" }] }) });
  const url = `http://127.0.0.1:${srv.port}/`;
  const got: string[] = [];
  expect((await poll({ url, run: "r", cap: 3, dryRun: false, send: async () => false })).sent).toBe(0);
  expect((await poll({ url, run: "r", cap: 3, dryRun: false, send: async (_r, t) => (got.push(t), true) })).sent).toBe(1);
  expect((await poll({ url, run: "r", cap: 3, dryRun: false, send: async (_r, t) => (got.push(t), true) })).sent).toBe(0);
  expect(got).toEqual([formatAsk({ id: "a", key: "1", title: "T", reason: "R" })]);
  srv.stop();
});

test("unreachable source reports an error", async () => {
  expect((await poll({ url: "http://127.0.0.1:1/", cap: 1, dryRun: true })).error).toBeTruthy();
});
