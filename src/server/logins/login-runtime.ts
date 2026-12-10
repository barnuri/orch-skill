export interface LoginJobSpec {
  readonly id: string;
  readonly harness: string;
  readonly command: string;
  readonly configPath: string;
  readonly namespace: string;
  readonly loginsClaim: string;
  readonly image: string;
  readonly timeoutSeconds: number;
}

export interface LoginJobRuntime {
  create(spec: LoginJobSpec): Promise<void>;
  logs(id: string, namespace: string, signal: AbortSignal): AsyncIterable<string>;
  wait(id: string, namespace: string, signal: AbortSignal): Promise<"success" | "failed">;
  stop(id: string, namespace: string): Promise<void>;
}
