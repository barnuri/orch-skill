export interface BoardLinks { issue_url: string | null; pr_url: string | null }

const PR = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
const ISSUE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+|https?:\/\/[\w.-]+\/browse\/[A-Z][A-Z0-9]+-\d+/;

/** First pull request and first issue URL found in the texts. */
export function extractLinks(...texts: readonly (string | null | undefined)[]): BoardLinks {
  let issue: string | null = null;
  let pr: string | null = null;
  for (const text of texts) {
    if (typeof text !== "string") continue;
    pr ??= PR.exec(text)?.[0] ?? null;
    issue ??= ISSUE.exec(text)?.[0] ?? null;
  }
  return { issue_url: issue, pr_url: pr };
}
