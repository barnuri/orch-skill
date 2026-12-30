import { afterAll, describe, expect, test } from "bun:test";
import { installDom } from "../test/dom";

// The DOM must exist before @testing-library/react is imported, so these are top-level awaits.
const uninstall = installDom();
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const { Checkbox, Chip, DeviceCodeModal, EmptyState, KpiTile, NumberInput, PermissionRow, QuotaCard, RangeInput, SecretField, SelectionBar, StepRail, Toggle } = await import("./index");
const { Select, nextActive } = await import("./Select");
const { Segmented, arrowStep } = await import("./Segmented");

afterAll(() => {
  cleanup();
  uninstall();
});

describe("pure helpers", () => {
  test("keyboard steps", async () => {
    expect(nextActive("ArrowDown", 2, 3)).toBe(2);
    expect(nextActive("Home", 2, 3)).toBe(0);
    expect(nextActive("ArrowUp", 0, 3)).toBe(0);
    expect(arrowStep("ArrowLeft")).toBe(-1);
    expect(arrowStep("x")).toBe(0);
  });
});

describe("components", () => {
  test("Toggle flips and respects disabled", async () => {
    const seen: boolean[] = [];
    const { rerender } = render(<Toggle label="Pause x" on onChange={(v) => seen.push(v)} />);
    fireEvent.click(screen.getByRole("switch", { name: "Pause x" }));
    rerender(<Toggle label="Pause x" on onChange={(v) => seen.push(v)} disabled />);
    fireEvent.click(screen.getByRole("switch", { name: "Pause x" }));
    expect(seen).toEqual([false]);
  });

  test("Select opens, picks with the keyboard and keeps a blank label for an unknown value", async () => {
    const picked: string[] = [];
    render(<Select aria-label="Pick" value="zzz" options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} onChange={(v) => picked.push(v)} />);
    const button = screen.getByRole("button", { name: "Pick" });
    expect(button.textContent).toBe("");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(button, { key: "ArrowDown" });
    fireEvent.keyDown(button, { key: "Enter" });
    expect(picked).toEqual(["b"]);
  });

  test("Segmented moves with arrows", async () => {
    const picked: string[] = [];
    render(<Segmented label="View" value="a" options={[{ value: "a", label: "A" }, { value: "b", label: "B" }]} onChange={(v) => picked.push(v)} />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "A" }), { key: "ArrowRight" });
    expect(picked).toEqual(["b"]);
  });

  test("EmptyState, KpiTile and Chip render their text", async () => {
    render(
      <>
        <EmptyState title="Nothing">fix it</EmptyState>
        <KpiTile label="Active" value="2/2" meta="all good" tone="ok" />
        <Chip status="failed" />
      </>,
    );
    expect(screen.getByText("Nothing")).toBeTruthy();
    expect(screen.getByText("2/2").parentElement?.className).toBe("kpi is-ok");
    expect(screen.getByText("failed").className).toBe("chip failed");
  });

  test("StepRail marks the current step and opens a selectable step", async () => {
    const opened: string[] = [];
    render(
      <StepRail
        steps={[
          { id: "models", label: "Models", status: "done", detail: "4/4" },
          { id: "github", label: "GitHub App", status: "current", onSelect: () => opened.push("github") },
          { id: "repos", label: "Repos", status: "pending" },
        ]}
      />,
    );
    const current = screen.getByText("GitHub App").closest("li");
    expect(current?.getAttribute("aria-current")).toBe("step");
    fireEvent.click(screen.getByRole("button", { name: /GitHub App/ }));
    expect(opened).toEqual(["github"]);
  });

  test("PermissionRow keeps its selected permission and reports changes", async () => {
    const changed: string[] = [];
    render(<PermissionRow name="Contents" value="read" risk="ok" riskLabel="Required" why="Push the agent branch" onChange={(level) => changed.push(level)} />);
    expect(screen.getByRole("radio", { name: "Read" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Write" }));
    expect(changed).toEqual(["write"]);
    expect(screen.getByText("Push the agent branch")).toBeTruthy();
  });

  test("SecretField masks, reveals, edits and tests a secret", async () => {
    const changed: string[] = [];
    const tested: string[] = [];
    render(<SecretField id="provider-key" label="API key" value="secret" testResult={{ status: "ok", message: "28 ms · 4 models" }} onChange={(value) => changed.push(value)} onTest={() => tested.push("test")} />);
    const input = screen.getByLabelText("API key");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Reveal API key" }));
    expect(input.getAttribute("type")).toBe("text");
    fireEvent.change(input, { target: { value: "new-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    expect(changed).toEqual(["new-secret"]);
    expect(tested).toEqual(["test"]);
    expect(screen.getByRole("status").textContent).toContain("28 ms");
  });

  test("DeviceCodeModal shows the code and live ANSI output and closes", async () => {
    const closed: string[] = [];
    render(<DeviceCodeModal title="Log in to Codex" code="ABCD-1234" verificationUrl="https://example.test/device" log={"\u001b[32mready\u001b[0m"} onClose={() => closed.push("closed")} />);
    expect(screen.getByRole("dialog", { name: "Log in to Codex" })).toBeTruthy();
    expect(screen.getByText("ABCD-1234")).toBeTruthy();
    expect(screen.getByText("ready").className).toBe("ansi-fg-2");
    fireEvent.click(screen.getByRole("button", { name: "Close Log in to Codex" }));
    expect(closed).toEqual(["closed"]);
  });

  test("SelectionBar and QuotaCard render selection facts and safe quota values", async () => {
    render(
      <>
        <SelectionBar summary="4 repos selected" detail="1 without ruleset" actions={<button type="button">Review</button>} />
        <QuotaCard label="Requests today" used={0} total={0} unit="requests" resetLabel="Resets 18:00" />
      </>,
    );
    expect(screen.getByRole("region", { name: "Selection actions" }).textContent).toContain("4 repos selected");
    expect(screen.getByRole("progressbar", { name: "Requests today" }).getAttribute("aria-valuenow")).toBe("0");
    expect(screen.getByText("0%" )).toBeTruthy();
  });

  test("Checkbox renders its label, reflects checked and reports changes", () => {
    const changed: boolean[] = [];
    const { rerender } = render(<Checkbox label="Prompt" checked={false} onChange={(v) => changed.push(v)} />);
    const box = screen.getByRole("checkbox", { name: "Prompt" });
    expect(box).not.toBeNull();
    fireEvent.click(box);
    expect(changed).toEqual([true]);
    rerender(<Checkbox label="Prompt" checked={true} onChange={(v) => changed.push(v)} />);
    expect(screen.getByRole("checkbox", { name: "Prompt" }).checked).toBe(true);
  });

  test("NumberInput renders a number input and reports typed values", () => {
    const changed: string[] = [];
    render(<NumberInput label="Limit" value="0" onChange={(v) => changed.push(v)} />);
    const input = screen.getByRole("spinbutton", { name: "Limit" });
    expect(input.getAttribute("type")).toBe("number");
    fireEvent.change(input, { target: { value: "12" } });
    expect(changed).toEqual(["12"]);
  });

  test("RangeInput renders a range input and reports typed values", () => {
    const changed: string[] = [];
    render(<RangeInput label="Speed" value="1" onChange={(v) => changed.push(v)} />);
    const input = screen.getByRole("slider", { name: "Speed" });
    expect(input.getAttribute("type")).toBe("range");
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(changed).toEqual(["1.5"]);
  });
});
