export type SandboxScreen = "overview" | "waiting" | "board" | "tasks" | "results" | "guardrails" | "quota" | "stats" | "chat" | "setup";

export type Route =
  | { kind: "list" }
  | { kind: "board" }
  | { kind: "run"; runId: string }
  | { kind: "chats"; chatId: string | null; projectId?: string | null; draft?: boolean; folder?: string | null }
  | { kind: "project"; projectId: string }
  | { kind: "profiles" }
  | { kind: "harnesses" }
  | { kind: "sandbox"; screen: SandboxScreen }
  | { kind: "health" }
  | { kind: "stats" }
  | { kind: "schedules" }
  | { kind: "reminders" }
  | { kind: "memory" }
  | { kind: "learning" }
  | { kind: "suggestions" }
  | { kind: "feedback" }
  | { kind: "how" }
  | { kind: "hosts" }
  | { kind: "updates" };

export type RouteKind = Route["kind"];

const RUN_HASH = /^#\/run\/(.+)$/;
const NEW_CHAT_HASH = /^#\/chats\/new(?:\?(.*))?$/;
const CHAT_HASH = /^#\/chats\/(.+)$/;
const PROJECT_HASH = /^#\/projects\/(.+)$/;
const SANDBOX_HASH = /^#\/sandbox(?:\/(overview|waiting|board|chat|guardrails|quota|stats|setup(?:\/[a-z]+(?:\/[a-z-]+)?)?)|\/(tasks)(?:\/(?:tasks|live|needs))?|\/(results)(?:\/(?:commits|closed))?)?(?:\?.*)?$/;
// Old Sandbox URLs: the removed pages (cluster, models, ...) and the `#/setup` prefix all land on a current page.
const LEGACY_SANDBOX_HASH = /^#\/(?:sandbox|setup)(?:\/(?<screen>cluster|models|harnesses|accounts|github|repos|review|overview|tasks|chat))?(?:\?.*)?$/;
const SECTION_HASHES: Readonly<Record<string, Route>> = {
  "#/board": { kind: "board" },
  "#/chats": { kind: "chats", chatId: null },
  "#/profiles": { kind: "profiles" },
  "#/harnesses": { kind: "harnesses" },
  "#/health": { kind: "health" },
  "#/stats": { kind: "stats" },
  "#/schedules": { kind: "schedules" },
  "#/reminders": { kind: "reminders" },
  "#/memory": { kind: "memory" },
  "#/learning": { kind: "learning" },
  "#/suggestions": { kind: "suggestions" },
  "#/feedback": { kind: "feedback" },
  "#/how": { kind: "how" },
  "#/hosts": { kind: "hosts" },
  "#/updates": { kind: "updates" },
};

// The hash is user-controlled: a malformed escape must fall back to the list, not throw.
function decodeRunId(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch (err) {
    if (err instanceof URIError) {
      return null;
    }
    throw err;
  }
}

/** The current hash for an old Sandbox URL, or null when the hash is already current. */
export function canonicalSandboxHash(hash: string): string | null {
  const legacy = LEGACY_SANDBOX_HASH.exec(hash);
  if (legacy === null) {
    return null;
  }
  const screen = legacy.groups?.screen;
  if (screen === "overview" || screen === "tasks" || screen === "chat") {
    return hash.startsWith("#/setup") ? `#/sandbox/${screen}` : null;
  }
  if (screen === undefined) {
    return hash.startsWith("#/setup") ? "#/sandbox/setup" : null;
  }
  return "#/sandbox/setup";
}

export function parseRoute(hash: string): Route {
  if (hash.startsWith("#/board?")) return { kind: "board" };
  const section = SECTION_HASHES[hash];
  if (section !== undefined) {
    return section;
  }
  const fresh = NEW_CHAT_HASH.exec(hash);
  if (fresh !== null) {
    const params = new URLSearchParams(fresh[1] ?? "");
    const project = params.get("project");
    const folder = params.get("folder");
    return { kind: "chats", chatId: null, projectId: project === null || project === "" ? null : project, draft: true, folder: folder === null || folder === "" ? null : folder };
  }
  const chat = CHAT_HASH.exec(hash);
  if (chat !== null) {
    const parts = (chat[1] ?? "").split("/");
    if (parts.length === 2) {
      const projectId = decodeRunId(parts[0] ?? "");
      const deepChat = decodeRunId(parts[1] ?? "");
      if (projectId !== null && projectId !== "" && deepChat !== null && deepChat !== "") {
        return { kind: "chats", chatId: deepChat, projectId };
      }
    }
    const chatId = chat[1] === undefined ? null : decodeRunId(chat[1]);
    return chatId === null || chatId === "" ? { kind: "chats", chatId: null } : { kind: "chats", chatId };
  }
  const sandbox = SANDBOX_HASH.exec(hash);
  if (sandbox !== null) {
    return { kind: "sandbox", screen: ((sandbox[1]?.split("/")[0] ?? sandbox[2] ?? sandbox[3]) as SandboxScreen | undefined) ?? "overview" };
  }
  const project = PROJECT_HASH.exec(hash);
  if (project !== null) {
    const projectId = project[1] === undefined ? null : decodeRunId(project[1]);
    return projectId === null || projectId === "" ? { kind: "chats", chatId: null } : { kind: "project", projectId };
  }
  // `?status=…&q=…` after the run id is the run page's node filter, not part of the id.
  const match = RUN_HASH.exec(hash);
  const rawId = match?.[1]?.split("?")[0];
  const runId = rawId === undefined ? null : decodeRunId(rawId);
  if (runId === null || runId === "") {
    return { kind: "list" };
  }
  return { kind: "run", runId };
}

