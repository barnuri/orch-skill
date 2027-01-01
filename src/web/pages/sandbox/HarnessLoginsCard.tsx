import { Chip } from "../../components";
import { credentialsOfCard } from "../../../shared/credentials/credential-catalog";
import { CopilotLoginRow, type ExternalAgentRow } from "./CopilotLoginRow";
import { DismissAll, waitingIds } from "./DismissAll";
import { CredentialRow } from "./CredentialRow";
import { SetupCard } from "./SetupCard";
import { useSandboxVisible } from "../../api/queries";

const EXTERNAL_AGENTS: Readonly<Record<string, ExternalAgentRow>> = {
  "jules-login": { harness: "jules", sourceId: "login:jules", label: "Google Jules", policy: "public repositories only (Jules clones the repo into Google's VM); may train. Needs an API key in the login folder, no sign-in Job." },
  "kiro-login": { harness: "kiro", sourceId: "login:kiro", label: "Amazon Kiro", policy: "may train unless you opt out in Kiro settings; may-train tasks only." },
  "devin-login": { harness: "devin", sourceId: "login:devin", label: "Devin CLI", policy: "Free-plan policy not stated, so treated as may-train; may-train tasks only." },
  "cursor-login": { harness: "cursor", sourceId: "login:cursor", label: "Cursor", policy: "may train on Free-plan data; may-train tasks only." },
};

/** Opt-in harness logins (Cline, Gemini CLI, Cursor agent). Each is off until the owner enables it on the host. */
export function HarnessLoginsCard() {
  const { install } = useSandboxVisible();
  if (!install) return null;
  const entries = credentialsOfCard("harness-logins");
  if (entries.length === 0) return null;
  return (
    <SetupCard title="Harness logins" hint="Personal-account logins that harnesses can use. All are off by default: a login may be rate limited or banned for automated use." wide className="sbx-fk-card">
      <DismissAll what="harness logins" getIds={() => waitingIds((id) => id.startsWith("credential:login:"))} />
      <ul className="sbx-fk-list" aria-label="Harness logins">
        {entries.map((entry) => entry.id === "copilot-cli-login" ? <CopilotLoginRow key={entry.id} entry={entry} /> : EXTERNAL_AGENTS[entry.id] !== undefined ? <CopilotLoginRow key={entry.id} entry={entry} agent={EXTERNAL_AGENTS[entry.id]!} /> : <CredentialRow key={entry.id} entry={entry} chips={<Chip status="skipped">Not enabled</Chip>} />)}
      </ul>
    </SetupCard>
  );
}
