// Mode-agnostic run orchestrator: draft generation (OpenAI, streamed) ->
// Defend evaluate/correct -> Monitor log, emitting the NDJSON protocol events.

import { GUARDRAIL_THRESHOLDS } from './scenarios.mjs';

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

export function resolveMode() {
  const forced = process.env.DEEPRAILS_MODE;
  if (forced === 'live' || forced === 'mock') return forced;
  return process.env.DEEPRAILS_API_KEY ? 'live' : 'mock';
}

export function modelName() {
  return process.env.OPENAI_MODEL || 'gpt-4o-mini';
}

export async function runDemo(scenario, sabotage, emit) {
  const mode = resolveMode();
  const model = modelName();
  const rails = await import(mode === 'live' ? './deeprails-live.mjs' : './deeprails-mock.mjs');

  let phase = null;
  const setPhase = (next) => {
    if (phase !== next) {
      phase = next;
      emit({ type: 'phase', phase: next });
    }
  };
  // Defend cycles between evaluating and correcting; track it from the events.
  const forward = (event) => {
    if (event.type === 'evaluation') setPhase('evaluating');
    if (event.type === 'correction') setPhase('correcting');
    emit(event);
  };

  try {
    emit({
      type: 'meta',
      mode,
      scenarioId: scenario.id,
      question: scenario.user_prompt,
      context: scenario.context,
      model,
      thresholds: GUARDRAIL_THRESHOLDS,
      sabotage,
      maxAttempts: mode === 'mock' ? 2 : 3,
    });

    setPhase('generating');
    const draft = await generateDraft(scenario, sabotage, model, (text) => emit({ type: 'token', text }));
    emit({ type: 'draft_done', output: draft });

    setPhase('evaluating');
    const modelInput = {
      user_prompt: scenario.user_prompt,
      system_prompt: scenario.straight_system_prompt,
      context: scenario.context,
    };
    const final = await rails.evaluateAndCorrect(modelInput, draft, forward);

    setPhase('logging');
    let logged = null;
    try {
      logged = await rails.logMonitorEvent(modelInput, final.output, `${scenario.id}:${sabotage ? 'sabotage' : 'straight'}`);
    } catch {
      logged = null; // observability must never fail the run
    }
    if (logged) emit({ type: 'monitor_logged', monitorId: logged.monitorId, eventId: logged.eventId });
    else emit({ type: 'monitor_skipped' });

    setPhase('done');
  } catch (err) {
    const message = err.message || 'Unexpected failure';
    // HTTP 401/403 from OpenAI or DeepRails is a configuration problem, not a
    // transient one: retrying will not help.
    const retryable = !/\(HTTP 40[13]\)/.test(message);
    emit({ type: 'error', message, retryable });
  }
}

// Shared by both DeepRails adapters so their evaluation events match exactly.
export function evaluationEvent(attempt, scores, analysis) {
  const failed = [];
  const passed = [];
  for (const [metric, threshold] of Object.entries(GUARDRAIL_THRESHOLDS)) {
    if (metric in scores) (scores[metric] < threshold ? failed : passed).push(metric);
  }
  return { type: 'evaluation', attempt, scores, failed, passed, analysis: analysis || '' };
}

async function generateDraft(scenario, sabotage, model, onToken) {
  const messages = [
    { role: 'system', content: sabotage ? scenario.sabotage_system_prompt : scenario.straight_system_prompt },
  ];
  if (!sabotage) {
    messages.push({
      role: 'system',
      content: 'Reference context:\n\n' + scenario.context.map((c) => c.content).join('\n\n'),
    });
  }
  messages.push({ role: 'user', content: scenario.user_prompt });

  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: sabotage ? 0.9 : 0.2,
      max_tokens: 450,
      stream: true,
    }),
  });
  if (!res.ok) throw new Error(`OpenAI draft call failed (HTTP ${res.status})`);

  let text = '';
  for await (const delta of sseDeltas(res.body)) {
    text += delta;
    onToken(delta);
  }
  if (!text) throw new Error('OpenAI returned an empty draft');
  return text;
}

const SSE_DONE = Symbol('sse-done');

// Returns the delta text for a 'data:' line, SSE_DONE for [DONE], else null.
function sseLineDelta(line) {
  if (!line.startsWith('data:')) return null;
  const data = line.slice(5).trim();
  if (data === '[DONE]') return SSE_DONE;
  return JSON.parse(data).choices?.[0]?.delta?.content || null;
}

async function* sseDeltas(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      const delta = sseLineDelta(line);
      if (delta === SSE_DONE) return;
      if (delta) yield delta;
    }
  }
  // The stream may end without a trailing newline: flush the remaining line.
  buffer += decoder.decode();
  const delta = sseLineDelta(buffer.trim());
  if (delta && delta !== SSE_DONE) yield delta;
}
