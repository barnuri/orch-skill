import { Button, Chip, PanelBox } from "../../components";
import { SetupLayout } from "./SetupLayout";

const ACCOUNTS = [
  { provider: "GitHub", handle: "barnuri", usedBy: "Copilot CLI", lastCheck: "2 min ago", state: "done" },
  { provider: "Kilo", handle: "sandbox-bot", usedBy: "Kilo", lastCheck: "18 min ago", state: "done" },
  { provider: "Google", handle: "sandbox.ops", usedBy: "Antigravity", lastCheck: "not checked", state: "attention" },
] as const;

export function AccountsPage() {
  return (
    <SetupLayout screen="accounts" title="Accounts" demoData subtitle="Bot accounts are used only by the harness that needs a first-party login." toolbar={<Button>Check all accounts</Button>}>
      <PanelBox className="setup-accounts-ledger">
        <div className="setup-panel-head"><h2>Login accounts</h2><span>handles only · no passwords</span></div>
        {ACCOUNTS.map((account) => (
          <article className="setup-account-row" key={account.provider}>
            <div><span className="setup-account-provider">{account.provider}</span><strong className="mono">@{account.handle}</strong></div>
            <span>{account.usedBy}</span>
            <span className="muted">checked {account.lastCheck}</span>
            <Chip status={account.state === "done" ? "done" : "waiting"}>{account.state === "done" ? "verified" : "needs check"}</Chip>
            <Button>{account.state === "done" ? "Re-check" : "Verify"}</Button>
          </article>
        ))}
      </PanelBox>
      <div className="setup-callout"><strong>Worker credentials are isolated.</strong><span>Each login volume mounts read-only into only the harness Job that needs it.</span></div>
    </SetupLayout>
  );
}
