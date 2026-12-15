import { useQueries } from "@tanstack/react-query";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { hostQueryKey } from "../../api/hosts";
import { sandboxApi } from "../../api/sandbox";
import { NO_LINKS, type TaskLinks } from "./task-filters";

/** Split parents are pull-request, running or finished tasks; failed and cancelled tasks never own a plan, so skip them. */
const SPLIT_CANDIDATES = new Set(["queued", "running", "waiting-quota", "pr-open", "done"]);

/** Which tasks are split parents and which are their subtasks. The tasks list has no parent field, so ask `GET /split/<id>` (404 = not split). */
export function useTaskLinks(tasks: readonly SandboxTask[]): TaskLinks {
  const candidates = tasks.filter((task) => SPLIT_CANDIDATES.has(task.state));
  const results = useQueries({
    queries: candidates.map((task) => ({
      queryKey: [`${hostQueryKey()}:sandbox-split-link:${task.id}`],
      queryFn: async () => {
        const reply = await sandboxApi.split(task.id);
        return reply.kind === "ok" ? reply.body : null;
      },
      staleTime: 60_000,
      retry: false,
    })),
  });
  const parents = new Set<string>();
  const children = new Set<string>();
  results.forEach((result, index) => {
    const parent = candidates[index];
    if (parent === undefined || result.data === undefined || result.data === null) return;
    parents.add(parent.id);
    for (const child of result.data.children) if (child.task_id !== null) children.add(child.task_id);
  });
  return parents.size === 0 && children.size === 0 ? NO_LINKS : { parents, children };
}
