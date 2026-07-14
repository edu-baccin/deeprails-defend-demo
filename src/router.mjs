// Framework-agnostic HTTP core shared by the Lambda handler and the dev
// server. route(req, emit) either streams NDJSON through emit (returns null)
// or returns a buffered { status, headers, body } response.

import { readFile } from 'node:fs/promises';
import { runDemo, resolveMode, modelName } from './engine.mjs';
import { getScenario, makeCustomScenario } from './scenarios.mjs';
import { allowRun } from './rate-limit.mjs';

const WEB_DIR = new URL('../web/', import.meta.url);

export const NDJSON_HEADERS = {
  'content-type': 'application/x-ndjson; charset=utf-8',
  'cache-control': 'no-store',
};

const MIME = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  woff2: 'font/woff2',
  png: 'image/png',
};

export async function route(req, emit) {
  const { method, path } = req;

  if (method === 'GET' && path === '/') return staticFile('index.html', 'no-cache');

  if (method === 'GET' && path.startsWith('/assets/')) {
    const name = path.slice('/assets/'.length);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return notFound();
    return staticFile(`assets/${name}`, 'public, max-age=31536000, immutable');
  }

  if (method === 'GET' && path === '/api/health') {
    return json(200, { ok: true, mode: resolveMode(), model: modelName(), uptime: Math.round(process.uptime()) });
  }

  if (method === 'POST' && path === '/api/demo') return demo(req, emit);

  return notFound();
}

async function demo(req, emit) {
  let body;
  try {
    body = JSON.parse(req.bodyText);
  } catch {
    return json(400, { error: 'Request body must be JSON' });
  }

  const sabotage = Boolean(body.sabotage);
  let scenario;
  if (body.scenarioId === 'custom') {
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const context = typeof body.context === 'string' ? body.context.trim() : '';
    if (!question || question.length > 300) return json(400, { error: 'question is required, max 300 characters' });
    if (!context || context.length > 2000) return json(400, { error: 'context is required, max 2000 characters' });
    scenario = makeCustomScenario(question, context);
  } else {
    scenario = getScenario(body.scenarioId);
    if (!scenario) return json(400, { error: `Unknown scenarioId: ${String(body.scenarioId)}` });
  }

  // Prefer the adapter-provided trusted IP (API Gateway sourceIp, or the dev
  // server's socket address); x-forwarded-for is client-controlled and only a
  // last-resort fallback.
  const ip = req.trustedIp || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const verdict = allowRun(ip);
  if (!verdict.ok) return json(429, { error: verdict.message });

  await runDemo(scenario, sabotage, (event) => emit(JSON.stringify(event) + '\n'));
  return null; // response fully streamed via emit
}

async function staticFile(relPath, cacheControl) {
  let body;
  try {
    body = await readFile(new URL(relPath, WEB_DIR));
  } catch {
    return notFound();
  }
  const ext = relPath.slice(relPath.lastIndexOf('.') + 1);
  return {
    status: 200,
    headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': cacheControl },
    body,
  };
}

function json(status, payload) {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    body: JSON.stringify(payload),
  };
}

const notFound = () => json(404, { error: 'Not found' });
