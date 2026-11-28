import type { OverviewPullRequestInput, SessionOverviewModel } from "./types";

const esc = (value: unknown): string => String(value ?? "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");

const safeUrl = (value: string): string => /^https?:\/\//i.test(value) ? esc(value) : "#";
const number = (value: number | null): string => value === null ? "—" : value.toLocaleString("en-US");
const money = (value: number | null): string => value === null ? "—" : `$${value.toFixed(2)}`;
const date = (value: string | null): string => value ? esc(value.replace("T", " ").replace("Z", " UTC")) : "—";
const statusClass = (value: string): string => /done|success|passed|deployed|merged/i.test(value)
  ? "ok"
  : /error|failed|cancel/i.test(value) ? "error" : /running|waiting|pending/i.test(value) ? "live" : "neutral";

function modelRows(model: SessionOverviewModel): string {
  return model.totals.usage.models.length === 0
    ? '<p class="empty">No model usage was reported.</p>'
    : model.totals.usage.models.map((row) => `<div class="model-row">
      <span class="model-name">${esc(row.name)}</span>
      <span class="cost-bar"><span style="width:${Math.max(2, (row.costShare ?? 0) * 100)}%"></span></span>
      <span>${money(row.usd)}</span><span class="muted">${number(row.tokens)} tok</span>
    </div>`).join("");
}

function pullRow(pull: OverviewPullRequestInput): string {
  const label = pull.title || (pull.number ? `PR #${pull.number}` : pull.url);
  const states = [pull.state ?? "unknown", `CI ${pull.ci ?? "unknown"}`, `deploy ${pull.deploy ?? "unknown"}`]
    .map((state) => `<span class="badge ${statusClass(state)}">${esc(state)}</span>`).join("");
  return `<div class="pull"><a href="${safeUrl(pull.url)}">${esc(label)}</a><div class="badges">${states}</div></div>`;
}

function repoCard(repo: SessionOverviewModel["repos"][number]): string {
  const commits = repo.commits.map((commit) => `<div class="commit"><code>${esc(commit.sha.slice(0, 8))}</code><span>${esc(commit.subject)}</span></div>`).join("")
    || '<p class="empty">No session commits.</p>';
  const pulls = repo.pullRequests.map(pullRow).join("") || '<p class="empty">No pull requests.</p>';
  return `<article class="repo-card">
    <header><div><p class="eyebrow">repository</p><h2>${esc(repo.displayName)}</h2><p class="repo-path">${esc(repo.path ?? "")}</p></div>
      <div class="repo-metrics"><strong>${money(repo.usage.usd)}</strong><span>${number(repo.usage.tokens)} tokens</span><span>${repo.commits.length} commits · ${repo.pullRequests.length} PRs</span></div></header>
    <div class="repo-section"><h3>Default branch commits <span class="branch">${esc(repo.defaultBranch ?? "unknown")}</span></h3>${commits}</div>
    <div class="repo-section"><h3>Pull requests</h3>${pulls}</div>
  </article>`;
}

function pairQuestions(model: SessionOverviewModel): string {
  return model.questions.map((pair) => `<article class="question"><div><span class="q">Q</span><p>${esc(pair.question)}</p></div><div><span class="a">A</span><p>${pair.answer ? esc(pair.answer) : "Waiting for an answer."}</p></div></article>`).join("")
    || '<p class="empty">No questions were recorded.</p>';
}

