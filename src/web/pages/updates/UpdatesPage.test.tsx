import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";

import type { DeployHistory } from "../../../shared/types/build-info";
import { installDom } from "../../test/dom";
import { build, SHA } from "../../test/build-fixture";

const uninstall = installDom();

const { act, cleanup, fireEvent, render, screen, waitFor, within } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ConfirmProvider } = await import("../../components/ConfirmDialog");
const { ToastProvider } = await import("../../components/Toast");
const { LOCAL_HOST, selectHost } = await import("../../api/hosts");
const { UpdatesPage } = await import("./UpdatesPage");
const { UpdatesDot } = await import("../../shell/UpdatesDot");

const realFetch = globalThis.fetch;
const WIN = { id: "windows-pc", name: "Windows PC" };
const HOST = { id: WIN.id, name: WIN.name, url: "https://win.tail.ts.net:6724", token_file: "t", added_at: "2026-12-10T10:00:00Z", allow_lan: false };
const NEW_SHA = "b".repeat(40);
const OLD_SHA = "c".repeat(40);

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const history = (items: DeployHistory["items"] = []): DeployHistory => ({ items });

interface Routes {
  hosts?: unknown[];
  local?: Response | (() => Response);
  remote?: Response | (() => Response);
  localHistory?: DeployHistory | Response;
  remoteHistory?: DeployHistory | Response;
  check?: Response;
  deploy?: Response;
}

let calls: { method: string; url: string }[] = [];

function serve(r: Routes = {}): void {
  const pick = (v: Response | (() => Response) | undefined, fallback: Response): Response => (v === undefined ? fallback : typeof v === "function" ? v() : v.clone());
  const hist = (v: DeployHistory | Response | undefined): Response => (v instanceof Response ? v.clone() : json(200, v ?? history()));
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: r.hosts ?? [] }));
    if (method === "POST" && url.endsWith("/build/check")) return Promise.resolve(r.check ?? json(200, build()));
    if (method === "POST" && url.endsWith("/build/deploy")) return Promise.resolve(r.deploy ?? json(202, { ok: true, restart_in_ms: 0 }));
    const remote = url.startsWith("/api/remote/windows-pc/");
    if (url.endsWith("/build/history")) return Promise.resolve(hist(remote ? r.remoteHistory : r.localHistory));
    if (url.endsWith("/build")) return Promise.resolve(remote ? pick(r.remote, json(200, build())) : pick(r.local, json(200, build())));
    return Promise.resolve(json(404, { error: "not found" }));
  }) as typeof fetch;
}

function app(children: ReactNode = <UpdatesPage />) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><ConfirmProvider>{children}</ConfirmProvider></ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls = [];
  selectHost(LOCAL_HOST);
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

const detail = async (): Promise<HTMLElement> => (await screen.findByRole("heading", { level: 2, name: "This PC" })).closest("section") as HTMLElement;

