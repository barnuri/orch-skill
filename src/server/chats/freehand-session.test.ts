// test-tier: slow (detached fake-dispatch turn processes)
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TurnSession } from "./sessions/turn-session";

const dir = mkdtempSync(join(tmpdir(), "freehand-chat-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Stands in for dispatch.ts: prints the env it got and writes Freehand's result event.
const DISPATCH = join(dir, "fake-dispatch.ts");
writeFileSync(DISPATCH, `
import { writeFileSync } from "node:fs";
writeFileSync(process.env.ORCH_ADAPTER_STREAM_FILE, JSON.stringify({ type: "result", session: "/x/sessions/20261227-abc" }) + "\\n");
process.stdout.write(\`resume=\${process.env.ORCH_RESUME_SESSION ?? ""} minted=\${process.env.ORCH_SESSION_ID ?? ""}\`);
`);

async function turn(resumeSessionId: string | null): Promise<{ text: string; session: string | null }> {
  const session = new TurnSession({ chatId: "c", home: dir, harness: "freehand", profile: "p", modelId: null, cwd: dir, resumeSessionId }, DISPATCH);
  let text = "";
  for await (const ev of session.send("hello", [])) {
    if (ev.type === "text-delta") text += ev.text;
  }
  return { text, session: session.sessionId };
}

describe("freehand chat session", () => {
  test("stores the id Freehand reports and resumes it", async () => {
    const first = await turn(null);
    expect(first).toEqual({ text: "resume= minted=", session: "/x/sessions/20261227-abc" });
    expect((await turn(first.session)).text).toBe("resume=/x/sessions/20261227-abc minted=");
  }, 60000);

  test("drops a uuid orch minted earlier", async () => {
    expect((await turn("b2ec723e-0572-4bdd-b708-f635e5f66004")).text).toBe("resume= minted=");
  }, 60000);
});
