import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

const manifest = z.record(z.string(), z.unknown());

export class GitHubTokenValidationInputDto extends ZodDto {
  static override schema = z
    .object({
      token: z.string().trim().min(1).max(4096),
      repositories: z
        .array(z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/))
        .min(1)
        .max(100),
    })
    .strict();
}

@ZodObject({ description: "The validation result excludes the GitHub token." })
export class GitHubTokenValidationDto extends ZodDto {
  @ZodField(z.boolean()) valid!: boolean;
  @ZodField(z.string().nullable()) account!: string | null;
  @ZodField(z.array(z.string())) repositories!: string[];
  @ZodField(
    z.array(
      z.object({
        name: z.string(),
        access: z.enum(["none", "read", "write"]),
      }),
    ),
  )
  permissions!: Array<{ name: string; access: "none" | "read" | "write" }>;
  @ZodField(z.array(z.string())) extra_permissions!: string[];
  @ZodField(z.array(z.string())) warnings!: string[];
  @ZodField(z.iso.datetime()) checked_at!: string;
}

@ZodObject({ description: "Browser-safe GitHub App setup state. Credentials are never included." })
export class GitHubAppStatusDto extends ZodDto {
  @ZodField(z.boolean()) configured!: boolean;
  @ZodField(z.number().int().nullable()) id!: number | null;
  @ZodField(z.string().nullable()) slug!: string | null;
  @ZodField(z.string().nullable()) name!: string | null;
  @ZodField(z.url().nullable()) html_url!: string | null;
  @ZodField(z.boolean()) has_user_token!: boolean;
  @ZodField(manifest) manifest!: Record<string, unknown>;
}

@ZodObject({ description: "GitHub App manifest URL and payload." })
export class GitHubManifestStartDto extends ZodDto {
  @ZodField(z.url()) url!: string;
  @ZodField(manifest) manifest!: Record<string, unknown>;
  @ZodField(z.url()) callback_url!: string;
}

export class GitHubManifestCallbackDto extends ZodDto {
  static override schema = z.object({ code: z.string().trim().min(1).max(500) }).strict();
}

export class GitHubOwnerInputDto extends ZodDto {
  static override schema = z.object({ owner: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/) }).strict();
}

export class GitHubInstallationIdDto extends ZodDto {
  static override schema = z.object({ installation_id: z.coerce.number().int().positive() }).strict();
}

export class GitHubRepositoryInputDto extends ZodDto {
  static override schema = z.object({ repository_id: z.number().int().positive() }).strict();
}

@ZodObject({ description: "A GitHub App installation visible to the configured user token." })
export class GitHubInstallationDto extends ZodDto {
  @ZodField(z.number().int().positive()) id!: number;
  @ZodField(z.string()) account!: string;
  @ZodField(z.string()) account_type!: string;
  @ZodField(z.string()) repository_selection!: string;
  @ZodField(z.record(z.string(), z.string())) permissions!: Record<string, string>;
}

@ZodObject({ description: "Installations for the configured GitHub App." })
export class GitHubInstallationsEnvelopeDto extends ZodDto {
  @ZodField(z.array(GitHubInstallationDto.schema)) items!: GitHubInstallationDto[];
}

@ZodObject({ description: "One repository and its branch ruleset state." })
export class GitHubRepositoryDto extends ZodDto {
  @ZodField(z.number().int().positive()) id!: number;
  @ZodField(z.string()) name!: string;
  @ZodField(z.string()) full_name!: string;
  @ZodField(z.enum(["private", "public"])) visibility!: "private" | "public";
  @ZodField(z.string()) default_branch!: string;
  @ZodField(z.iso.datetime().nullable()) updated_at!: string | null;
  @ZodField(z.enum(["active", "missing", "unavailable"])) ruleset!: "active" | "missing" | "unavailable";
  @ZodField(z.boolean()) selected!: boolean;
}

@ZodObject({ description: "Repositories visible to and selected for an installation." })
export class GitHubRepositoriesEnvelopeDto extends ZodDto {
  @ZodField(z.number().int().positive()) installation_id!: number;
  @ZodField(z.array(GitHubRepositoryDto.schema)) available!: GitHubRepositoryDto[];
  @ZodField(z.array(GitHubRepositoryDto.schema)) selected!: GitHubRepositoryDto[];
}

export class GitHubRulesetPlanInputDto extends ZodDto {
  static override schema = z
    .object({ owner: z.string().min(1), repo: z.string().min(1), default_branch: z.string().min(1) })
    .strict();
}

@ZodObject({
  description: "A safe ruleset apply plan generated without granting merge or Administration permission to the App.",
})
export class GitHubRulesetPlanDto extends ZodDto {
  @ZodField(z.string()) owner!: string;
  @ZodField(z.string()) repo!: string;
  @ZodField(z.literal(false)) can_apply_as_app!: false;
  @ZodField(manifest) ruleset!: Record<string, unknown>;
  @ZodField(z.array(z.object({ label: z.string(), command: z.string() }))) commands!: Array<{
    label: string;
    command: string;
  }>;
}

@ZodObject({ description: "GitHub OAuth device authorization details. The device code stays on the server." })
export class GitHubDeviceFlowStartDto extends ZodDto {
  @ZodField(z.uuid()) authorization_id!: string;
  @ZodField(z.string()) user_code!: string;
  @ZodField(z.url()) verification_uri!: string;
  @ZodField(z.number().int().positive()) expires_in!: number;
  @ZodField(z.number().int().positive()) interval!: number;
}
