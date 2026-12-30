import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isClosedTaskState, sandboxTaskState } from "../../../shared/dto/sandbox";
import type { TaskTest } from "../../../shared/dto/sandbox-free-keys";
import { sourceTaskTest, TASK_TEST_MODELS, TASK_TEST_REPO, TASK_TEST_TITLE, taskTestBodyWithLine } from "../../../shared/task-test";
import { writeAtomic } from "../../files/atomic-write";

const POLL_MS = 15_000;
const TIMEOUT_MS = 30 * 60_000;

export class TaskTestBusyError extends Error {}
export class NoTaskTestError extends Error {}

export type Forward = (method: "GET" | "POST", path: string, body?: unknown) => Promise<Response>;

export interface TaskTestsOptions {
  readonly home: string;
  readonly forward: Forward;
  readonly now?: () => number;
  readonly pollMs?: number;
  readonly timeoutMs?: number;
}

/** The last task test per provider, saved in `<home>/sandbox/task-tests.json` (written by the server only, like chat history). One test runs at a time. */
export class TaskTests {
  private readonly file: string;
  private running: Promise<void> | null = null;

  constructor(private readonly options: TaskTestsOptions) {
    this.file = join(options.home, "sandbox", "task-tests.json");
  }

  get(provider: string): TaskTest | null {
    return this.read()[provider] ?? null;
  }

  /** Every saved record by id (providers and sources). */
  all(): Readonly<Record<string, TaskTest>> {
    return this.read();
  }

  /** Starts a test and returns at once. The result lands in the store when the task ends. */
  start(provider: string): TaskTest {
    const modelled = (TASK_TEST_MODELS as Readonly<Record<string, string | undefined>>)[provider];
    const test = modelled === undefined ? sourceTaskTest(provider) : { model: modelled, pinLine: `sandbox-model: ${modelled}` };
    if (test === null) throw new NoTaskTestError(`${provider} has no task test model`);
    const { model } = test;
    if (this.running !== null) throw new TaskTestBusyError("another task test is running");
    const record: TaskTest = { provider, model, status: "running", at: new Date(this.now()).toISOString(), seconds: null, prUrl: null, message: "" };
    this.save(record);
    this.running = this.run(record, test.pinLine).finally(() => {
      this.running = null;
    });
    return record;
  }

  /** Resolves when the running test ended. For tests. */
  async idle(): Promise<void> {
    await this.running;
  }

  private async run(record: TaskTest, pinLine: string): Promise<void> {
    const started = this.now();
    const finish = (status: Exclude<TaskTest["status"], "running">, message: string, prUrl: string | null): void =>
      this.save({ ...record, status, message, prUrl, seconds: Math.round((this.now() - started) / 1000) });
    try {
      const created = await this.options.forward("POST", "/tasks", { repo: TASK_TEST_REPO, title: TASK_TEST_TITLE, body: taskTestBodyWithLine(pinLine), privacy: "any" });
      if (created.status !== 201) return finish("failed", `the dispatcher refused the task (HTTP ${created.status})`, null);
      const { id } = (await created.json()) as { id: string };
      const deadline = started + (this.options.timeoutMs ?? TIMEOUT_MS);
      while (this.now() < deadline) {
        await new Promise((done) => setTimeout(done, this.options.pollMs ?? POLL_MS));
        const response = await this.options.forward("GET", `/tasks/${id}`);
        if (!response.ok) continue;
        const task = (await response.json()) as { state: string; pr_url: string | null; reason: string | null };
        const state = sandboxTaskState(task);
        if (isClosedTaskState(state)) { return finish("closed", state, null); }
        if (task.pr_url !== null && task.pr_url !== undefined) return finish("pr_opened", "", task.pr_url);
        if (task.state === "failed" || task.state === "cancelled") return finish("failed", (task.reason ?? task.state).slice(0, 500), null);
      }
      finish("failed", "no pull request after the time limit", null);
    } catch (error: unknown) {
      finish("failed", error instanceof Error ? error.message.slice(0, 300) : "the test failed", null);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private read(): Record<string, TaskTest> {
    if (!existsSync(this.file)) return {};
    try {
      const all = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, TaskTest>;
      for (const record of Object.values(all)) {
        // A test left "running" by a restart of the server is over.
        if (record.status === "running" && this.running === null) Object.assign(record, { status: "failed", message: "interrupted by a restart of the orch server" });
      }
      return all;
    } catch {
      return {};
    }
  }

  private save(record: TaskTest): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeAtomic(this.options.home, this.file, new TextEncoder().encode(JSON.stringify({ ...this.read(), [record.provider]: record })));
  }
}
