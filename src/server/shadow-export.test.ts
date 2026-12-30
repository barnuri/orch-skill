import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { ChatStore } from "./chats/store";
import { orchShadow } from "./shadow-export";
import { TempHome } from "./test-support/temp-home";

test("restored run, node, schedule and chat versions change without exposing content", () => {
  const home = TempHome.create();
  try {
    const chats = new ChatStore(home.resolve("chats.db"));
    chats.createChat({ title: "private", harness: "h", profile: "p" });
    chats.close();
    const run = { run_id: "private", status: "running", nodes: [{ id: "private", status: "done" }] };
    const path = "runs/private/state.json";
    home.write(path, JSON.stringify(run));
    home.write("schedules/private/schedule.json", JSON.stringify({ id: "private", enabled: true }));
    const before = orchShadow(home.path);
    expect(before.map(r => r.kind)).toEqual(["chats", "node", "run", "schedule", "schema"]);
    expect(JSON.stringify(before)).not.toContain("private");
    expect(orchShadow(home.path)).toEqual(before);
    home.write(path, JSON.stringify({ ...run, paused: true }));
    expect(orchShadow(home.path)[2]?.version).not.toBe(before[2]?.version);
    home.write(path, JSON.stringify({ ...run, status: "future" }));
    expect(() => orchShadow(home.path)).toThrow("Unknown");
    home.write(path, JSON.stringify({ ...run, nodes: [...run.nodes, ...run.nodes] }));
    expect(() => orchShadow(home.path)).toThrow("Duplicate");
  } finally { home.dispose(); }
});

test("missing or old chat database is never created or migrated", () => {
  const home = TempHome.create();
  try {
    expect(() => orchShadow(home.path)).toThrow();
    expect(Bun.file(home.resolve("chats.db")).size).toBe(0);
    const db = new Database(home.resolve("chats.db"));
    db.exec("CREATE TABLE schema_migrations(version INTEGER)");
    expect(() => orchShadow(home.path)).toThrow("Incompatible");
    expect(db.query("SELECT * FROM schema_migrations").all()).toEqual([]);
    db.close();
  } finally { home.dispose(); }
});
