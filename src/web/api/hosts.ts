import { sandboxParentId } from "../../shared/sandbox-host";
import type { HostInput, HostRegistration, HostTestResult, HostsEnvelope } from "../../shared/types/hosts";

const SELECTED_HOST_KEY = "orch-selected-host";
const HOST_PARAM = "host";

export interface SelectedHost {
  id: string;
  name: string;
}

export const LOCAL_HOST: SelectedHost = { id: "local", name: "This PC" };

const listeners = new Set<() => void>();
let selectedHost = readSelectedHost();

function readStoredHost(): SelectedHost {
  try {
    const value = localStorage.getItem(SELECTED_HOST_KEY);
    if (value === null) {
      return LOCAL_HOST;
    }
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "object" && parsed !== null && "id" in parsed && "name" in parsed && typeof parsed.id === "string" && typeof parsed.name === "string") {
      return { id: parsed.id, name: parsed.name };
    }
  } catch {
    return LOCAL_HOST;
  }
  return LOCAL_HOST;
}

/** `?host=<id>` in the page URL wins over the stored choice, so a reloaded or shared link opens the host it was made on. */
function readSelectedHost(): SelectedHost {
  const stored = readStoredHost();
  const id = typeof location === "undefined" ? null : new URLSearchParams(location.search).get(HOST_PARAM);
  if (id === null || id === "" || id === stored.id) {
    return stored;
  }
  return id === LOCAL_HOST.id ? LOCAL_HOST : { id, name: id };
}

/** `search` with the host set. */
export function hostSearch(search: string, hostId: string): string {
  const params = new URLSearchParams(search);
  params.set(HOST_PARAM, hostId);
  return `?${params.toString()}`;
}

// Pages addressed by an id that only one host knows.
const HOST_OWNED_HASH = /^#\/(chats|run|projects)(\/|\?|$)/;

function writeHostParam(hostId: string): void {
  history.replaceState(history.state, "", `${location.pathname}${hostSearch(location.search, hostId)}${location.hash}`);
}

/** Keeps the host in the address bar: always for a remote host, and on chat, run and project pages for this one. */
export function syncHostUrl(): void {
  const current = new URLSearchParams(location.search).get(HOST_PARAM);
  if (current === selectedHost.id || (current === null && selectedHost.id === LOCAL_HOST.id && !HOST_OWNED_HASH.test(location.hash))) {
    return;
  }
  writeHostParam(selectedHost.id);
}

export function trackHostUrl(): void {
  syncHostUrl();
  window.addEventListener("hashchange", syncHostUrl);
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function selectedHostSnapshot(): SelectedHost {
  return selectedHost;
}

export function subscribeSelectedHost(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function selectHost(host: HostRegistration | SelectedHost): void {
  selectedHost = host.id === LOCAL_HOST.id ? LOCAL_HOST : { id: host.id, name: host.name };
  try {
    if (selectedHost.id === LOCAL_HOST.id) {
      localStorage.removeItem(SELECTED_HOST_KEY);
    } else {
      localStorage.setItem(SELECTED_HOST_KEY, JSON.stringify(selectedHost));
    }
  } catch {
    // The choice remains active for this page when storage is blocked.
  }
  if (typeof location !== "undefined" && new URLSearchParams(location.search).has(HOST_PARAM)) {
    writeHostParam(selectedHost.id);
  }
  notify();
}

/** The API base of one host: this server, or its proxy to a registered remote. */
export function hostApiBase(hostId: string): string {
  return hostId === LOCAL_HOST.id ? "/api" : `/api/remote/${encodeURIComponent(hostId)}/api`;
}

/**
 * The API base the Sandbox pages read. A sandbox host (`agent-sandbox`, `<remote>--agent-sandbox`) is the in-cluster orch, which has
 * no dispatcher endpoints, so the pages read its parent: the local orch, or the remote the id names.
 */
export function sandboxApiBase(hostId: string): string {
  return hostApiBase(sandboxParentId(hostId) ?? hostId);
}

export function apiBase(): string {
  return hostApiBase(selectedHost.id);
}

export function hostQueryKey(): string {
  return selectedHost.id;
}

async function localRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { getToken } = await import("./token");
  const token = getToken();
  const headers = new Headers(init.headers);
  if (token !== null) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`/api/hosts${path}`, { ...init, headers });
  const body = (await response.json()) as T | { error?: string };
  if (!response.ok) {
    throw new Error(typeof body === "object" && body !== null && "error" in body ? body.error ?? `HTTP ${response.status}` : `HTTP ${response.status}`);
  }
  return body as T;
}

export const hostsApi = {
  list: (refresh = false): Promise<HostsEnvelope> => localRequest(refresh ? "?refresh=1" : ""),
  add: (input: HostInput): Promise<HostRegistration> => localRequest("", { method: "POST", body: JSON.stringify(input) }),
  remove: (id: string): Promise<{ ok: boolean }> => localRequest(`/${encodeURIComponent(id)}`, { method: "DELETE" }),
  test: (id: string): Promise<HostTestResult> => localRequest(`/${encodeURIComponent(id)}/test`, { method: "POST" }),
};
