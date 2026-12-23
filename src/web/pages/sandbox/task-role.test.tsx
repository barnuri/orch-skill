import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { installDom } from "../../test/dom";
import { selectionNote, withRoleLine, TASK_ROLES } from "./task-role";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../../components/Toast");
const { TaskForm } = await import("./TaskForm");
setDefaultTimeout(15_000);
const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function submit(pick?: string): Promise<Record<string, unknown>> {
  const posts: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/capabilities")) return json({ sandbox: true });
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return json({ id: "11111111-1111-4111-8111-111111111111", issue_url: "u" }, 201); }
    if (url.includes("/sandbox/repos")) return json({ repos: [{ full_name: "barnuri/demo", visibility: "public", private: false, privacy: "any", policy_source: "visibility", allowed: true, source: "configured", accessible: true }] });
    return json({});
  }) as typeof fetch;
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><TaskForm onCreated={() => {}} /></ToastProvider></QueryClientProvider>);
  await screen.findByText("Profile role");
  if (pick !== undefined) { fireEvent.click(screen.getByLabelText("Profile role")); fireEvent.click(await screen.findByText(pick)); }
  fireEvent.change(document.querySelector("input.sandbox-input")!, { target: { value: "QA" } });
  fireEvent.change(document.querySelector("textarea.sandbox-input")!, { target: { value: "do it" } });
  fireEvent.click(screen.getByText("Create task"));
  await waitFor(() => expect(posts.length).toBe(1));
  return posts[0]!;
}

describe("task role serialization", () => {
  test("line format for each role", () => {
    for (const role of TASK_ROLES) expect(withRoleLine("x", role)).toBe(`sandbox-profile-role: ${role}\n\nx`);
    expect(withRoleLine("", "any-profile")).toBe("sandbox-profile-role: any-profile");
  });
  test("selection note reads the task view only", () => {
    const sel = { kind: "selected", source: "hub-a", model: "m1", reason: null };
    expect(selectionNote({ state: "running", sources: [sel] })).toBe("Selected route hub-a (m1). Next action: worker is running");
    expect(selectionNote({ state: "queued", sources: [] })).toBeNull();
    expect(selectionNote({ state: "running", reason: null })).toBeNull();
    expect(selectionNote({ state: "failed", reason: "boom\n  bad", sources: [sel] })).toBe("Selected route hub-a (m1). Reason: boom bad. Next action: retry the task");
  });
  test("stale choice is dropped after a switch or quota wait", () => {
    const sel = { kind: "selected", source: "hub-a", model: null, reason: null };
    const note = selectionNote({ state: "waiting-quota", sources: [sel, { kind: "waiting-quota", source: null, model: null, reason: "limit" }] });
    expect(note).toBe("Waiting for quota. Reason: limit. Next action: wait for quota");
    expect(note).not.toContain("hub-a");
  });
  test("default submit is any-profile with no model pin", async () => {
    const post = await submit();
    expect(String(post.body)).toBe("sandbox-profile-role: any-profile\n\ndo it");
    for (const key of ["model", "profile", "harness", "source"]) expect(post).not.toHaveProperty(key);
  });
  test("choosing Cheapest sends it and no stale pin", async () => {
    const post = await submit("Any profile · Cheapest");
    expect(String(post.body)).toStartWith("sandbox-profile-role: any-profile-cheapest\n\n");
    expect(String(post.body)).not.toContain("any-profile\n");
    expect(post).not.toHaveProperty("model");
  });
});
