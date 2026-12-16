import { afterEach, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { HarnessLoginsCard } = await import("./HarnessLoginsCard");
const { credentialsOfCard } = await import("../../../shared/credentials/credential-catalog");

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

test("the catalog has the four external agents as harness logins with a data-policy and what-it-sees text", () => {
  const entries = credentialsOfCard("harness-logins");
  for (const id of ["jules-login", "kiro-login", "devin-login", "cursor-login"]) {
    const entry = entries.find((e) => e.id === id);
    expect(entry?.kind).toBe("harness-login");
    expect(entry?.policy).toContain("Not enabled");
    expect(entry?.policy.length).toBeGreaterThan(80);
    expect(entry?.reads).toEqual([id]);
  }
  expect(entries.find((e) => e.id === "jules-login")?.policy).toContain("PUBLIC");
});

test("the card shape renders without HarnessLoginsCard crashing when the sandbox is not installed", () => {
  const client = new QueryClient();
  const { container } = render(<QueryClientProvider client={client}><HarnessLoginsCard /></QueryClientProvider>);
  expect(container).toBeTruthy();
  expect(screen).toBeTruthy();
});

test("a Kiro row shows Not enabled, Sign in, Run task test and the data policy; Jules has no sign-in", async () => {
  const { CopilotLoginRow } = await import("./CopilotLoginRow");
  const client = new QueryClient();
  const find = (id: string) => credentialsOfCard("harness-logins").find((e) => e.id === id)!;
  const kiro = render(
    <QueryClientProvider client={client}>
      <CopilotLoginRow entry={find("kiro-login")} agent={{ harness: "kiro", sourceId: "login:kiro", label: "Amazon Kiro", policy: "may train" }} />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Not enabled")).toBeTruthy();
  expect(screen.getByText("Sign in")).toBeTruthy();
  expect(screen.getByText("Run task test")).toBeTruthy();
  expect(screen.getByTestId("agent-policy").textContent).toContain("may train");
  kiro.unmount();
  render(
    <QueryClientProvider client={client}>
      <CopilotLoginRow entry={find("jules-login")} agent={{ harness: "jules", sourceId: "login:jules", label: "Google Jules", policy: "public only" }} />
    </QueryClientProvider>,
  );
  expect(screen.queryByText("Sign in")).toBeNull();
  expect(screen.getByLabelText("Jules API key")).toBeTruthy();
  expect(screen.getByText("Save key")).toBeTruthy();
});

test("Grok Build and Junie Lite are catalog login cards, off by default, with may-train and what-it-sees text", () => {
  const entries = credentialsOfCard("harness-logins");
  for (const id of ["grok-login", "junie-login"]) {
    const entry = entries.find((e) => e.id === id);
    expect(entry?.kind).toBe("harness-login");
    expect(entry?.policy).toContain("Not enabled");
    expect(entry?.policy).toContain("may-train");
    expect(entry?.reads).toEqual([id]);
  }
  expect(entries.find((e) => e.id === "grok-login")?.policy).toContain("Cursor");
  expect(entries.find((e) => e.id === "junie-login")?.policy).toContain("JetBrains");
});
