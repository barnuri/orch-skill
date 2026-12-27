import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { HostRegistration } from "../../shared/types/hosts";
import { hostsApi, LOCAL_HOST } from "../api/hosts";
import { sandboxBadge } from "./sandbox-host-state";
import { switchHost } from "./switch-host";
import { useSelectedHost } from "../api/host-store";
import { Button } from "../components/Button";
import { SlowLoadNote, useSlowLoad } from "../components/Skeleton";

export function HostSwitcher() {
  const selected = useSelectedHost();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const fresh = useRef(false);
  const hosts = useQuery({
    queryKey: ["hosts"],
    queryFn: () => {
      const refresh = fresh.current;
      fresh.current = false;
      return hostsApi.list(refresh);
    },
    staleTime: 30_000,
  });
  useEffect(() => {
    if (!open) return;
    fresh.current = true;
    void hosts.refetch();
  }, [open]);
  // A host taken from `?host=` is only an id until the list arrives.
  const name = hosts.data?.items?.find((host) => host.id === selected.id)?.name ?? selected.name;
  const slow = useSlowLoad(open && hosts.isPending);
  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const choose = (host: HostRegistration | typeof LOCAL_HOST): void => {
    setOpen(false);
    switchHost(host);
  };
  return (
    <div className="host-switcher" ref={root}>
      <Button className="host-badge" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((value) => !value)}>
        <span className={`host-dot ${selected.id === LOCAL_HOST.id ? "is-local" : "is-remote"}`} aria-hidden="true" />
        <span className="host-badge-label">{name}</span>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
      </Button>
      {open ? (
        <div className="host-menu" role="menu" aria-label="Choose host">
          <button type="button" role="menuitemradio" aria-checked={selected.id === LOCAL_HOST.id} onClick={() => choose(LOCAL_HOST)}>
            <span className="host-dot is-local" aria-hidden="true" /><span><strong>This PC</strong><small>Local orch server</small></span>{selected.id === LOCAL_HOST.id ? <span aria-hidden="true">✓</span> : null}
          </button>
          {hosts.isPending ? <div className="host-menu-loading" role="status" aria-busy="true"><span>Loading hosts…</span>{slow ? <SlowLoadNote onRetry={() => void hosts.refetch()} /> : null}</div> : null}
          {(hosts.data?.items ?? []).map((host) => (
            <button key={host.id} type="button" role="menuitemradio" aria-checked={selected.id === host.id} onClick={() => choose(host)}>
              <span className={`host-dot ${host.sandbox_state === undefined || host.sandbox_state === "up" ? "is-remote" : "is-pending"}`} aria-hidden="true" /><span><strong>{host.name}</strong><small>{host.label ?? host.url.replace(/^https:\/\//, "")}</small>{sandboxBadge(host) === null ? null : <em className="host-state" data-testid="host-state">{sandboxBadge(host)}</em>}</span>{selected.id === host.id ? <span aria-hidden="true">✓</span> : null}
            </button>
          ))}
          {hosts.isError ? <div className="host-menu-error" role="alert"><span>Hosts could not be loaded.</span><Button onClick={() => void hosts.refetch()}>Retry</Button></div> : null}
          <a href="#/hosts" role="menuitem" onClick={() => setOpen(false)}>Manage hosts</a>
        </div>
      ) : null}
    </div>
  );
}

export function RemoteHostBanner() {
  const selected = useSelectedHost();
  if (selected.id === LOCAL_HOST.id) {
    return null;
  }
  return <div className="remote-host-banner" role="status"><span className="host-dot is-remote" aria-hidden="true" /><span>Viewing <strong>{selected.name}</strong></span><a href="#/hosts">Change host</a></div>;
}
