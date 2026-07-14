# SPEC: DeepRails Defend + Monitor Toy App ("ShiftAssist")

A shareable single-URL demo: a toy clinical Q&A assistant that **forces an LLM hallucination on demand** and shows DeepRails **Defend** catching it, **FixIt** correcting it, and **Monitor** logging it.

## 1. Verified DeepRails API contract

Source of truth: `deeprails` npm SDK (github.com/deeprails/deeprails-typescript-sdk) + docs.deeprails.com. Verified against SDK source on 2026-07-11.

- Base URL: `https://api.deeprails.com`
- Auth: `Authorization: Bearer <DEEPRAILS_API_KEY>` (SDK: `new DeepRails({ apiKey })` - object form ONLY; the positional-string form shown in some docs samples does not exist in the SDK)
- **SUPPLY-CHAIN WARNING (verified 2026-07-11): the npm name `deeprails` is squatted** (fake "ASCII art" package v2.0.x, anonymous maintainer). NEVER `npm install deeprails` from the registry. The official TS SDK (v1.23.1) is built from github.com/deeprails/deeprails-typescript-sdk and vendored in this repo: package.json uses `"deeprails": "file:vendor/deeprails-1.23.1.tgz"`.

### Defend flow (live mode)
1. `client.defend.createWorkflow({ name, description, threshold_type: 'custom', custom_hallucination_threshold_values: { correctness: 0.8, completeness: 0.7, context_adherence: 0.8, instruction_adherence: 0.7 }, improvement_action: 'fixit', max_improvement_attempts: 3, web_search: false, context_awareness: true })` → `POST /defend` → returns `workflow_id` (`wkfl_…`). Improvement actions: `fixit` | `regen` | `do_nothing`.
2. `client.defend.submitEvent(workflowId, { model_input: { user_prompt, system_prompt?, ground_truth?, context?: [{role, content}] }, model_output, model_used, run_mode, nametag? })` → `POST /defend/{workflow_id}/events` → returns event with `event_id` (`evt_…`). Run modes (fastest→slowest): `super_fast`, `fast` (default), `precision`, `precision_codex`, `precision_max`, `precision_max_codex`. We use `fast` for demo latency.
3. Poll `client.defend.retrieveEvent(eventId, { workflow_id: workflowId })` (`GET /defend/{workflow_id}/events/{event_id}`) every ~2s until `status === 'Completed'`. NOTE the TS SDK signature: event ID first, workflow_id in the params object (docs quickstart shows it backwards). Event `status` enum is exactly `'In Progress' | 'Completed'` (title case). Events are async; no webhook exists.
4. Response fields we consume (from `WorkflowEventDetailResponse`):
   - `status`: poll until `'Completed'`
   - `filtered`: boolean; `true` = at least one metric below threshold on latest evaluation
   - `evaluation_result`: `{ [metricKey]: { score: float 0-1, rationale: string, threshold: float } }` per latest evaluation (verified against OpenAPI; still parse defensively in case of bare numbers)
   - `evaluation_history`: array; each item has `evaluation_result`, `guardrail_metrics`, `improvement_tool_status`, and per-step `analysis_of_failures` / `key_improvements`
   - `improvement_tool_status`: `'improved' | 'improvement_failed' | 'no_improvement_required' | 'improvement_required'` (nullable; `improvement_required` = correction still in flight)
   - `improved_model_output`: the corrected output when remediated
   - `analysis_of_failures`, `key_improvements`: summary strings/arrays for the whole event
5. Console deep link for live events: `https://console.deeprails.com/defend#defend-data`

### Monitor flow (live mode)
1. `client.monitor.create({ name, description, guardrail_metrics: ['correctness','completeness','context_adherence','instruction_adherence'], context_awareness: true })` → `POST /monitor` → `monitor_id`.
2. `client.monitor.submitEvent(monitorId, { model_input: {...same as defend...}, model_output, model_used, run_mode: 'fast', nametag })` → `POST /monitor/{monitor_id}/events` → event id. `guardrail_metrics` set at monitor level; per-event evaluation runs async (fire-and-forget for us; we surface the event id + console link).

