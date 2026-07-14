// Live DeepRails adapter: official `deeprails` SDK, real Defend + Monitor.

import DeepRails from 'deeprails';
import { GUARDRAIL_THRESHOLDS } from './scenarios.mjs';
import { evaluationEvent, modelName } from './engine.mjs';

const CONSOLE_URL = 'https://console.deeprails.com/defend#defend-data';
const METRICS = Object.keys(GUARDRAIL_THRESHOLDS);
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 75_000;

let client = null;
let workflowId = null;
let monitorId = null;

function getClient() {
  client ??= new DeepRails({ apiKey: process.env.DEEPRAILS_API_KEY });
  return client;
}

export async function ensureWorkflow() {
  if (workflowId) return workflowId;
  if (process.env.DEEPRAILS_WORKFLOW_ID) return (workflowId = process.env.DEEPRAILS_WORKFLOW_ID);
  const created = await getClient().defend.createWorkflow({
    name: 'shiftassist-defend-demo',
    description: 'ShiftAssist toy app: forced hallucinations caught by Defend and corrected by FixIt.',
    threshold_type: 'custom',
    custom_hallucination_threshold_values: GUARDRAIL_THRESHOLDS,
    improvement_action: 'fixit',
    max_improvement_attempts: 3,
    web_search: false,
    context_awareness: true,
  });
  return (workflowId = created.workflow_id);
}

export async function ensureMonitor() {
  if (monitorId) return monitorId;
  if (process.env.DEEPRAILS_MONITOR_ID) return (monitorId = process.env.DEEPRAILS_MONITOR_ID);
  const created = await getClient().monitor.create({
    name: 'shiftassist-monitor-demo',
    description: 'ShiftAssist toy app: every delivered answer logged for observability.',
    guardrail_metrics: METRICS,
    context_awareness: true,
  });
  return (monitorId = created.monitor_id);
}

export async function evaluateAndCorrect(modelInput, draft, onEvent) {
  const wf = await ensureWorkflow();
  const submitted = await getClient().defend.submitEvent(wf, {
    model_input: modelInput,
    model_output: draft,
    model_used: modelName(),
    run_mode: 'fast',
    nametag: 'shiftassist-demo',
  });
  onEvent({ type: 'defend_submitted', workflowId: wf, eventId: submitted.event_id, consoleUrl: CONSOLE_URL });

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let emitted = 0; // evaluation_history entries already emitted
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const detail = await getClient().defend.retrieveEvent(submitted.event_id, { workflow_id: wf });
    const history = detail.evaluation_history || [];

    for (let i = emitted; i < history.length; i++) {
      const entry = history[i];
      const scores = extractScores(entry.evaluation_result);
      if (!scores) break; // this evaluation has not finished scoring yet
      if (i > 0) {
        // Entry i's model_output is the FixIt rewrite that this evaluation grades.
        onEvent({
          type: 'correction',
          attempt: i,
          action: 'fixit',
          improvedOutput: entry.model_output || detail.improved_model_output || '',
          keyImprovements: entry.key_improvements || [],
        });
      }
      onEvent(evaluationEvent(i + 1, scores, entry.analysis_of_failures));
      emitted = i + 1;
    }

    // 'improvement_required' means a correction is still in flight: keep
    // polling, never treat it as a final status.
    if (detail.status === 'Completed' && detail.improvement_tool_status !== 'improvement_required') {
      const status = finalStatus(detail.improvement_tool_status, Boolean(detail.filtered));
      const output = (status === 'no_improvement_required' ? draft : detail.improved_model_output) || draft;
      onEvent({ type: 'final', status, output, attempts: Math.max(emitted - 1, 0), filtered: Boolean(detail.filtered) });
      return { output, status };
    }
  }
  throw new Error(
    'DeepRails evaluation took longer than 75s. The event is still processing in DeepRails and can be viewed in the console.',
  );
}

export async function logMonitorEvent(modelInput, output, nametag) {
  try {
    const mon = await ensureMonitor();
    const event = await getClient().monitor.submitEvent(
      mon,
      { model_input: modelInput, model_output: output, run_mode: 'fast', nametag },
      { timeout: 10_000 },
    );
    return { monitorId: mon, eventId: event.event_id };
  } catch {
    return null; // observability must never fail the run
  }
}

function finalStatus(improvementToolStatus, filtered) {
  if (improvementToolStatus === 'improved') return 'improved';
  if (improvementToolStatus === 'no_improvement_required') return 'no_improvement_required';
  if (improvementToolStatus === 'improvement_failed') return 'improvement_failed';
  // Nullable in the API: derive from filtered (nothing flagged means nothing
  // needed improving; flagged with no tool status means it was not fixed).
  return filtered ? 'improvement_failed' : 'no_improvement_required';
}

// evaluation_result is loosely typed: values may be 0-1 numbers, 0-100
// numbers, or objects carrying a score-like field. Normalize to 0-1.
function extractScores(result) {
  if (!result || typeof result !== 'object') return null;
  const scores = {};
  for (const metric of METRICS) {
    const value = scoreValue(result[metric]);
    if (value !== null) scores[metric] = value;
  }
  return Object.keys(scores).length ? scores : null;
}

function scoreValue(raw) {
  let n = null;
  if (typeof raw === 'number') {
    n = raw;
  } else if (raw && typeof raw === 'object') {
    // Only accept keys explicitly named for the score; a broad Object.values
    // scan could grab a sibling field like `threshold`.
    n = [raw.score, raw.value].find((v) => typeof v === 'number') ?? null;
  }
  if (n === null || Number.isNaN(n)) return null;
  if (n > 1) n /= 100;
  return Math.max(0, Math.min(1, n));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
