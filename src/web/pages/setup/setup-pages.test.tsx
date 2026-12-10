import { afterEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { ToastProvider } = await import("../../components/Toast");
const { parseRoute } = await import("../../router/route");
const { AccountsPage } = await import("./AccountsPage");
const { ClusterPage } = await import("./ClusterPage");
const { GithubAppPage } = await import("./GithubAppPage");
const { HarnessesSetupPage } = await import("./HarnessesSetupPage");
const { ModelsPage } = await import("./ModelsPage");
const { ReposPage } = await import("./ReposPage");
const { ReviewPage } = await import("./ReviewPage");
const { SetupOverview } = await import("./SetupOverview");

afterEach(() => cleanup());

function renderPage(page: ReactNode) {
  return render(<ToastProvider>{page}</ToastProvider>);
}

describe("setup routes", () => {
  test("parses overview and every child screen", () => {
    expect(parseRoute("#/setup")).toEqual({ kind: "setup", screen: "overview" });
    for (const screenName of ["cluster", "models", "harnesses", "accounts", "github", "repos", "review"] as const) {
      expect(parseRoute(`#/setup/${screenName}`)).toEqual({ kind: "setup", screen: screenName });
    }
  });
});

describe("setup screens", () => {
  test("overview renders the live plan and continue action", () => {
    renderPage(<SetupOverview />);
    expect(screen.getByRole("heading", { name: "Setup" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue setup" })).toBeTruthy();
    expect(screen.getAllByText("Models").length).toBeGreaterThan(0);
  });

  test("cluster shows each Kubernetes boundary check", () => {
    renderPage(<ClusterPage />);
    expect(screen.getByText("Minikube API")).toBeTruthy();
    expect(screen.getByText("gVisor RuntimeClass")).toBeTruthy();
    expect(screen.getByText("NetworkPolicy")).toBeTruthy();
    expect(screen.getByText("Persistent volumes")).toBeTruthy();
  });

  test("models test updates the connection result", async () => {
    renderPage(<ModelsPage />);
    const [testButton] = screen.getAllByRole("button", { name: "Test" });
    expect(testButton).toBeDefined();
    fireEvent.click(testButton as HTMLElement);
    await waitFor(() => expect(screen.getByText("Connected in 184 ms · 12 models")).toBeTruthy());
  });

  test("harness login opens the device-code modal", () => {
    const showModal = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    renderPage(<HarnessesSetupPage />);
    const [loginButton] = screen.getAllByRole("button", { name: "Log in" });
    expect(loginButton).toBeDefined();
    fireEvent.click(loginButton as HTMLElement);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("ABCD-4821")).toBeTruthy();
    HTMLDialogElement.prototype.showModal = showModal;
  });

  test("accounts and GitHub App show their critical data", () => {
    const accounts = renderPage(<AccountsPage />);
    expect(screen.getByText("@barnuri")).toBeTruthy();
    accounts.unmount();
    renderPage(<GithubAppPage />);
    expect(screen.getByText("Minimal (Recommended)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create on GitHub" }));
    expect(screen.getByText("orch-agent · 123456")).toBeTruthy();
  });

  test("repos filter all visible fields and expose all sort columns", () => {
    renderPage(<ReposPage />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers).toHaveLength(6);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "private" } });
    expect(screen.getByText("barnuri/agent-sandbox")).toBeTruthy();
    expect(screen.queryByText("barnuri/llm-hub")).toBeNull();
  });

  test("review requires the dry run before launch", async () => {
    renderPage(<ReviewPage />);
    const start = screen.getByRole("button", { name: "Start agent" }) as HTMLButtonElement;
    expect(start.disabled).toBeTrue();
    fireEvent.click(screen.getByRole("button", { name: "Create dry-run issue" }));
    await waitFor(() => expect(screen.getByText("PR #42 passed")).toBeTruthy());
    expect(start.disabled).toBeFalse();
  });
});
