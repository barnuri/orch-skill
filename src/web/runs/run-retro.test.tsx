import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom } from "../test/dom";
import { buildRetro, parseEvents } from "../../../skills/orch/core/runs/retro";
import { parseViewParam } from "../lib/run-table";
import { RunRetro } from "./RunRetro";

const uninstall = installDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

afterEach(() => cleanup());
afterAll(uninstall);

const state = {
  run_id: "R1", status: "done", started: "2026-01-01T10:00:00Z", finished: "2026-01-01T11:00:00Z", edges: [],
  nodes: [{ id: "a", label: "a", status: "done", created: "2026-01-01T10:00:00Z", started: "2026-01-01T10:00:00Z", finished: "2026-01-01T10:10:00Z" }],
};
const events = parseEvents('{"at":"2026-01-01T10:00:00Z","kind":"status","node":"a","to":"running"}\n{"at":"2026-01-01T10:10:00Z","kind":"status","node":"a","to":"done"}\n');
const retro = buildRetro({ state, events, requirements: [{ id: "R9", status: "in_progress", created: "2026-01-01T10:00:00Z" }], now: "2026-01-01T12:00:00Z" });

test("the Retro tab shows facts, findings with fixes, idle intervals and the next-run section", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["run-retro:R1"], { retro, markdown: "", next: "- T1: queue the next round early" });
  render(
    <QueryClientProvider client={client}>
      <RunRetro runId="R1" live={false} />
    </QueryClientProvider>,
  );
  expect(screen.getByText("T1")).toBeTruthy();
  expect(screen.getByText(/Turn on the idle autopilot/)).toBeTruthy();
  expect(screen.getAllByText("unknown").length).toBeGreaterThan(0);
  expect(screen.getByText(/queue the next round early/)).toBeTruthy();
});

test("?view=retro selects the Retro tab", () => {
  expect(parseViewParam("#/run/x?view=retro")).toBe("retro");
});
