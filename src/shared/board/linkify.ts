/** Turns plain PR, issue and commit references in markdown text into markdown links. Code (fenced or inline), existing links and URLs stay as written. Bun-free. */

const SKIP = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\[[^\]]*\]\([^)]*\)|<[^>\n]+>|https?:\/\/\S+)/g;
const REF = /(?<![\w/#.-])(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)|(PR |pull request |issue ))?#(\d+)\b|(?<![\w/#.:-])([0-9a-f]{7,40})(?![\w-])/gi;

function refLink(match: string, ownerRepo: string | undefined, word: string | undefined, num: string | undefined, sha: string | undefined, repo: string | null): string {
  if (sha !== undefined) {
    if (repo === null || !/\d/.test(sha) || !/[a-f]/i.test(sha) || sha !== sha.toLowerCase()) return match;
    return `[${sha}](https://github.com/${repo}/commit/${sha})`;
  }
  const target = ownerRepo ?? repo;
  if (target === null || num === undefined) return match;
  const isPr = word !== undefined && !word.startsWith("issue");
  const kind = isPr ? "pull" : "issues";
  const kindWord = isPr ? "PR" : "issue";
  const kindText = word === undefined ? kindWord : word.trimEnd();
  return `${kindText} [${target}#${num}](https://github.com/${target}/${kind}/${num})`;
}

/** `repo` is the owner/repo of the node or task; an owner/repo#n reference wins over it. Without a repo only owner/repo#n links. Every link is `issue|PR [owner/repo#n](url)`: the kind word stays outside the link. */
export function linkifyRefs(text: string, repo: string | null): string {
  return text
    .split(SKIP)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(REF, (m, a, b, c, d) => refLink(m, a, b, c, d, repo))))
    .join("");
}

/** owner/repo from a git remote URL or a path-free `owner/repo` string; null for anything else. */
export function repoSlug(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const m = /(?:github\.com[:/])?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(value.trim());
  return m === null || value.startsWith("/") ? null : (m[1] ?? null);
}

/** Kind word and `owner/repo#n` for a GitHub issue or PR URL (`{ word: "PR", ref: "barnuri/herdr-vscode#47" }`); null for any other URL. */
export function refFromUrl(url: string | null | undefined): { word: "PR" | "issue"; ref: string } | null {
  const m = url === null || url === undefined ? null : /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(issues|pull)\/(\d+)/.exec(url);
  return m === null ? null : { word: m[2] === "pull" ? "PR" : "issue", ref: `${m[1]}#${m[3]}` };
}
