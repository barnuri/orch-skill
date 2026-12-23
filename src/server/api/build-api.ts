import { OpenAPIHono } from "@hono/zod-openapi";
import { registerController } from "@barnuri/hono-decorators";
import type { MiddlewareHandler } from "hono";

import type { ServerContext } from "../types/server-context";
import type { LoginRunner } from "../logins/login-runner";
import { ActiveController } from "./controllers/active.controller";
import { BuildController } from "./controllers/build.controller";
import { HubRankingsController } from "./controllers/hub-rankings.controller";
import { ChatAutomationController } from "./controllers/chat-automation.controller";
import { ChatQueueController } from "./controllers/chat-queue.controller";
import { ChatsController } from "./controllers/chats.controller";
import { ChatQuestionsController } from "./controllers/chat-questions.controller";
import { ChatSettingsController } from "./controllers/chat-settings.controller";
import { FeedbackController } from "./controllers/feedback.controller";
import { ServerInfoController } from "./controllers/server-info.controller";
import { ProjectsController } from "./controllers/projects.controller";
import { DocumentsController, HarnessesController } from "./controllers/documents.controller";
import { HealthController } from "./controllers/health.controller";
import { OrchStatsController } from "./controllers/orch-stats.controller";
import { HostsController } from "./controllers/hosts.controller";
import { GitHubController } from "./controllers/github.controller";
import { IntakeController } from "./controllers/intake.controller";
import { RunHealthController } from "./controllers/run-health.controller";
import { RunRequirementsController } from "./controllers/run-requirements.controller";
import { BoardController } from "./controllers/board.controller";
import { RunQualityController } from "./controllers/run-quality.controller";
import { RunProjectionController } from "./controllers/run-projection.controller";
import { RunOverviewController } from "./controllers/run-overview.controller";
import { RunRetroController } from "./controllers/run-retro.controller";
import { RunsController } from "./controllers/runs.controller";
import { RemindersController } from "./controllers/reminders.controller";
import { SchedulesController } from "./controllers/schedules.controller";
import { SkillsController } from "./controllers/skills.controller";
import { SuggestionsController } from "./controllers/suggestions.controller";
import { ArtifactsController } from "./controllers/artifacts.controller";
import { BrowserProfilesController } from "./controllers/browser-profiles.controller";
import { WorkspaceController } from "./controllers/workspace.controller";
import { PushController } from "./controllers/push.controller";
import { VoiceController } from "./controllers/voice.controller";
import { UsageController } from "./controllers/usage.controller";
import { LoginsController } from "./controllers/logins.controller";
import { LearningController } from "./controllers/learning.controller";
import { CapabilitiesController } from "./controllers/capabilities.controller";
import { SandboxChatController } from "./controllers/sandbox-chat.controller";
import { SandboxController } from "./controllers/sandbox.controller";
import { SandboxLlmHubController } from "./controllers/sandbox-llm-hub.controller";
import { LlmHubProbe } from "../sandbox/llm-hub-probe";
import { SharedFoldersController } from "./controllers/shared-folders.controller";
import { SandboxInstallerController } from "./controllers/sandbox-installer.controller";
import { SandboxUpdateController } from "./controllers/sandbox-update.controller";
import { WatchdogController } from "./controllers/watchdog.controller";
import { DOCS_HTML } from "./docs-page";
import { DOCS_PATH, OPENAPI_PATH } from "./openapi-path";
import { augmentDocument, registerDtoSchemas } from "./openapi-doc";
import { SandboxAutoMergeController } from "./controllers/sandbox-automerge.controller";
import { SandboxNeedsYouController } from "./controllers/sandbox-needs-you.controller";
import { SandboxOpsController } from "./controllers/sandbox-ops.controller";
import { SetupItemsController } from "./controllers/setup-items.controller";
import { SetupCredentialsController } from "./controllers/setup-credentials.controller";
import { defaultCredentialAgent } from "../setup/default-credential-agent";
import { SandboxRepoAccessController } from "./controllers/sandbox-repo-access.controller";
import { SandboxFreeKeysController } from "./controllers/sandbox-free-keys.controller";
import { SandboxRankingController } from "./controllers/sandbox-ranking.controller";
import { SandboxRouteSanityController } from "./controllers/sandbox-route-sanity.controller";
import { sharedRouteSanity } from "../sandbox/route-sanity/route-sanity-port";
import { defaultRanking } from "../sandbox/ranking/default-ranking";
import { defaultFreeKeys } from "../sandbox/free-keys/default-free-keys";
import { type ApiEnv, guard, sandboxGuard, installFallbacks, validationHook } from "./pipeline";

registerDtoSchemas();

export { OPENAPI_PATH };

