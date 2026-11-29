import { test, expect } from "bun:test";
import { orch, seedHome, opencodeFixture, ndjson, autoCleanup } from "../helpers";
autoCleanup();

// `node activity --before <seq>` pages back through the owner session, so the dashboard can show the full history.
test("node activity --limit and --before page through the whole session", async () => {
  const fx = await opencodeFixture();
  const { Database } = await import("bun:sqlite");
  const d = new Database(fx.db);
  d.run("create table session_message (id text, session_id text, seq integer, type text, data text, time_created integer)");
  const ins = d.prepare("insert into session_message (id, session_id, seq, type, data, time_created) values (?,?,?,?,?,?)");
  for (let i = 1; i <= 45; i++) ins.run(`msg_${i}`, "ses_busy1", i, "assistant", JSON.stringify({ role: "assistant" }), 1_700_000_000_000 + i);
  d.close();
  const home = seedHome();
  const o = orch(home, fx.env);
  const R = o("run", "start", "paging").out.trim();
  o.in(ndjson([{ op: "add", id: "n1", label: "n1" }, { op: "update", id: "n1", status: "running", owner: "ses_busy1" }]), "node", "batch", R);
  const seqs = (...args: string[]) => (JSON.parse(o("node", "activity", R, "n1", ...args).out).data as { seq: number }[]).map((m) => m.seq);
  expect(seqs()).toEqual(Array.from({ length: 20 }, (_, i) => 45 - i));
  expect(seqs("--limit", "21").length).toBe(21);
  expect(seqs("--limit", "5", "--before", "26")).toEqual([25, 24, 23, 22, 21]);
  expect(seqs("--limit", "50", "--before", "3")).toEqual([2, 1]);
  expect(seqs("--before", "1")).toEqual([]);
  expect(o("node", "activity", R, "n1", "--before", "x").rc).toBe(2);
});
