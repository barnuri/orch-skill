import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { SandboxTaskListSchema } from "../../shared/dto/sandbox";
import type { BoardCard, BoardResponse, NodeTrace } from "../../shared/dto/board";
import { sandboxCards, type SandboxTaskLike } from "../../shared/board/sandbox-cards";
import { api } from "../api/client";
import { LOCAL_HOST, hostApiBase, hostsApi } from "../api/hosts";
import { isSandboxHostId } from "../../shared/sandbox-host";
import { POLL_MS } from "../lib/constants";

const any = <T>(): z.ZodType<T> => z.any() as unknown as z.ZodType<T>;

export interface BoardData { cards: BoardCard[]; unreachable: string[]; invalid?: string }

async function runCards(): Promise<BoardCard[]> {
  const r = await api.request("GET", "/api/board?scope=active", any<BoardResponse>(), { quiet: true });
  if (r.kind !== "ok") throw new Error("could not load run nodes");
  return r.body.cards;
}

export interface TaskOutcome { cards: BoardCard[]; failed: string | null; keep?: boolean; invalid?: string }

async function hostTasks(id: string, name: string): Promise<TaskOutcome> {
  const r = await api.request("GET", `${hostApiBase(id)}/sandbox/tasks`, SandboxTaskListSchema as unknown as z.ZodType<z.infer<typeof SandboxTaskListSchema>>, { quiet: true, timeoutMs: 8_000 });
  const out = taskOutcome(id, name, r);
  if (out.keep === true) return { ...out, cards: lastCards.get(id) ?? [] };
  if (r.kind === "ok") lastCards.set(id, out.cards);
  return out;
}

/** Last cards per host: an "unchanged" answer (304) keeps them. */
const lastCards = new Map<string, BoardCard[]>();

/** A host that answers 404 has no sandbox endpoint (this Mac runs none): that is "no tasks", not an unreachable host. */
export function taskOutcome(id: string, name: string, r: { kind: string; status?: number; body?: unknown; message?: string }): TaskOutcome {
  if (r.kind === "ok") return { cards: sandboxCards(id, name, (r.body as { tasks: SandboxTaskLike[] }).tasks), failed: null };
  if (r.kind === "error" && r.status === 404) return { cards: [], failed: null };
  if (r.kind === "unchanged") return { cards: [], failed: null, keep: true };
  if (r.kind === "invalid") return { cards: [], failed: null, invalid: `${name} answered in an unexpected format: ${r.message ?? "schema mismatch"}` };
  return { cards: [], failed: name };
}

/** Run nodes of this host plus sandbox tasks of the Mac (local) and every registered remote host. A host that fails is listed, never thrown. */
export async function loadBoard(): Promise<BoardData> {
  const hosts: { id: string; name: string }[] = [{ id: LOCAL_HOST.id, name: "This host" }];
  try {
    const list = await hostsApi.list();
    for (const h of list.items) if (!isSandboxHostId(h.id) && h.id !== LOCAL_HOST.id) hosts.push({ id: h.id, name: h.name });
  } catch {
    // no remote list: local only
  }
  const [runs, ...tasks] = await Promise.all([runCards().catch(() => null), ...hosts.map((h) => hostTasks(h.id, h.name))]);
  const invalid = tasks.flatMap((t) => (t.invalid === undefined ? [] : [t.invalid])).join("; ");
  const unreachable = tasks.flatMap((t) => (t.failed === null ? [] : [t.failed]));
  if (runs === null) unreachable.push("run nodes");
  return { cards: [...(runs ?? []), ...tasks.flatMap((t) => t.cards)], unreachable, ...(invalid === "" ? {} : { invalid }) };
}

export function useBoard() {
  return useQuery({ queryKey: ["board"], queryFn: loadBoard, refetchInterval: POLL_MS * 3 });
}

export function useNodeTrace(runId: string | null, node: string | null) {
  return useQuery({
    queryKey: ["board-trace", runId, node],
    enabled: runId !== null && node !== null,
    queryFn: async (): Promise<NodeTrace> => {
      const r = await api.request("GET", `/api/runs/${encodeURIComponent(runId ?? "")}/nodes/${encodeURIComponent(node ?? "")}/trace`, any<NodeTrace>(), { quiet: true });
      if (r.kind !== "ok") throw new Error("trace unavailable");
      return r.body;
    },
  });
}

export function useRunRequirements(runId: string) {
  return useQuery({
    queryKey: ["board-requirements", runId],
    queryFn: async (): Promise<{ id: string; status: string }[]> => {
      const r = await api.request("GET", `/api/runs/${encodeURIComponent(runId)}/requirements`, any<{ requirements?: { id: string; status: string }[] }>(), { quiet: true });
      return r.kind === "ok" ? (r.body.requirements ?? []) : [];
    },
  });
}
