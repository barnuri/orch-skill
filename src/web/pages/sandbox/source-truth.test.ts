import { describe, expect, test } from "bun:test";
import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";
import { providerTruth, truthLabel, truthStatus } from "./source-truth";

const base = { provider: "zai", name: "Z.ai", dataPolicy: "no-train", state: "ready", needsKey: true, needsAccountId: false, keySaved: true, keys: [{ last4: "abcd", enabled: true, state: "ready", coolingSeconds: null }], models: 2, coolingSeconds: null, note: "", cooldownReason: "", cooledUntilMs: null, verification: "verified", candidateCount: 2, verifiedCount: 1, probing: false, verificationReason: "", models_verified: [] } as unknown as FreeKeyRow;

describe("providerTruth with model verification", () => {
  test("Ready needs a verified model", () => {
    expect(providerTruth(base, []).word).toBe("ready");
    const none = providerTruth({ ...base, verification: "no_working_model", verifiedCount: 0, verificationReason: "needs a paid balance" }, []);
    expect(none).toMatchObject({ word: "no working model", reason: "needs a paid balance" });
    expect(truthLabel(none, 0)).toBe("Key saved, no working model");
    expect(truthStatus(none.word)).toBe("waiting");
  });
  test("unprobed is unverified and an old hub stays ready", () => {
    expect(providerTruth({ ...base, verification: "unprobed", verifiedCount: 0 }, []).word).toBe("unverified");
    expect(providerTruth({ ...base, verification: "unknown" }, []).word).toBe("ready");
  });
});
