import { useNoLocalSandbox } from "../../api/queries";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import type { SandboxScreen } from "../../router/route";
import { SandboxReconnect } from "../../shell/SandboxReconnect";
import { ChatPage } from "./ChatPage";
import { NoLocalSandbox } from "./NoLocalSandbox";
import { GuardrailsPage } from "./GuardrailsPage";
import { OverviewPage } from "./OverviewPage";
import { ResultsPage } from "./ResultsPage";
import { SetupPage } from "./SetupPage";
import { BoardPage } from "../../board/BoardPage";
import { WaitingPage } from "./WaitingPage";
import { QuotaPage } from "./QuotaPage";
import { StatsPage } from "./StatsPage";
import { TasksPage } from "./TasksPage";

export function SandboxPage({ screen }: { screen: SandboxScreen }) {
  return <ErrorBoundary resetKey={screen}><SandboxReconnect><SandboxScreenView screen={screen} /></SandboxReconnect></ErrorBoundary>;
}

function SandboxScreenView({ screen }: { screen: SandboxScreen }) {
  const none = useNoLocalSandbox();
  if (none && screen !== "setup") return <NoLocalSandbox />;
  switch (screen) {
    case "overview": return <OverviewPage />;
    case "waiting": return <WaitingPage />;
    case "board": return <BoardPage preset="sandbox" />;
    case "tasks": return <TasksPage />;
    case "results": return <ResultsPage />;
    case "guardrails": return <GuardrailsPage />;
    case "quota": return <QuotaPage />;
    case "stats": return <StatsPage />;
    case "chat": return <ChatPage />;
    case "setup": return <SetupPage none={none} />;
  }
}