describe("UpdatesPage states", () => {
  test("up to date: version facts, no missing commits, Update now off with the reason", async () => {
    serve();
    app();
    const section = await detail();
    await waitFor(() => expect(section.textContent).toContain("Up to date with master."));
    expect(within(section).getByText("aaaaaaa").closest("a")?.getAttribute("href")).toBe(`https://github.com/barnuri/orch-skill/commit/${SHA}`);
    expect(section.textContent).toContain("origin/master");
    expect(section.textContent).toContain("1.0.0");
    expect((within(section).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(section).getByTestId("update-reason").textContent).toContain("Already up to date");
    expect(screen.queryByTestId("restart-needed")).toBeNull();
  });

  test("behind: lists the missing commits with link, author and date, and the total", async () => {
    const missing = [
      { sha: NEW_SHA, subject: "Add the Updates page", date: "2026-12-13T09:00:00Z", author: "Bar" },
      { sha: OLD_SHA, subject: "Fix the proxy", date: "2026-12-13T08:00:00Z", author: "Nuri" },
    ];
    serve({ local: json(200, build({}, { behind: 2, missing })) });
    app();
    const section = await detail();
    expect((await within(section).findByText("Not in this version (2)")).tagName).toBe("H3");
    expect(within(section).getByText("Add the Updates page")).toBeTruthy();
    expect(section.textContent).toContain("Bar ·");
    expect(within(section).getByText("bbbbbbb").closest("a")?.getAttribute("href")).toBe(`https://github.com/barnuri/orch-skill/commit/${NEW_SHA}`);
    expect((within(section).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("failed deploy: shows the reason and links the failing checks of the attempted sha", async () => {
    serve({
      local: json(200, build({}, { behind: 1, failed: "GitHub checks failed: check=failure" })),
      localHistory: history([{ at: "2026-12-13T08:06:17Z", ok: false, state: "failed", waiting: null, checks: null, sha: OLD_SHA, short: "ccccccc", ref: "origin/master", reason: "GitHub checks failed: check=failure", skipped_checks: null, skipped_detail: null, checks_url: `https://github.com/barnuri/orch-skill/commit/${OLD_SHA}/checks` }]),
    });
    app();
    const failed = await screen.findByTestId("deploy-failed");
    expect(failed.textContent).toContain("GitHub checks failed: check=failure");
    await waitFor(() => expect(within(failed).getByRole("link", { name: /failing checks/ }).getAttribute("href")).toBe(`https://github.com/barnuri/orch-skill/commit/${OLD_SHA}/checks`));
    const list = await screen.findByRole("heading", { name: "Deploy history" });
    expect(list.closest("section")?.textContent).toContain("Failed");
  });

  test("restart needed when the boot head differs from the deployed sha", async () => {
    serve({ local: json(200, build({ boot_head: OLD_SHA, missing_total: 3, changed_files: { count: 2, newest: [] } })) });
    app();
    const note = await screen.findByTestId("restart-needed");
    expect(note.textContent).toContain("Restart needed");
    expect(note.textContent).toContain("ccccccc");
    expect(note.textContent).toContain("3 commits on disk are not in the running server");
    expect(note.textContent).toContain("2 source files changed");
  });

  test("busy: warns that chats are cut", async () => {
    serve({ local: json(200, build({ busy: { chats_streaming: 2, runs_running: 1 } }, { behind: 1 })) });
    app();
    const busy = await screen.findByText(/2 chats are streaming/);
    expect(busy.closest("p")?.textContent).toContain("1 run node is running");
  });

  test("update unavailable shows the host's reason, not a dead button", async () => {
    serve({ local: json(200, build({ update: { available: false, reason: "This host has no deploy yet. Run `bun scripts/deploy.ts` on it once." } }, { behind: 1 })) });
    app();
    const section = await detail();
    expect((await within(section).findByTestId("update-reason")).textContent).toContain("no deploy yet");
    expect((within(section).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("no deploy checkout and the server can set up: the button reads Set up updates, asks first, then posts deploy", async () => {
    selectHost(WIN);
    const setup = { available: true, reason: "This host has no deploy checkout yet. Set up updates runs the first deploy from the running checkout.", setup: true, command: "bun scripts/deploy.ts" };
    serve({ hosts: [HOST], remote: json(200, build({ update: setup }, null)) });
    app();
    const section = (await screen.findByRole("heading", { level: 2, name: WIN.name })).closest("section") as HTMLElement;
    const button = await within(section).findByRole("button", { name: "Set up updates" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(within(section).getByTestId("setup-hint").textContent).toContain("no deploy checkout");
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(dialog.textContent).toContain("bun scripts/deploy.ts");
    fireEvent.click(within(dialog).getByRole("button", { name: "Set up updates", hidden: true }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/remote/windows-pc/api/build/deploy")).toHaveLength(1));
  });

  test("no deploy checkout and the server cannot set up (older host): the exact command is shown, not a bare disabled button", async () => {
    selectHost(WIN);
    serve({ hosts: [HOST], remote: json(200, build({ update: { available: false, reason: "This host has no deploy yet. Run `bun scripts/deploy.ts` on it once." } }, null)) });
    app();
    const section = (await screen.findByRole("heading", { level: 2, name: WIN.name })).closest("section") as HTMLElement;
    expect((await within(section).findByTestId("manual-command")).textContent).toContain("bun scripts/deploy.ts");
    expect((within(section).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("git refuses the host's folder (dubious ownership): the page shows the exact fix command", async () => {
    selectHost(WIN);
    const error = "git rev-parse failed: fatal: detected dubious ownership in repository at 'E:/Projects/OpenSource/orch-skill'";
    serve({ hosts: [HOST], remote: json(200, build({ error }, null)) });
    app();
    const section = (await screen.findByRole("heading", { level: 2, name: WIN.name })).closest("section") as HTMLElement;
    expect((await within(section).findByTestId("git-refused")).textContent).toContain('git config --global --add safe.directory "E:/Projects/OpenSource/orch-skill"');
  });

  test("an older remote without the history endpoint says so", async () => {
    selectHost(WIN);
    serve({ hosts: [HOST], remoteHistory: json(404, { error: "not found" }) });
    app();
    expect(await screen.findByText(/does not report deploy history/)).toBeTruthy();
  });
});

describe("hosts table", () => {
  test("lists This PC and every registered host with version, behind and status", async () => {
    serve({ hosts: [HOST], remote: json(200, build({}, { sha: NEW_SHA, short: "bbbbbbb", behind: 4 })) });
    app();
    const table = await screen.findByRole("table");
    const win = (await within(table).findByRole("button", { name: "Windows PC" })).closest("tr") as HTMLElement;
    await waitFor(() => expect(win.textContent).toContain("bbbbbbb"));
    expect(win.textContent).toContain("Behind");
    expect(win.textContent).toContain("4");
    const pc = within(table).getByRole("button", { name: "This PC" }).closest("tr") as HTMLElement;
    await waitFor(() => expect(pc.textContent).toContain("Up to date"));
  });

  test("an unreachable remote shows a clear message and no Update, not a spinner", async () => {
    serve({ hosts: [HOST], remote: json(502, { error: "remote host unavailable" }) });
    app();
    const win = (await screen.findByRole("button", { name: "Windows PC" })).closest("tr") as HTMLElement;
    await waitFor(() => expect(win.textContent).toContain("Unreachable"));
    expect(win.textContent).toContain("remote host unavailable");
    expect((within(win).getByRole("button", { name: "Update" }) as HTMLButtonElement).disabled).toBe(true);
    expect(win.textContent).not.toContain("Checking");
  });

  test("a remote that refuses the token reads no permission", async () => {
    serve({ hosts: [HOST], remote: json(403, { error: "forbidden" }) });
    app();
    const win = (await screen.findByRole("button", { name: "Windows PC" })).closest("tr") as HTMLElement;
    await waitFor(() => expect(win.textContent).toContain("No permission"));
    expect(win.textContent).toContain("forbidden");
  });

  test("viewing an unreachable host shows its message and a retry on the detail", async () => {
    selectHost(WIN);
    serve({ hosts: [HOST], remote: () => new Response("", { status: 504 }) });
    app();
    const alert = (await screen.findAllByRole("alert")).find((a) => a.className === "page-error") as HTMLElement;
    expect(alert.textContent).toContain("Windows PC is not available");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByLabelText("Loading")).toBeNull();
  });

  test("a host that is offline (fetch rejects) is unreachable", async () => {
    serve({ hosts: [HOST] });
    const inner = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith("/api/remote/") ? Promise.reject(new TypeError("offline")) : inner(input, init))) as typeof fetch;
    app();
    const win = (await screen.findByRole("button", { name: "Windows PC" })).closest("tr") as HTMLElement;
    await waitFor(() => expect(win.textContent).toContain("did not answer"));
  });
});

describe("actions", () => {
  test("Update now asks first; Cancel sends nothing, confirm posts /api/build/deploy", async () => {
    serve({ local: json(200, build({}, { behind: 1 })) });
    app();
    const section = await detail();
    const button = await within(section).findByRole("button", { name: "Update now" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(dialog.textContent).toContain("Update This PC?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel", hidden: true }));
    await act(() => Bun.sleep(30));
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(button);
    const again = await screen.findByRole("dialog", { hidden: true });
    fireEvent.click(within(again).getByRole("button", { name: "Update now", hidden: true }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/build/deploy")).toHaveLength(1));
    await within(section).findByRole("button", { name: "Updating…" });
  });

  test("skip checks: the box shows only after a GitHub checks failure, a confirm names the check, deploy posts skip_checks=1", async () => {
    serve({ local: json(200, build({}, { behind: 1, failed: "GitHub checks failed: CI=failure" })) });
    app();
    const section = await detail();
    const box = (await within(section).findByLabelText("Skip GitHub checks for this update")) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const button = within(section).getByRole("button", { name: "Update now" });
    fireEvent.click(button);
    const plain = await screen.findByRole("dialog", { hidden: true });
    expect(plain.textContent).not.toContain("CI=failure");
    fireEvent.click(within(plain).getByRole("button", { name: "Cancel", hidden: true }));
    fireEvent.click(box);
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(dialog.textContent).toContain("CI=failure");
    expect(dialog.textContent).toContain("still runs the local typecheck and tests");
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip checks and update", hidden: true }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/build/deploy?skip_checks=1")).toHaveLength(1));
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/build/deploy")).toBe(false);
  });

  test("skip checks: no box when the last deploy failed on something else, remote hosts skip through the proxy", async () => {
    serve({ local: json(200, build({}, { behind: 1, failed: "tests failed: x" })) });
    const first = app();
    const section = await detail();
    await within(section).findByRole("button", { name: "Update now" });
    expect(within(section).queryByLabelText("Skip GitHub checks for this update")).toBeNull();
    first.unmount();
    serve({ hosts: [HOST], remote: json(200, build({}, { behind: 1, failed: "GitHub checks failed: CI=failure" })) });
    app();
    fireEvent.click(await screen.findByRole("button", { name: "Windows PC" }));
    const win = (await screen.findByRole("heading", { level: 2, name: "Windows PC" })).closest("section") as HTMLElement;
    fireEvent.click(await within(win).findByLabelText("Skip GitHub checks for this update"));
    fireEvent.click(within(win).getByRole("button", { name: "Update now" }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Skip checks and update", hidden: true }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/remote/windows-pc/api/build/deploy?skip_checks=1")).toBe(true));
  });

  test("history shows the owner's skip note", async () => {
    serve({ local: json(200, build({}, { behind: 0 })), localHistory: history([{ at: "2026-12-13T08:06:17Z", ok: true, state: "deployed", waiting: null, checks: null, sha: NEW_SHA, short: "bbbbbbb", ref: "origin/master", reason: null, skipped_checks: "checks skipped by the owner", skipped_detail: "CI=failure", checks_url: null }]) });
    app();
    expect((await screen.findByTestId("history-skipped")).textContent).toContain("checks skipped by the owner");
  });

  test("history lists the checks waited for, ignored with the reason, failed, and the waiting entry", async () => {
    const checks = { host: "macos", waited: ["check", "docker-smoke"], ignored: [{ name: "windows", reason: "windows check, this host is macos" }], failed: ["lint=failure"], pending: [], retried: ["check"] };
    serve({
      local: json(200, build({}, { behind: 0 })),
      localHistory: history([
        { at: "2026-12-13T09:00:00Z", ok: false, state: "waiting", waiting: "waiting for check", checks: null, sha: NEW_SHA, short: "bbbbbbb", ref: "origin/master", reason: null, skipped_checks: null, skipped_detail: null, checks_url: null },
        { at: "2026-12-13T08:06:17Z", ok: false, state: "failed", waiting: null, checks, sha: OLD_SHA, short: "ccccccc", ref: "origin/master", reason: "GitHub checks failed: lint=failure", skipped_checks: null, skipped_detail: null, checks_url: null },
      ]),
    });
    app();
    const list = await screen.findByTestId("history-checks");
    expect(list.textContent).toContain("Waited for (macos): check, docker-smoke");
    expect(list.textContent).toContain("Ignored windows: windows check, this host is macos");
    expect(list.textContent).toContain("Failed: lint=failure");
    expect(list.textContent).toContain("Reran known flake: check");
    expect(screen.getByTestId("history-waiting").textContent).toContain("waiting for check");
  });

  test("a table row updates a remote host through its proxy", async () => {
    serve({ hosts: [HOST], remote: json(200, build({}, { behind: 2 })) });
    app();
    const win = (await screen.findByRole("button", { name: "Windows PC" })).closest("tr") as HTMLElement;
    const update = within(win).getByRole("button", { name: "Update" });
    await waitFor(() => expect((update as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(update);
    const dialog = await screen.findByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Update now", hidden: true }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/remote/windows-pc/api/build/deploy")).toBe(true));
  });

  test("a refused update shows the reason", async () => {
    serve({ local: json(200, build({}, { behind: 1 })), deploy: json(409, { error: "no current deploy", command: "bun scripts/deploy.ts" }) });
    app();
    const section = await detail();
    const button = await within(section).findByRole("button", { name: "Update now" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole("dialog", { hidden: true })).getByRole("button", { name: "Update now", hidden: true }));
    expect(await screen.findByText("no current deploy")).toBeTruthy();
    expect((within(section).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("Check now fetches on the host and shows the new commits", async () => {
    serve({ check: json(200, build({}, { behind: 1, missing: [{ sha: NEW_SHA, subject: "Fresh on master", date: "2026-12-13T10:00:00Z", author: "Bar" }] })) });
    app();
    const section = await detail();
    await within(section).findByText("Up to date with master.");
    fireEvent.click(within(section).getByRole("button", { name: "Check now" }));
    expect(await within(section).findByText("Fresh on master")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/build/check")).toBe(true);
  });

  test("Check now that cannot fetch origin keeps the last state and says why", async () => {
    serve({ check: json(502, { error: "git fetch failed: could not resolve host" }) });
    app();
    const section = await detail();
    await within(section).findByText("Up to date with master.");
    fireEvent.click(within(section).getByRole("button", { name: "Check now" }));
    expect((await within(section).findByRole("alert")).textContent).toContain("git fetch failed");
    expect(section.textContent).toContain("Up to date with master.");
  });
});

describe("rail dot", () => {
  test("shows when any host is behind", async () => {
    serve({ hosts: [HOST], remote: json(200, build({}, { behind: 1 })) });
    app(<UpdatesDot />);
    expect(await screen.findByRole("img", { name: "An update is waiting" })).toBeTruthy();
  });

  test("shows when the last deploy failed", async () => {
    serve({ local: json(200, build({}, { failed: "GitHub checks failed: x" })) });
    app(<UpdatesDot />);
    expect(await screen.findByRole("img", { name: "An update is waiting" })).toBeTruthy();
  });

  test("hidden when everything is up to date or unreachable", async () => {
    serve({ hosts: [HOST], remote: json(502, { error: "down" }) });
    const { container } = app(<UpdatesDot />);
    await act(() => Bun.sleep(80));
    expect(container.querySelector(".rail-dot")).toBeNull();
  });
});

describe("Agent Sandbox host", () => {
  const SANDBOX = { id: "agent-sandbox", name: "Agent Sandbox", url: "http://127.0.0.1:6743", token_file: "", added_at: "2026-12-14T10:00:00Z", allow_lan: false, builtin: true, label: "inside the sandbox cluster" };

  const plan = { checkedAt: "2026-12-14T10:00:00Z", toBuild: ["dispatcher"], runningTasks: [{ name: "agent-chat-s-1", kind: "chat", startedAt: null }], rows: [{ id: "dispatcher", label: "Dispatcher", repo: "barnuri/agent-sandbox", runningRef: "gapold2-6655f0e", runningSha: "6655f0e", masterSha: "df5f77e", state: "behind", missing: [{ sha: "df5f77e1234", subject: "Fix the thing", author: "Bar", date: "2026-12-13T10:00:00Z", url: "https://github.com/x/commit/df5f77e" }], missingTotal: 1, note: null }] };
  const status = (extra: Record<string, unknown> = {}) => ({ supported: true, state: "idle", message: "", stage: null, fix: null, rolledBack: false, plan, planError: null, startedAt: null, finishedAt: null, lineCount: 0, lines: [], history: [], ...extra });

  test("the row opens the panel: missing commits, confirm lists running tasks, Update posts with confirmation", async () => {
    const posts: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: [SANDBOX] }));
      if (url.endsWith("/api/sandbox/update/status")) return Promise.resolve(json(200, status()));
      if (url.endsWith("/api/sandbox/update") && init?.method === "POST") { posts.push(String(init.body)); return Promise.resolve(json(202, status({ state: "running" }))); }
      if (url.includes("/api/remote/agent-sandbox/")) return Promise.resolve(json(200, build({}, { behind: 4 })));
      return Promise.resolve(json(200, build()));
    }) as typeof fetch;
    app();
    const cell = await screen.findByRole("button", { name: "Agent Sandbox" });
    const row = cell.closest("tr") as HTMLElement;
    expect(row.textContent).toContain("inside the sandbox cluster");
    fireEvent.click(within(row).getByRole("button", { name: "Review and update" }));
    const panel = await screen.findByTestId("sandbox-update");
    await waitFor(() => expect(panel.textContent).toContain("Fix the thing"));
    expect(panel.textContent).toContain("Behind by 1");
    fireEvent.click(within(panel).getByRole("button", { name: "Update now" }));
    const dialog = await screen.findByRole("dialog", { hidden: true });
    expect(dialog.textContent).toContain("agent-chat-s-1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Update now", hidden: true }));
    await waitFor(() => expect(posts).toEqual(['{"confirmRunningTasks":true}']));
  });

  test("a reconciler drift report names desired and deployed revisions", async () => {
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: [SANDBOX] }));
      if (url.endsWith("/api/sandbox/update/status")) return Promise.resolve(json(200, status({ reconciler: { state: "drift", error: null, ageMs: 1000, report: { schemaVersion: 1, at: "2026-12-14T10:00:00Z", enabled: true, result: "applied", desiredSha: "sha-new", desired: { worker: "sha-new" }, deployed: { worker: "sha-old" }, drift: ["worker"] }, drift: [{ name: "worker", actual: "sha-old", desired: "sha-new" }] } })));
      if (url.includes("/api/remote/agent-sandbox/")) return Promise.resolve(json(200, build({}, { behind: 0 })));
      return Promise.resolve(json(200, build()));
    }) as typeof fetch;
    app();
    fireEvent.click(within((await screen.findByRole("button", { name: "Agent Sandbox" })).closest("tr") as HTMLElement).getByRole("button", { name: "Review and update" }));
    const drift = await screen.findByTestId("sandbox-reconciler-drift");
    expect(drift.textContent).toContain("Desired sha-new");
    expect(drift.textContent).toContain("worker: sha-old → sha-new");
  });

  test("a remote whose orch is older answers 404: Update is off with the reason", async () => {
    const REMOTE = { ...SANDBOX, id: "win--agent-sandbox", name: "Win - Agent Sandbox" };
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: [REMOTE] }));
      if (url.endsWith("/sandbox/update/status")) return Promise.resolve(json(404, { error: "not found" }));
      return Promise.resolve(json(200, build()));
    }) as typeof fetch;
    app();
    fireEvent.click(within((await screen.findByRole("button", { name: "Win - Agent Sandbox" })).closest("tr") as HTMLElement).getByRole("button", { name: "Review and update" }));
    const panel = await screen.findByTestId("sandbox-update");
    await waitFor(() => expect(panel.textContent).toContain("older than this feature"));
    expect((within(panel).getByRole("button", { name: "Update now" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Update orch on Win" }));
    expect(localStorage.getItem("orch-selected-host")).toContain('"id":"win"');
  });

  test("a sandbox host shows the panel and a link to its plain host", async () => {
    const REMOTE = { ...SANDBOX, id: "win--agent-sandbox", name: "Win - Agent Sandbox" };
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: [REMOTE] }));
      if (url.endsWith("/sandbox/update/status")) return Promise.resolve(json(200, status()));
      return Promise.resolve(json(200, build()));
    }) as typeof fetch;
    app();
    fireEvent.click(within((await screen.findByRole("button", { name: "Win - Agent Sandbox" })).closest("tr") as HTMLElement).getByRole("button", { name: "Review and update" }));
    const panel = await screen.findByTestId("sandbox-update");
    expect(within(panel).getByRole("button", { name: "Orch update of Win" })).toBeTruthy();
  });

  test("unreachable shows the exact fix from the server", async () => {
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/hosts")) return Promise.resolve(json(200, { items: [SANDBOX] }));
      if (url.includes("/api/remote/agent-sandbox/")) return Promise.resolve(json(502, { error: "Restart the sandbox autostart (launchctl kickstart -k gui/501/com.barnuri.agent-sandbox)" }));
      return Promise.resolve(json(200, build()));
    }) as typeof fetch;
    app();
    const cell = await screen.findByRole("button", { name: "Agent Sandbox" });
    const row = cell.closest("tr") as HTMLElement;
    await waitFor(() => expect(row.textContent).toContain("launchctl kickstart"));
  });
});
