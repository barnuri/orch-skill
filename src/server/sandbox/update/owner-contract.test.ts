import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { UpdateOwnerLock } from "./update-owner-lock";
import { ownerPaths } from "./owner-paths";
import { readReconcilerStatus, reconcilerActive } from "./reconciler-report";

/** Contract with scripts/reconcile-stack.ts: same file and body {pid,id}. */
const mk = () => { const home = mkdtempSync(join(tmpdir(), "own-")); mkdirSync(join(home, "sandbox-update")); return home; };
const lockPath = (h: string) => join(h, "sandbox-update", "owner.lock");
const DEAD = 2 ** 22 - 3;

describe("Windows rollout paths", () => {
  test("fixed common path on Windows only", () => {
    expect(ownerPaths("home", "win32").path).toBe("E:\\agent-sandbox\\sandbox-update\\owner.lock");
    expect(ownerPaths("home", "darwin")).toEqual({ path: lockPath("home") });
    expect(ownerPaths("home", "linux")).toEqual({ path: lockPath("home") });
  });

  test("legacy owner and guard block both readers and writers without migration", () => {
    const home = realpathSync(mk());
    const common = lockPath(join(home, "machine"));
    const owner = new UpdateOwnerLock(ownerPaths(home, "win32", common, home));
    const body = JSON.stringify({ pid: process.pid, id: "old" });
    writeFileSync(lockPath(home), body);
    expect(owner.inspect().state).toBe("ambiguous");
    expect(owner.acquire()).toBe(false);
    expect(readFileSync(lockPath(home), "utf8")).toBe(body);
    expect(existsSync(common)).toBe(false);
    const other = realpathSync(mk());
    writeFileSync(`${lockPath(other)}.reclaim`, "{}");
    expect(new UpdateOwnerLock(ownerPaths(other, "win32", common, other)).acquire()).toBe(false);
  });

  test("a directory junction in the common or legacy path blocks even before mkdir", () => {
    const home = realpathSync(mk());
    const link = join(home, "redirect");
    const target = realpathSync(mkdtempSync(join(tmpdir(), "redirect-")));
    symlinkSync(target, link, "junction");
    const owner = new UpdateOwnerLock(ownerPaths(home, "win32", lockPath(link), home));
    expect(owner.inspect().state).toBe("ambiguous");
    expect(owner.acquire()).toBe(false);
    expect(existsSync(join(target, "sandbox-update"))).toBe(false);
    expect(new UpdateOwnerLock(ownerPaths(link, "win32", lockPath(home), home)).acquire()).toBe(false);
  });

  test("a dead Windows parent may have a live rollout child: never reclaim the shared lock", () => {
    const root = realpathSync(mk());
    const path = lockPath(root);
    const owner = new UpdateOwnerLock(ownerPaths(join(root, "service"), "win32", path, root));
    const body = JSON.stringify({ pid: DEAD, id: "parent", host: hostname() });
    writeFileSync(path, body);
    expect(owner.inspect().state).toBe("ambiguous");
    expect(owner.acquire()).toBe(false);
    expect(owner.diagnostic).toContain("rollout child");
    expect(readFileSync(path, "utf8")).toBe(body);
    expect(existsSync(`${path}.reclaim`)).toBe(false);
  });

  test("a common reclaim guard blocks acquisition even without an owner", () => {
    const root = realpathSync(mk());
    const path = lockPath(root);
    const owner = new UpdateOwnerLock(ownerPaths(join(root, "service"), "win32", path, root));
    writeFileSync(`${path}.reclaim`, "{}");
    expect(owner.inspect().state).toBe("ambiguous");
    expect(owner.acquire()).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  test("the default profile legacy lock blocks a custom home", () => {
    const root = realpathSync(mk());
    const profile = join(root, ".harness-orch");
    mkdirSync(join(profile, "sandbox-update"), { recursive: true });
    writeFileSync(lockPath(profile), "unreadable");
    const owner = new UpdateOwnerLock(ownerPaths(join(root, "custom"), "win32", lockPath(root), root));
    expect(owner.acquire()).toBe(false);
    expect(owner.diagnostic).toContain("Legacy");
  });
});

describe("owner.lock cross-lock contract", () => {
  test("lock path matches the reconciler's <home>/sandbox-update/owner.lock and body has pid+id", () => {
    const h = mk(); const l = new UpdateOwnerLock(lockPath(h));
    expect(l.acquire()).toBe(true);
    const b = JSON.parse(readFileSync(lockPath(h), "utf8"));
    expect(b.pid).toBe(process.pid); expect(typeof b.id).toBe("string");
    l.release(); expect(l.inspect().state).toBe("free");
  });
  test("live reconciler (hostless body, live pid) blocks", () => {
    const h = mk(); writeFileSync(lockPath(h), JSON.stringify({ pid: process.pid, id: "ext" }));
    expect(new UpdateOwnerLock(lockPath(h)).acquire()).toBe(false);
  });
  test("hostless dead pid is ambiguous: no takeover", () => {
    const h = mk(); writeFileSync(lockPath(h), JSON.stringify({ pid: DEAD, id: "ext" }));
    const l = new UpdateOwnerLock(lockPath(h));
    expect(l.inspect().state).toBe("ambiguous"); expect(l.acquire()).toBe(false);
  });
  test("foreign host pid is never taken over", () => {
    const h = mk(); writeFileSync(lockPath(h), JSON.stringify({ pid: DEAD, id: "ext", host: "other" }));
    expect(new UpdateOwnerLock(lockPath(h), "me").acquire()).toBe(false);
  });
  test("corrupt file fails closed", () => {
    const h = mk(); writeFileSync(lockPath(h), "{nope");
    expect(new UpdateOwnerLock(lockPath(h)).acquire()).toBe(false);
  });
  test("same host dead pid is taken over", () => {
    const h = mk(); writeFileSync(lockPath(h), JSON.stringify({ pid: DEAD, id: "ext", host: "me" }));
    expect(new UpdateOwnerLock(lockPath(h), "me").acquire()).toBe(true);
  });
  test("concurrent acquire: one winner", () => {
    const h = mk(); const ls = Array.from({ length: 8 }, () => new UpdateOwnerLock(lockPath(h)));
    expect(ls.filter((l) => l.acquire()).length).toBe(1);
  });
});

describe("reconciler report schema", () => {
  const base = { schemaVersion: 1, enabled: true, result: "in-sync", desired: { worker: "a" }, deployed: { worker: "a" }, drift: [] };
  const put = (h: string, r: unknown) => writeFileSync(join(h, "sandbox-update", "reconciler-report.json"), typeof r === "string" ? r : JSON.stringify(r));
  const now = new Date("2026-12-20T12:00:00Z");
  test("absent / invalid JSON / bad version are not trusted", () => {
    const h = mk();
    expect(readReconcilerStatus(h, now).state).toBe("absent");
    put(h, "{x"); expect(readReconcilerStatus(h, now).state).toBe("error");
    put(h, { ...base, at: now.toISOString(), schemaVersion: 2 }); expect(readReconcilerStatus(h, now).state).toBe("error");
  });
  test("fresh, stale, dry-run, failed", () => {
    const h = mk();
    put(h, { ...base, at: "2026-12-20T11:58:00Z", extra: 1 }); const f = readReconcilerStatus(h, now);
    expect(f.state).toBe("fresh"); expect(f.drift).toEqual([]); expect(reconcilerActive(f)).toBe(true);
    put(h, { ...base, at: "2026-12-20T11:00:00Z" }); const s = readReconcilerStatus(h, now);
    expect(s.state).toBe("stale"); expect(reconcilerActive(s)).toBe(false);
    put(h, { ...base, at: "2026-12-20T11:59:00Z", result: "dry-run" }); const d = readReconcilerStatus(h, now);
    expect(d.state).toBe("dry-run"); expect(reconcilerActive(d)).toBe(false);
    put(h, { ...base, at: "2026-12-20T11:59:00Z", result: "failed", lastFailure: { at: "x", reason: "boom" } });
    expect(readReconcilerStatus(h, now)).toMatchObject({ state: "error", error: "boom" });
    put(h, { ...base, at: "2026-12-20T11:59:00Z", result: "applied", desiredSha: "new", desired: { worker: "new", orch: "same" }, deployed: { worker: "old", orch: "same", extra: "old" }, drift: ["worker: old != new"] });
    expect(readReconcilerStatus(h, now)).toMatchObject({ state: "drift", drift: [{ name: "worker", actual: "old", desired: "new" }, { name: "extra", actual: "old", desired: "absent" }] });
  });
});

describe("owner.lock reclaim guard", () => {
  const mk = () => { const d = mkdtempSync(join(tmpdir(), "olk-")); mkdirSync(join(d, "sandbox-update")); return join(d, "sandbox-update", "owner.lock"); };
  test("a held reclaim guard blocks stale takeover and keeps the stale file", () => {
    const p = mk();
    writeFileSync(p, JSON.stringify({ pid: 999999999, id: "dead", host: hostname() }));
    writeFileSync(`${p}.reclaim`, "{}");
    const l = new UpdateOwnerLock(p);
    expect(l.acquire()).toBe(false);
    expect(l.diagnostic).toContain("reclaim");
    expect(JSON.parse(readFileSync(p, "utf8")).id).toBe("dead");
  });
  test("stale takeover succeeds and removes the guard", () => {
    const p = mk();
    writeFileSync(p, JSON.stringify({ pid: 999999999, id: "dead", host: hostname() }));
    expect(new UpdateOwnerLock(p).acquire()).toBe(true);
    expect(existsSync(`${p}.reclaim`)).toBe(false);
  });
  test("unreadable lock (directory) is ambiguous, never unlinked", () => {
    const p = mk(); mkdirSync(p);
    const l = new UpdateOwnerLock(p);
    expect(l.inspect().state).toBe("ambiguous");
    expect(l.acquire()).toBe(false);
    expect(existsSync(p)).toBe(true);
  });
});
