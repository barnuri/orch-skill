import { describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freehandTrust, freehandTrustRoot } from "../../core/adapters/freehand.ts";

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "fh-trust-")));
  const orch = join(home, ".harness-orch");
  const wt = join(orch, "worktrees", "n1");
  mkdirSync(join(wt, "sub"), { recursive: true });
  Bun.spawnSync(["git", "init", "-q", wt]);
  const fh = join(home, ".freehand");
  mkdirSync(fh);
  const env = { HOME: home, HARNESS_ORCH_HOME: orch, ORCH_NODE_ID: "n1", FREEHAND_HOME: fh };
  return { home, orch, wt, fh, env };
}
const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));

describe("freehand trust", () => {
  test("trusts the node git root, keeps other keys, idempotent", () => {
    const { wt, fh, env } = setup();
    writeFileSync(join(fh, "config.json"), JSON.stringify({ theme: "dark", projects: { "/x": "untrusted" }, hooks: { a: 1 } }));
    expect(freehandTrust(join(wt, "sub"), env)).toContain(`trusted ${wt}`);
    expect(read(join(fh, "config.json"))).toEqual({ theme: "dark", projects: { "/x": "untrusted", [wt]: "trusted" }, hooks: { a: 1 } });
    expect(freehandTrust(wt, env)).toBeNull();
  });
  test("writes through a symlinked config.json and keeps the link", () => {
    const { home, wt, fh, env } = setup();
    const real = join(home, "real-config.json");
    writeFileSync(real, JSON.stringify({ model: "m" }));
    symlinkSync(real, join(fh, "config.json"));
    freehandTrust(wt, env);
    expect(lstatSync(join(fh, "config.json")).isSymbolicLink()).toBe(true);
    expect(read(real)).toEqual({ model: "m", projects: { [wt]: "trusted" } });
  });
  test("creates config.json when missing", () => {
    const { wt, fh, env } = setup();
    freehandTrust(wt, env);
    expect(read(join(fh, "config.json"))).toEqual({ projects: { [wt]: "trusted" } });
  });
  test("skips folders orch did not create, and non-node runs", () => {
    const { home, wt, env } = setup();
    const other = join(home, "repo");
    mkdirSync(other);
    Bun.spawnSync(["git", "init", "-q", other]);
    expect(freehandTrustRoot(other, env)).toBeNull();
    expect(freehandTrustRoot(wt, { ...env, ORCH_NODE_ID: "" })).toBeNull();
    expect(freehandTrustRoot(join(home, ".harness-orch"), env)).toBeNull();
  });
  test("leaves an invalid config.json unchanged", () => {
    const { wt, fh, env } = setup();
    writeFileSync(join(fh, "config.json"), "{bad");
    expect(freehandTrust(wt, env)).toContain("could not trust");
    expect(readFileSync(join(fh, "config.json"), "utf8")).toBe("{bad");
  });
  test("concurrent runs keep every root", async () => {
    const { orch, fh, env } = setup();
    const roots = [1, 2, 3, 4, 5, 6].map((i) => { const d = join(orch, "w", String(i)); mkdirSync(d, { recursive: true }); Bun.spawnSync(["git", "init", "-q", d]); return d; });
    await Promise.all(roots.map((r) => Promise.resolve().then(() => freehandTrust(r, env))));
    const p = read(join(fh, "config.json")).projects;
    for (const r of roots) expect(p[r]).toBe("trusted");
  });
});