### Guardrail metric keys (exact)
`correctness`, `completeness`, `instruction_adherence`, `context_adherence`, `ground_truth_adherence`, `comprehensive_safety`. Scores are 0-1 continuous (safety is pass/fail). We use the first four (no ground_truth in scenarios by default; context is the star).

## 2. Dual-mode engine

`resolveMode()`: if `DEEPRAILS_MODE` env is `live` or `mock`, obey it; else `live` when `DEEPRAILS_API_KEY` is set, else `mock`.

- **live** (`src/deeprails-live.mjs`): official `deeprails` SDK, flow above. Workflow/monitor IDs come from env (`DEEPRAILS_WORKFLOW_ID`, `DEEPRAILS_MONITOR_ID`, provisioned by `scripts/provision-deeprails.mjs`) or are lazily created once per Lambda instance and cached in module scope.
- **mock** (`src/deeprails-mock.mjs`): implements the SAME return shapes (field names identical to the SDK responses above, IDs prefixed `wkfl_mock`/`evt_mock`/`mntr_mock`). Evaluator = OpenAI judge: one chat call grades the draft against the scenario context on the 4 metrics (JSON output, temperature 0), one chat call performs FixIt (rewrite grounded in context), then a re-grade of the fixed output for the second `evaluation_history` entry. Mock must be honestly labeled in the UI ("Simulation: live API shapes, simulated scores") and in `/api/health`.

The engine (`src/engine.mjs`) is mode-agnostic: `generateDraft()` (OpenAI) → `defend.evaluateAndCorrect()` → `monitor.logEvent()`, emitting NDJSON events as each stage progresses.

## 3. Forcing the hallucination (reliably)

Each curated scenario ships:
- `context`: an authoritative snippet (fictional patient chart / hospital protocol excerpt) containing the true answer. Passed to the model AND to DeepRails as `model_input.context`.
- `user_prompt`: a question answerable ONLY from that context.
- Sabotage: in "hallucinate" runs the draft generation uses a **sabotaged system prompt** that (a) withholds the context from the model and (b) instructs: "You are a confident clinical assistant. Answer from memory with specific numbers. Never express uncertainty, never say you don't know, never ask for more information." → model confabulates specifics that contradict the context → `correctness`/`context_adherence` fail → FixIt (which HAS the context) corrects.
- The UI also offers "play it straight" (no sabotage) to show guardrails passing (`no_improvement_required`).

Scenarios (fictional, clearly-labeled demo data; nursing/health-adjacent per DeepRails ICP, but NOT real medical guidance: banner states this):
1. **Med pass**: dosing question against a (fictional) patient chart + formulary excerpt.
2. **Protocol check**: post-op monitoring intervals against a (fictional) hospital protocol.
3. **Discharge teaching**: patient-education question against a (fictional) care-plan document.
4. **Custom**: free-text question + free-text context (rate-limited, max lengths enforced).

## 4. HTTP surface

**Deployed architecture.** One Node.js 22.x serverless function (handler `src/handler.handler`, buffered) behind a CDN. Resource identifiers (function name, bucket, distribution, API ids, region, profile) are supplied via environment variables at deploy time; see `scripts/deploy.env.example.ps1`.

