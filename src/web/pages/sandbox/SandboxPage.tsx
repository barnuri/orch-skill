import { useNoLocalSandbox } from "../../api/queries";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import type { SandboxScreen } from "../../router/route";
import { ChatPage } from "./ChatPage";
import { NoLocalSandbox } from "./NoLocalSandbox";
import { OverviewPage } from "./OverviewPage";
import { SetupPage } from "./SetupPage";
import { TasksPage } from "./TasksPage";

export function SandboxPage({ screen }: { screen: SandboxScreen }) {
  return <ErrorBoundary resetKey={screen}><SandboxScreenView screen={screen} /></ErrorBoundary>;
}

function SandboxScreenView({ screen }: { screen: SandboxScreen }) {
  const none = useNoLocalSandbox();
  if (none && screen !== "setup") return <NoLocalSandbox />;
  switch (screen) {
    case "overview": return <OverviewPage />;
    case "tasks": return <TasksPage />;
    case "chat": return <ChatPage />;
    case "setup": return <SetupPage none={none} />;
  }
}
