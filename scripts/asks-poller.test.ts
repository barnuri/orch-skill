import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollOnce, type Ask } from "./lib/asks-poller.ts";

const mk = (n: number): Ask[] => Array.from({ length: n }, (_, i) => ({ key: `k${i}`, title: `t${i}` }));
function opts(asks: Ask[], sent: string[], fail = false) {
  const dir = mkdtempSync(join(tmpdir(), "asks-"));
  return { url: "x", statePath: join(dir, "s.json"), perTick: 5, keep: 100, fetchAsks: async () => asks, send: async (t: string) => { if (fail) throw new Error("down"); sent.push(t); } };
}
test("dedupes across polls", async () => {
  const sent: string[] = []; const o = opts(mk(2), sent);
  expect((await pollOnce(o)).sent).toBe(2);
  expect((await pollOnce(o)).sent).toBe(0);
  expect(sent.length).toBe(1);
});
test("caps per tick and does not flood later", async () => {
  const sent: string[] = []; const o = opts(mk(8), sent);
  const r = await pollOnce(o);
  expect(r).toEqual({ fetched: 8, sent: 5, suppressed: 3 });
  expect(sent[0]).toContain("+3 more");
  expect((await pollOnce(o)).sent).toBe(0);
});
test("failed send retries", async () => {
  const sent: string[] = []; const o = opts(mk(1), sent, true);
  await expect(pollOnce(o)).rejects.toThrow();
  o.send = async (t) => { sent.push(t); };
  expect((await pollOnce(o)).sent).toBe(1);
});