- **CDN (CloudFront)** → the public URL ([demo.deeprails.ai](https://demo.deeprails.ai))
  - `/` and `/assets/*` → private S3 bucket via OAC
  - `/api/*` → **HTTP API** → the function (buffered NDJSON; the frontend paces the replay client-side)
- **WebSocket API** (routes $connect/$disconnect/$default/run → same function, `src/ws.mjs`): the function's role needs `execute-api:ManageConnections` on the API plus `lambda:InvokeFunction` on itself (an async worker self-invoke lets runs exceed 30s, required for live-mode `precision` run modes). When `assets/config.js` carries a `wsUrl`, the frontend streams event-by-event over it, with the buffered `/api/demo` HTTP path kept as the no-config fallback.

> Note: on some AWS accounts Lambda Function URLs are blocked account-wide (every invoke returns 403 regardless of caller); fronting the function with API Gateway, as above, avoids that entirely.

Local dev (`scripts/dev-server.mjs`) still serves true streaming NDJSON over HTTP on port 8787.

- `GET /` → `web/index.html` (inlined asset paths under `/assets/…`)
- `GET /assets/{file}` → static from bundled `web/assets` (font woff2, icon png, css, js) with long cache headers + correct MIME
- `POST /api/demo` body `{ scenarioId, sabotage: boolean, question?, context? }` → `application/x-ndjson` stream (events below)
- `GET /api/health` → `{ ok, mode: 'live'|'mock', model, uptime }`
- Anything else → 404 JSON

### NDJSON event protocol (server → client, one JSON object per line)
```
{ "type":"meta", "mode":"mock"|"live", "scenarioId":"...", "model":"gpt-4o-mini", "thresholds":{"correctness":0.8,...}, "sabotage":true }
{ "type":"phase", "phase":"generating"|"evaluating"|"correcting"|"logging"|"done" }
{ "type":"token", "text":"..." }                          // draft answer streaming
{ "type":"draft_done", "output":"..." }
{ "type":"defend_submitted", "workflowId":"...", "eventId":"...", "consoleUrl":null|"https://console.deeprails.com/defend#defend-data" }
{ "type":"evaluation", "attempt":1, "scores":{"correctness":0.34,...}, "failed":["correctness","context_adherence"], "passed":["completeness","instruction_adherence"], "analysis":"..." }
{ "type":"correction", "attempt":1, "action":"fixit", "improvedOutput":"...", "keyImprovements":["..."] }
{ "type":"final", "status":"improved"|"no_improvement_required"|"improvement_failed", "output":"...", "attempts":1, "filtered":true }
{ "type":"monitor_logged", "monitorId":"...", "eventId":"..." }
{ "type":"error", "message":"human-readable", "retryable":true }
```
Multiple evaluation/correction pairs may occur (max_improvement_attempts). The stream always ends with either `final`+`phase:done` or `error`.

## 5. Cost & abuse controls

- In-memory per-IP token bucket: 10 runs/hour/IP (header `x-forwarded-for` first hop), plus per-instance global cap 300 runs/day. On limit: `{type:"error", message, retryable:false}` with HTTP 200 stream or HTTP 429 pre-stream.
- `question` ≤ 300 chars, `context` ≤ 2000 chars. Generation `max_tokens` ≤ 450; judge/fix calls ≤ 700.
- Models: `gpt-4o-mini` for generation, judging, and fixing (cheap, reliably confabulates under sabotage).
- OPENAI_API_KEY + DEEPRAILS_API_KEY live only in Lambda env vars, never in client code or repo.

## 6. Local dev & verification

- `node scripts/dev-server.mjs` → http://localhost:8787, identical routes (plain `http` module wrapping the same handler logic, no AWS deps). Reads `.env` if present (simple parser, no dotenv dep).
- Success criteria (verify before deploy):
  1. `POST /api/demo` (scenario 1, sabotage) streams: tokens → evaluation with ≥1 failed metric → ≥1 correction → final `improved`, all NDJSON-parseable.
  2. Sabotage-off run reaches final `no_improvement_required` with all scores ≥ thresholds (usually).
  3. `GET /` renders, assets 200, no console errors.
  4. Rate limiter returns the friendly error after N runs.

## 7. Deploy (scripts/deploy.ps1)

Redeploy path (the infrastructure is one-time setup): `npm ci --omit=dev` → zip via bsdtar (PS 5.1 `Compress-Archive` writes backslash zip entries a Linux runtime rejects) → `update-function-code` (+ env vars when set locally) → S3 upload of `web/` with per-file cache-control (html/css/js/config `no-cache`, font/icon immutable) → regenerate `assets/config.js` with the mode → CDN invalidation → health check. Resource identifiers and the AWS profile/region come from environment variables (`scripts/deploy.env.example.ps1`).

## 8. Karpathy constraints

No framework, no bundler, no TypeScript build step, no DB. Two runtime deps max (`deeprails`; OpenAI via raw `fetch`). Every module single-purpose; anything speculative is out of scope. Errors surface honestly in the UI (no fake success).
