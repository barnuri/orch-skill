import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { sandboxParentId } from "../../shared/sandbox-host";
import { hostsApi } from "../api/hosts";
import { useSelectedHost } from "../api/host-store";
import { reconnectDelay, reconnectMessage, STEADY_POLL_MS } from "./sandbox-host-state";

const ReconnectContext = createContext(false);

/** True while the selected sandbox host is updating or not answering: a screen shows its last data, not an error. */
export function useSandboxReconnecting(): boolean {
  return useContext(ReconnectContext);
}

/**
 * Wraps the Sandbox pages. While the host list says the selected sandbox host is updating or not answering, a calm banner shows, the
 * list is read again with backoff (3 s, doubling, 60 s), and every query reloads the moment the host answers again.
 */
export function SandboxReconnect({ children }: { readonly children: ReactNode }) {
  const selected = useSelectedHost();
  const client = useQueryClient();
  const isSandbox = sandboxParentId(selected.id) !== null;
  const attempts = useRef(0);
  const wasDown = useRef(false);
  const hosts = useQuery({
    queryKey: ["hosts", "reconnect", selected.id],
    enabled: isSandbox,
    queryFn: () => hostsApi.list(true),
    refetchInterval: (query) => {
      const entry = query.state.data?.items.find((item) => item.id === selected.id);
      if (reconnectMessage(entry) === null && !query.state.isInvalidated && query.state.status !== "error") return STEADY_POLL_MS;
      attempts.current += 1;
      return reconnectDelay(attempts.current - 1);
    },
  });
  const entry = isSandbox ? hosts.data?.items.find((item) => item.id === selected.id) : undefined;
  const message = reconnectMessage(entry);
  useEffect(() => {
    if (message !== null) {
      wasDown.current = true;
      return;
    }
    attempts.current = 0;
    if (!wasDown.current) return;
    wasDown.current = false;
    void client.invalidateQueries();
  }, [message, client]);
  return (
    <ReconnectContext.Provider value={message !== null}>
      {message === null ? null : <div className="sandbox-reconnect" role="status" aria-live="polite" data-testid="sandbox-reconnect"><span className="sandbox-reconnect-dot" aria-hidden="true" />{message}</div>}
      {children}
    </ReconnectContext.Provider>
  );
}
