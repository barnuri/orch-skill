import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installDom } from "../../test/dom";
import { SharedFolderListSchema, SharedFolderValidationSchema } from "../../../shared/dto/shared-folders";

installDom();
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { SharedFoldersCard } = await import("./SharedFoldersCard");

/**
 * Contract: the files in src/server/sandbox/contract/shared-folders-*.json are the real output of
 * `bun scripts/shared-folders.ts` (list, validate, remove) of agent-sandbox, which the orch server relays
 * as is (exit 1 becomes HTTP 422). The client schemas and the card must accept them.
 */
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "../../../server/sandbox/contract", `shared-folders-${name}.json`), "utf8"));
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("shared folders contract: the client accepts the real CLI output", () => {
  test("list, validate and remove bodies parse", () => {
    expect(SharedFolderListSchema.parse(fixture("list")).folders[0]?.readOnly).toBe(true);
    expect(SharedFolderValidationSchema.parse(fixture("valid")).ok).toBe(true);
    expect(SharedFolderValidationSchema.parse(fixture("rejected")).reasons[0]?.code).toBe("denied-path");
    expect(SharedFolderValidationSchema.parse(fixture("remove-unknown")).reasons[0]?.code).toBe("unknown");
  });

  test("the card lists the real folder and shows the real rejection reason", async () => {
    globalThis.fetch = ((_input: string, init?: RequestInit) => Promise.resolve((init?.method ?? "GET") === "GET" ? json(fixture("list")) : json(fixture("rejected"), 422))) as unknown as typeof fetch;
    render(<SharedFoldersCard />);
    expect(await screen.findByText("skills")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "ssh" } });
    fireEvent.change(screen.getByLabelText("Host path"), { target: { value: "/Users/barnu/.ssh" } });
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText(/denied: directory ".ssh" holds secrets/)).toBeTruthy();
  });
});
