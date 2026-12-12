import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { InstallCard } = await import("./InstallCard");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const PLAN = {
  id: "plan-1",
  rows: [
    { name: "WSL2", status: "missing", detail: "version -, minimum 2.0", action: "wsl --install --no-distribution" },
    { name: "Docker Desktop", status: "present", detail: "version 4.31, minimum 4.30", action: "none" },
  ],
  nextStep: "Run install.ps1 -InstallDeps -Yes",
  upToDate: false,
};

function status(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state: "idle", platform: "win32", installerDir: "C:\\agent-sandbox", plan: null, message: "", exitCode: null,
    startedAt: null, finishedAt: null, lineCount: 0, lines: [], ...over,
  };
}

const json = (body: unknown, code = 200): Response => new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });

interface Calls { readonly urls: string[] }

function serve(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): Calls {
  const calls: Calls = { urls: [] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.urls.push(`${init?.method ?? "GET"} ${url.replace(/^.*\/api/, "")}`);
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

describe("InstallCard", () => {
  test("empty: nothing has run, only the check button is offered, Apply stays disabled", async () => {
    serve(() => json(status()));
    render(<InstallCard />);
    await waitFor(() => expect(screen.getByText(/Nothing has run yet/)).toBeTruthy());
    expect((screen.getByRole("button", { name: "Apply plan" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Check this host" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("check shows the plan table and next step; nothing is applied until the click", async () => {
    const calls = serve((url, init) => (init?.method === "POST" && url.endsWith("/check") ? json(status({ state: "ready", plan: PLAN, message: PLAN.nextStep })) : json(status())));
    render(<InstallCard />);
    await waitFor(() => screen.getByRole("button", { name: "Check this host" }));
    fireEvent.click(screen.getByRole("button", { name: "Check this host" }));
    await waitFor(() => expect(screen.getByText("Docker Desktop")).toBeTruthy());
    expect(screen.getByText("missing")).toBeTruthy();
    expect(screen.getByText("Next step:").parentElement?.textContent).toContain("Run install.ps1 -InstallDeps -Yes");
    expect(calls.urls.some((url) => url.includes("/apply"))).toBe(false);
    expect((screen.getByRole("button", { name: "Apply plan" }) as HTMLButtonElement).disabled).toBe(false);
  });

  test("apply sends the plan id, then shows the live output and the done result", async () => {
    let applied: unknown = null;
    serve((url, init) => {
      if (url.endsWith("/status") && applied !== null) return json(status({ state: "done", plan: null, exitCode: 0, lineCount: 1, lines: ["installing WSL2"], message: "The install finished." }));
      if (url.endsWith("/status")) return json(status({ state: "ready", plan: PLAN, message: PLAN.nextStep }));
      if (url.endsWith("/apply")) {
        applied = JSON.parse(String(init?.body));
        return json(status({ state: "running", plan: PLAN, message: "Installing." }), 202);
      }
      if (url.includes("/events")) return new Response('event: line\ndata: {"line":"installing WSL2"}\n\nevent: state\ndata: {"state":"done"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
      return json(status({ state: "done", plan: null, exitCode: 0, lineCount: 1, lines: ["installing WSL2"], message: "The install finished." }));
    });
    render(<InstallCard />);
    await waitFor(() => screen.getByRole("button", { name: "Apply plan" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply plan" }));
    await waitFor(() => expect(screen.getByText(/The install finished\. Check this host again/)).toBeTruthy());
    expect(applied).toEqual({ planId: "plan-1" });
    expect(screen.getByLabelText("Installer output").textContent).toContain("installing WSL2");
  });

  test("running: shows the live log and disables both buttons", async () => {
    serve((url) => {
      if (url.includes("/events")) return new Response(new ReadableStream({ start() {} }), { headers: { "Content-Type": "text/event-stream" } });
      return json(status({ state: "running", plan: PLAN, message: "Installing.", lineCount: 1, lines: ["installing WSL2"] }));
    });
    render(<InstallCard />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Installing…" })).toBeTruthy());
    expect((screen.getByRole("button", { name: "Installing…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Check again" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText("Installer output").textContent).toContain("installing WSL2");
  });

  test("failed: shows the cause as an alert and offers Apply plan again", async () => {
    serve(() => json(status({ state: "failed", plan: PLAN, exitCode: 3, message: "The installer exited with code 3. Fix the line above, then press Apply plan again.", lines: ["winget failed for Helm"], lineCount: 1 })));
    render(<InstallCard />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("exited with code 3"));
    expect(screen.getByRole("button", { name: "Apply plan again" })).toBeTruthy();
  });

  test("resume: tells the owner to run the same command again after the restart", async () => {
    serve(() => json(status({ state: "resume", plan: PLAN, message: "Run the same command again: press Apply plan after the restart (Windows, WSL or Docker). It continues where it stopped." })));
    render(<InstallCard />);
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Run the same command again"));
    expect(screen.getByRole("button", { name: "Apply plan again" })).toBeTruthy();
  });

  test("a failed request shows its error and keeps the card usable", async () => {
    serve(() => json({ error: "boom" }, 500));
    render(<InstallCard />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("boom"));
  });
});
