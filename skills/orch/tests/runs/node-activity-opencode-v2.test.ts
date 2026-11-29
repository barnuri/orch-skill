import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import { orch, seedHome, editJson, opencodeFixture, ndjson, autoCleanup } from "../helpers";
autoCleanup();

// opencode v2 keeps message parts in session_part (session_message.data.content is []), and a dispatched
// opencode node's own session is the bound owner_id, not the job id in `owner`. `node activity` must return both.
function seedV2(db: string, session: string): void {
  const d = new Database(db);
  d.run("create table session_message (id text primary key, session_id text, type text, seq integer, time_created integer, time_updated integer, data text)");
  d.run("create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text, primary key (message_id, ordinal))");
  const msg = d.prepare("insert into session_message values (?,?,?,?,?,?,?)");
  const part = d.prepare("insert into session_part values (?,?,?,?,?,?,?,?)");
  msg.run("msg_u", session, "user", 1, 1_700_000_000_000, 1_700_000_000_000, JSON.stringify({ text: "List the files" }));
  msg.run("msg_a", session, "assistant", 2, 1_700_000_001_000, 1_700_000_001_000, JSON.stringify({ content: [], finish: "tool-calls" }));
  part.run("msg_a", session, 0, "reasoning", null, 1, 1, JSON.stringify({ type: "reasoning", text: "I should run ls." }));
  part.run("msg_a", session, 1, "tool", "call_1", 1, 1, JSON.stringify({ type: "tool", id: "call_1", name: "shell", state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "a.ts\nb.ts" }] } }));
  part.run("msg_a", session, 2, "text", null, 1, 1, JSON.stringify({ type: "text", text: "**Two** files." }));
  msg.run("msg_i", session, "idle", 3, 1_700_000_002_000, 1_700_000_002_000, JSON.stringify({ outcome: "succeeded" }));
  d.close();
}

test("node activity attaches session_part rows and reads a job node's bound opencode session", async () => {
  const fx = await opencodeFixture();
  seedV2(fx.db, "ses_busy1");
  const home = seedHome();
  const o = orch(home, fx.env);
  const R = o("run", "start", "v2 parts").out.trim();
  const job = "20261129130612-ses_parentXXXX-1-1";
  mkdirSync(join(home, "jobs", job), { recursive: true });
  o.in(ndjson([{ op: "add", id: "n1", label: "n1" }, { op: "update", id: "n1", status: "running", owner: job }]), "node", "batch", R);
  // Before binding, the owner is a job: no checkable session.
  expect(o("node", "activity", R, "n1").rc).toBe(4);
  editJson(join(home, "runs", R, "state.json"), (s) => {
    Object.assign(s.nodes.find((n: any) => n.id === "n1"), { job_id: job, owner_kind: "session", owner_id: "ses_busy1", owner_bind: "job" });
  });
  const res = o("node", "activity", R, "n1");
  expect(res.rc).toBe(0);
  const data = JSON.parse(res.out).data as any[];
  expect(data.map((m) => m.id)).toEqual(["msg_i", "msg_a", "msg_u"]);
  const a = data.find((m) => m.id === "msg_a");
  expect(a.content.map((p: any) => p.type)).toEqual(["reasoning", "tool", "text"]);
  expect(a.content[1].state.content[0].text).toBe("a.ts\nb.ts");
  expect(data.find((m) => m.id === "msg_u").text).toBe("List the files");
});
