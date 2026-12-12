import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { SharedFoldersCard } = await import("./SharedFoldersCard");

const realFetch = globalThis.fetch;
let calls: Array<{ method: string; url: string; body: unknown }> = [];
let folders: unknown[] = [];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const FOLDER = { name: "skills", hostPath: "/h/skills", mountPath: "/h/skills", readOnly: true, purpose: "my skills", validation: { ok: true, reasons: [], warnings: ["2 symlinks are not copied"] } };

beforeEach(() => {
  calls = [];
  folders = [FOLDER];
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: String(input), body });
    const url = String(input);
    if (method === "GET") return Promise.resolve(json({ allowedRoots: ["/h"], strategy: "copy", maxMiB: 256, folders }));
    if (method === "DELETE") {
      folders = [];
      return Promise.resolve(json({ ok: true, reasons: [] }));
    }
    if ((body as { hostPath: string }).hostPath.startsWith("/.ssh")) {
      return Promise.resolve(json({ ok: false, reasons: [{ code: "denied", message: "hostPath is on the deny list: ~/.ssh" }, { code: "root", message: "hostPath is outside every allowed root" }], warnings: [] }, 422));
    }
    return Promise.resolve(json({ ok: true, reasons: [], warnings: [] }, url.endsWith("/validate") ? 200 : 201));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("SharedFoldersCard", () => {
  test("lists folders with their validation warnings", async () => {
    render(<SharedFoldersCard />);
    expect(await screen.findByText("skills")).toBeTruthy();
    expect(screen.getByText("2 symlinks are not copied")).toBeTruthy();
  });

  test("shows every reason of a rejected path and saves nothing", async () => {
    render(<SharedFoldersCard />);
    await screen.findByText("skills");
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "ssh" } });
    fireEvent.change(screen.getByLabelText("Host path"), { target: { value: "/.ssh" } });
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("hostPath is on the deny list: ~/.ssh")).toBeTruthy();
    expect(screen.getByText("hostPath is outside every allowed root")).toBeTruthy();
    expect(screen.getByText("Rejected")).toBeTruthy();
    expect(calls.filter((call) => call.method === "POST").length).toBe(1);
    expect(calls.filter((call) => call.method === "GET").length).toBe(1);
  });

  test("adds a read-only folder, defaulting the mount path to the host path", async () => {
    render(<SharedFoldersCard />);
    await screen.findByText("skills");
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "docs" } });
    fireEvent.change(screen.getByLabelText("Host path"), { target: { value: "/h/docs" } });
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "docs" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const post = calls.find((call) => call.method === "POST");
    expect(post?.url).toContain("/sandbox/shared-folders");
    expect(post?.body).toMatchObject({ name: "docs", hostPath: "/h/docs", mountPath: "/h/docs", readOnly: true });
  });

  test("removes a folder", async () => {
    render(<SharedFoldersCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove skills" }));
    expect(await screen.findByText("No shared folders yet.")).toBeTruthy();
    expect(calls.find((call) => call.method === "DELETE")?.url).toContain("/shared-folders/skills");
  });
});
