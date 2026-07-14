// Local dev server: same router as the Lambda, plain node:http, port 8787.
// Loads .env from the project root before the app modules read process.env.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

loadDotEnv();
const { route, NDJSON_HEADERS } = await import('../src/router.mjs');

const PORT = 8787;

createServer((req, res) => {
  req.socket.setNoDelay(true); // flush NDJSON lines immediately
  // Accumulate raw chunks and decode once: multi-byte UTF-8 characters can
  // split across chunk boundaries.
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', async () => {
    const bodyText = Buffer.concat(chunks).toString('utf8');
    let streaming = false;
    const emit = (line) => {
      if (!streaming) {
        streaming = true;
        res.writeHead(200, NDJSON_HEADERS);
      }
      res.write(line);
    };
    const request = {
      method: req.method,
      path: req.url.split('?')[0],
      headers: req.headers,
      bodyText,
      trustedIp: req.socket.remoteAddress,
    };
    let result;
    try {
      result = await route(request, emit);
    } catch (err) {
      console.error('route error:', err);
      if (streaming) {
        res.write(JSON.stringify({ type: 'error', message: 'Internal error', retryable: true }) + '\n');
        return res.end();
      }
      result = {
        status: 500,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ error: 'Internal error' }),
      };
    }
    if (result) res.writeHead(result.status, result.headers).end(result.body);
    else res.end();
  });
}).listen(PORT, () => {
  console.log(`ShiftAssist dev server running at http://localhost:${PORT}`);
});

function loadDotEnv() {
  let text;
  try {
    text = readFileSync(new URL('../.env', import.meta.url), 'utf8');
  } catch {
    return; // no .env is fine
  }
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('#')) continue;
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted) value = value.slice(1, -1);
    if (!(match[1] in process.env)) process.env[match[1]] = value;
  }
}