export function routeKey(route: Route): string {
  return route.kind === "run"
    ? `run:${route.runId}`
    : route.kind === "chats"
      ? route.draft === true
        ? `chats:new:${route.projectId ?? ""}:${route.folder ?? ""}`
        : `chats:${route.chatId ?? ""}`
      : route.kind === "project"
        ? `project:${route.projectId}`
        : route.kind === "sandbox"
          ? `sandbox:${route.screen}`
          : route.kind;
}

// The run view belongs to the Runs section, so `#/run/<id>` highlights `#/`.
export const SECTION_HREF: Readonly<Record<RouteKind, string>> = {
  list: "#/",
  run: "#/",
  board: "#/board",
  chats: "#/chats",
  project: "#/chats",
  profiles: "#/profiles",
  harnesses: "#/harnesses",
  sandbox: "#/sandbox",
  health: "#/health",
  stats: "#/stats",
  schedules: "#/schedules",
  reminders: "#/reminders",
  memory: "#/memory",
  learning: "#/learning",
  suggestions: "#/suggestions",
  feedback: "#/feedback",
  how: "#/how",
  hosts: "#/hosts",
  updates: "#/updates",
};

/** The Sandbox sub menu, in order. `#/sandbox` opens the first entry. */
export const SANDBOX_LINKS: readonly { href: string; label: string; screen: SandboxScreen }[] = [
  { href: "#/sandbox/overview", label: "Overview", screen: "overview" },
  { href: "#/sandbox/waiting", label: "Waiting for you", screen: "waiting" },
  { href: "#/sandbox/tasks", label: "Tasks", screen: "tasks" },
  { href: "#/sandbox/board", label: "Board", screen: "board" },
  { href: "#/sandbox/results", label: "Results", screen: "results" },
  { href: "#/sandbox/guardrails", label: "Guardrails", screen: "guardrails" },
  { href: "#/sandbox/quota", label: "Quota", screen: "quota" },
  { href: "#/sandbox/stats", label: "Stats", screen: "stats" },
  { href: "#/sandbox/chat", label: "Chat", screen: "chat" },
  { href: "#/sandbox/setup", label: "Setup", screen: "setup" },
];

export const NAV_LINKS: readonly { href: string; label: string }[] = [
  { href: "#/", label: "Runs" },
  { href: "#/board", label: "Board" },
  { href: "#/chats", label: "Chats" },
  { href: "#/profiles", label: "Profiles" },
  { href: "#/harnesses", label: "Harnesses" },
  { href: "#/sandbox", label: "Sandbox" },
  { href: "#/health", label: "Health" },
  { href: "#/stats", label: "Stats" },
  { href: "#/schedules", label: "Schedules" },
  { href: "#/reminders", label: "Reminders" },
  { href: "#/memory", label: "Memory" },
  { href: "#/learning", label: "Learning" },
  { href: "#/suggestions", label: "Suggestions" },
  { href: "#/feedback", label: "Feedback" },
  { href: "#/hosts", label: "Hosts" },
  { href: "#/updates", label: "Updates" },
  { href: "#/how", label: "How orch works" },
];

/** The hash of the start page for a new chat, optionally in a project or a folder. Nothing is created until the first message is sent. */
export function newChatHash(scope: { projectId?: string | null; folder?: string | null } = {}): string {
  const params = new URLSearchParams();
  if (scope.projectId !== undefined && scope.projectId !== null && scope.projectId !== "") {
    params.set("project", scope.projectId);
  }
  if (scope.folder !== undefined && scope.folder !== null && scope.folder !== "") {
    params.set("folder", scope.folder);
  }
  const query = params.toString();
  return `#/chats/new${query === "" ? "" : `?${query}`}`;
}
