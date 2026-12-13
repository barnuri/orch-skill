import { ZodDto, ZodField, ZodObject } from "@barnuri/zod-decorators";
import { z } from "zod";

@ZodObject({ description: "A commit the running server does not include." })
export class BuildCommitDto extends ZodDto {
  @ZodField(z.string(), { description: "Full commit sha." })
  sha!: string;

  @ZodField(z.string(), { description: "First line of the commit message." })
  subject!: string;

  @ZodField(z.string(), { description: "Commit date, ISO 8601." })
  date!: string;

  @ZodField(z.string().default(""), { description: "Commit author name; empty when an older server did not report it." })
  author!: string;
}

@ZodObject({ description: "A source file changed after the server started." })
export class BuildFileDto extends ZodDto {
  @ZodField(z.string(), { description: "Path relative to the repository root." })
  path!: string;

  @ZodField(z.string(), { description: "Modification time, ISO 8601." })
  mtime!: string;
}

@ZodObject({ description: "Files changed after the server started." })
export class BuildChangedFilesDto extends ZodDto {
  @ZodField(z.number().int(), { description: "How many files are newer than the boot time." })
  count!: number;

  @ZodField([BuildFileDto], { description: "The newest 8." })
  newest!: BuildFileDto[];
}

@ZodObject({ description: "Uncommitted changes in the checkout." })
export class BuildUncommittedDto extends ZodDto {
  @ZodField(z.number().int(), { description: "Paths in `git status --porcelain`." })
  count!: number;
}

@ZodObject({ description: "Work a restart would interrupt." })
export class BuildBusyDto extends ZodDto {
  @ZodField(z.number().int(), { description: "Chats with a reply streaming now. A restart cuts them." })
  chats_streaming!: number;

  @ZodField(z.number().int(), { description: "Orch run nodes running now. A restart does not affect them; agents run outside the server." })
  runs_running!: number;
}

@ZodObject({ description: "The last deploy through scripts/deploy.ts." })
export class DeployInfoDto extends ZodDto {
  @ZodField(z.string().nullable(), { description: "Deployed sha." })
  sha!: string | null;

  @ZodField(z.string().nullable(), { description: "Deployed short sha." })
  short!: string | null;

  @ZodField(z.string().nullable(), { description: "Deployed ref." })
  ref!: string | null;

  @ZodField(z.string().nullable(), { description: "When, ISO 8601." })
  deployed_at!: string | null;

  @ZodField(z.number().int().nullable(), { description: "Commits master is ahead of the deployed sha." })
  behind!: number | null;

  @ZodField(z.string().nullable(), { description: "Reason of the last deploy, when it failed." })
  failed!: string | null;

  @ZodField(z.array(BuildCommitDto.schema).default([]), { description: "Newest commits on the followed ref (origin/master, else master) the deployed sha does not contain, capped at 20." })
  missing!: BuildCommitDto[];
}

@ZodObject({ description: "Whether this host can start an update now." })
export class UpdateAvailabilityDto extends ZodDto {
  @ZodField(z.boolean(), { description: "True when Update now can start." })
  available!: boolean;

  @ZodField(z.string().nullable(), { description: "Why it cannot, when it cannot." })
  reason!: string | null;

  @ZodField(z.boolean().default(false), { description: "True when the host has no deploy checkout and Update now runs the one-time setup (first deploy from the running checkout)." })
  setup!: boolean;

  @ZodField(z.string().nullable().default(null), { description: "The exact command to run on the host by hand, when the dashboard cannot start the update." })
  command!: string | null;
}

@ZodObject({ description: "Whether the running server includes the code on disk." })
export class BuildInfoDto extends ZodDto {
  @ZodField(DeployInfoDto.schema.nullable(), { description: "Deploy state; null when never deployed." })
  deploy!: DeployInfoDto | null;

  @ZodField(z.string().nullable().default(null), { description: "GitHub web URL of the origin repository, for commit and checks links." })
  repo_url!: string | null;

  @ZodField(z.string().nullable().default(null), { description: "Orch plugin version from .claude-plugin/marketplace.json of the running checkout." })
  orch_version!: string | null;

  @ZodField(UpdateAvailabilityDto.schema.default({ available: true, reason: null, setup: false, command: null }), { description: "Whether Update now can start on this host." })
  update!: UpdateAvailabilityDto;

  @ZodField(z.string(), { description: "When this server process started, ISO 8601 UTC." })
  boot_at!: string;

  @ZodField(z.string().nullable(), { description: "Git HEAD at startup; null when git was unavailable." })
  boot_head!: string | null;

  @ZodField(z.string().nullable(), { description: "Git HEAD now." })
  head!: string | null;

