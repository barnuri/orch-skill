import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { AutoMergeToggle, MergeButton, mergeBlock } = await import("./PrMerge");

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const T = "11111111-1111-4111-8111-111111111111";
const preview = (over: Record<string, unknown> = {}) => ({
  task_id: T, repo: "a/b", pr: { number: 3, title: "Add cache", url: "https://github.com/a/b/pull/3", open: true },
  checks: { state: "green", items: [{ name: "ci", state: "green" }] }, changed_lines: 12, files: 2, mergeable: true, mergeable_state: "clean",
  method: "squash", can_merge: true, blocked_reason: null, auto_merge_pr: false, ...over,
});
let calls: string[] = [];
function stub(handler: (path: string, method: string) => Response): void {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, "").split("?")[0] ?? "";
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    return Promise.resolve(handler(path, method));
  }) as unknown as typeof fetch;
}
const mount = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
afterEach(() => { cleanup(); globalThis.fetch = realFetch; calls = []; });

describe("merge dialog", () => {
  test("mergeBlock names the reason", () => {
    expect(mergeBlock(preview() as never)).toBeNull();
    expect(mergeBlock(preview({ can_merge: false, checks: { state: "red", items: [] } }) as never)).toBe("Checks are red.");
  });
  test("confirm is disabled when checks are red and the reason shows", async () => {
    stub(() => json(preview({ can_merge: false, blocked_reason: "Checks failed", checks: { state: "red", items: [{ name: "ci", state: "red" }] } })));
    mount(<MergeButton taskId={T} />);
    fireEvent.click(screen.getByText("Merge"));
    await waitFor(() => expect(screen.getByTestId("merge-reason").textContent).toBe("Checks failed"));
    expect((screen.getByText("Confirm merge") as HTMLButtonElement).disabled).toBe(true);
  });
  test("success posts the merge and calls onMerged", async () => {
    stub((_p, m) => (m === "POST" ? json({ merged: true, sha: "abc", method: "squash", pr: 3 }) : json(preview())));
    let merged = false;
    mount(<MergeButton taskId={T} onMerged={() => { merged = true; }} />);
    fireEvent.click(screen.getByText("Merge"));
    await waitFor(() => expect((screen.getByText("Confirm merge") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Confirm merge"));
    await waitFor(() => expect(merged).toBe(true));
    expect(calls.some((c) => c.startsWith("POST ") && c.endsWith("/merge"))).toBe(true);
    await waitFor(() => expect(document.querySelector("#toasts a")?.getAttribute("href")).toBe("https://github.com/a/b/pull/3"));
  });
  test("409 shows the reason and keeps the dialog", async () => {
    stub((_p, m) => (m === "POST" ? json({ error: { code: "conflict", message: "checks went red" } }, 409) : json(preview())));
    mount(<MergeButton taskId={T} />);
    fireEvent.click(screen.getByText("Merge"));
    await waitFor(() => expect((screen.getByText("Confirm merge") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Confirm merge"));
    await waitFor(() => expect(screen.getByTestId("merge-reason").textContent).toContain("checks went red"));
  });
});

describe("auto-merge toggle", () => {
  test("turns on with the chip", async () => {
    stub(() => json({ task_id: T, auto_merge_pr: true }));
    mount(<AutoMergeToggle taskId={T} initial={false} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByText("Auto-merge on")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.startsWith("PUT ") && c.endsWith("/automerge"))).toBe(true));
    expect(screen.getByText("Auto-merge on")).toBeTruthy();
  });
  test("rolls back on error", async () => {
    stub(() => json({ error: "boom" }, 500));
    mount(<AutoMergeToggle taskId={T} initial={false} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByText("Auto-merge on")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Auto-merge on")).toBeNull());
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  });
});
