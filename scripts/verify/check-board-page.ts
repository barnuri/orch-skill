#!/usr/bin/env bun
// check-board-page.ts - open #/board in a visible browser, require six columns, toggle Hide done, open a card, save light and dark screenshots.
import { run, sleep, tmpDir } from "../lib/util.ts";

const base = process.env["ORCH_URL"] ?? "http://127.0.0.1:6724";
const s = "-s=verify-board";
const pw = (...a: string[]) => run(["playwright-cli", s, ...a]);
const ev = (js: string): string => /### Result\n([\s\S]*?)\n###/.exec(pw("eval", js).out)?.[1]?.trim() ?? "";
let fail = false;
const check = (ok: boolean, what: string): void => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) fail = true;
};

if (pw("open", `${base}/#/board`, "--headed").code !== 0) (console.log(`FAIL cannot open ${base}`), process.exit(1));
await sleep(4000);
check(ev("() => document.querySelectorAll('.board-col').length") === "6", "six columns");
const cards = Number(ev("() => document.querySelectorAll('[data-testid=board-card]').length").replace(/\D/g, ""));
check(cards > 0, `cards shown (${cards})`);
ev("() => { localStorage.setItem('orch.board.hideDone','0'); }");
ev("() => document.querySelector('[aria-label=\"Hide done\"]').click()");
await sleep(500);
check(ev("() => document.querySelectorAll('.board-col').length") === "5", "Hide done removes the Done column");
check(ev("() => localStorage.getItem('orch.board.hideDone')").includes("1"), "Hide done persisted");
ev("() => document.querySelector('[aria-label=\"Hide done\"]').click()");
ev("() => document.querySelector('[data-testid=board-card]').click()");
await sleep(2500);
check(ev("() => !!document.querySelector('[data-testid=board-modal][open]')") === "true", "card opens the modal");
ev("() => document.querySelector('[data-testid=board-modal] button').click()");
for (const theme of ["light", "dark"]) {
  ev(`() => { localStorage.setItem('orch-theme','${theme}'); document.documentElement.setAttribute('data-theme','${theme}'); }`);
  await sleep(600);
  const file = `${tmpDir()}/verify-board-${theme}.png`;
  if (pw("screenshot", `--filename=${file}`).code === 0) console.log(`shot ${file}`);
  else check(false, `${theme} screenshot`);
}
pw("close");
process.exit(fail ? 1 : 0);
