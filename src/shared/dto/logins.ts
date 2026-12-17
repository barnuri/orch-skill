import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

const harnessSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

@ZodObject({ description: "A harness login Job request." })
export class LoginStartDto extends ZodDto {
  @ZodField(harnessSchema, { description: "Harness id." })
  harness!: string;

  @ZodField(z.string().min(1).max(200).optional(), { description: "Login command. Defaults to `<harness> login`." })
  command?: string;

  @ZodField(z.enum(["login", "status", "logout"]).optional(), { description: "Copilot, Kiro, Devin and Cursor only: sign in with the device flow, read the signed-in account and plan, or delete the token. Sets the command and config path." })
  action?: "login" | "status" | "logout";

  @ZodField(z.string().startsWith("/").max(200).optional(), { description: "Absolute harness config directory inside the worker." })
  config_path?: string;
}

@ZodObject({ description: "A harness login Job state." })
export class LoginStatusDto extends ZodDto {
  @ZodField(z.string(), { description: "Login Job id." })
  id!: string;

  @ZodField(harnessSchema, { description: "Harness id." })
  harness!: string;

  @ZodField(z.enum(["running", "success", "failed", "stopped", "timeout"]), { description: "Current Job state." })
  state!: "running" | "success" | "failed" | "stopped" | "timeout";

  @ZodField(z.string(), { description: "Combined output received so far." })
  output!: string;

  @ZodField(z.string().optional(), { description: "Failure reason when available." })
  error?: string;

  @ZodField(z.object({ url: z.string().optional(), code: z.string().optional() }).optional(), { description: "Device URL and one-time code parsed from the Job log." })
  device?: { url?: string; code?: string };
}

@ZodObject({ description: "Path to a login Job." })
export class LoginIdParamsDto extends ZodDto {
  @ZodField(z.string().min(1).max(100), { description: "Login Job id." })
  id!: string;
}

@ZodObject({ description: "The Jules API key to save in harness-logins/jules." })
export class JulesKeyDto extends ZodDto {
  @ZodField(z.string().min(8).max(512), { description: "API key from jules.google.com/settings." })
  key!: string;
}
