import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

import type { StatusSourceInput, StatusSourceRegistration } from "../../shared/types/health";

const sourceSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
    name: z.string().trim().min(1).max(200),
    url: z.url(),
    timeout_ms: z.number().int().min(100).max(30000),
    enabled: z.boolean(),
    headers_from_env: z.record(z.string(), z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)),
  })
  .strict();
const documentSchema = z.object({ version: z.literal(1), sources: z.array(sourceSchema) }).strict();

export class StatusSourceConflictError extends Error {}
export class StatusSourceNotFoundError extends Error {}
export class StatusSourceValidationError extends Error {}

function defaultSource(input: StatusSourceInput): StatusSourceRegistration {
  return validateSource({
    ...input,
    timeout_ms: input.timeout_ms ?? 5000,
    enabled: input.enabled ?? true,
    headers_from_env: input.headers_from_env ?? {},
  });
}

function validateSource(value: unknown): StatusSourceRegistration {
  const parsed = sourceSchema.safeParse(value);
  if (!parsed.success) {
    throw new StatusSourceValidationError(parsed.error.issues[0]?.message ?? "invalid status source");
  }
  const source = parsed.data;
  const url = new URL(source.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new StatusSourceValidationError("url must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new StatusSourceValidationError("url must not contain credentials");
  }
  return source;
}

export class StatusSourceRegistry {
  private readonly path: string;

  constructor(home: string) {
    this.path = join(home, "health", "status-sources.json");
  }

  list(): StatusSourceRegistration[] {
    return this.read().map((source) => ({ ...source, headers_from_env: { ...source.headers_from_env } }));
  }

  create(input: StatusSourceInput): StatusSourceRegistration {
    const source = defaultSource(input);
    const sources = this.read();
    if (sources.some((candidate) => candidate.id === source.id)) {
      throw new StatusSourceConflictError(`status source ${source.id} already exists`);
    }
    this.write([...sources, source]);
    return source;
  }

  update(id: string, input: Partial<Omit<StatusSourceRegistration, "id">>): StatusSourceRegistration {
    const sources = this.read();
    const index = sources.findIndex((source) => source.id === id);
    if (index < 0) {
      throw new StatusSourceNotFoundError(`status source ${id} not found`);
    }
    const source = validateSource({ ...sources[index], ...input, id });
    const next = [...sources];
    next[index] = source;
    this.write(next);
    return source;
  }

  remove(id: string): void {
    const sources = this.read();
    if (!sources.some((source) => source.id === id)) {
      throw new StatusSourceNotFoundError(`status source ${id} not found`);
    }
    this.write(sources.filter((source) => source.id !== id));
  }

  private read(): StatusSourceRegistration[] {
    if (!existsSync(this.path)) {
      return [];
    }
    try {
      const parsed = documentSchema.parse(JSON.parse(readFileSync(this.path, "utf8")) as unknown);
      return parsed.sources.map(validateSource);
    } catch (err: unknown) {
      throw new StatusSourceValidationError(
        `invalid status source registry: ${err instanceof Error ? err.message : "invalid JSON"}`,
      );
    }
  }

  private write(sources: StatusSourceRegistration[]): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp-${process.pid}`;
    writeFileSync(temporary, `${JSON.stringify({ version: 1, sources }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, this.path);
  }
}
