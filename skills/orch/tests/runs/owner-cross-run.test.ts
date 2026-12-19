// A session started under another harness session must not bind to this run's node (cross-run token leak).
import { test, expect } from "bun:test";
import { seedHome, orch, autoCleanup, nodeOf } from "../helpers";
autoCleanup();

test("an index child of another parent session is not bound to this run's node", () => {
  const home = seedHome();
  const o = orch(home, { ORCH_OPENCODE_DB: "/nonexistent/opencode.db", ORCH_OWNER_CACHE_SECS: "0", ORCH_OWNER_BIND_SECS: "0", ORCH_UNOWNED_SECS: "0", OPENCODE_SESSION_ID: "ses_mine" });
  const R = o("run", "start", "cross").out.trim();
  o("node", "add", R, "n1", "Build the thing");
  o("node", "update", R, "n1", "running", "--owner", "agent (spawned)");
  o("node", "bind-owners", "--run", R);
  expect(nodeOf(home, R, "n1").owner_id ?? "").not.toMatch(/ses_other/);
});
