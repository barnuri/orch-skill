import type { ReactNode } from "react";
import { PageHead, StepRail } from "../../components";
import type { SetupScreen } from "./setup-data";
import { Chip } from "../../components";
import { setupSteps } from "./setup-data";
import "./setup.css";

interface SetupLayoutProps {
  readonly screen: SetupScreen;
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
  readonly toolbar?: ReactNode;
  readonly demoData?: boolean;
}

export function SetupLayout({ screen, title, subtitle, children, toolbar, demoData = false }: SetupLayoutProps) {
  return (
    <div className="setup-page">
      <PageHead title={title} subtitle={subtitle} toolbar={demoData ? <><Chip status="waiting">Demo data</Chip>{toolbar}</> : toolbar} />
      <div className="setup-layout">
        <aside className="setup-rail"><StepRail steps={setupSteps(screen)} /></aside>
        <div className="setup-content">{children}</div>
      </div>
    </div>
  );
}
