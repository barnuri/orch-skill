import { afterAll, afterEach, expect, test } from "bun:test";
import { installDom } from "../test/dom";
import { sandboxCards } from "../../shared/board/sandbox-cards";

const uninstall = installDom();
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { RelatedFailures } = await import("./RelatedFailures");
afterEach(cleanup);
afterAll(uninstall);

test("expand a grouped failure without opening its parent and follow its child link", () => {
  const task = { repo: "owner/example", state: "failed" };
  const cards = sandboxCards("host", "Host", [
    { ...task, id: "parent", children: [{ task_id: "child/1" }] },
    { ...task, id: "child/1", reason: "worker timed out" },
  ]);
  expect(cards).toHaveLength(1);
  const parent = cards[0];
  if (!parent) throw new Error("Missing parent");
  let opened = false;
  render(<div onClick={() => { opened = true; }}><RelatedFailures card={parent} /></div>);
  const toggle = screen.getByRole("button", { name: "Failed child tasks (1)" });
  fireEvent.click(toggle);
  expect(opened).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("worker timed out")).toBeTruthy();
  expect(screen.getByText("child/1").closest("a")?.getAttribute("href")).toBe("#/sandbox/tasks?task=child%2F1");
});
