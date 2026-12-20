// Drift guard: the copied agent-sandbox contract fixture must match the producer file byte for byte when that
// checkout exists, and must keep the shape the orch client reads (checks, counts, findings).
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const HERE = import.meta.dir;
const PRODUCER = join(process.env.HOME ?? "", "sandbox/private/agent-sandbox/tests/ui-api/contract/health-findings.json");

const Finding = z.object({
  id: z.string(), check: z.string(), severity: z.enum(["info", "warn", "error"]), title: z.string(),
  evidence: z.record(z.string(), z.unknown()), suggestedFix: z.string(),
});
const HealthFindings = z.object({
  generatedAt: z.string(),
  checks: z.record(z.string(), z.enum(["ok", "flagged", "skipped"])),
  counts: z.object({ info: z.number(), warn: z.number(), error: z.number() }),
  findings: z.array(Finding),
});

describe("health-findings contract fixture", () => {
  test("the copy parses with the client schema and its counts match its findings", () => {
    const fixture = HealthFindings.parse(JSON.parse(readFileSync(join(HERE, "health-findings.json"), "utf8")));
    for (const sev of ["info", "warn", "error"] as const) {
      expect(fixture.counts[sev]).toBe(fixture.findings.filter((f) => f.severity === sev).length);
    }
  });

  test("the copy is byte-identical to the agent-sandbox producer fixture", () => {
    if (!existsSync(PRODUCER)) return; // no agent-sandbox checkout on this machine: nothing to compare
    expect(readFileSync(join(HERE, "health-findings.json"), "utf8")).toBe(readFileSync(PRODUCER, "utf8"));
  });
});
