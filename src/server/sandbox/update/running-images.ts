import type { StackPlan } from "../../../shared/dto/sandbox-update";

/** The slice of `kubectl get deploy -o json` this module reads. */
export interface DeploymentList {
  readonly items?: readonly {
    readonly metadata?: { readonly name?: string };
    readonly spec?: { readonly template?: { readonly spec?: { readonly containers?: readonly { readonly name?: string; readonly image?: string; readonly env?: readonly { readonly name?: string; readonly value?: string }[] }[] } } };
  }[];
}

type ImageId = StackPlan["rows"][number]["id"];

/** The image reference each component runs right now, read from the Deployments, not from the helm values. */
export type RunningRefs = Partial<Record<ImageId, string>>;

const DISPATCHER_DEPLOYMENT = "agent-sandbox-dispatcher";

export function readRunningRefs(list: DeploymentList): RunningRefs {
  const refs: RunningRefs = {};
  for (const deployment of list.items ?? []) {
    for (const container of deployment.spec?.template?.spec?.containers ?? []) {
      const image = container.image ?? "";
      if (image === "") continue;
      if (container.name === "orch") refs.orch = image;
      if (container.name === "llm-hub") refs["llm-hub"] = image;
      if (container.name === "dispatcher" && deployment.metadata?.name === DISPATCHER_DEPLOYMENT) {
        refs.dispatcher = image;
        const worker = container.env?.find((entry) => entry.name === "WORKER_IMAGE")?.value ?? "";
        if (worker !== "") refs.worker = worker;
      }
    }
  }
  return refs;
}

/** `ghcr.io/x/y:sha-par2b9942e` -> `2b9942e`. A tag that holds no commit gives null. */
export function shaOfRef(ref: string): string | null {
  return /:sha-(?:par)?([0-9a-f]{7,40})$/.exec(ref)?.[1] ?? null;
}

function tagOf(ref: string): string {
  return ref.slice(ref.lastIndexOf(":") + 1);
}

function samesha(a: string, b: string): boolean {
  const length = Math.min(a.length, b.length);
  return length >= 7 && a.slice(0, length) === b.slice(0, length);
}

/**
 * The plan script reads the helm values. A `kubectl set image` makes the cluster run something else.
 * This replaces each row's running image by the one the Deployment runs and says so when helm differs.
 */
export function reconcilePlan(plan: StackPlan, running: RunningRefs): StackPlan {
  const rows = plan.rows.map((row) => {
    const actual = running[row.id];
    if (actual === undefined || tagOf(actual) === tagOf(row.runningRef)) return row;
    const sha = shaOfRef(actual);
    const note = `Running ${tagOf(actual)}, helm says ${tagOf(row.runningRef)}. An update sets helm to the new image.`;
    if (sha === null) return { ...row, runningRef: actual, runningSha: null, state: "unknown" as const, missing: [], missingTotal: 0, note };
    if (row.masterSha !== null && samesha(sha, row.masterSha)) return { ...row, runningRef: actual, runningSha: sha, state: "current" as const, missing: [], missingTotal: 0, note };
    const at = row.missing.findIndex((commit) => samesha(commit.sha, sha));
    const newestFirst = row.missing.length < 2 || Date.parse(row.missing[0]?.date ?? "") >= Date.parse(row.missing[row.missing.length - 1]?.date ?? "");
    const missing = at < 0 ? [] : newestFirst ? row.missing.slice(0, at) : row.missing.slice(at + 1);
    return { ...row, runningRef: actual, runningSha: sha, state: "behind" as const, missing, missingTotal: missing.length, note };
  });
  const toBuild = rows.filter((row) => row.state !== "current").map((row) => row.id);
  const imageDrift = rows.filter((row) => row.note?.startsWith("Running ")).map((row) => ({
    kind: "image" as const, actual: row.runningRef, desired: plan.rows.find((original) => original.id === row.id)?.runningRef ?? row.runningRef,
    action: `Run the approved update to reconcile Helm values and the running ${row.label} image.`,
  }));
  return { ...plan, rows, toBuild, ...(imageDrift.length === 0 ? {} : { drift: [...(plan.drift ?? []), ...imageDrift] }) };
}
