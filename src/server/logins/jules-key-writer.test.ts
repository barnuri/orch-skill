import { expect, test } from "bun:test";
import { JulesKeyWriter, julesKeyManifests, validJulesKey, type KubectlRunner } from "./jules-key-writer";

test("validJulesKey trims and rejects short or spaced keys", () => {
  expect(validJulesKey("  abcdefgh12 \n")).toBe("abcdefgh12");
  expect(() => validJulesKey("short")).toThrow();
  expect(() => validJulesKey("abc defgh12")).toThrow();
});

test("the key is only in the Secret, the Job writes harness-logins/jules with mode 0600", () => {
  const { secret, job } = julesKeyManifests("orch-jules-key-1", "SECRETKEY123", "agent-system", "harness-logins", "img");
  expect(JSON.stringify(secret)).toContain("SECRETKEY123");
  const jobText = JSON.stringify(job);
  expect(jobText).not.toContain("SECRETKEY123");
  expect(jobText).toContain("/logins/jules");
  expect(jobText).toContain("chmod 600");
  expect(jobText).toContain("\"claimName\":\"harness-logins\"");
});

test("save applies, waits, and always deletes the Job and Secret", async () => {
  const calls: string[][] = [];
  const kubectl: KubectlRunner = { run: async (args) => { calls.push([...args]); return { code: args[0] === "wait" ? 1 : 0, out: "" }; } };
  await expect(new JulesKeyWriter(kubectl, "ns", "c", "i").save("abcdefgh12")).rejects.toThrow("did not complete");
  expect(calls.map((c) => c[0])).toEqual(["apply", "wait", "delete"]);
  expect(calls[2]!.some((a) => a.startsWith("secret/"))).toBe(true);
});
