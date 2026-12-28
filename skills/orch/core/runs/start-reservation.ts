// The per-attempt start reservation. It is saved on the node under the run lock before the spawn, so holds see
// a start in progress, and a job the run never recorded can still be found by its id.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { attemptCount } from "../../../../src/shared/attempt-count.ts";
import { paths } from "../state/home.ts";
import { pidAlive } from "../state/proc.ts";

export interface StartReservation {
  id: string;
  attempt: number;
  /** The dispatching process: the start is in progress while it lives. */
  pid: number;
  tier: string;
  repo: string;
  hub_route: boolean;
  profile_role: string;
  prompt: string;
  dispatch_args: string[];
  data_policy: string;
  messages: string[];
}

const reservationOf = (n: any): StartReservation | null => {
  const r = n?.start_reservation as StartReservation | undefined;
  return r && r.attempt === attemptCount(n) ? r : null;
};

export function startInProgress(n: any): boolean {
  const r = reservationOf(n);
  return n?.status === "waiting" && !!r && pidAlive(r.pid);
}

export function jobOfStart(home: string, id: string): string | null {
  const jobs = paths.jobs(home);
  if (!existsSync(jobs)) return null;
  return readdirSync(jobs).find((job) => {
    const file = join(jobs, job, "start_id");
    return existsSync(file) && readFileSync(file, "utf8").trim() === id;
  }) ?? null;
}

/** A job of this attempt that already exited 0 but was never recorded on the node. */
export function unadoptedJob(home: string, n: any): { jobId: string; reservation: StartReservation } | null {
  const reservation = reservationOf(n);
  const jobId = reservation && jobOfStart(home, reservation.id);
  if (!jobId) return null;
  const file = join(paths.jobs(home), jobId, "exit_code");
  return existsSync(file) && readFileSync(file, "utf8").trim() === "0" ? { jobId, reservation: reservation! } : null;
}
