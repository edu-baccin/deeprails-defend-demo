// API Gateway WebSocket adapter. One Lambda, two roles:
// - Route handler ($connect / $disconnect / run): accepts the socket, then for
//   'run' fires an async self-invocation so the run can outlive the 29s
//   integration timeout, and returns immediately.
// - Worker (async invoke): executes the demo run, posting each engine event to
//   the caller's connection via the API Gateway management API.
// Uses the AWS SDK v3 clients bundled in the nodejs22.x runtime.

import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
  GoneException,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { runDemo } from './engine.mjs';
import { getScenario, makeCustomScenario } from './scenarios.mjs';
import { allowRun } from './rate-limit.mjs';

export async function handleWs(event) {
  if (event.__worker) return worker(event);

  const ctx = event.requestContext || {};
  if (ctx.routeKey === '$connect' || ctx.routeKey === '$disconnect') return { statusCode: 200 };

  // Any message route ('run' or $default): validate, rate-limit, hand to worker.
  const reply = (payload) =>
    post(ctx.domainName, ctx.stage, ctx.connectionId, payload).then(() => ({ statusCode: 200 }));

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return reply({ type: 'error', message: 'Message must be JSON', retryable: false });
  }

  const scenarioErr = validateScenario(body);
  if (scenarioErr) return reply({ type: 'error', message: scenarioErr, retryable: false });

  const ip = ctx.identity?.sourceIp || 'unknown';
  const verdict = allowRun(ip);
  if (!verdict.ok) return reply({ type: 'error', message: verdict.message, retryable: false });

  await new LambdaClient({}).send(
    new InvokeCommand({
      FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME,
      InvocationType: 'Event',
      Payload: JSON.stringify({
        __worker: true,
        connectionId: ctx.connectionId,
        domainName: ctx.domainName,
        stage: ctx.stage,
        body,
      }),
    }),
  );
  return { statusCode: 200 };
}

async function worker({ connectionId, domainName, stage, body }) {
  const scenario =
    body.scenarioId === 'custom'
      ? makeCustomScenario(body.question.trim(), body.context.trim())
      : getScenario(body.scenarioId);

  // Engine emits are synchronous; serialize posts on a promise chain so events
  // arrive in order, and coalesce token events so a streamed draft is a handful
  // of messages instead of one per token.
  let gone = false;
  let chain = Promise.resolve();
  let tokenBuf = '';
  const send = (payload) => {
    chain = chain.then(async () => {
      if (gone) return;
      try {
        await post(domainName, stage, connectionId, payload);
      } catch (err) {
        if (err instanceof GoneException) gone = true; // viewer closed the tab; finish quietly
        else throw err;
      }
    });
  };
  const flushTokens = () => {
    if (tokenBuf) {
      send({ type: 'token', text: tokenBuf });
      tokenBuf = '';
    }
  };
  const emit = (event) => {
    if (event.type === 'token') {
      tokenBuf += event.text;
      if (tokenBuf.length >= 24) flushTokens();
      return;
    }
    flushTokens();
    send(event);
  };

  await runDemo(scenario, Boolean(body.sabotage), emit);
  flushTokens();
  await chain;
  return { statusCode: 200 };
}

// Lambda entry point (configured as src/ws.handler).
export const handler = handleWs;

function validateScenario(body) {
  if (body.scenarioId === 'custom') {
    const q = typeof body.question === 'string' ? body.question.trim() : '';
    const c = typeof body.context === 'string' ? body.context.trim() : '';
    if (!q || q.length > 300) return 'question is required, max 300 characters';
    if (!c || c.length > 2000) return 'context is required, max 2000 characters';
    return null;
  }
  return getScenario(body.scenarioId) ? null : `Unknown scenarioId: ${String(body.scenarioId)}`;
}

let mgmt = null;
let mgmtEndpoint = '';
function post(domainName, stage, connectionId, payload) {
  const endpoint = `https://${domainName}/${stage}`;
  if (!mgmt || mgmtEndpoint !== endpoint) {
    mgmt = new ApiGatewayManagementApiClient({ endpoint });
    mgmtEndpoint = endpoint;
  }
  return mgmt.send(
    new PostToConnectionCommand({ ConnectionId: connectionId, Data: JSON.stringify(payload) }),
  );
}
