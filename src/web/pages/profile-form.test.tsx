import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { DocEditor } from "../forms/use-doc-editor";
import type { ProfilesDocument } from "../../shared/types/profiles-document";
import { installDom } from "../test/dom";

const uninstall = installDom();
const { render, screen, cleanup, fireEvent } = await import("@testing-library/react");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { queryClient } = await import("../api/queries");
const { ToastProvider } = await import("../components/Toast");
const { ProfileForm } = await import("./ProfileForm");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});
afterAll(uninstall);

const editor: DocEditor = {
  base: null,
  target: null,
  dirty: false,
  drift: false,
  session: 1,
  fieldIssues: [],
  docError: null,
  saving: false,
  begin: () => {},
  cancel: () => {},
  markDirty: () => {},
  setFieldIssues: () => {},
  save: async () => true,
};
const doc: ProfilesDocument = {
  settings: {},
  defaults: {},
};

describe("ProfileForm", () => {
  test("renders the priority field as a bank spinbutton and reports typed values", () => {
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <ProfileForm doc={doc} target="new" enums={[]} editor={editor} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    const inputs = screen.getAllByRole("spinbutton");
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) expect(input.getAttribute("type")).toBe("number");
    const priority = screen.getByRole("spinbutton", { name: "Priority (1–10)" }) as HTMLInputElement;
    fireEvent.change(priority, { target: { value: "5" } });
    expect(priority.value).toBe("5");
  });
});
