import { createHash } from "node:crypto";

import type { InstallPlan, InstallPlanRow } from "../../../shared/dto/sandbox-install";

export type StackCommandRunner = (argv: readonly string[]) => Promise<string>;

interface Deployment {
  readonly metadata?: { readonly name?: string };
  readonly spec?: { readonly replicas?: number; readonly template?: { readonly spec?: { readonly containers?: readonly { readonly image?: string }[] } } };
  readonly status?: { readonly readyReplicas?: number };
}

function row(name: string, status: InstallPlanRow["status"], detail: string): InstallPlanRow {
  return { name, status, detail, action: "none" };
}

function parse<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function imageTag(image: string): string {
  const at = image.lastIndexOf(":");
  return at > image.lastIndexOf("/") ? image.slice(at + 1) : "latest";
}

function clusterRow(nodesJson: string): InstallPlanRow | null {
  const nodes = parse<{ items?: { status?: { conditions?: { type: string; status: string }[] } }[] }>(nodesJson)?.items ?? [];
  if (nodes.length === 0) return null;
  const ready = nodes.filter((node) => node.status?.conditions?.some((c) => c.type === "Ready" && c.status === "True")).length;
  return row("Cluster", ready === nodes.length ? "present" : "outdated", `${ready}/${nodes.length} nodes ready`);
}

function deploymentRow(item: Deployment): InstallPlanRow {
  const wanted = item.spec?.replicas ?? 1;
  const ready = item.status?.readyReplicas ?? 0;
  const image = item.spec?.template?.spec?.containers?.[0]?.image ?? "";
  const running = wanted > 0 && ready >= wanted;
  return row(item.metadata?.name ?? "deployment", running ? "present" : "outdated", `${running ? "running" : "not running"}, image ${imageTag(image)}, ${ready}/${wanted} ready`);
}

/**
 * Reads the installed stack from the cluster: the nodes, the helm release and every deployment of
 * the release namespace with its image tag. Returns no rows when the cluster cannot be read.
 */
export async function probeStack(run: StackCommandRunner, release: string, namespace: string, deployments?: () => Promise<string>): Promise<InstallPlanRow[]> {
  try {
    const cluster = clusterRow(await run(["kubectl", "get", "nodes", "-o", "json"]));
    if (cluster === null) return [];
    const helm = parse<{ version?: number; info?: { status?: string }; chart?: { metadata?: { name?: string; version?: string } } }>(await run(["helm", "status", release, "-n", namespace, "-o", "json"]));
    if (helm === null) return [cluster];
    const status = helm.info?.status ?? "unknown";
    const chart = helm.chart?.metadata;
    const items = parse<{ items?: Deployment[] }>(await (deployments ?? (() => run(["kubectl", "get", "deploy", "-n", namespace, "-o", "json"])))())?.items ?? [];
    return [
      cluster,
      row(`Helm release ${release}`, status === "deployed" ? "present" : "outdated", `${status}, revision ${helm.version ?? "?"}, chart ${chart?.name ?? "?"} ${chart?.version ?? ""}`.trim()),
      ...items.map(deploymentRow),
    ];
  } catch {
    return [];
  }
}

/** The plan for a stack whose rows were read from the cluster. */
export function stackPlan(rows: readonly InstallPlanRow[]): InstallPlan {
  const upToDate = rows.length > 0 && rows.every((r) => r.status === "present");
  const id = createHash("sha256").update(JSON.stringify(["stack", rows])).digest("hex").slice(0, 16);
  return { id, rows: [...rows], upToDate, nextStep: upToDate ? "Nothing to install." : "Apply the plan to repair the rows that are not running." };
}

const PROBE_TIMEOUT_MS = 15_000;

/** Runs one read-only command and returns its stdout. Throws on a non-zero exit. */
export const spawnStackCommand: StackCommandRunner = async (argv) => {
  const proc = Bun.spawn([...argv], { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: PROBE_TIMEOUT_MS });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0) throw new Error(`${argv[0]} exited with code ${code}`);
  return out;
};
