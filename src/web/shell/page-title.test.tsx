import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Chat } from "../lib/chat-types";
import type { RunState } from "../../shared/types/run-state";
import { installDom } from "../test/dom";
import { chatTitleStatus, pageTitle, runTitleStatus } from "./page-title";
import { usePageTitle } from "./use-page-title";

const uninstall = installDom();
// Imported after installDom: @testing-library binds to the first document it sees and stays cached for later files.
const { cleanup, render } = await import("@testing-library/react");
afterEach(cleanup);
afterAll(uninstall);

const run = (over: Partial<RunState> = {}): RunState => ({
  run_id: "r1", title: "Emoji work", harness_session: "", started: "a", finished: null,
  status: "running", nodes: [], edges: [], ...over,
});
const chat = (over: Partial<Chat> = {}): Chat => ({
  id: "c1", project_id: null, title: "Ship it", harness: "claude", profile: "main", model_id: null,
  session_id: null, status: "idle", created_at: "a", updated_at: "b", archived_at: null,
  cwd: null, effective_cwd: null, ...over,
} as Chat);

function Title({ status, name }: { status: string; name: string }) {
  usePageTitle(status, name);
  return null;
}

describe("emoji page titles", () => {
  test("formats status emoji, name and product in the tab title", () => {
    expect(pageTitle("running", "Emoji work")).toBe("🔵 Emoji work - orch");
  });

  test("run attention precedence reaches pending asks, held, errors and stale nodes", () => {
    expect(runTitleStatus(run({ orchestrator_state: { pending_asks: 1 } as never }))).toBe("needs-user");
    expect(runTitleStatus(run({ nodes: [{ status: "blocked-user" } as never] }))).toBe("needs-user");
    expect(runTitleStatus(run({ paused: true }))).toBe("held");
    expect(runTitleStatus(run({ nodes: [{ status: "error" } as never] }))).toBe("error");
    expect(runTitleStatus(run({ nodes: [{ status: "running", stale: true } as never] }))).toBe("stale");
    expect(pageTitle(runTitleStatus(run({ status: "cancelled" })), "Emoji work")).toBe("⚫ Emoji work - orch");
    expect(pageTitle(runTitleStatus(run({ status: "covered" })), "Emoji work")).toBe("⚫ Emoji work - orch");
  });

  test("chat questions and unread results use question; running and idle retain status", () => {
    expect(chatTitleStatus(chat({ status: "waiting" }))).toBe("needs-user");
    expect(chatTitleStatus(chat(), true)).toBe("needs-user");
    expect(chatTitleStatus(chat({ unread: 1 }))).toBe("needs-user");
    expect(chatTitleStatus(chat({ status: "running" }))).toBe("running");
    expect(chatTitleStatus(chat())).toBe("idle");
  });

  test("sets the status in the title without changing favicons and restores the title on unmount", () => {
    document.title = "before";
    document.head.innerHTML = [
      '<link rel="icon" type="image/png" href="/old.png" media="(prefers-color-scheme: light)">',
      '<link rel="shortcut icon" type="image/svg+xml" href="/orch.svg">',
    ].join("");
    const initialTitle = document.title;
    const initialIcons = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'))
      .map((icon) => icon.outerHTML);
    const view = render(<Title status="needs-user" name="Ship it" />);
    expect(document.title).toBe("❓ Ship it - orch");
    expect(Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'))
      .map((icon) => icon.outerHTML)).toEqual(initialIcons);
    view.unmount();
    expect(document.title).toBe(initialTitle);
    expect(Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="shortcut icon"]'))
      .map((icon) => icon.outerHTML)).toEqual(initialIcons);
  });
});
