import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { ACCOUNT_ID_FILE, FREE_KEY_PROVIDER_IDS, keyFileName } from "../free-key-providers";
import { CARD_OF_KIND, CREDENTIAL_CATALOG, CREDENTIAL_KINDS, credentialsOfCard } from "./credential-catalog";

const ROOT = resolve(import.meta.dir, "../../..");
const LOGOS = join(ROOT, "src/web/pages/sandbox/free-logos");
/** Where the sibling repos live on a developer machine. Their checks skip when a checkout is missing (CI has orch-skill only). */
const SIBLINGS = process.env["ORCH_SIBLING_REPOS"] ?? join(homedir(), "sandbox", "private");
const CREDENTIAL_NAME = /\b[A-Z][A-Z0-9_]*(?:API_KEY|_TOKEN|ACCOUNT_ID)(?:_FILE)?\b/g;

/** Names that look like a credential but are not one the owner supplies. Each has its reason. */
const NOT_CREDENTIALS: Readonly<Record<string, string>> = {
  ORCH_REQUIRE_TOKEN: "switch that turns the dashboard bearer-token bypass off",
  TEST_TOKEN: "fixture value in a test server",
  FAKE_INSTALLER_ECHO_TOKEN: "fake installer switch used by tests",
  DEFAULT_ALLOWED_LOGIN: "default GitHub login allow-list, not a secret",
  ORCH_AUTH_TOKEN: "the dashboard's own bearer token, minted by orch",
};

const known = new Set(CREDENTIAL_CATALOG.flatMap((entry) => entry.reads));

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === ".git") return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name) && !path.includes("test-support") ? [path] : [];
  });
}

function namesIn(files: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of files) for (const name of readFileSync(file, "utf8").match(CREDENTIAL_NAME) ?? []) found.set(name, file);
  return found;
}

function uncovered(names: Map<string, string>): string[] {
  return [...names].filter(([name]) => !known.has(name) && !(name in NOT_CREDENTIALS) && !known.has(name.replace(/_FILE$/, ""))).map(([name, file]) => `${name} (${file})`);
}

describe("catalog shape", () => {
  test("ids are unique and every entry is complete", () => {
    const ids = CREDENTIAL_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of CREDENTIAL_CATALOG) {
      expect(CREDENTIAL_KINDS).toContain(entry.kind);
      expect(entry.name).not.toBe("");
      expect(entry.usedFor).not.toBe("");
      expect(entry.storedIn).not.toBe("");
      expect(entry.policy).not.toBe("");
      expect(entry.keyUrl).toMatch(/^https:\/\//);
      expect(entry.steps.length).toBeGreaterThan(0);
      expect(entry.validation.call).not.toBe("");
    }
  });

  test("every logo is a local file", () => {
    for (const entry of CREDENTIAL_CATALOG) {
      expect(existsSync(join(LOGOS, `${entry.logo}.png`)) || existsSync(join(LOGOS, `${entry.logo}.svg`))).toBe(true);
    }
  });

  test("every kind maps to a card, and every owner-facing entry is in one", () => {
    for (const kind of CREDENTIAL_KINDS) expect(CARD_OF_KIND[kind]).toBeDefined();
    const rendered = new Set(["free-keys", "ranking", "harness-logins", "github-token"].flatMap((card) => credentialsOfCard(card as "ranking").map((entry) => entry.id)));
    for (const entry of CREDENTIAL_CATALOG) {
      expect(CARD_OF_KIND[entry.kind] === "none" || rendered.has(entry.id)).toBe(true);
    }
  });

  test("the ranking card lists the five sources of the owner's brief", () => {
    const ids = credentialsOfCard("ranking").map((entry) => entry.id);
    expect(ids).toEqual(["artificial-analysis", "lmarena", "bridgebench", "swe-bench", "aider-polyglot", "hf-open-llm"]);
  });
});

describe("a credential the code uses has a catalog entry", () => {
  test("every free provider has a model-provider-key entry that names its key file", () => {
    for (const id of FREE_KEY_PROVIDER_IDS) {
      const entry = CREDENTIAL_CATALOG.find((candidate) => candidate.id === id);
      expect(entry?.kind).toBe("model-provider-key");
      expect(entry?.reads).toContain(keyFileName(id));
    }
    expect(CREDENTIAL_CATALOG.find((entry) => entry.id === "cloudflare")?.reads).toContain(ACCOUNT_ID_FILE);
  });

  test("every credential-looking name in the orch code is in the catalog", () => {
    const names = namesIn([...sourceFiles(join(ROOT, "src")), ...sourceFiles(join(ROOT, "skills/orch/core")), ...sourceFiles(join(ROOT, "scripts"))]);
    expect(uncovered(names)).toEqual([]);
  });

  test("every harness adapter credential is in the catalog", () => {
    expect(uncovered(namesIn(sourceFiles(join(ROOT, "skills/orch/core/adapters"))))).toEqual([]);
  });

  test("the ranking sources of the llm-hub fetch script are in the catalog", () => {
    const script = join(SIBLINGS, "llm-hub/scripts/fetch-benchmarks.mjs");
    if (!existsSync(script)) return;
    const text = readFileSync(script, "utf8");
    const envNames = [...(text.match(/(?:envKey|envFile): "([A-Z_]+)"/g) ?? [])].map((match) => match.replace(/.*"([A-Z_]+)"/, "$1"));
    expect(envNames.length).toBeGreaterThan(0);
    for (const name of envNames) expect(known.has(name)).toBe(true);
    for (const id of [...text.matchAll(/^\s+id: "([a-z0-9-]+)",$/gm)].map((match) => match[1] ?? "")) {
      expect(CREDENTIAL_CATALOG.some((entry) => entry.kind.startsWith("ranking-source") && id.startsWith(entry.id.split("-")[0] ?? "~"))).toBe(true);
    }
  });

  test("the chart's provider key files are in the catalog", () => {
    const values = join(SIBLINGS, "agent-sandbox/deploy/helm/agent-sandbox/values.yaml");
    if (!existsSync(values)) return;
    const files = [...readFileSync(values, "utf8").matchAll(/(?:secretKey|accountIdSecretKey): ([a-z0-9-]+)/g)].map((match) => match[1] ?? "");
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) expect(known.has(file)).toBe(true);
  });
});