/**
 * Every `/api/*` route, declared by decorated controllers. A controller method only delegates to
 * the handler that already served the route, so behavior is unchanged; what the decorators add is
 * routing, zod validation of the parts that have a schema, and an OpenAPI document generated from
 * the same declarations.
 */
export function buildApi(ctx: ServerContext, loginRunner?: LoginRunner): OpenAPIHono<ApiEnv> {
  const api = new OpenAPIHono<ApiEnv>({ strict: true, defaultHook: validationHook });
  const gate = guard(ctx) as unknown as MiddlewareHandler;
  const options = { middleware: [gate] };

  registerController(api, new HealthController(ctx), options);
  registerController(api, new OrchStatsController(ctx), options);
  registerController(api, new HostsController(ctx), options);
  registerController(api, new CapabilitiesController(ctx), options);
  registerController(api, new SandboxChatController(ctx), { middleware: [gate, sandboxGuard(ctx) as unknown as MiddlewareHandler] });
  registerController(api, new SandboxController(ctx), { middleware: [gate, sandboxGuard(ctx) as unknown as MiddlewareHandler] });
  registerController(api, new SandboxLlmHubController(ctx, ctx.llmHubProbe ?? new LlmHubProbe()), { middleware: [gate, sandboxGuard(ctx) as unknown as MiddlewareHandler] });
  registerController(api, new SandboxRepoAccessController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxNeedsYouController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxOpsController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SetupItemsController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SetupCredentialsController(defaultCredentialAgent(ctx), ctx.paths.home), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxAutoMergeController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SharedFoldersController(), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxInstallerController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxUpdateController(ctx), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxFreeKeysController(ctx.freeKeys ?? defaultFreeKeys(ctx)), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxRankingController(ctx.ranking ?? defaultRanking(ctx)), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new SandboxRouteSanityController(ctx.routeSanity ?? sharedRouteSanity(ctx.paths.home)), { middleware: [gate, sandboxGuard(ctx, "owner") as unknown as MiddlewareHandler] });
  registerController(api, new GitHubController(ctx), options);
  registerController(api, new ActiveController(ctx), options);
  registerController(api, new BuildController(ctx), options);
  registerController(api, new HubRankingsController(ctx), options);
  registerController(api, new ServerInfoController(ctx), options);
  registerController(api, new SchedulesController(ctx), options);
  registerController(api, new RemindersController(ctx), options);
  registerController(api, new RunsController(ctx), options);
  registerController(api, new RunHealthController(ctx), options);
  registerController(api, new RunRequirementsController(ctx), options);
  registerController(api, new BoardController(ctx), options);
  registerController(api, new RunQualityController(ctx), options);
  registerController(api, new RunProjectionController(ctx), options);
  registerController(api, new RunOverviewController(ctx), options);
  registerController(api, new RunRetroController(ctx), options);
  registerController(api, new WatchdogController(ctx), options);
  registerController(api, new DocumentsController(ctx), options);
  registerController(api, new HarnessesController(ctx), options);
  registerController(api, new LoginsController(loginRunner), options);
  registerController(api, new UsageController(ctx), options);
  registerController(api, new SuggestionsController(ctx), options);
  registerController(api, new LearningController(ctx), options);
  registerController(api, new SkillsController(), options);
  registerController(api, new FeedbackController(ctx), options);
  registerController(api, new ProjectsController(ctx), options);
  registerController(api, new ChatsController(ctx), options);
  registerController(api, new IntakeController(ctx), options);
  registerController(api, new ChatQuestionsController(ctx), options);
  registerController(api, new ChatQueueController(ctx), options);
  registerController(api, new ChatSettingsController(ctx), options);
  registerController(api, new ChatAutomationController(ctx), options);
  registerController(api, new WorkspaceController(ctx), options);
  registerController(api, new BrowserProfilesController(ctx), options);
  const artifacts = new ArtifactsController(ctx);
  registerController(api, artifacts, options);
  api.get("/artifact-view/:token", (c) => artifacts.view(c.req.raw, c.req.param("token")));
  registerController(api, new VoiceController(ctx), options);
  registerController(api, new PushController(ctx), options);

  // The document describes the API's surface, so it asks for the same Host check and token as the API.
  api.use(OPENAPI_PATH, guard(ctx));
  api.get(OPENAPI_PATH, (c) =>
    c.json(
      augmentDocument(
        api.getOpenAPIDocument({
          openapi: "3.0.0",
          info: {
            title: "orch dashboard API",
            version: "1.0.0",
            description: "The API behind the orch dashboard. Reads are cheap; writes go through `dispatch.ts`, the only writer of orch state.",
          },
        }) as unknown as Record<string, unknown>,
      ),
    ),
  );
  api.use(DOCS_PATH, guard(ctx));
  api.get(DOCS_PATH, (c) => c.html(DOCS_HTML));
  installFallbacks(api, ctx);
  return api;
}
