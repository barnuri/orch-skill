import { afterEach, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { CopilotLoginRow, deviceCodeOf } = await import("./CopilotLoginRow");
const { credentialsOfCard } = await import("../../../shared/credentials/credential-catalog");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  window.localStorage.clear();
});

const entry = () => credentialsOfCard("harness-logins").find((e) => e.id === "copilot-cli-login")!;

test("the device code is read from the Job output", () => {
  expect(deviceCodeOf("Enter the code ABCD-1234 at the page")).toBe("ABCD-1234");
  expect(deviceCodeOf("nothing")).toBeNull();
});

test("starts as Not enabled with Sign in and the data-policy risk, no token anywhere", () => {
  const { container } = render(<CopilotLoginRow entry={entry()} />);
  expect(screen.getByText("Not enabled")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  expect(container.textContent).toContain("may train");
});

test("a stored paid plan shows the not-free warning and Sign out", () => {
  window.localStorage.setItem("orch.copilot-status", JSON.stringify({ signedIn: true, login: "octo", plan: "individual_pro" }));
  render(<CopilotLoginRow entry={entry()} />);
  expect(screen.getByText(/Signed in as octo, plan individual_pro/)).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("Paid plan: runs use your subscription, not free");
  expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
});

test("Sign in posts the copilot login action and shows the code", async () => {
  const posts: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") posts.push(String(init.body));
    const body = init?.method === "POST"
      ? { id: "j1", harness: "copilot", state: "running", output: "" }
      : { id: "j1", harness: "copilot", state: "running", output: "code ABCD-1234" };
    return new Response(JSON.stringify(body), { status: url.includes("/login") ? 200 : 404, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  render(<CopilotLoginRow entry={entry()} />);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(posts[0]).toContain('"action":"login"'));
  await waitFor(() => expect(screen.getByText("ABCD-1234")).toBeTruthy(), { timeout: 6000 });
});
