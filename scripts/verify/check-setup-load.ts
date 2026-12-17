#!/usr/bin/env bun
// check-setup-load.ts [cold=5] [warm=5] [out.json] - visible-browser load time of #/sandbox/setup on the
// "Windows PC - Agent Sandbox" host. Cold = fresh browser profile per run. Warm = reload in the same session.
// Records time to first paint of the active tab and to full data (no loading text, no request for 700 ms).
import { writeFileSync } from "node:fs";
import { run } from "../lib/util.ts";

const cold = Number(process.argv[2] ?? 5);
const warm = Number(process.argv[3] ?? 5);
const outFile = process.argv[4];
const base = process.env["ORCH_URL"] ?? "http://127.0.0.1:6724";
const url = `${base}/#/sandbox/setup`;
const s = "-s=verify-setup-load";
const pw = (...a: string[]) => run(["playwright-cli", s, ...a]);

const host = JSON.stringify({ id: "windows-pc--agent-sandbox", name: "Windows PC - Agent Sandbox" });
const measure = `async () => {
  const loading = () => /loading|spinner/i.test(document.body.innerText.slice(0, 4000)) || !!document.querySelector('[aria-busy=true],.skeleton');
  const panel = () => [...document.querySelectorAll('[role=tabpanel]')].some((p) => (p.textContent || '').trim().length > 20);
  let tab = null, full = null;
  while (performance.now() < 60000) {
    const now = performance.now();
    if (tab === null && panel()) tab = now;
    const lastEnd = performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/')).reduce((m, r) => Math.max(m, r.responseEnd), 0);
    if (tab !== null && !loading() && now - lastEnd > 700 && now > 1000) { full = Math.max(tab, lastEnd); break; }
    await new Promise((r) => setTimeout(r, 25));
  }
  const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime ?? null;
  const slow = performance.getEntriesByType('resource').sort((a, b) => b.duration - a.duration).slice(0, 4).map((r) => ({ url: r.name.replace(location.origin, '').slice(0, 90), ms: Math.round(r.duration), start: Math.round(r.startTime) }));
  return JSON.stringify({ fcp, tab, full, slow });
}`;

const result = (out: string): Record<string, unknown> | null => {
  const lines = out.split("\n");
  const at = lines.findIndex((l) => l.startsWith("### Result"));
  if (at < 0) return null;
  try {
    return JSON.parse(JSON.parse(lines[at + 1] ?? "") as string) as Record<string, unknown>;
  } catch {
    return null;
  }
};

const rows: { mode: string; n: number; fcp: number | null; tab: number | null; full: number | null; slow: unknown }[] = [];
const record = (mode: string, n: number) => {
  const r = result(pw("eval", measure).out);
  const row = { mode, n, fcp: (r?.["fcp"] as number) ?? null, tab: (r?.["tab"] as number) ?? null, full: (r?.["full"] as number) ?? null, slow: r?.["slow"] ?? null };
  rows.push(row);
  console.log(`${mode} ${n}: fcp=${row.fcp?.toFixed(0)}ms tab=${row.tab?.toFixed(0)}ms full=${row.full?.toFixed(0)}ms`);
};
const setHost = (clear: boolean) => {
  pw("eval", `() => { ${clear ? "localStorage.clear();" : ""} localStorage.setItem('orch-selected-host', '${host}'); return 1 }`);
  pw("goto", url);
  pw("reload"); // a hash change alone does not reload; the host is read at module start
};
const coldOpen = () => {
  // open a same-origin JSON page (no app bundle cached), set the host, then load the app for the first time
  pw("close");
  pw("open", "--headed", base + "/api/build");
  pw("eval", `() => { localStorage.clear(); localStorage.setItem('orch-selected-host', '${host}'); return 1 }`);
  pw("goto", url);
};

for (let i = 1; i <= cold; i++) {
  coldOpen();
  record("cold", i);
}
pw("close");
pw("open", "--headed", base + "/");
setHost(false);
for (let i = 1; i <= warm; i++) {
  pw("reload");
  record("warm", i);
}
pw("close");

if (outFile) writeFileSync(outFile, JSON.stringify(rows, null, 2));
const bad = rows.filter((r) => r.mode === "cold" && (r.full === null || r.full > 3000));
console.log(bad.length ? `FAIL ${bad.length} cold run(s) over 3000 ms` : "PASS all cold runs under 3000 ms");
process.exit(bad.length ? 1 : 0);
