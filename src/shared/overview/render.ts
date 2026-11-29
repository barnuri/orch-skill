import { OVERVIEW_FAVICON_DARK, OVERVIEW_FAVICON_LIGHT } from "./favicons";
import type { OverviewPullRequestInput, SessionOverviewModel } from "./types";

const esc = (value: unknown): string =>
  String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const safeUrl = (value: string): string => (/^(https?:\/\/|#)/i.test(value) ? esc(value) : "#");
const number = (value: number | null): string => (value === null ? "—" : value.toLocaleString("en-US"));
const money = (value: number | null): string => (value === null ? "—" : `$${value.toFixed(2)}`);
const date = (value: string | null): string => (value ? esc(value.replace("T", " ").replace("Z", " UTC")) : "—");
const statusClass = (value: string): string =>
  /done|success|passed|deployed|merged/i.test(value)
    ? "ok"
    : /error|failed|cancel/i.test(value)
      ? "error"
      : /running|waiting|pending/i.test(value)
        ? "live"
        : "neutral";

function modelRows(model: SessionOverviewModel): string {
  return model.totals.usage.models.length === 0
    ? '<p class="empty">No model usage was reported.</p>'
    : model.totals.usage.models
        .map(
          (row) =>
            `<div class="model-row"><span class="model-name">${esc(row.name)}</span><span class="cost-bar"><span style="width:${Math.max(2, (row.costShare ?? 0) * 100)}%"></span></span><span>${money(row.usd)}</span><span class="muted">${number(row.tokens)} tok</span></div>`,
        )
        .join("");
}

function repoLink(repo: SessionOverviewModel["repos"][number]): string {
  return repo.url
    ? `<a href="${safeUrl(repo.url)}" target="_blank" rel="noopener" title="${esc(repo.path ?? "")}">${esc(repo.displayName)}</a>`
    : esc(repo.displayName);
}

function pullRow(pull: OverviewPullRequestInput, repo?: SessionOverviewModel["repos"][number]): string {
  const label = pull.number && pull.title?.trim() ? `#${pull.number} ${pull.title.trim()}` : pull.number ? `#${pull.number}` : pull.title?.trim() || pull.branch?.trim() || pull.url;
  const states = [pull.state ?? "unknown", `CI ${pull.ci ?? "unknown"}`, `deploy ${pull.deploy ?? "unknown"}`]
    .map((state) => `<span class="badge ${statusClass(state)}">${esc(state)}</span>`)
    .join("");
  const repoName = repo ? `${repoLink(repo)} - ` : "";
  return `<div class="pull">${repoName}<a href="${safeUrl(pull.url)}" target="_blank" rel="noopener">${esc(label)}</a><div class="badges">${states}</div></div>`;
}

function directCommitRow(commit: SessionOverviewModel["summary"]["directCommits"][number], repo?: SessionOverviewModel["repos"][number]): string {
  const repoName = repo ? `${repoLink(repo)} - ` : "";
  return `<div class="direct-commit">${repoName}<a href="${safeUrl(commit.url)}" target="_blank" rel="noopener"><code>${esc(commit.sha.slice(0, 8))}</code> ${esc(commit.subject)}</a></div>`;
}

function pullGroups(pulls: OverviewPullRequestInput[], repoByName?: Map<string, SessionOverviewModel["repos"][number]>, directCommits: SessionOverviewModel["summary"]["directCommits"] = []): string {
  const open = pulls.filter((pull) => !/merged|closed/i.test(pull.state ?? ""));
  const merged = pulls.filter((pull) => /merged/i.test(pull.state ?? ""));
  const closed = pulls.filter((pull) => /closed/i.test(pull.state ?? ""));
  const rows = (group: OverviewPullRequestInput[], empty: string): string =>
    group.map((pull) => pullRow(pull, "repo" in pull ? repoByName?.get(String(pull.repo)) : undefined)).join("") || `<p class="empty">${empty}</p>`;
  const commits = directCommits.map((commit) => directCommitRow(commit, repoByName?.get(commit.repo))).join("") || '<p class="empty">No direct commits.</p>';
  return `<div class="pull-group"><h4>Open <span>(${open.length})</span></h4>${rows(open, "No open pull requests.")}</div><div class="pull-group"><h4>Merged <span>(${merged.length})</span></h4>${rows(merged, "No merged pull requests.")}</div><div class="pull-group"><h4>Closed <span>(${closed.length})</span></h4>${rows(closed, "No closed pull requests.")}</div><div class="pull-group"><h4>Direct commits <span>(${directCommits.length})</span></h4>${commits}</div>`;
}

function repoCard(repo: SessionOverviewModel["repos"][number]): string {
  const commits =
    repo.commits
      .map(
        (commit) =>
          `<div class="commit"><code>${esc(commit.sha.slice(0, 8))}</code><span>${esc(commit.subject)}</span></div>`,
      )
      .join("") || '<p class="empty">No session commits.</p>';
  const pulls = pullGroups(repo.pullRequests);
  const path = repo.path && repo.path !== repo.displayName ? `<p class="repo-path" title="${esc(repo.path)}">${esc(repo.path)}</p>` : "";
  return `<article class="repo-card"><header><div><p class="eyebrow">repository</p><h2>${repoLink(repo)}</h2>${path}</div><div class="repo-metrics"><strong>${money(repo.usage.usd)}</strong><span>${number(repo.usage.tokens)} tokens</span><span>${repo.commits.length} commits · ${repo.pullRequests.length} PRs</span></div></header><div class="repo-section"><h3>Default branch commits <span class="branch">${esc(repo.defaultBranch ?? "unknown")}</span></h3>${commits}</div><div class="repo-section"><h3>Pull requests</h3>${pulls}</div></article>`;
}

function sectionTitle(id: string, label: string, meta: string): string {
  return `<div class="section-title"><h2 id="${id}">${label}</h2><div><span>${meta}</span><a class="back-top" href="#top">Back to top</a></div></div>`;
}

function buildFooter(model: SessionOverviewModel): string {
  const build = model.build
    ? `orch ${esc(model.build.sha.slice(0, 7))} · deployed ${date(model.build.deployedAt)} · generated ${date(model.generatedAt)}`
    : `Generated ${date(model.generatedAt)}`;
  return `${build}<br>Started ${date(model.startedAt)} · Finished ${date(model.finishedAt)} · Costs are reported harness values, not estimates.`;
}

function summaryBlock(model: SessionOverviewModel): string {
  const stats = model.summary.stats
    .map((stat) => `<div class="summary-chip"><span>${esc(stat.label)}</span><strong>${esc(stat.value)}</strong></div>`)
    .join("");
  const attention =
    model.summary.attention.length === 0
      ? '<li class="attention-empty">No attention items.</li>'
      : model.summary.attention
          .map(
            (item) =>
              `<li class="attention-item ${esc(item.kind)}"><a href="${safeUrl(item.href)}"${/^https?:\/\//i.test(item.href) ? ' target="_blank" rel="noopener"' : ""}><strong>${esc(item.label)}</strong><span>${esc(item.detail)}</span></a></li>`,
          )
          .join("");
  const nav = model.summary.sections
    .map(
      (section) =>
        `<a href="${esc(section.href)}"><span>${esc(section.label)}</span><strong>${section.count}</strong></a>`,
    )
    .join("");
  const pulls = pullGroups(model.summary.pullRequests, new Map(model.repos.map((repo) => [repo.name, repo])), model.summary.directCommits);
  return `<section class="summary-block" aria-labelledby="overview-headline"><p class="summary-headline" id="overview-headline">${esc(model.summary.headline)}</p><div class="summary-chips">${stats}</div>${model.summary.pullRequests.length + model.summary.directCommits.length > 0 ? `<div class="summary-pulls"><h2>Changes</h2>${pulls}</div>` : ""}<div class="attention-block"><h2>Attention</h2><ol>${attention}</ol></div></section><nav class="jump-nav" aria-label="Overview sections">${nav}</nav>`;
}

function pairQuestions(model: SessionOverviewModel): string {
  return (
    model.questions
      .map(
        (pair, index) =>
          `<article class="question" id="question-${index + 1}"><div><span class="q">Q</span><p>${esc(pair.question)}</p></div><div><span class="a">A</span><p>${pair.answer ? esc(pair.answer) : "Waiting for an answer."}</p></div></article>`,
      )
      .join("") || '<p class="empty">No questions were recorded.</p>'
  );
}

export function renderToHtml(model: SessionOverviewModel): string {
  const repos = model.repos.map(repoCard).join("");
  const skills =
    model.skills.map((skill) => `<div><span>${esc(skill.name)}</span><strong>${skill.loads}</strong></div>`).join("") ||
    '<p class="empty">No skill loads were recorded.</p>';
  const stalled = model.stalled
    .map(
      (item, index) =>
        `<div class="attention error" id="stalled-${index + 1}"><strong>Stalled</strong><span>${esc(item.label)} — ${esc(item.reason)}</span></div>`,
    )
    .join("");
  const waiting = model.waiting
    .map(
      (item, index) =>
        `<div class="attention live" id="waiting-${index + 1}"><strong>Waiting</strong><span>${esc(item.label)} — ${esc(item.reason)}</span></div>`,
    )
    .join("");
  const timeline =
    model.timeline
      .map(
        (event) =>
          `<li><time>${date(event.at)}</time><span class="dot"></span><div><strong>${esc(event.title)}</strong><p>${esc(event.detail ?? event.kind)}</p></div></li>`,
      )
      .join("") || '<li><div class="empty">No activity was recorded.</div></li>';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/svg+xml" href="${OVERVIEW_FAVICON_LIGHT}" media="(prefers-color-scheme: light)"><link rel="icon" type="image/svg+xml" href="${OVERVIEW_FAVICON_DARK}" media="(prefers-color-scheme: dark)"><title>${esc(model.title)} · Session overview</title><style>
:root{color-scheme:light dark;--bg:light-dark(#f4f5f7,#0b1017);--panel:light-dark(#fff,#111923);--panel2:light-dark(#edf0f4,#17212d);--line:light-dark(#cbd2dc,#263341);--text:light-dark(#17202e,#edf3f8);--muted:light-dark(#536174,#8ea0b3);--cyan:light-dark(#1555b8,#7ab0ff);--ok:light-dark(#0b6540,#3fcf8e);--warn:light-dark(#7f5000,#f5b545);--error:light-dark(#aa1f1f,#ff6f6f);--focus:light-dark(#1f3fb0,#b3c7ff);font-family:Geist,ui-sans-serif,system-ui,-apple-system,sans-serif}*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:64px}body{margin:0;background:var(--bg);color:var(--text)}a{color:var(--cyan);text-decoration:none}a:hover{text-decoration:underline}a:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:4px}main{width:min(1180px,calc(100% - 32px));margin:auto;padding:36px 0 80px}.topline{display:flex;align-items:center;gap:12px;color:var(--cyan);font:12px ui-monospace,SFMono-Regular,monospace;text-transform:uppercase;letter-spacing:.12em}.topline:before{content:"";width:34px;height:1px;background:var(--cyan)}header{max-width:850px}h1{max-width:760px;margin:18px 0 10px;font-size:clamp(22px,3vw,30px);line-height:1.18;letter-spacing:-.025em;overflow-wrap:anywhere}.lede{max-width:720px;color:var(--muted);font-size:15px;line-height:1.6}.summary-block{margin-top:24px;padding:18px;border:1px solid var(--line);border-top:3px solid var(--cyan);background:var(--panel)}.summary-headline{margin:0;font-size:clamp(18px,2.4vw,26px);font-weight:600;line-height:1.25;letter-spacing:-.02em;text-wrap:balance}.summary-chips{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:18px}.summary-chip{min-width:0;padding:10px 12px;border:1px solid var(--line);background:var(--panel2)}.summary-chip span,.eyebrow{display:block;color:var(--muted);font-size:10.5px;text-transform:uppercase;letter-spacing:.08em}.summary-chip strong{display:block;margin-top:6px;font:600 14px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.attention-block{margin-top:18px}.attention-block h2{margin:0 0 8px;font-size:14px}.attention-block ol{list-style:none;margin:0;padding:0;display:grid;gap:1px}.attention-item a{display:grid;grid-template-columns:minmax(180px,1fr) minmax(0,2fr);gap:12px;min-height:36px;align-items:center;padding:7px 10px;border-left:3px solid var(--warn);background:color-mix(in srgb,var(--warn) 8%,transparent)}.attention-item.failing a{border-color:var(--error);background:color-mix(in srgb,var(--error) 8%,transparent)}.attention-item span{color:var(--muted);font-size:12px}.attention-empty{color:var(--muted)}.jump-nav{position:sticky;top:0;z-index:10;display:flex;gap:6px;margin:16px 0 0;padding:8px;border:1px solid var(--line);background:color-mix(in srgb,var(--bg) 94%,transparent);backdrop-filter:blur(12px);overflow-x:auto}.jump-nav a{display:flex;align-items:center;gap:7px;min-height:36px;padding:0 10px;border-radius:999px;color:var(--muted);white-space:nowrap}.jump-nav a:hover{background:var(--panel2);text-decoration:none}.jump-nav strong{font:600 11px ui-monospace,SFMono-Regular,monospace;color:var(--text)}.section{margin-top:40px;scroll-margin-top:64px}.section-title{display:flex;justify-content:space-between;align-items:end;gap:16px;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:18px}.section-title h2{margin:0;font-size:19px;scroll-margin-top:64px}.section-title>div{display:flex;align-items:center;gap:10px}.section-title span{color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace}.back-top{font-size:11px;min-height:36px;display:inline-flex;align-items:center}.repos{display:grid;gap:16px}.repo-card{border:1px solid var(--line);background:var(--panel);padding:20px}.repo-card header{display:flex;justify-content:space-between;gap:24px}.repo-card h2{margin:5px 0;font-size:22px}.repo-path{color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.repo-metrics{text-align:right;display:grid;align-content:start;gap:6px;color:var(--muted);font-size:12px}.repo-metrics strong{font:21px ui-monospace,SFMono-Regular,monospace;color:var(--text)}.repo-section{margin-top:20px}.repo-section h3,.panel h3{margin:0 0 8px;font-size:12px;color:var(--muted)}.branch{margin-left:8px;color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace}.commit{display:grid;grid-template-columns:72px 1fr;gap:10px;padding:5px 0;border-bottom:1px solid var(--line)}.direct-commit{display:block;padding:5px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}.commit code,.direct-commit code{color:var(--cyan);font-size:11px}.pull{display:flex;justify-content:space-between;gap:12px;padding:6px 0}.pull a{overflow-wrap:anywhere}.badges{display:flex;flex-wrap:wrap;justify-content:end;gap:5px}.badge{padding:2px 6px;border:1px solid var(--line);border-radius:4px;font:10px ui-monospace,SFMono-Regular,monospace}.ledger{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}.panel{padding:16px;border:1px solid var(--line);border-radius:6px;background:var(--panel)}.skills>div{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)}.skills strong{color:var(--cyan);font:12px ui-monospace,SFMono-Regular,monospace}.attention{display:flex;gap:12px;padding:8px 0}.attention strong{font-size:11px;text-transform:uppercase}.attention span{color:var(--muted)}.model-row{display:grid;grid-template-columns:minmax(120px,1fr) minmax(80px,2fr) 70px 90px;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--line);font-size:12px}.model-name{font-weight:600;overflow-wrap:anywhere}.cost-bar{height:7px;overflow:hidden;border-radius:999px;background:var(--panel2)}.cost-bar>span{display:block;height:100%;background:var(--cyan);border-radius:inherit}.timeline{list-style:none;margin:0;padding:0}.timeline li{display:grid;grid-template-columns:150px 10px minmax(0,1fr);gap:16px;padding:8px 0}.timeline time{color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace}.dot{width:6px;height:6px;margin-top:5px;border-radius:50%;background:var(--cyan)}.timeline p{margin:3px 0 0;color:var(--muted)}.question{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border:1px solid var(--line);border-radius:6px;overflow:hidden;scroll-margin-top:72px}.question>div{display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;padding:16px}.question>div+div{border-left:1px solid var(--line);background:var(--panel2)}.question p{margin:0;overflow-wrap:anywhere}.q,.a{display:grid;place-items:center;width:25px;height:25px;border-radius:50%;background:var(--panel2);color:var(--muted);font-weight:700}.a{color:var(--cyan)}footer{margin-top:24px;color:var(--muted);font:10px ui-monospace,SFMono-Regular,monospace}.empty{color:var(--muted);margin:0}.ok{color:var(--ok)}.error{color:var(--error)}.live{color:var(--warn)}.neutral,.muted{color:var(--muted)}
@media(max-width:760px){main{width:min(100% - 24px,1180px);padding-top:24px}.summary-chips{grid-template-columns:repeat(2,minmax(0,1fr))}.attention-item a{grid-template-columns:1fr;gap:2px;min-height:44px}.repo-card header,.pull{display:block}.repo-metrics{text-align:left;margin-top:18px}.badges{justify-content:flex-start;margin-top:8px}.ledger,.question{grid-template-columns:1fr}.question>div+div{border-left:0;border-top:1px solid var(--line)}.model-row{grid-template-columns:1fr 70px}.model-row .cost-bar{grid-column:span 2;grid-row:2}.timeline li{grid-template-columns:95px 10px 1fr;gap:10px}.commit{grid-template-columns:70px 1fr}.section-title{align-items:start}.section-title>div{align-items:end;flex-direction:column;gap:0}.back-top,.jump-nav a{min-height:44px}.jump-nav{margin-inline:-12px;padding-inline:12px}}@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
</style></head><body><main id="top"><header><div class="topline">session ledger / ${esc(model.id)}</div><h1>${esc(model.title)}</h1><p class="lede">${esc(model.description ?? "Session activity, repository delivery, and reported usage.")}</p></header>${summaryBlock(model)}<section class="section" aria-labelledby="repos">${sectionTitle("repos", "Repos", `${model.totals.commits} default-branch commits`)}<div class="repos">${repos || '<p class="empty">No repositories were recorded.</p>'}</div></section><section class="section ledger" aria-label="Skills and stalled work"><section class="panel"><div class="section-title"><h2 id="skills">Skills</h2><div><span>${model.skills.length} distinct skills · ${model.skills.reduce((total, skill) => total + skill.loads, 0)} total uses</span><a class="back-top" href="#top">Back to top</a></div></div><div class="skills">${skills}</div></section><section class="panel"><div class="section-title"><h2 id="stalled">Stalled</h2><div><span>${model.stalled.length + model.waiting.length} items</span><a class="back-top" href="#top">Back to top</a></div></div>${stalled}${waiting || (model.stalled.length ? "" : '<p class="empty">No stalled or waiting work.</p>')}</section></section><section class="section panel" aria-labelledby="model-usage">${sectionTitle("model-usage", "Model usage", "reported cost bars")}${modelRows(model)}</section><section class="section" aria-labelledby="timeline">${sectionTitle("timeline", "Timeline", `${model.timeline.length} activities`)}<ol class="timeline">${timeline}</ol></section><section class="section" aria-labelledby="questions">${sectionTitle("questions", "Q&A", `${model.questions.length} pairs`)}${pairQuestions(model)}</section><footer>${buildFooter(model)}</footer></main></body></html>`;
}
