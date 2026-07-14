// Buffered AWS Lambda dispatcher. Streaming function URLs are blocked
// account-wide, so the function sits behind API Gateway: an HTTP API for
// /api/* and static assets (buffered responses) plus a WebSocket API for
// streaming runs (dispatched to ws.mjs). Plain async handler, no awslambda
// streamifyResponse.

import { route, NDJSON_HEADERS } from './router.mjs';

export async function handler(event) {
  // WebSocket routes and async worker self-invocations go to the WS adapter.
  if (event.__worker || event.requestContext?.connectionId) {
    return (await import('./ws.mjs')).handleWs(event);
  }

  // Otherwise treat as an API Gateway HTTP API v2 payload.
  const raw = event.body || '';
  const req = {
    method: event.requestContext?.http?.method || 'GET',
    path: event.rawPath || '/',
    headers: event.headers || {},
    bodyText: event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw,
    trustedIp: event.requestContext?.http?.sourceIp || null,
  };

  const lines = [];
  let res;
  try {
    res = await route(req, (line) => lines.push(line));
  } catch {
    return {
      statusCode: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: 'Internal error' }),
    };
  }

  // NDJSON runs are buffered and returned whole (no response streaming here).
  if (lines.length) {
    return { statusCode: 200, headers: NDJSON_HEADERS, body: lines.join('') };
  }

  if (Buffer.isBuffer(res.body)) {
    const contentType = String(res.headers['content-type'] || '');
    const binary = contentType.startsWith('font/') || contentType.startsWith('image/');
    return {
      statusCode: res.status,
      headers: res.headers,
      body: binary ? res.body.toString('base64') : res.body.toString('utf8'),
      isBase64Encoded: binary,
    };
  }
  return { statusCode: res.status, headers: res.headers, body: res.body };
}
