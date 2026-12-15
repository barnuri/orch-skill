import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto, OkDto } from "../../../shared/dto/common";
import { HostDto, HostInputDto, HostsEnvelopeDto, HostTestDto } from "../../../shared/dto/hosts";
import type { HostInput } from "../../../shared/types/hosts";
import { HostConflictError, HostNotFoundError, HostRegistry, HostStorageError, HostValidationError } from "../../../../skills/orch/core/state/hosts.ts";
import { probeHost, probeRemoteSandbox, probeRemoteUpdating, proxyHostRequest, RemoteResponseTooLargeError } from "../../hosts/client";
import { HostDirectory } from "../../hosts/directory";
import { FileLastSeen } from "../../hosts/sandbox-last-seen";
import { sharedStackUpdater } from "../../sandbox/update/stack-update-registry";
import { HostTargetError } from "../../hosts/target-policy";
import { isSandboxHostId, SANDBOX_HOST_ID, SANDBOX_UNREACHABLE_FIX } from "../../../shared/sandbox-host";
import { jsonResponse } from "../../http/responses";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const paramsSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/) });

@Controller({ path: "/api", tags: ["hosts"] })
export class HostsController {
  private readonly registry: HostRegistry;
  private readonly directory: HostDirectory;

  constructor(ctx: ServerContext) {
    this.registry = new HostRegistry(ctx.paths.home);
    this.directory = new HostDirectory(this.registry, ctx.sandboxAccess, probeRemoteSandbox, undefined, undefined, {
      lastSeen: new FileLastSeen(ctx.paths.home),
      localUpdating: async () => (ctx.sandboxUpdater ?? sharedStackUpdater(ctx.paths.home)).running,
      remoteUpdating: probeRemoteUpdating,
    });
  }

  @Get("/hosts", {
    summary: "List remote orch hosts",
    description: "Lists registered hosts. The built-in Agent Sandbox host is listed only while its orch answers (cached 30 s, `?refresh=1` probes again). Remote bearer tokens and token file contents are never returned.",
  })
  @ResponseSchema(HostsEnvelopeDto.schema, { description: "Registered hosts." })
  async list(c: ApiContext): Promise<Response> {
    return jsonResponse(200, { items: await this.directory.list(c.req.query("refresh") === "1") });
  }

  @Post("/hosts", {
    summary: "Register a remote orch host",
    description: "Registers an HTTPS orch server and writes its bearer token to a separate 0600 file.",
  })
  @Body(HostInputDto.schema)
  @ResponseSchema(HostDto.schema, { status: 201, description: "Registered host." })
  @ResponseSchema(ErrorDto.schema, { status: 400, description: "Invalid host." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The host id exists." })
  add(c: ApiContext): Response {
    return this.mutation(() => this.registry.add(valid<HostInput>(c, "json")), 201);
  }

  @Delete("/hosts/{id}", {
    summary: "Remove a remote orch host",
    description: "Removes one registration and its server-side token file.",
  })
  @Param(paramsSchema)
  @ResponseSchema(OkDto.schema, { description: "Removed." })
  remove(c: ApiContext): Response {
    const id = c.req.param("id") ?? "";
    if (isSandboxHostId(id)) return jsonResponse(400, { error: "the built-in Agent Sandbox host cannot be removed" });
    return this.mutation(() => { this.registry.remove(id); return { ok: true }; });
  }

  @Post("/hosts/{id}/test", {
    summary: "Test a remote orch host",
    description: "Calls the registered host's /api/health endpoint with its server-side token.",
  })
  @Param(paramsSchema)
  @ResponseSchema(HostTestDto.schema, { description: "Probe result." })
  async test(c: ApiContext): Promise<Response> {
    const id = c.req.param("id") ?? "";
    try {
      return jsonResponse(200, await probeHost(this.directory, id));
    } catch (error: unknown) {
      return this.error(error, id);
    }
  }

  @Get("/remote/{id}/{path{.*}}", {
    summary: "Proxy a GET request to a registered host",
    description: "Forwards a request only to its registered host. The local server adds the remote bearer token.",
  })
  @ResponseSchema(z.string(), { description: "Remote response body." })
  proxyGet(c: ApiContext): Promise<Response> {
    return this.proxy(c);
  }

  @Post("/remote/{id}/{path{.*}}", {
    summary: "Proxy a POST request to a registered host",
    description: "Forwards a request only to its registered host. The local server adds the remote bearer token.",
  })
  @ResponseSchema(z.string(), { description: "Remote response body." })
  proxyPost(c: ApiContext): Promise<Response> {
    return this.proxy(c);
  }

  @Put("/remote/{id}/{path{.*}}", {
    summary: "Proxy a PUT request to a registered host",
    description: "Forwards a request only to its registered host. The local server adds the remote bearer token.",
  })
  @ResponseSchema(z.string(), { description: "Remote response body." })
  proxyPut(c: ApiContext): Promise<Response> {
    return this.proxy(c);
  }

  @Patch("/remote/{id}/{path{.*}}", {
    summary: "Proxy a PATCH request to a registered host",
    description: "Forwards a request only to its registered host. The local server adds the remote bearer token.",
  })
  @ResponseSchema(z.string(), { description: "Remote response body." })
  proxyPatch(c: ApiContext): Promise<Response> {
    return this.proxy(c);
  }

  @Delete("/remote/{id}/{path{.*}}", {
    summary: "Proxy a DELETE request to a registered host",
    description: "Forwards a request only to its registered host. The local server adds the remote bearer token.",
  })
  @ResponseSchema(z.string(), { description: "Remote response body." })
  proxyDelete(c: ApiContext): Promise<Response> {
    return this.proxy(c);
  }

  private async proxy(c: ApiContext): Promise<Response> {
    const id = c.req.param("id") ?? "";
    try {
      return await proxyHostRequest(this.directory, id, c.req.raw);
    } catch (error: unknown) {
      return this.error(error, id);
    }
  }

  private mutation(work: () => unknown, status = 200): Response {
    try {
      return jsonResponse(status, work());
    } catch (error: unknown) {
      return this.error(error);
    }
  }

  private error(error: unknown, hostId = ""): Response {
    if (error instanceof HostNotFoundError) return jsonResponse(404, { error: error.message });
    if (error instanceof HostConflictError) return jsonResponse(409, { error: error.message });
    if (error instanceof HostValidationError || error instanceof HostTargetError) return jsonResponse(400, { error: error.message });
    if (error instanceof RemoteResponseTooLargeError) return jsonResponse(413, { error: "remote body is too large" });
    if (error instanceof HostStorageError) return jsonResponse(500, { error: "host storage failed" });
    return jsonResponse(502, { error: hostId === SANDBOX_HOST_ID ? SANDBOX_UNREACHABLE_FIX : "remote host request failed" });
  }
}
