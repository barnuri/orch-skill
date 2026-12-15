# Adding a credential

Every credential or setting the sandbox supports has one entry in the catalog and one card in Setup > Models.

1. Add the entry to `src/shared/credentials/` (`model-provider-credentials.ts` for a model provider key, `other-credentials.ts` for ranking sources, harness logins, the GitHub token and internal tokens).
   Fill every field: `id`, `name`, `kind`, `logo`, `usedFor`, `storedIn`, `policy` (licence or data policy), `keyUrl`, numbered `steps` (write "check on the site" for a fact you could not verify), `card`, `phone`, `limits`, `validation` and `reads`.
2. `reads` lists every env var and secret file name the code reads for it. The test `credential-catalog.test.ts` scans `src`, `skills/orch/core` and `scripts` (plus the llm-hub fetch script, chart values and harness adapters when checked out) and fails when a name has no entry. A name that is not a credential goes in `NOT_CREDENTIALS` in that test, with a reason.
3. Add the logo file to `src/web/pages/sandbox/free-logos/` and map it in `credential-logos.ts`. A test requires a file for every catalog logo.
4. The card for the kind renders the entry. `model-provider-key` goes to Free model keys, `ranking-source-*` to Ranking data, `harness-login` to Harness logins. A new kind needs a card and an entry in `CARD_OF_KIND`.
5. A paste box never echoes a key. The server writes it to the secrets directory as mode 600 and never returns or logs it.
6. Run `bun test src/shared src/server/sandbox src/web/pages/sandbox` and `bun scripts/typecheck.ts`.
