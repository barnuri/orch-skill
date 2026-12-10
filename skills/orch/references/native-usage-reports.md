# Native usage reports

Orch reports a node to the configured llm-hub after `node result` persists the result. It uses the same `LLM_HUB_URL` and `LLM_HUB_KEY` that `hub status` reads. The request goes to `POST /api/outcomes` and contains metadata only.

The node profile decides the route. Orch sends a native usage report only when the profile has `route: native`. It uses the model, tokens, and cost from `node report` when those values exist. It includes the harness, provider source, duration, trace id, run data policy, and pass or fail outcome.

When the profile has `route: hub`, orch sends an outcome-only report. Tokens and cost are zero because llm-hub already records routed usage. Orch does not report a profile when `route` is missing or unknown.

A trace id is deterministic for the run, node, harness, and attempt. Repeated delivery of the same report therefore reaches the hub with the same trace id and remains idempotent. A native report that overlaps hub-served request rows stays separate and does not contribute tokens or cost to totals.

Reporting is best-effort. Orch starts the request in the background with a one-second timeout. A missing hub URL, network failure, or non-success response does not fail the node result or block node completion.
