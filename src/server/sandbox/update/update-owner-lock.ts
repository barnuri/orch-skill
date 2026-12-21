import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { checkOwnerPaths, type OwnerPaths } from "./owner-paths";

export type LockInspection =
  | { readonly state: "free" }
  | { readonly state: "mine" }
  | { readonly state: "live"; readonly pid: number; readonly host: string | null }
  | { readonly state: "stale"; readonly pid: number; readonly host: string }
  | { readonly state: "ambiguous"; readonly reason: string };

/**
 * Single-writer lock shared with the sandbox reconciler (machine-wide on Windows, body {pid,id[,host]}).
 * Windows never reclaims a dead parent's lock: a child may still be rolling out the stack.
 * Elsewhere takeover requires THIS host and a dead pid. A pid of another host, a file with
 * no host (the reconciler's format), or an unreadable file is ambiguous and keeps the lock held; an operator clears it.
 * A pid is only meaningful inside one host and one PID namespace (a container or WSL sees a Windows pid as dead).
 */
export class UpdateOwnerLock {
  private id = randomUUID();
  private lease: string | null = null;
  private readonly path: string;
  private readonly legacy?: readonly string[];

  constructor(paths: OwnerPaths | string, private readonly host: string = hostname()) {
    this.path = typeof paths === "string" ? paths : paths.path;
    this.legacy = typeof paths === "string" ? undefined : paths.legacy;
  }

  private alive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; } // only ESRCH proves absent
  }

  inspect(): LockInspection {
    return this.readOwner("normal");
  }

  /** Check again after checkout refresh, immediately before spawning the Windows writer. */
  parentOwner(): string {
    if (this.legacy === undefined || this.lease === null || this.inspect().state !== "mine") {
      throw new Error("Windows rollout owner lock is no longer held");
    }
    return this.lease;
  }

  private readOwner(mode: "normal" | "reclaim"): LockInspection {
    try { checkOwnerPaths(this.path, this.legacy, mode); } catch (error: unknown) {
      return { state: "ambiguous", reason: String(error) };
    }
    let text: string;
    try { text = readFileSync(this.path, "utf8"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { state: "free" };
      return { state: "ambiguous", reason: `owner.lock unreadable: ${(e as NodeJS.ErrnoException).code ?? "error"}` };
    }
    let cur: { pid?: unknown; id?: unknown; host?: unknown };
    try { cur = JSON.parse(text); } catch { return { state: "ambiguous", reason: "owner.lock is unreadable" }; }
    if (cur === null || typeof cur !== "object" || typeof cur.pid !== "number" || !Number.isInteger(cur.pid) || cur.pid <= 0) return { state: "ambiguous", reason: "owner.lock has no valid pid" };
    if (cur.id === this.id && (this.legacy === undefined || text === this.lease)) { return { state: "mine" }; }
    const host = typeof cur.host === "string" && cur.host !== "" ? cur.host : null;
    if (host === null) return this.alive(cur.pid) ? { state: "live", pid: cur.pid, host } : { state: "ambiguous", reason: `owner.lock pid ${cur.pid} has no host; its PID namespace is unknown` };
    if (host !== this.host) return { state: "ambiguous", reason: `owner.lock belongs to host ${host}; a foreign pid proves nothing` };
    if (this.alive(cur.pid)) { return { state: "live", pid: cur.pid, host }; }
    if (this.legacy !== undefined) {
      return { state: "ambiguous", reason: `Windows owner.lock pid ${cur.pid} exited; a rollout child may still be running. Verify before manual removal.` };
    }
    return { state: "stale", pid: cur.pid, host };
  }

  /** Why the last acquire() returned false (explicit diagnostic for fail-closed paths). */
  diagnostic = "";

  private tryCreate(body: string): boolean {
    try {
      writeFileSync(this.path, body, { flag: "wx" });
      this.lease = body;
      return true;
    } catch { return false; }
  }

  acquire(): boolean {
    if (this.legacy !== undefined) {
      if (this.lease !== null) {
        this.diagnostic = "Windows rollout lease already acquired";
        return false;
      }
      this.id = randomUUID();
    }
    if (!this.claim()) { return false; }
    if (this.legacy === undefined || this.inspect().state === "mine") { return true; }
    this.diagnostic = "Owner lock or legacy paths changed during acquisition";
    this.release();
    return false;
  }

  private claim(): boolean {
    try {
      checkOwnerPaths(this.path, this.legacy);
      mkdirSync(dirname(this.path), { recursive: true });
      checkOwnerPaths(this.path, this.legacy);
    } catch (error: unknown) {
      this.diagnostic = String(error);
      return false;
    }
    const body = JSON.stringify({ pid: process.pid, id: this.id, host: this.host });
    this.diagnostic = "";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (this.tryCreate(body)) return true;
      const seen = this.inspect();
      if (seen.state === "mine") return true;
      if (seen.state === "free") continue; // vanished or never readable as present: retry the exclusive create, never unlink
      if (seen.state !== "stale") { this.diagnostic = seen.state === "ambiguous" ? seen.reason : `owner.lock held by live pid ${seen.pid}`; return false; }
      // Confirmed stale: serialize takeover with an exclusive sibling guard (the reconciler honours the same name).
      const guard = `${this.path}.reclaim`;
      try { writeFileSync(guard, JSON.stringify({ pid: process.pid, id: this.id }), { flag: "wx" }); }
      catch { this.diagnostic = `${guard} exists: another takeover is in progress or crashed; operator must clear it`; return false; }
      try {
        const again = this.readOwner("reclaim"); // re-inspect inside the guard
        if (again.state === "free") { if (this.tryCreate(body)) return true; continue; }
        if (again.state !== "stale" || again.pid !== seen.pid) { this.diagnostic = "owner.lock changed during takeover; not reclaimed"; return false; }
        try { unlinkSync(this.path); } catch { this.diagnostic = "could not remove stale owner.lock"; return false; }
        if (this.tryCreate(body)) return true;
      } finally {
        try {
          checkOwnerPaths(this.path, this.legacy, "release");
          unlinkSync(guard);
        } catch (error: unknown) { this.diagnostic = String(error); }
      }
    }
    this.diagnostic ||= "owner.lock contention: gave up";
    return false;
  }

  release(): void {
    try {
      checkOwnerPaths(this.path, this.legacy, "release");
      const text = readFileSync(this.path, "utf8");
      const cur = JSON.parse(text) as { id?: string };
      if (cur.id === this.id && (this.legacy === undefined || text === this.lease)) { unlinkSync(this.path); }
    } catch (error: unknown) { this.diagnostic = String(error); }
    finally { this.lease = null; }
  }
}