export function renderToHtml(model: SessionOverviewModel): string {
  const repos = model.repos.map(repoCard).join("");
  const skills = model.skills.map((skill) => `<div><span>${esc(skill.name)}</span><strong>${skill.loads}</strong></div>`).join("")
    || '<p class="empty">No skill loads were recorded.</p>';
  const attention = [
    ...model.stalled.map((item) => `<div class="attention error"><strong>Stalled</strong><span>${esc(item.label)} — ${esc(item.reason)}</span></div>`),
    ...model.waiting.map((item) => `<div class="attention live"><strong>Waiting</strong><span>${esc(item.label)} — ${esc(item.reason)}</span></div>`),
  ].join("") || '<p class="empty">No stalled or waiting work.</p>';
  const timeline = model.timeline.map((event) => `<li><time>${date(event.at)}</time><span class="dot"></span><div><strong>${esc(event.title)}</strong><p>${esc(event.detail ?? event.kind)}</p></div></li>`).join("")
    || '<li><div class="empty">No activity was recorded.</div></li>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,">
<title>${esc(model.title)} · Session overview</title><style>
:root{color-scheme:dark;--bg:#0b1017;--panel:#111923;--panel2:#17212d;--line:#263341;--text:#edf3f8;--muted:#8ea0b3;--cyan:#34d5eb;--ok:#5bd69f;--warn:#f4bd62;--error:#ff7f86;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% -10%,#123040 0,transparent 34%),var(--bg);color:var(--text)}main{width:min(1180px,calc(100% - 32px));margin:auto;padding:52px 0 80px}.topline{display:flex;align-items:center;gap:12px;color:var(--cyan);font:12px ui-monospace,SFMono-Regular,monospace;text-transform:uppercase;letter-spacing:.12em}.topline:before{content:"";width:34px;height:1px;background:var(--cyan)}h1{max-width:850px;margin:18px 0 10px;font-size:clamp(32px,5vw,58px);line-height:1.02;letter-spacing:-.045em}.lede{max-width:720px;color:var(--muted);font-size:17px;line-height:1.6}.summary{display:grid;grid-template-columns:repeat(5,1fr);border:1px solid var(--line);margin:34px 0 16px;background:#0e161f}.summary>div{padding:19px;border-right:1px solid var(--line)}.summary>div:last-child{border:0}.summary span,.eyebrow{display:block;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.1em}.summary strong{display:block;margin-top:8px;font:600 24px ui-monospace,SFMono-Regular,monospace}.status{display:inline-flex;color:var(--cyan)!important;border:1px solid #1d6070;padding:6px 9px}.section{margin-top:52px}.section-title{display:flex;justify-content:space-between;align-items:end;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:18px}.section-title h2{margin:0;font-size:20px}.section-title span{color:var(--muted);font:12px ui-monospace,SFMono-Regular,monospace}.repos{display:grid;gap:16px}.repo-card{border:1px solid var(--line);background:linear-gradient(135deg,var(--panel),#0d141d);padding:24px}.repo-card header{display:flex;justify-content:space-between;gap:24px}.repo-card h2{margin:5px 0;font-size:25px;letter-spacing:-.025em}.repo-path{color:var(--muted);font:12px ui-monospace,SFMono-Regular,monospace}.repo-metrics{text-align:right;display:grid;align-content:start;gap:6px;color:var(--muted);font-size:12px}.repo-metrics strong{font:24px ui-monospace,SFMono-Regular,monospace;color:var(--text)}.repo-section{border-top:1px solid var(--line);padding-top:16px;margin-top:18px}.repo-section h3{margin:0 0 10px;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.1em}.branch{float:right;color:var(--cyan)}.commit{display:grid;grid-template-columns:90px 1fr;gap:12px;padding:8px 0;font-size:13px}.commit code{color:var(--cyan)}.pull{display:flex;justify-content:space-between;gap:16px;border-bottom:1px solid var(--line);padding:9px 0}.pull:last-child{border:0}a{color:var(--text);text-decoration-color:#3f6672;text-underline-offset:3px}.badges{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.badge{border:1px solid var(--line);padding:4px 7px;font:10px ui-monospace,SFMono-Regular,monospace;color:var(--muted)}.badge.ok{color:var(--ok);border-color:#285e49}.badge.error{color:var(--error);border-color:#713c42}.badge.live{color:var(--warn);border-color:#6d5630}.ledger{display:grid;grid-template-columns:1fr 1fr;gap:16px}.panel{border:1px solid var(--line);background:var(--panel);padding:20px}.panel h3{margin:0 0 16px;font-size:14px}.skills>div{display:flex;justify-content:space-between;border-bottom:1px solid var(--line);padding:9px 0}.skills strong{color:var(--cyan);font-family:ui-monospace,SFMono-Regular,monospace}.attention{display:flex;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font-size:13px}.attention strong{min-width:62px;color:var(--warn)}.attention.error strong{color:var(--error)}.model-row{display:grid;grid-template-columns:minmax(100px,1.5fr) minmax(120px,2fr) 75px 95px;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--line);font:12px ui-monospace,SFMono-Regular,monospace}.cost-bar{height:6px;background:var(--panel2)}.cost-bar span{display:block;height:100%;background:linear-gradient(90deg,var(--cyan),#607df0)}.timeline{list-style:none;margin:0;padding:0}.timeline li{display:grid;grid-template-columns:145px 18px 1fr;gap:14px;min-height:70px}.timeline time{color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace;text-align:right}.timeline .dot{width:9px;height:9px;border:2px solid var(--cyan);background:var(--bg);border-radius:50%;position:relative}.timeline .dot:after{content:"";position:absolute;left:2px;top:9px;width:1px;height:52px;background:var(--line)}.timeline li:last-child .dot:after{display:none}.timeline strong{font-size:14px}.timeline p{margin:5px 0;color:var(--muted);font-size:13px}.question{display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--line);margin-top:10px}.question>div{display:flex;gap:12px;padding:16px}.question>div+div{border-left:1px solid var(--line);background:var(--panel)}.question p{margin:2px 0;line-height:1.5}.q,.a{font:700 12px ui-monospace,SFMono-Regular,monospace;color:var(--cyan)}.a{color:var(--ok)}.muted,.empty{color:var(--muted)}footer{margin-top:45px;border-top:1px solid var(--line);padding-top:18px;color:var(--muted);font:11px ui-monospace,SFMono-Regular,monospace}
@media(max-width:760px){main{padding-top:30px}.summary{grid-template-columns:repeat(2,1fr)}.summary>div{border-bottom:1px solid var(--line)}.summary>div:last-child{grid-column:span 2}.repo-card header,.pull{display:block}.repo-metrics{text-align:left;margin-top:18px}.badges{justify-content:flex-start;margin-top:8px}.ledger,.question{grid-template-columns:1fr}.question>div+div{border-left:0;border-top:1px solid var(--line)}.model-row{grid-template-columns:1fr 70px}.model-row .cost-bar{grid-column:span 2;grid-row:2}.timeline li{grid-template-columns:95px 14px 1fr}.commit{grid-template-columns:70px 1fr}}
</style></head><body><main>
<header><div class="topline">session ledger / ${esc(model.id)}</div><h1>${esc(model.title)}</h1><p class="lede">${esc(model.description ?? "Session activity, repository delivery, and reported usage.")}</p></header>
<section class="summary" aria-label="Session totals"><div><span>Status</span><strong class="status ${statusClass(model.status)}">${esc(model.status)}</strong></div><div><span>Reported cost</span><strong>${money(model.totals.usage.usd)}</strong></div><div><span>Tokens</span><strong>${number(model.totals.usage.tokens)}</strong></div><div><span>Repositories</span><strong>${model.totals.repos}</strong></div><div><span>Delivery</span><strong>${model.totals.commits} / ${model.totals.pullRequests}</strong></div></section>
<section class="section"><div class="section-title"><h2>Repositories</h2><span>${model.totals.commits} session-only default-branch commits</span></div><div class="repos">${repos || '<p class="empty">No repositories were recorded.</p>'}</div></section>
<section class="section ledger"><div class="panel"><h3>Skill loads</h3><div class="skills">${skills}</div></div><div class="panel"><h3>Stalled and waiting</h3>${attention}</div></section>
<section class="section panel"><div class="section-title"><h2>Model usage</h2><span>reported cost bars</span></div>${modelRows(model)}</section>
<section class="section"><div class="section-title"><h2>Timeline</h2><span>session activity</span></div><ol class="timeline">${timeline}</ol></section>
<section class="section"><div class="section-title"><h2>Questions and answers</h2><span>${model.questions.length} pairs</span></div>${pairQuestions(model)}</section>
<footer>Generated ${date(model.generatedAt)} · Started ${date(model.startedAt)} · Finished ${date(model.finishedAt)} · Costs are reported harness values, not estimates.</footer>
</main></body></html>`;
}
