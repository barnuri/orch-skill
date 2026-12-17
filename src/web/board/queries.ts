import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { SandboxTaskListSchema } from "../../shared/dto/sandbox";
import type { BoardCard, BoardResponse, NodeTrace } from "../../shared/dto/board";
import { sandboxCards } from "../../shared/board/sandbox-cards";
import { api } from "../api/client";
import { LOCAL_HOST, hostApiBase, hostsApi } from "../api/hosts";
import { isSandboxHostId } from "../../shared/sandbox-host";
import { POLL_MS } from "../lib/constants";

const any = <T>(): z.ZodType<T> => z.any() as unknown as z.ZodType<T>;

export interface BoardData { cards: BoardCard[]; unreachable: string[] }

async function runCards(): Promise<BoardCard[]> {
  const r = await api.request("GET", "/api/board?scope=active", any<BoardResponse>(), { quiet: true });
  if (r.kind !== "ok") throw new Error("could not load run nodes");
  return r.body.cards;
}

async function hostTasks(id: string, name: string): Promise<{ cards: BoardCard[]; failed: string | null }> {
  const r = await api.request("GET", `${hostApiBase(id)}/sandbox/tasks`, SandboxTaskListSchema as unknown as z.ZodType<z.infer<typeof SandboxTaskListSchema>>, { quiet: true, timeoutMs: 8_000 });
  return r.kind === "ok" ? { cards: sandboxCards(id, name, r.body.tasks), failed: null } : { cards: [], failed: name };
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
  const unreachable = tasks.flatMap((t) => (t.failed === null ? [] : [t.failed]));
  if (runs === null) unreachable.push("run nodes");
  return { cards: [...(runs ?? []), ...tasks.flatMap((t) => t.cards)], unreachable };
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
