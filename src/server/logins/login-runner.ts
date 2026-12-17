import { randomUUID } from "node:crypto";

import { parseDeviceCode, type DeviceCode } from "../../shared/device-code";
import type { LoginJobRuntime, LoginJobSpec } from "./login-runtime";

export const LOGIN_TIMEOUT_SECONDS: number = 10 * 60;
const HEARTBEAT_MS: number = 15_000;

export interface LoginRunnerOptions {
  readonly runtime: LoginJobRuntime;
  readonly namespace?: string;
  readonly loginsClaim?: string;
  readonly image?: string;
  readonly timeoutSeconds?: number;
  readonly clock?: () => number;
}

export interface LoginStart {
  readonly harness: string;
  readonly command?: string;
  readonly configPath?: string;
}

export interface LoginStatus {
  readonly id: string;
  readonly harness: string;
  readonly state: "running" | "success" | "failed" | "stopped" | "timeout";
  readonly output: string;
  readonly error?: string;
  readonly device?: DeviceCode;
}

type Subscriber = (event: LoginEvent) => void;
export interface LoginEvent {
  readonly type: "output" | "state";
  readonly data: LoginStatus | string;
}

interface ActiveLogin {
  readonly id: string;
  readonly harness: string;
  readonly controller: AbortController;
  readonly subscribers: Set<Subscriber>;
  state: LoginStatus["state"];
  output: string;
  error?: string;
  task?: Promise<void>;
  cleanup?: Promise<void>;
}

export class LoginRunner {
  private readonly namespace: string;
  private readonly loginsClaim: string;
  private readonly image: string;
  private readonly timeoutSeconds: number;
  private readonly sessions = new Map<string, ActiveLogin>();

  constructor(private readonly options: LoginRunnerOptions) {
    this.namespace = options.namespace ?? process.env["ORCH_LOGIN_NAMESPACE"] ?? "agent-system";
    this.loginsClaim = options.loginsClaim ?? process.env["ORCH_HARNESS_LOGINS_CLAIM"] ?? "harness-logins";
    this.image = options.image ?? process.env["ORCH_WORKER_IMAGE"] ?? "ghcr.io/barnuri/agent-sandbox-worker:latest";
    this.timeoutSeconds = options.timeoutSeconds ?? LOGIN_TIMEOUT_SECONDS;
  }

  async start(input: LoginStart): Promise<LoginStatus> {
    const harness = validateHarness(input.harness);
    this.ensureNoRunningLogin(harness);
    const id = `orch-login-${harness}-${randomUUID().slice(0, 8)}`;
    const session: ActiveLogin = {
      id,
      harness,
      controller: new AbortController(),
      subscribers: new Set(),
      state: "running",
      output: "",
    };
    this.sessions.set(id, session);
    const spec: LoginJobSpec = {
      id,
      harness,
      command: input.command ?? `${harness} login`,
      configPath: input.configPath ?? `/root/.${harness}`,
      namespace: this.namespace,
      loginsClaim: this.loginsClaim,
      image: this.image,
      timeoutSeconds: this.timeoutSeconds,
    };
    session.task = this.run(session, spec);
    return this.status(session);
  }

  get(id: string): LoginStatus | null {
    const session = this.sessions.get(id);
    return session === undefined ? null : this.status(session);
  }

  subscribe(id: string, subscriber: Subscriber): (() => void) | null {
    const session = this.sessions.get(id);
    if (session === undefined) {
      return null;
    }
    session.subscribers.add(subscriber);
    subscriber({ type: "state", data: this.status(session) });
    if (session.output !== "") {
      subscriber({ type: "output", data: session.output });
    }
    return () => session.subscribers.delete(subscriber);
  }

  async stop(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (session === undefined || session.state !== "running") {
      return false;
    }
    session.state = "stopped";
    session.controller.abort();
    await this.cleanup(session);
    this.publishState(session);
    return true;
  }

  stream(id: string, requestSignal: AbortSignal): Response {
    const session = this.sessions.get(id);
    if (session === undefined) {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
    }
    const encoder = new TextEncoder();
    let unsubscribe = (): void => {};
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false;
        const close = (): void => {
          if (closed) {
            return;
          }
          closed = true;
          controller.close();
        };
        const send = (event: LoginEvent): void => {
          if (closed) {
            return;
          }
          controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`));
          if (event.type === "state" && (event.data as LoginStatus).state !== "running") {
            close();
          }
        };
        const stop = this.subscribe(id, send);
        if (stop !== null) {
          unsubscribe = stop;
        }
        const heartbeat = setInterval(() => {
          controller.enqueue(encoder.encode(": ping\n\n"));
        }, HEARTBEAT_MS);
        const cleanup = (): void => {
          clearInterval(heartbeat);
          unsubscribe();
          close();
        };
        requestSignal.addEventListener("abort", cleanup, { once: true });
      },
      cancel: () => unsubscribe(),
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }

  private async run(session: ActiveLogin, spec: LoginJobSpec): Promise<void> {
    const timeout = setTimeout(() => {
      if (session.state === "running") {
        session.state = "timeout";
        session.controller.abort();
        void this.cleanup(session).then(() => this.publishState(session));
      }
    }, this.timeoutSeconds * 1000);
    try {
      await this.options.runtime.create(spec);
      const logs = this.collectLogs(session);
      const result = await this.options.runtime.wait(session.id, this.namespace, session.controller.signal);
      if (session.state === "running") {
        session.state = result;
        this.publishState(session);
      }
      await logs;
    } catch (err) {
      if (session.state === "running") {
        session.state = "failed";
        session.error = errorMessage(err);
        this.publishState(session);
      }
    } finally {
      clearTimeout(timeout);
      session.controller.abort();
      await this.cleanup(session);
    }
  }

  private async cleanup(session: ActiveLogin): Promise<void> {
    session.cleanup ??= this.options.runtime.stop(session.id, this.namespace).catch((err: unknown) => {
      session.error ??= errorMessage(err);
    });
    await session.cleanup;
  }

  private async collectLogs(session: ActiveLogin): Promise<void> {
    try {
      for await (const output of this.options.runtime.logs(session.id, this.namespace, session.controller.signal)) {
        session.output += output;
        this.publish(session, { type: "output", data: output });
      }
    } catch (err) {
      if (session.state === "running") {
        session.state = "failed";
        session.error = errorMessage(err);
        this.publishState(session);
      }
    }
  }

  private ensureNoRunningLogin(harness: string): void {
    for (const session of this.sessions.values()) {
      if (session.harness === harness && session.state === "running") {
        throw new Error(`A login Job is already running for ${harness}.`);
      }
    }
  }

  private status(session: ActiveLogin): LoginStatus {
    const device = parseDeviceCode(session.output);
    return {
      id: session.id,
      harness: session.harness,
      state: session.state,
      output: session.output,
      ...(device === null ? {} : { device }),
      ...(session.error === undefined ? {} : { error: session.error }),
    };
  }

  private publishState(session: ActiveLogin): void {
    this.publish(session, { type: "state", data: this.status(session) });
  }

  private publish(session: ActiveLogin, event: LoginEvent): void {
    for (const subscriber of session.subscribers) {
      subscriber(event);
    }
  }
}

function validateHarness(value: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(value)) {
    throw new Error("harness must contain lowercase letters, numbers, or hyphens");
  }
  return value;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "login Job failed";
}
