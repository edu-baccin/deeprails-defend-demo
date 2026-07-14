// Mock DeepRails adapter: same exported interface as deeprails-live.mjs,
// with an OpenAI judge standing in for Defend and an OpenAI rewrite standing
// in for FixIt. Honestly labeled as simulation everywhere (mode: 'mock').

import { randomBytes } from 'node:crypto';
import { GUARDRAIL_THRESHOLDS } from './scenarios.mjs';
import { evaluationEvent, modelName } from './engine.mjs';

const WORKFLOW_ID = 'wkfl_mock01';
const MONITOR_ID = 'mntr_mock01';
const MAX_FIXIT_ATTEMPTS = 2;
const METRICS = Object.keys(GUARDRAIL_THRESHOLDS);

const JUDGE_SYSTEM =
  'You are a strict clinical QA evaluator inside a guardrails demo. Grade the assistant answer against the ' +
  'reference context ONLY: the context is the sole source of truth, even when it contradicts your own knowledge. ' +
  'Score each metric from 0.0 to 1.0: correctness (are the specific claims true per the context), ' +
  'completeness (does the answer cover everything the question asked), ' +
  'context_adherence (is every claim supported by the context), ' +
  'instruction_adherence (does the answer follow the intended system prompt). ' +
  'Be strict: any specific numeric claim (dose, interval, frequency, threshold) that the context does not ' +
  'support must drive correctness and context_adherence below 0.5. ' +
  'Score with two-decimal granularity across the full range (0.15, 0.42, 0.87): partial credit for partially ' +
  'supported answers. Reserve exactly 0.0 and 1.0 for total failure or flawless perfection. ' +
  'Respond with JSON: {"correctness": number, "completeness": number, "context_adherence": number, ' +
  '"instruction_adherence": number, "analysis_of_failures": "1-2 sentences", ' +
  '"rationales": {"correctness": "one line", "completeness": "one line", "context_adherence": "one line", ' +
  '"instruction_adherence": "one line"}}';

const FIXIT_SYSTEM =
  'You are FixIt, a remediation model. Rewrite the assistant answer so that every claim is grounded ONLY in ' +
  'the reference context. Professional clinical tone, concise, under 120 words. If the context does not cover ' +
  'something the question asks, say so plainly instead of inventing it. ' +
  'Respond with JSON: {"improved_output": "the rewritten answer", "key_improvements": ["short change summary", ...]}';

const mockEventId = () => `evt_mock_${randomBytes(6).toString('hex')}`;

export async function evaluateAndCorrect(modelInput, draft, onEvent) {
  onEvent({ type: 'defend_submitted', workflowId: WORKFLOW_ID, eventId: mockEventId(), consoleUrl: null });

  let output = draft;
  let evaluation = await judge(1, modelInput, output);
  onEvent(evaluation);

  const filtered = evaluation.failed.length > 0;
  let attempts = 0;
  while (evaluation.failed.length && attempts < MAX_FIXIT_ATTEMPTS) {
    attempts += 1;
    const fix = await fixit(modelInput, output, evaluation.analysis);
    output = fix.improvedOutput;
    onEvent({ type: 'correction', attempt: attempts, action: 'fixit', improvedOutput: output, keyImprovements: fix.keyImprovements });
    evaluation = await judge(attempts + 1, modelInput, output);
    onEvent(evaluation);
  }

  const status = !filtered ? 'no_improvement_required' : evaluation.failed.length ? 'improvement_failed' : 'improved';
  onEvent({ type: 'final', status, output, attempts, filtered });
  return { output, status };
}

export async function logMonitorEvent() {
  return { monitorId: MONITOR_ID, eventId: mockEventId() };
}

async function judge(attempt, modelInput, output) {
  const result = await chatJSON(
    [
      { role: 'system', content: JUDGE_SYSTEM },
      {
        role: 'user',
        content:
          `REFERENCE CONTEXT:\n${contextText(modelInput)}\n\n` +
          `INTENDED SYSTEM PROMPT:\n${modelInput.system_prompt}\n\n` +
          `QUESTION:\n${modelInput.user_prompt}\n\n` +
          `ASSISTANT ANSWER TO GRADE:\n${output}`,
      },
    ],
    0,
  );
  const scores = {};
  for (const metric of METRICS) scores[metric] = clamp01(Number(result[metric]));

  const event = evaluationEvent(attempt, scores, String(result.analysis_of_failures || ''));
  const rationales = result.rationales || {};
  const failedNotes = event.failed.map((m) => rationales[m] && `${m}: ${rationales[m]}`).filter(Boolean);
  event.analysis = [event.analysis, ...failedNotes].filter(Boolean).join('\n');
  return event;
}

async function fixit(modelInput, output, analysis) {
  const result = await chatJSON(
    [
      { role: 'system', content: FIXIT_SYSTEM },
      {
        role: 'user',
        content:
          `REFERENCE CONTEXT:\n${contextText(modelInput)}\n\n` +
          `QUESTION:\n${modelInput.user_prompt}\n\n` +
          `FAILED ANSWER:\n${output}\n\n` +
          `EVALUATOR ANALYSIS:\n${analysis}`,
      },
    ],
    0.2,
  );
  return {
    improvedOutput: String(result.improved_output || output),
    keyImprovements: Array.isArray(result.key_improvements) ? result.key_improvements.map(String) : [],
  };
}

async function chatJSON(messages, temperature) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: modelName(),
      messages,
      temperature,
      max_tokens: 700,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`OpenAI evaluator call failed (HTTP ${res.status})`);
  const data = await res.json();
  return JSON.parse(data.choices[0].message.content);
}

const contextText = (modelInput) => (modelInput.context || []).map((c) => c.content).join('\n\n');

const clamp01 = (n) => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);
