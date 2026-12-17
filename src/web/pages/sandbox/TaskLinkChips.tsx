import type { ReactNode } from "react";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { RefLink, type RefKind } from "../../components";
import { issueLabel, safeLink } from "./task-view";

/** Small external-link arrow, decorative. */
export function ExternalIcon() {
  return <svg className="tt-ext" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function ExternalLink({ url, children, label, kind = "external" }: { readonly url: string | null | undefined; readonly children: ReactNode; readonly label?: string; readonly kind?: RefKind }) {
  const href = safeLink(url);
  return href === null ? null : <RefLink kind={kind} href={href} {...(label === undefined ? {} : { label })}>{children}</RefLink>;
}

export function repoUrl(repo: string): string { return `https://github.com/${repo}`; }

/** The issue number opens the GitHub issue in a new tab. A chat-created task has none and shows "chat". */
export function IssueLink({ task }: { readonly task: SandboxTask }) {
  const label = issueLabel(task);
  if (label === "") return <RefLink kind="issue">chat</RefLink>;
  return safeLink(task.issue_url) === null ? <RefLink kind="issue">{label}</RefLink> : <ExternalLink kind="issue" url={task.issue_url} label={label}>{label}</ExternalLink>;
}

/** The PR chip opens the pull request in a new tab. */
export function PrLink({ task }: { readonly task: SandboxTask }) {
  return safeLink(task.pr_url) === null ? <RefLink kind="pr">no PR</RefLink> : <ExternalLink kind="pr" url={task.pr_url} label="PR">PR</ExternalLink>;
}
