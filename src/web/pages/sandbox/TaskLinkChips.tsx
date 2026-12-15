import type { ReactNode } from "react";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { Chip } from "../../components";
import { issueLabel, safeLink } from "./task-view";

/** Small external-link arrow, decorative. */
export function ExternalIcon() {
  return <svg className="tt-ext" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function ExternalLink({ url, children, label }: { readonly url: string | null | undefined; readonly children: ReactNode; readonly label?: string }) {
  const href = safeLink(url);
  return href === null ? null : <a className="tt-link" href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>{children}<ExternalIcon /></a>;
}

export function repoUrl(repo: string): string { return `https://github.com/${repo}`; }

/** The issue number opens the GitHub issue in a new tab. A chat-created task has none and shows "chat". */
export function IssueLink({ task }: { readonly task: SandboxTask }) {
  const label = issueLabel(task);
  if (label === "") return <span className="muted">chat</span>;
  return safeLink(task.issue_url) === null ? <span className="mono">{label}</span> : <ExternalLink url={task.issue_url} label={label}>{label}</ExternalLink>;
}

/** The PR chip opens the pull request in a new tab. */
export function PrLink({ task }: { readonly task: SandboxTask }) {
  return safeLink(task.pr_url) === null ? <span className="muted">no PR</span> : <ExternalLink url={task.pr_url} label="PR"><Chip status="blocked-user">PR</Chip></ExternalLink>;
}
