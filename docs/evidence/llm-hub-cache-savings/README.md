# llm-hub prompt-cache savings, measured after deploy (G13)

`savings-9eae453dadd7c14828aaa12422e41ff3b2fd0f15.json` and `.md` are the post-deploy report for the first llm-hub
release with prompt caching (PR #53, cache-aware routing and prompt-cache hints).

- Sha: `9eae453dadd7c14828aaa12422e41ff3b2fd0f15`, tag `v0.1.115`, the first tag that contains PR #53 (`99a61cc`).
- Cutover: `2026-11-25T07:00:56.850Z` (`1795590056850`), the line `llm-hub v0.1.115 listening on http://0.0.0.0:8888`
  in `~/sandbox/private/llm-hub/logs/llm-hub.log`. The previous start was `v0.1.109+1.g50ac7e0` (no caching PR).
- Windows: 24 h before and 24 h after. The after window also includes v0.1.116 to v0.1.125 (PRs #55, #59, #63),
  so the number measures the caching work as a whole, not PR #53 alone.
- Source: the live request log `~/sandbox/private/llm-hub/llm-hub.db` (read-only), prices from the live
  `http://127.0.0.1:8888/v1/models` on 2026-11-26.
- Tool: llm-hub `scripts/cache-savings.mjs` from origin/master (PR #50), the same script `recordSavings` in
  `src/server/build/llm-hub-release.ts` runs.

Result: $48.30 to $41.78 per 1k user requests, $6.52 saved per 1k (13.5%), $43.65 over the after window.
Cache hit rate stayed at 95% (0.9545 to 0.9516). Keep-warm cost per 1k requests fell from $3.77 to $0.94.
Long-tier cost per 1k rose from $0.67 to $2.89.

Re-run:

```sh
git -C ~/sandbox/private/llm-hub show origin/master:scripts/cache-savings.mjs > /tmp/cache-savings.mjs
node /tmp/cache-savings.mjs --cutover 1795590056850 --hours 24 --db ~/sandbox/private/llm-hub/llm-hub.db --json
```
