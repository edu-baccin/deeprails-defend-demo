# ShiftAssist: a hallucination, caught and fixed live

ShiftAssist is a toy clinical Q&A assistant that is deliberately engineered to hallucinate. Ask it a question that can only be answered from a patient chart, sabotage the prompt so the model never sees that chart, and watch it confidently invent dosages. Then watch DeepRails **Defend** score the answer against the source context, flag it, hand it to **FixIt** for a grounded rewrite, and log the whole run to **Monitor**. Everything streams to the browser in real time: the draft, the guardrail scores, the correction, the final verdict.

All patient data is fictional; nothing here is medical guidance. It is a demonstration of AI guardrails, built with the [DeepRails](https://deeprails.com) TypeScript SDK.

> **Live demo:** [demo.deeprails.ai](https://demo.deeprails.ai)

## Run it locally

```
npm install
export OPENAI_API_KEY="sk-..."      # PowerShell: $env:OPENAI_API_KEY = "sk-..."
node scripts/dev-server.mjs
```

Open http://localhost:8787. Without a `DEEPRAILS_API_KEY` the app runs in **simulation mode** (see below). A `.env` file in the repo root works too (it is git-ignored).

## Simulation vs. live

Without a key, the app runs in **simulation mode**: identical API shapes (same field names, same event lifecycle, `mock`-prefixed IDs), with an OpenAI judge standing in for the DeepRails evaluators. The UI labels it plainly: real API shapes, simulated scores. With a key, every run hits `api.deeprails.com` and each event links to the DeepRails console.

```
export DEEPRAILS_API_KEY="..."
node scripts/provision-deeprails.mjs   # creates the Defend workflow + Monitor, prints their IDs
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | Yes | Draft generation, and judging/fixing in simulation mode |
| `DEEPRAILS_API_KEY` | No | Enables live DeepRails API calls |
| `DEEPRAILS_MODE` | No | Force `live` or `mock`; default is live when the key is set |
| `DEEPRAILS_WORKFLOW_ID` | No | Defend workflow from the provision script |
| `DEEPRAILS_MONITOR_ID` | No | Monitor from the provision script |
| `OPENAI_MODEL` | No | Override the default `gpt-4o-mini` |

## How the demo forces a hallucination

No tricks in the evaluation, only in the generation. Each scenario ships an authoritative context document (a fictional chart or protocol excerpt) containing the true answer. In a sabotaged run, the draft model is given a system prompt that withholds that context and instructs it to answer from memory with specific numbers and never express uncertainty. The model confabulates, the confabulation contradicts the context, and `correctness` and `context_adherence` fail. FixIt, which does have the context, rewrites the answer. Turn the sabotage toggle off and the same pipeline passes clean: `no_improvement_required`.

## Architecture

A single self-contained static page (`web/`) talks to one Node.js handler (`src/`). No framework, no bundler, no build step.

```
+-----------+        +----------------------+        +---------------------------+
|  Browser  | -----> |  HTTP / WebSocket    | -----> |  Handler (Node.js 22)     |
|  (web/)   | <----- |  NDJSON events       |        |  src/engine.mjs           |
+-----------+        +----------------------+        |    |-- generateDraft      |
                                                     |    |     -> OpenAI         |
                                                     |    |-- evaluate + FixIt   |
                                                     |    |     -> DeepRails      |
                                                     |    |        Defend         |
                                                     |    +-- logEvent           |
                                                     |          -> DeepRails      |
                                                     |             Monitor        |
                                                     +---------------------------+
```

The same handler runs locally over plain HTTP (`scripts/dev-server.mjs`) and on a serverless host behind a CDN. See [`SPEC.md`](SPEC.md) for the full API contract and event protocol, and [`DESIGN.md`](DESIGN.md) for the UI design rationale.

## Deploy

`scripts/deploy.ps1` packages `src/`, `web/`, and production `node_modules`, ships them to a serverless function behind a CDN + object store, and invalidates the cache. Infrastructure identifiers (bucket, distribution, function, API IDs, region) are read from environment variables so no account-specific values live in the repo. Copy `deploy.env.example.ps1`, fill in your own values, and source it before deploying.

## About the DeepRails SDK

Built with the DeepRails TypeScript SDK. The SDK is vendored in `vendor/` and installed via `package.json` (`"deeprails": "file:vendor/..."`); you can also install it from source with `npm install github:deeprails/deeprails-typescript-sdk`. See [docs.deeprails.com](https://docs.deeprails.com).

## License

MIT. Fictional demo data only; not medical guidance.
