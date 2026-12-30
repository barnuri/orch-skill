import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { installDom } from "../test/dom";
import type { RunNode } from "../../shared/types/run-node";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent, waitFor, within } = await import("@testing-library/react");
const { api } = await import("../api/client");
const { ToastProvider } = await import("../components/Toast");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { NodeActions, NodeWarnings } = await import("./NodeActions");

afterEach(cleanup);
afterAll(uninstall);

const node = (over: Partial<RunNode>): RunNode =>
  ({ id: "n1", label: "n1", status: "pending", profile: null, adapter: null, job_id: null, started: null, finished: null, error: null, log_tail: [], ...over }) as RunNode;
const actions = (n: RunNode) =>
  render(
    <ToastProvider>
      <ConfirmProvider>
        <NodeActions runId="r1" node={n} />
      </ConfirmProvider>
    </ToastProvider>,
  );

describe("NodeActions", () => {
  test("error node: Retry and Tell, no Stop", () => {
    actions(node({ status: "error" }));
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Tell" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
  test("skipped node has Retry", () => {
    actions(node({ status: "skipped" }));
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeNull();
  });
  test("running node: Stop, no Retry", () => {
    actions(node({ status: "running" }));
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
  test("Stop waits for confirmation and Cancel leaves the job running", async () => {
    const cancel = spyOn(api, "cancelNode").mockResolvedValue({ kind: "ok", body: { ok: true }, etag: null });
    try {
      actions(node({ status: "running" }));
      const stop = screen.getByRole("button", { name: "Stop" });
      fireEvent.click(stop);
      expect(cancel).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(cancel).not.toHaveBeenCalled();

      fireEvent.click(stop);
      const dialog = screen.getByRole("dialog", { name: "Stop n1?" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
      await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
      expect(cancel).toHaveBeenCalledWith("r1", "n1");
    } finally {
      cancel.mockRestore();
    }
  });
  test("warnings render one line each", () => {
    render(<NodeWarnings node={node({ status: "error", error: "boom" })} />);
    expect(screen.getByText("Error: boom")).not.toBeNull();
  });
});
