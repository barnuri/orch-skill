import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { RunState } from "../../shared/types/run-state";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { RunParallel } = await import("./RunParallel");

afterEach(cleanup);
afterAll(uninstall);

const run = (over: Partial<RunState>): RunState =>
  ({ run_id: "r1", max_parallel: null, ...over }) as RunState;

describe("RunParallel", () => {
  test("renders the parallel cap as a spinbutton, not a raw number input", () => {
    render(<RunParallel run={run({ max_parallel: 4 })} />);
    const input = screen.getByRole("spinbutton", { name: "Run parallel cap" });
    expect(input).not.toBeNull();
    expect(input.getAttribute("type")).toBe("number");
  });

  test("reports typed values through the bank input", () => {
    render(<RunParallel run={run()} />);
    const input = screen.getByRole("spinbutton", { name: "Run parallel cap" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "7" } });
    expect(input.value).toBe("7");
  });
});
