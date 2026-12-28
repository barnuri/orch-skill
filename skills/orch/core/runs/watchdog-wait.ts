/** A wait silences stall notices. It does not pause scheduling or close ledger entries. */
export type WatchdogWait = { requirement?: string } & ({ until: number } | { event: string });

export function activeWaits(waits: WatchdogWait[] = [], now = Date.now()) {
  const active = waits.filter((w) => "event" in w || w.until > now);
  const run = active.some((w) => w.requirement === undefined);
  const requirements = new Set(active.flatMap((w) => w.requirement ? [w.requirement] : []));
  return { run, requirements };
}
