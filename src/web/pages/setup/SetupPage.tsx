import { ErrorBoundary } from "../../components/ErrorBoundary";
import { AccountsPage } from "./AccountsPage";
import { ClusterPage } from "./ClusterPage";
import { GithubAppPage } from "./GithubAppPage";
import { HarnessesSetupPage } from "./HarnessesSetupPage";
import { ModelsPage } from "./ModelsPage";
import { ReposPage } from "./ReposPage";
import { ReviewPage } from "./ReviewPage";
import type { SetupScreen } from "./setup-data";
import { SetupOverview } from "./SetupOverview";

export function SetupPage({ screen }: { screen: SetupScreen }) {
  return <ErrorBoundary resetKey={screen}><SetupScreenView screen={screen} /></ErrorBoundary>;
}

function SetupScreenView({ screen }: { screen: SetupScreen }) {
  switch (screen) {
    case "cluster": return <ClusterPage />;
    case "models": return <ModelsPage />;
    case "harnesses": return <HarnessesSetupPage />;
    case "accounts": return <AccountsPage />;
    case "github": return <GithubAppPage />;
    case "repos": return <ReposPage />;
    case "review": return <ReviewPage />;
    case "overview": return <SetupOverview />;
  }
}
