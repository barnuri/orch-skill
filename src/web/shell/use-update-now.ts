import { useEffect, useState } from "react";

import { api } from "../api/client";
import { describeFailure } from "../api/result";
import { useToast } from "../components/Toast";

export const UPDATE_POLL_MS = 3000;
export const UPDATE_WAIT_MS = 5 * 60_000;

interface Options {
  /** The host's API base (hostApiBase). */
  base: string;
  /** The host's running head now; a different head means the new build is live. */
  head: string | null;
  /** True once the host has a deploy record; it turning true finishes a first-time setup even when the head is the same. */
  deployed?: boolean;
  refetch: () => unknown;
  /** True reloads the dashboard when the new build is live (this server updated itself). */
  reloadWhenDone: boolean;
}

/**
 * The Update now action: asks the host to deploy, then polls its build until the head changes.
 * `pending` is true from the request until the new head shows or the 5 minute cap passes.
 */
export function useUpdateNow({ base, head, deployed = true, refetch, reloadWhenDone }: Options): { pending: boolean; start: (skipChecks?: boolean) => Promise<void> } {
  const toast = useToast();
  // The head when the user pressed Update now; done once the host reports another one.
  const key = `${head ?? ""}|${deployed}`;
  const [pendingFrom, setPendingFrom] = useState<string | null>(null);

  useEffect(() => {
    if (pendingFrom === null) return undefined;
    if (head !== null && key !== pendingFrom) {
      if (reloadWhenDone) {
        globalThis.location?.reload();
      } else {
        setPendingFrom(null);
        toast("ok", "Update finished.");
      }
      return undefined;
    }
    const t = setInterval(() => void refetch(), UPDATE_POLL_MS);
    // deploy.ts exits without deploying while the commit's checks still run; stop waiting after the cap.
    const cap = setTimeout(() => setPendingFrom(null), UPDATE_WAIT_MS);
    return () => { clearInterval(t); clearTimeout(cap); };
  }, [pendingFrom, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async (skipChecks = false): Promise<void> => {
    setPendingFrom(key);
    const result = await api.requestDeploy(base, skipChecks);
    if (result.kind === "ok") {
      toast("ok", reloadWhenDone ? "Update started. The page reloads when the new build is live." : "Update started. This page refreshes when the new build is live.");
      return;
    }
    setPendingFrom(null);
    toast("error", describeFailure(result, "Could not start update"));
  };
  return { pending: pendingFrom !== null, start };
}
