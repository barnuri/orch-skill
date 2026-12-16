import { Body, Controller, Get, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";

import type { RouteHandler } from "../../http/route";
import { getDocumentHandler, putDocumentHandler } from "../../routes/document-routes";
import { listHarnessesHandler } from "../../routes/harnesses-routes";
import { profileSanityHandler } from "../../routes/profiles-routes";
import type { ServerContext } from "../../types/server-context";
import { ErrorDto } from "../../../shared/dto/common";
import { OpaqueDocumentDto } from "../../../shared/dto/common";
import { ActiveHarnessDto, HarnessesEnvelopeDto } from "../../../shared/dto/runs";
import { dispatchPath } from "../../dispatch-path";
import { jsonResponse } from "../../http/responses";
import type { ApiContext } from "../pipeline";
import { call, valid } from "./support";

// PUT bodies are read raw on purpose: the handler enforces the 1 MiB limit with a descriptive 413 and
// parses with the strict JSON reader, and both need the unread request body.
@Controller({ path: "/api", tags: ["documents"] })
export class DocumentsController {
  private readonly getProfiles: RouteHandler;
  private readonly putProfiles: RouteHandler;
  private readonly getMemory: RouteHandler;
  private readonly putMemory: RouteHandler;
  private readonly sanity: RouteHandler;

  constructor(ctx: ServerContext) {
    this.getProfiles = getDocumentHandler(ctx, "profiles");
    this.putProfiles = putDocumentHandler(ctx, "profiles");
    this.getMemory = getDocumentHandler(ctx, "memory");
    this.putMemory = putDocumentHandler(ctx, "memory");
    this.sanity = profileSanityHandler(ctx);
  }

  @Get("/profiles", {
    summary: "Read profiles.json",
    description: "The profiles document with its validation issues, the allowed enum values and the body limit. The ETag is the optimistic-concurrency token for PUT.",
  })
  @ResponseSchema(OpaqueDocumentDto.schema, { description: "The document, its issues and limits." })
  getProfiles_(c: ApiContext): Promise<Response> {
    return call(this.getProfiles, c);
  }

  @Put("/profiles", {
    summary: "Replace profiles.json",
    description: "Replaces the whole profiles document. Send the ETag from GET in `If-Match`: a stale one answers 412. A body over 1 MiB answers 413, a document that fails validation 422 with every issue and its path.",
  })
  @ResponseSchema(OpaqueDocumentDto.schema, { description: "Saved; the new ETag is in the header." })
  @ResponseSchema(ErrorDto.schema, { status: 412, description: "The file changed since you read it." })
  @ResponseSchema(ErrorDto.schema, { status: 422, description: "The document is invalid." })
  putProfiles_(c: ApiContext): Promise<Response> {
    return call(this.putProfiles, c);
  }

  @Post("/profiles/sanity", {
    summary: "Sanity-test profiles",
    description: "Runs one real harness call per profile and reports ok, failed, disabled or unconfigured with timing. Slow: it can take tens of seconds, so the connection stays open for up to 4 minutes. A profile that is switched off, or whose harness is, is reported disabled without running.",
  })
  @ResponseSchema(OpaqueDocumentDto.schema, { description: "One result per profile." })
  sanity_(c: ApiContext): Promise<Response> {
    return call(this.sanity, c);
  }

  @Get("/memory", {
    summary: "Read memory.json",
    description: "The routing memory: outcomes orch learned and uses to pick a profile.",
  })
  @ResponseSchema(OpaqueDocumentDto.schema, { description: "The document, its issues and limits." })
  getMemory_(c: ApiContext): Promise<Response> {
    return call(this.getMemory, c);
  }

  @Put("/memory", {
    summary: "Replace memory.json",
    description: "Replaces the whole memory document, with the same `If-Match`, 413 and 422 rules as profiles.",
  })
  @ResponseSchema(OpaqueDocumentDto.schema, { description: "Saved." })
  @ResponseSchema(ErrorDto.schema, { status: 412, description: "The file changed since you read it." })
  putMemory_(c: ApiContext): Promise<Response> {
    return call(this.putMemory, c);
  }
}

@Controller({ path: "/api", tags: ["harnesses"] })
export class HarnessesController {
  private readonly list: RouteHandler;

  constructor(private readonly ctx: ServerContext) {
    this.list = listHarnessesHandler(ctx);
    // Probed once now, in the background, so the first visit to the Harnesses page finds it cached.
    void Promise.resolve(this.list(new Request("http://localhost/api/harnesses"), {})).catch(() => undefined);
  }

  @Get("/harnesses", {
    summary: "Harnesses on this machine",
    description: "Every harness orch knows of: whether it is wired, enabled, and found on this machine. The probe is cached for 20 s and shared between callers; a change to profiles.json invalidates it at once, and `?refresh=1` forces a new probe.",
  })
  @ResponseSchema(HarnessesEnvelopeDto.schema, { description: "The harnesses." })
  list_(c: ApiContext): Promise<Response> {
    return call(this.list, c);
  }

  @Get("/harnesses/active", {
    summary: "Read the active harness",
    description: "settings.active_harness through `dispatch.ts harness status --json`: when set, every profile without `harness_pin: true` runs on it.",
  })
  @ResponseSchema(ActiveHarnessDto.schema, { description: "The active harness, or null." })
  @ResponseSchema(ErrorDto.schema, { status: 500, description: "dispatch failed." })
  async getActive(_c: ApiContext): Promise<Response> {
    const r = await this.dispatch(["harness", "status", "--json"]);
    if (r.code !== 0) return jsonResponse(500, { error: r.err || `dispatch exited ${r.code}` });
    try {
      return jsonResponse(200, { active_harness: JSON.parse(r.out).active_harness ?? null });
    } catch {
      return jsonResponse(500, { error: "invalid harness status output" });
    }
  }

  @Put("/harnesses/active", {
    summary: "Set the active harness",
    description: "Runs `dispatch.ts harness use <id>` (or `none` for null). Profiles keep their settings; only the harness they run on changes. Answers 400 for an unknown, unwired or disabled harness.",
  })
  @Body(ActiveHarnessDto.schema)
  @ResponseSchema(ActiveHarnessDto.schema, { description: "The value now in force." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Unknown, unwired or disabled harness." })
  async putActive(c: ApiContext): Promise<Response> {
    const { active_harness: id } = valid<{ active_harness: string | null }>(c, "json");
    const r = await this.dispatch(["harness", "use", id === null || id === "" ? "none" : id]);
    if (r.code !== 0) return jsonResponse(r.code === 2 ? 400 : 500, { error: (r.err.split("\n")[0] ?? "") || `dispatch exited ${r.code}` });
    return jsonResponse(200, { active_harness: id === "" ? null : id });
  }

  private async dispatch(args: string[]): Promise<{ code: number; out: string; err: string }> {
    const proc = Bun.spawn([process.execPath, dispatchPath(), ...args], {
      env: { ...process.env, HARNESS_ORCH_HOME: this.ctx.paths.home }, stdout: "pipe", stderr: "pipe", stdin: "ignore",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err: err.trim() };
  }
}