  @ZodField(z.string().nullable(), { description: "Current branch." })
  branch!: string | null;

  @ZodField(z.boolean(), { description: "HEAD moved since startup, or a source file is newer than the boot time. False when the check failed." })
  stale!: boolean;

  @ZodField(z.array(z.enum(["commits", "files"])), { description: "Why it is stale." })
  reasons!: ("commits" | "files")[];

  @ZodField([BuildCommitDto], { description: "git log boot_head..HEAD, newest first, at most 20." })
  missing_commits!: BuildCommitDto[];

  @ZodField(z.number().int(), { description: "How many commits boot_head..HEAD holds in all." })
  missing_total!: number;

  @ZodField(BuildChangedFilesDto.schema, { description: "Source files newer than the boot time." })
  changed_files!: BuildChangedFilesDto;

  @ZodField(BuildUncommittedDto.schema, { description: "Uncommitted changes." })
  uncommitted!: BuildUncommittedDto;

  @ZodField(BuildBusyDto.schema, { description: "What a restart would interrupt." })
  busy!: BuildBusyDto;

  @ZodField(z.string().nullable(), { description: "Why the check failed, when it did; the dashboard then says the check is unavailable." })
  error!: string | null;
}

@ZodObject({ description: "A restart was scheduled." })
export class RestartAcceptedDto extends ZodDto {
  @ZodField(z.boolean(), { description: "Always true." })
  ok!: boolean;

  @ZodField(z.number().int(), { description: "Milliseconds until the restart starts." })
  restart_in_ms!: number;
}

@ZodObject({ description: "A restart that was refused, with the command to run by hand." })
export class RestartRefusedDto extends ZodDto {
  @ZodField(z.string(), { description: "Why." })
  error!: string;

  @ZodField(z.string(), { description: "What to run instead." })
  command!: string;
}

@ZodObject({ description: "The GitHub checks one deploy looked at on its host." })
export class DeployChecksSummaryDto extends ZodDto {
  @ZodField(z.string(), { description: "Host OS the gate used: macos, windows or linux." })
  host!: string;

  @ZodField(z.array(z.string()), { description: "Checks the host waited for." })
  waited!: string[];

  @ZodField(z.array(z.object({ name: z.string(), reason: z.string() })), { description: "Checks that belong to another OS, with the reason." })
  ignored!: { name: string; reason: string }[];

  @ZodField(z.array(z.string()), { description: "Applicable checks that failed, as name=conclusion." })
  failed!: string[];

  @ZodField(z.array(z.string()), { description: "Applicable checks still running." })
  pending!: string[];

  @ZodField(z.array(z.string()), { description: "Known-flake jobs the deploy reran." })
  retried!: string[];
}

@ZodObject({ description: "One deploy attempt from deploy/history.jsonl." })
export class DeployHistoryItemDto extends ZodDto {
  @ZodField(z.string(), { description: "When, ISO 8601." })
  at!: string;

  @ZodField(z.boolean(), { description: "True when the deploy succeeded." })
  ok!: boolean;

  @ZodField(z.enum(["deployed", "failed", "waiting"]).default("failed"), { description: "deployed, failed, or waiting (the gate waits for pending checks; nothing was deployed)." })
  state!: "deployed" | "failed" | "waiting";

  @ZodField(z.string().nullable().default(null), { description: "\"waiting for <names>\" on a waiting entry." })
  waiting!: string | null;

  @ZodField(DeployChecksSummaryDto.schema.nullable().default(null), { description: "Checks the host waited for, ignored and saw fail." })
  checks!: DeployChecksSummaryDto | null;

  @ZodField(z.string().nullable(), { description: "Sha the deploy tried." })
  sha!: string | null;

  @ZodField(z.string().nullable(), { description: "Short sha." })
  short!: string | null;

  @ZodField(z.string().nullable(), { description: "Ref followed." })
  ref!: string | null;

  @ZodField(z.string().nullable(), { description: "Failure reason; null on success." })
  reason!: string | null;

  @ZodField(z.string().nullable().default(null), { description: "\"checks skipped by the owner\" when the owner bypassed the GitHub checks for this deploy." })
  skipped_checks!: string | null;

  @ZodField(z.string().nullable().default(null), { description: "The GitHub check state that was skipped." })
  skipped_detail!: string | null;

  @ZodField(z.string().nullable(), { description: "GitHub checks page of the sha, for a failed deploy." })
  checks_url!: string | null;
}

@ZodObject({ description: "The newest deploy attempts, newest first." })
export class DeployHistoryDto extends ZodDto {
  @ZodField([DeployHistoryItemDto], { description: "At most 10 attempts." })
  items!: DeployHistoryItemDto[];
}
