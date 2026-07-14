// Provisions the DeepRails Defend workflow + Monitor for the ShiftAssist demo.
// Usage: DEEPRAILS_API_KEY=drk_... node scripts/provision-deeprails.mjs
// Not idempotent: each run creates a fresh workflow + monitor. Fine for a demo;
// old ones can be archived from the DeepRails console.

import DeepRails from 'deeprails';

if (!process.env.DEEPRAILS_API_KEY) {
  console.error('DEEPRAILS_API_KEY is not set. Get one at console.deeprails.com and re-run.');
  process.exit(1);
}

const client = new DeepRails(); // reads DEEPRAILS_API_KEY from env

const workflow = await client.defend.createWorkflow({
  name: 'ShiftAssist Demo Workflow',
  description:
    'Defend workflow for the ShiftAssist demo: catches forced hallucinations in a toy clinical Q&A assistant and corrects them with FixIt.',
  threshold_type: 'custom',
  custom_hallucination_threshold_values: {
    correctness: 0.8,
    completeness: 0.7,
    context_adherence: 0.8,
    instruction_adherence: 0.7,
  },
  improvement_action: 'fixit',
  max_improvement_attempts: 3,
  web_search: false,
  context_awareness: true,
});

const monitor = await client.monitor.create({
  name: 'ShiftAssist Demo Monitor',
  description:
    'Monitor for the ShiftAssist demo: logs every demo run with the four core guardrail metrics.',
  guardrail_metrics: ['correctness', 'completeness', 'context_adherence', 'instruction_adherence'],
  context_awareness: true,
});

console.log(`Workflow ID: ${workflow.workflow_id}`);
console.log(`Monitor ID:  ${monitor.monitor_id}`);
console.log('');
console.log('Set these on the deployed Lambda:');
console.log('');
console.log(
  'aws lambda update-function-configuration --function-name $env:SHIFTASSIST_FN ' +
    `--environment "Variables={OPENAI_API_KEY=$env:OPENAI_API_KEY,DEEPRAILS_API_KEY=<DEEPRAILS_API_KEY>,DEEPRAILS_WORKFLOW_ID=${workflow.workflow_id},DEEPRAILS_MONITOR_ID=${monitor.monitor_id}}" ` +
    '--profile $env:AWS_PROFILE --region $env:AWS_REGION --no-cli-pager',
);
console.log('');
console.log('Substitute <DEEPRAILS_API_KEY> with your actual key before running (never committed or printed here).');
console.log('');
console.log('Or simply set DEEPRAILS_API_KEY, DEEPRAILS_WORKFLOW_ID, and DEEPRAILS_MONITOR_ID locally and re-run scripts/deploy.ps1.');
