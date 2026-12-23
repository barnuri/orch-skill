// R39 probe-only route evidence for OpenCode jobs. Active only with ORCH_ROUTE_SANITY=1.
// Shapes (installed @opencode-ai/sdk types.gen.d.ts): event {type, sessionID, part}; tool part {type:"tool", sessionID, state:{status}};
// Export source: local opencode checkout, commit 81e887b (no v2.5.1 tag there; nearest documented revision, package.json 2.2.7). Paths in packages/:
// cli/src/commands/commands.ts:477 `session export [session] [--sanitize]`, global --standalone (:14); cli/.../handlers/session/export.ts prints JSON.stringify(data) of
// client.experimental.session.export = GET /api/experimental/session/:id/export -> {data:{info,messages}} (protocol/src/groups/session.ts:52,208; client unwraps .data);
// schema/src/session-message.ts: Assistant {type:"assistant", model:{id,providerID}, content:[...]} (:220), Tool {type:"tool", state:{status}} (:171). No per-message sessionID/role/modelID.
// The requested -m is never read. Mixed or missing ids fail closed (null). Only {providerID, modelID, toolUseOk} is kept.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export type RouteProof = { providerID: string; modelID: string; toolUseOk: boolean };
const str = (v: unknown): v is string => typeof v === "string" && v !== "";

function eventsOf(stdout: string): any[] {
  const out: any[] = [];
  for (const l of stdout.split("\n")) {
    const t = l.trim();
    if (!t.startsWith("{")) continue;
    try { const e = JSON.parse(t); if (e && typeof e === "object") out.push(e); } catch {}
  }
  return out;
}

/** The single job session id from the JSON events. null when none or more than one. */
export function jobSessionId(stdout: string): string | null {
  const ids = new Set<string>();
  for (const e of eventsOf(stdout)) if (str(e.sessionID)) ids.add(e.sessionID);
  return ids.size === 1 ? [...ids][0]! : null;
}

/** Proof from the job's events plus the export of that same session. null = fail closed.
 *  Export shape (opencode 2.x source, see header): {info:{id}, messages:[{type:"assistant", model:{id, providerID}, content:[{type:"tool", state:{status}}]}]}. */
export function routeProof(stdout: string, exported: unknown): RouteProof | null {
  const sid = jobSessionId(stdout);
  const ex = exported as any;
  if (!sid || !ex || typeof ex !== "object" || !Array.isArray(ex.messages)) return null;
  if (ex.info?.id !== sid) return null; // the export must name the job session
  const served = new Set<string>();
  let provider = "", model = "", tool = false;
  for (const m of ex.messages) {
    if (!m || typeof m !== "object") return null;
    if (m.type !== "assistant") continue;
    if (!str(m.model?.providerID) || !str(m.model?.id)) return null;
    served.add(`${m.model.providerID}\u0000${m.model.id}`);
    provider = m.model.providerID; model = m.model.id;
    if (Array.isArray(m.content)) for (const p of m.content) if (p?.type === "tool" && p.state?.status === "completed") tool = true;
  }
  if (served.size !== 1) return null;
  // A tool part seen in the job events counts too, but only for this session.
  for (const e of eventsOf(stdout)) if (e.sessionID === sid && e.part?.type === "tool" && e.part.state?.status === "completed") tool = true;
  return { providerID: provider, modelID: model, toolUseOk: tool };
}

/** Writes route-proof.json into the job dir. Returns false (and writes nothing) when off or failed closed. */
export function writeRouteProof(env: Record<string, string | undefined>, stdout: string, exportSession: (sid: string) => unknown): boolean {
  if (env.ORCH_ROUTE_SANITY !== "1" || !env.ORCH_JOB_DIR) return false;
  const sid = jobSessionId(stdout);
  if (!sid) return false;
  let ex: unknown;
  try { ex = exportSession(sid); } catch { return false; }
  const p = routeProof(stdout, ex);
  if (!p) return false;
  writeFileSync(join(env.ORCH_JOB_DIR, "route-proof.json"), JSON.stringify({ providerID: p.providerID, modelID: p.modelID, toolUseOk: p.toolUseOk }) + "\n");
  return true;
}

/** Real exporter: `opencode session export <sid> --standalone` (v2.x; the top-level `export` is gone). Falls back to the legacy `export <sid>`. Only used with ORCH_ROUTE_SANITY=1. */
export function cliExport(bin: string, env: Record<string, string | undefined>): (sid: string) => unknown {
  return (sid) => {
    for (const argv of [["session", "export", sid, "--standalone"], ["export", sid]]) {
      const r = Bun.spawnSync([bin, ...argv], { env: env as Record<string, string>, stdout: "pipe", stderr: "ignore", timeout: 20_000, maxBuffer: 8_000_000 });
      if (r.exitCode !== 0) continue; // timeout or overflow also lands here
      const t = r.stdout.toString(); const at = t.indexOf("{");
      return JSON.parse(at < 0 ? t : t.slice(at));
    }
    throw new Error("export failed");
  };
}
