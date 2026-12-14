import { afterEach, describe, expect, mock, test } from "bun:test";
import { installDom } from "../test/dom";

installDom();
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { selectHost, LOCAL_HOST } = await import("../api/hosts");
const { SandboxHostGate } = await import("./SandboxHostGate");

afterEach(() => {
  cleanup();
  selectHost(LOCAL_HOST);
});

describe("SandboxHostGate", () => {
  test("shows the page on a normal host", () => {
    render(<SandboxHostGate page="Updates"><p>page body</p></SandboxHostGate>);
    expect(screen.getByText("page body")).toBeTruthy();
  });

  test("on a sandbox host it says the page is not available and offers the parent host", () => {
    selectHost({ id: "windows-pc--agent-sandbox", name: "Windows PC - Agent Sandbox" });
    const reload = mock(() => undefined);
    const gate = render(<SandboxHostGate page="Updates" reload={reload}><p>page body</p></SandboxHostGate>);
    expect(gate.queryByText("page body")).toBeNull();
    expect(screen.getByText("Updates is not available on the sandbox host")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Windows PC" }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("orch-selected-host")).toContain("windows-pc");
  });

  test("the built-in sandbox host offers This PC", () => {
    selectHost({ id: "agent-sandbox", name: "This PC - Agent Sandbox" });
    render(<SandboxHostGate page="Hosts"><p>page body</p></SandboxHostGate>);
    expect(screen.getByRole("button", { name: "Open This PC" })).toBeTruthy();
  });
});
