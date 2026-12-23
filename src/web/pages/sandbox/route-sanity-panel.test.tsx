import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { act, cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { RouteSanityPanel } = await import("./RouteSanityPanel");
const { routeSanityApi } = await import("../../api/route-sanity");
const { selectHost, LOCAL_HOST } = await import("../../api/hosts");

type Api = typeof routeSanityApi;
const cand = (model: string, over: Record<string, unknown> = {}) => ({ host: "local", route: "r", provider: "p", harness: "h", model, unavailableReason: null, free: true, ...over });
const row = (model: string, state: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  candidate: cand(model, over),
  state: { id: `id-${model}`, lastVerifiedSuccess: null, latestAttempt: null, ...state },
});
const ok = <T,>(body: T) => ({ kind: "ok" as const, body, etag: null });
const denied = { kind: "error" as const, status: 403, body: null };

let rows: ReturnType<typeof row>[];
let running = false;
let listResult: unknown;
const calls = { list: [] as string[], preview: [] as string[][], run: [] as string[][], cancel: 0 };

beforeEach(() => {
  rows = [row("m1"), row("m2"), row("m3")];
  running = false;
  listResult = undefined;
  calls.list = []; calls.preview = []; calls.run = []; calls.cancel = 0;
  const api = routeSanityApi as { -readonly [K in keyof Api]: Api[K] };
  spyOn(api, "list").mockImplementation(async (h: string) => { calls.list.push(h); return (listResult ?? ok({ rows, running })) as never; });
  spyOn(api, "preview").mockImplementation(async (_h: string, ids: readonly string[]) => { calls.preview.push([...ids]); return ok({ combos: rows.filter((r) => ids.includes(r.state.id)).map((r) => r.candidate), callCount: ids.length }) as never; });
  spyOn(api, "run").mockImplementation(async (_h: string, ids: readonly string[]) => { calls.run.push([...ids]); return ok({ combos: [], callCount: ids.length }) as never; });
  spyOn(api, "cancel").mockImplementation(async () => { calls.cancel++; return ok({ cancelled: true }) as never; });
});
afterEach(() => {
  cleanup();
  act(() => selectHost(LOCAL_HOST));
});

const box = (m: string) => screen.getByLabelText(`Select p h ${m}`) as HTMLInputElement;
const runBtn = () => screen.getByRole("button", { name: /Run selected/ }) as HTMLButtonElement;

describe("RouteSanityPanel", () => {
  test("checkbox selection previews and runs exactly the selected ids", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    fireEvent.click(box("m1"));
    fireEvent.click(box("m3"));
    expect(runBtn().textContent).toContain("(2)");
    fireEvent.click(runBtn());
    await screen.findByRole("group", { name: "Preview" });
    expect(calls.preview).toEqual([["id-m1", "id-m3"]]);
    expect(screen.getByText(/2 real calls will run/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Confirm run" }));
    await waitFor(() => expect(calls.run).toEqual([["id-m1", "id-m3"]]));
    expect(screen.queryByRole("group", { name: "Preview" })).toBeNull();
  });

  test("select all picks only selectable rows", async () => {
    rows = [row("m1"), row("m2", {}, { unavailableReason: "no key" }), row("m3", {}, { free: false })];
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    expect(box("m2").disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Select all shown"));
    expect(runBtn().textContent).toContain("(1)");
    fireEvent.click(runBtn());
    await screen.findByRole("group", { name: "Preview" });
    expect(calls.preview).toEqual([["id-m1"]]);
  });

  test("no empty submission: button disabled and nothing sent", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    expect(runBtn().disabled).toBe(true);
    fireEvent.click(runBtn());
    expect(calls.preview).toEqual([]);
    expect(calls.run).toEqual([]);
  });

  test("back from preview sends no run", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    fireEvent.click(box("m1"));
    fireEvent.click(runBtn());
    await screen.findByRole("group", { name: "Preview" });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("group", { name: "Preview" })).toBeNull();
    expect(calls.run).toEqual([]);
  });

  test("stale selection: a row that vanished is not submitted", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    fireEvent.click(box("m1"));
    fireEvent.click(box("m2"));
    rows = [row("m2"), row("m3")];
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByLabelText("Select p h m1")).toBeNull());
    expect(runBtn().textContent).toContain("(1)");
    fireEvent.click(runBtn());
    await screen.findByRole("group", { name: "Preview" });
    expect(calls.preview).toEqual([["id-m2"]]);
  });

  test("host change reloads the list for the new host and drops stale ids", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    fireEvent.click(box("m1"));
    rows = [row("x1", { id: "id-x1" })];
    act(() => selectHost({ id: "other", name: "Other" }));
    await waitFor(() => expect(calls.list).toContain("other"));
    await screen.findByLabelText("Select p h x1");
    expect(runBtn().textContent).toContain("(0)");
    expect(runBtn().disabled).toBe(true);
  });

  test("owner denial hides the panel", async () => {
    listResult = denied;
    const { container } = render(<RouteSanityPanel />);
    await waitFor(() => expect(calls.list.length).toBe(1));
    expect(container.textContent).toBe("");
  });

  test("cancellation while running calls cancel and refreshes", async () => {
    running = true;
    render(<RouteSanityPanel />);
    await screen.findByText("Running");
    expect(box("m1").disabled).toBe(true);
    const before = calls.list.length;
    running = false;
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls.cancel).toBe(1));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText("Running")).toBeNull());
  });

  test("last success stays visible after a later failure; Never when none", async () => {
    const at = "2026-12-01T10:00:00.000Z";
    rows = [
      row("m1", { lastVerifiedSuccess: at, latestAttempt: { at: "2026-12-02T10:00:00.000Z", result: "failed", actualModel: null, reason: "boom Bearer abc123" } }),
      row("m2"),
    ];
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    expect(screen.getByText(/Last verified success: (?!Never)/)).toBeTruthy();
    expect(screen.getByText(/Latest result: Failed/)).toBeTruthy();
    expect(screen.getByText("boom Bearer [redacted]")).toBeTruthy();
    expect(screen.getByText("Last verified success: Never")).toBeTruthy();
    expect(screen.getByText("Latest result: No attempt yet")).toBeTruthy();
  });

  test("row trigger previews and runs only that row", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    fireEvent.click(box("m1"));
    fireEvent.click(screen.getByRole("button", { name: "Run p h m2" }));
    await screen.findByRole("group", { name: "Preview" });
    expect(calls.preview).toEqual([["id-m2"]]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm run" }));
    await waitFor(() => expect(calls.run).toEqual([["id-m2"]]));
  });

  test("failed preview shows a notice and no preview group", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    (routeSanityApi.preview as unknown as { mockImplementation: (f: unknown) => void }).mockImplementation(async () => denied);
    fireEvent.click(box("m1"));
    fireEvent.click(runBtn());
    expect((await screen.findByRole("alert")).textContent).toBe("Preview failed.");
    expect(screen.queryByRole("group", { name: "Preview" })).toBeNull();
  });

  test("refused run shows a notice and keeps the preview", async () => {
    render(<RouteSanityPanel />);
    await screen.findByText("Route sanity");
    (routeSanityApi.run as unknown as { mockImplementation: (f: unknown) => void }).mockImplementation(async () => denied);
    fireEvent.click(box("m1"));
    fireEvent.click(runBtn());
    await screen.findByRole("group", { name: "Preview" });
    fireEvent.click(screen.getByRole("button", { name: "Confirm run" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Run was refused.");
    expect(screen.getByRole("group", { name: "Preview" })).toBeTruthy();
  });
});
