import { SecureLinkHint } from "./SecureLinkHint";
import { Suspense, lazy, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useRoute } from "../router/use-route";
import type { Route } from "../router/route";
import { SECTION_HREF } from "../router/route";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { PageLoader } from "../components/Skeleton";
import { Header } from "./Header";
import { Rail, TabBar } from "./Rail";
import { TokenGate } from "./TokenGate";
import { useAuthRequired } from "./use-connection";
import { RemoteHostBanner } from "./HostSwitcher";
import { SandboxRoute } from "./SandboxRoute";
import { SandboxHostGate } from "./SandboxHostGate";

// Each page is its own chunk: the first load pays only for the page it opens.
const RunPage = lazy(() => import("../runs/RunPage").then((m) => ({ default: m.RunPage })));
const RunsPage = lazy(() => import("../runs/RunsPage").then((m) => ({ default: m.RunsPage })));
const UpdatesPage = lazy(() => import("../pages/updates/UpdatesPage").then((m) => ({ default: m.UpdatesPage })));
const HarnessesPage = lazy(() => import("../pages/HarnessesPage").then((m) => ({ default: m.HarnessesPage })));
const SandboxPage = lazy(() => import("../pages/sandbox/SandboxPage").then((m) => ({ default: m.SandboxPage })));
const HealthPage = lazy(() => import("../pages/HealthPage").then((m) => ({ default: m.HealthPage })));
const OrchStatsPage = lazy(() => import("../pages/stats/OrchStatsPage").then((m) => ({ default: m.OrchStatsPage })));
const MemoryPage = lazy(() => import("../pages/MemoryPage").then((m) => ({ default: m.MemoryPage })));
const BoardPage = lazy(() => import("../board/BoardPage").then((m) => ({ default: m.BoardPage })));
const LearningPage = lazy(() => import("../pages/LearningPage").then((m) => ({ default: m.LearningPage })));
const ProfilesPage = lazy(() => import("../pages/ProfilesPage").then((m) => ({ default: m.ProfilesPage })));
const SchedulesPage = lazy(() => import("../pages/SchedulesPage").then((m) => ({ default: m.SchedulesPage })));
const RemindersPage = lazy(() => import("../pages/RemindersPage").then((m) => ({ default: m.RemindersPage })));
const FeedbackPage = lazy(() => import("../pages/FeedbackPage").then((m) => ({ default: m.FeedbackPage })));
const HowPage = lazy(() => import("../pages/HowPage").then((m) => ({ default: m.HowPage })));
const SuggestionsPage = lazy(() => import("../pages/SuggestionsPage").then((m) => ({ default: m.SuggestionsPage })));
const ChatsPage = lazy(() => import("../chats/ChatsPage").then((m) => ({ default: m.ChatsPage })));
const HostsPage = lazy(() => import("../pages/HostsPage").then((m) => ({ default: m.HostsPage })));

const RAIL_KEY = "orch-rail";
const MOBILE_RAIL = "(max-width: 719px), (max-height: 500px) and (pointer: coarse)";
const TITLE_PREFIX = "orch — ";

function sectionTitle(route: Route): string {
  return route.kind === "list" ? "runs" : route.kind === "run" ? route.runId : route.kind;
}

function Page({ route }: { route: Route }): ReactNode {
  switch (route.kind) {
    case "chats":
      return <ChatsPage chatId={route.chatId} projectId={route.projectId ?? null} />;
    case "project":
      return <ChatsPage chatId={null} projectId={route.projectId} />;
    case "profiles":
      return <ProfilesPage />;
    case "harnesses":
      return <HarnessesPage />;
    case "sandbox":
      return <SandboxRoute setup={route.screen === "setup"}><SandboxPage screen={route.screen} /></SandboxRoute>;
    case "health":
      return <HealthPage />;
    case "stats":
      return <OrchStatsPage />;
    case "schedules":
      return <SchedulesPage />;
    case "reminders":
      return <RemindersPage />;
    case "memory":
      return <MemoryPage />;
    case "board":
      return <BoardPage />;
    case "learning":
      return <LearningPage />;
    case "suggestions":
      return <SuggestionsPage />;
    case "feedback":
      return <FeedbackPage />;
    case "how":
      return <HowPage />;
    case "hosts":
      return <SandboxHostGate page="Hosts"><HostsPage /></SandboxHostGate>;
    case "updates":
      return <UpdatesPage />;
    case "list":
      return <RunsPage />;
    case "run":
      return <RunPage runId={route.runId} />;
  }
}

export function AppShell() {
  const route = useRoute();
  const authRequired = useAuthRequired();
  const inChat = route.kind === "chats" || route.kind === "project";
  const [mobile, setMobile] = useState(() => window.matchMedia?.(MOBILE_RAIL).matches ?? false);
  const [chatCollapsed, setChatCollapsed] = useState(true);
  const [globalCollapsed, setGlobalCollapsed] = useState(() => {
    try {
      return localStorage.getItem(RAIL_KEY) === "collapsed";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const query = window.matchMedia?.(MOBILE_RAIL);
    if (!query) return;
    const update = () => setMobile(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  useEffect(() => {
    if (!inChat) setChatCollapsed(true);
  }, [inChat]);
  const collapsed = inChat && !mobile ? chatCollapsed : globalCollapsed;
  const toggleRail = () => {
    if (inChat) {
      setChatCollapsed(value => !value);
      return;
    }
    setGlobalCollapsed(!globalCollapsed);
    try {
      localStorage.setItem(RAIL_KEY, globalCollapsed ? "open" : "collapsed");
    } catch {
      /* storage blocked: the choice lasts for this page */
    }
  };
  const current = route.kind === "sandbox" ? `#/sandbox/${route.screen}` : SECTION_HREF[route.kind];
  useEffect(() => {
    const header = document.querySelector("header");
    if (header === null || typeof ResizeObserver === "undefined") {
      return;
    }
    const set = (): void => {
      document.documentElement.style.setProperty("--hdr", `${header.getBoundingClientRect().height}px`);
    };
    set();
    const watcher = new ResizeObserver(set);
    watcher.observe(header);
    return () => {
      watcher.disconnect();
      document.documentElement.style.removeProperty("--hdr");
    };
  }, []);
  useEffect(() => {
    document.title = `${TITLE_PREFIX}${sectionTitle(route)}`;
  }, [route]);
  return (
    <div className="shell" data-rail={collapsed ? "collapsed" : "open"}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Rail current={current} collapsed={collapsed} onToggle={toggleRail} />
      <div className="shell-main">
        <Header route={route} />
        <RemoteHostBanner />
        <SecureLinkHint />
        <main id="main" tabIndex={-1}>
          {authRequired ? <TokenGate /> : <ErrorBoundary resetKey={window.location.hash}><Suspense fallback={<PageLoader label="Loading page…" />}><Page route={route} /></Suspense></ErrorBoundary>}
        </main>
      </div>
      <TabBar current={current} />
    </div>
  );
}
