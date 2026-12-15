import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

const hostId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);
const fingerprint = z.string().regex(/^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/);
const httpsUrl = z.url().refine((value) => value.startsWith("https://"), "URL must use https");

@ZodObject({ description: "A registered remote orch server. It never contains the remote token." })
export class HostDto extends ZodDto {
  @ZodField(hostId, { description: "Stable host id." }) id!: string;
  @ZodField(z.string().trim().min(1).max(200), { description: "Display name." }) name!: string;
  @ZodField(z.url(), { description: "Remote orch base URL: https, except the built-in Agent Sandbox host on loopback." }) url!: string;
  @ZodField(z.string(), { description: "Server-side token file path, empty for a built-in host. The file content is never returned." }) token_file!: string;
  @ZodField(z.iso.datetime(), { description: "Registration time in UTC." }) added_at!: string;
  @ZodField(z.boolean(), { description: "True permits a registered private LAN target." }) allow_lan!: boolean;
  @ZodField(fingerprint.optional(), { description: "Pinned SHA-256 server certificate fingerprint." }) tls_fingerprint?: string;
  @ZodField(z.boolean().optional(), { description: "True for a host the server adds itself. It cannot be removed." }) builtin?: boolean;
  @ZodField(z.string().optional(), { description: "Where the host runs, for example inside the sandbox cluster." }) label?: string;
  @ZodField(z.string().optional(), { description: "The id of the registered host this one is reached through." }) via?: string;
  @ZodField(z.enum(["up", "updating", "not_answering"]).optional(), { description: "Agent Sandbox hosts: up, updating (the stack updater runs) or not_answering (seen recently)." }) sandbox_state?: "up" | "updating" | "not_answering";
  @ZodField(z.iso.datetime().optional(), { description: "Agent Sandbox hosts: when the sandbox orch last answered." }) last_seen_at?: string;
}

export class HostInputDto extends ZodDto {
  static override schema = z.object({
    id: hostId.optional(),
    name: z.string().trim().min(1).max(200),
    url: httpsUrl,
    token: z.string().min(1).max(100_000),
    allow_lan: z.boolean().optional(),
    tls_fingerprint: fingerprint.optional(),
  }).strict();
}

@ZodObject({ description: "Registered remote orch servers." })
export class HostsEnvelopeDto extends ZodDto {
  @ZodField(z.array(HostDto.schema), { description: "Registered hosts." }) items!: HostDto[];
}

@ZodObject({ description: "Remote orch health probe result." })
export class HostTestDto extends ZodDto {
  @ZodField(hostId, { description: "Host id." }) id!: string;
  @ZodField(z.enum(["ok", "error"]), { description: "Probe result." }) status!: "ok" | "error";
  @ZodField(z.number().int().nullable(), { description: "Remote HTTP status, when received." }) http_status!: number | null;
  @ZodField(z.number().int().nonnegative(), { description: "Probe duration in milliseconds." }) latency_ms!: number;
  @ZodField(z.string().nullable(), { description: "Remote orch version, when the health response exposes one." }) remote_version!: string | null;
  @ZodField(z.string(), { description: "Safe probe detail." }) message!: string;
}
