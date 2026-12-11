import type { ReactNode } from "react";
import { PageHead, StepRail } from "../../components";
import type { SandboxScreen } from "./sandbox-data";
import { Chip } from "../../components";
import { sandboxSteps } from "./sandbox-data";
import "./sandbox.css";

interface SandboxLayoutProps {
  readonly screen: SandboxScreen;
  readonly title: string;
  readonly subtitle: string;
  readonly children: ReactNode;
  readonly toolbar?: ReactNode;
  readonly demoData?: boolean;
}

export function SandboxLayout({ screen, title, subtitle, children, toolbar, demoData = false }: SandboxLayoutProps) {
  return (
    <div className="sandbox-page">
      <PageHead title={title} subtitle={subtitle} toolbar={demoData ? <><Chip status="waiting">Demo data</Chip>{toolbar}</> : toolbar} />
      <div className="sandbox-layout">
        <aside className="sandbox-rail"><StepRail steps={sandboxSteps(screen)} /></aside>
        <div className="sandbox-content">{children}</div>
      </div>
    </div>
  );
}
