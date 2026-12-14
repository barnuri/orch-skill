export interface HostRegistration {
  id: string;
  name: string;
  url: string;
  token_file: string;
  added_at: string;
  allow_lan: boolean;
  tls_fingerprint?: string;
  /** Built in by the server: cannot be edited or removed, no token file. Never read from disk. */
  builtin?: boolean;
  /** Where the host runs, for example "inside the sandbox cluster". */
  label?: string;
  /** For a host reached through another host: the id of that first hop. */
  via?: string;
}

export interface HostInput {
  id?: string;
  name: string;
  url: string;
  token: string;
  allow_lan?: boolean;
  tls_fingerprint?: string;
}

export interface HostsEnvelope {
  items: HostRegistration[];
}

export interface HostTestResult {
  id: string;
  status: "ok" | "error";
  http_status: number | null;
  latency_ms: number;
  remote_version: string | null;
  message: string;
}
