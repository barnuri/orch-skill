export interface HostRegistration {
  id: string;
  name: string;
  url: string;
  token_file: string;
  added_at: string;
  allow_lan: boolean;
  tls_fingerprint?: string;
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
