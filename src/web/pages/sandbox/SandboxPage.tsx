import { ErrorBoundary } from "../../components/ErrorBoundary";
import { AccountsPage } from "./AccountsPage";
import { ClusterPage } from "./ClusterPage";
import { GithubAppPage } from "./GithubAppPage";
import { HarnessesSandboxPage } from "./HarnessesSandboxPage";
import { ModelsPage } from "./ModelsPage";
import { ReposPage } from "./ReposPage";
import { ChatPage } from "./ChatPage";
import { ReviewPage } from "./ReviewPage";
import type { SandboxScreen } from "./sandbox-data";
import { SandboxOverview } from "./SandboxOverview";
import { TasksPage } from "./TasksPage";

export function SandboxPage({ screen }: { screen: SandboxScreen }) {
  return <ErrorBoundary resetKey={screen}><SandboxScreenView screen={screen} /></ErrorBoundary>;
}

function SandboxScreenView({ screen }: { screen: SandboxScreen }) {
  switch (screen) {
    case "cluster": return <ClusterPage />;
    case "models": return <ModelsPage />;
    case "harnesses": return <HarnessesSandboxPage />;
    case "accounts": return <AccountsPage />;
    case "github": return <GithubAppPage />;
    case "repos": return <ReposPage />;
    case "review": return <ReviewPage />;
    case "tasks": return <TasksPage />;
    case "chat": return <ChatPage />;
    case "overview": return <SandboxOverview />;
  }
}
