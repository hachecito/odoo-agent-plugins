'use strict';
// Compatibility with the other plugins of the marketplace (skipped when their folders are not next to this one).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { project, writeRun } = require('./helpers');
const { handle } = require('../scripts/hook');
const { RUN_REQUIRED_EVIDENCE, readBrowserRun, searchPrecedents } = require('../scripts/lib/adapters');
const { strictest } = require('../scripts/lib/safety');

const PLUGINS = path.resolve(__dirname, '..', '..');
const BROWSER = path.join(PLUGINS, 'oap-browser', 'scripts', 'lib');
const MEMORY = path.join(PLUGINS, 'oap-memory', 'scripts', 'lib', 'knowledge', 'validate.js');

test('the run adapter mirrors oap-browser run.js', { skip: !fs.existsSync(BROWSER) }, () => {
  const run = require(path.join(BROWSER, 'run.js'));
  assert.deepStrictEqual(RUN_REQUIRED_EVIDENCE, run.REQUIRED_EVIDENCE);
  assert.strictEqual(run.RUN_STALE_HOURS, 24);
});

test('scenario 14: with yolo or auto, oap-autonomy never allows and the merged decision stays strict', { skip: !fs.existsSync(BROWSER) }, () => {
  const { evaluate } = require(path.join(BROWSER, 'policy.js'));
  const { root, cleanup } = project();
  writeRun(root, {});
  const config = { staging_branch: 'staging-x', production_branches: ['main'], autonomy: { push_staging: 'auto', yolo: true }, allowed_domains: ['odoo.sh'], ssh: { enabled: false } };
  const deps = { loadConfig: () => ({ root, config, path: '' }), branchOf: () => 'staging-x', runActive: () => true };
  for (const command of ['git reset --hard HEAD~1', 'git push --force origin staging-x', 'rm -rf src']) {
    const ev = { hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Bash', tool_input: { command } };
    const browser = evaluate(ev, deps);
    const ours = handle(ev).hookSpecificOutput;
    assert.notStrictEqual(ours.permissionDecision, 'allow');
    // Claude Code merges hooks deny > ask > allow.
    const merged = strictest([browser && browser.decision !== 'allow' ? browser : null, { decision: ours.permissionDecision, reason: '' }]);
    assert.ok(['ask', 'deny'].includes(merged.decision), `${command}: ${JSON.stringify(browser)}`);
  }
  // Production stays denied by oap-browser whatever the profile.
  const prod = evaluate({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Bash', tool_input: { command: 'git push origin main' } }, deps);
  assert.strictEqual(prod.decision, 'deny');
  cleanup();
});

test('no hook output of oap-autonomy is ever "allow"', () => {
  const { root, cleanup } = project();
  const events = [
    { hook_event_name: 'SessionStart', source: 'startup' },
    { hook_event_name: 'Stop', last_assistant_message: '¿Quieres que continúe?' },
    ...['ls', 'git push origin feat', 'rm -rf node_modules', 'rm -rf src', 'npm test'].map((command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } })),
    { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '¿Sigo?' }] } },
    { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a.txt' } },
  ];
  for (const e of events) {
    const out = JSON.stringify(handle({ cwd: root, session_id: 's1', ...e }) || {});
    assert.ok(!/"permissionDecision":"allow"/.test(out), out);
  }
  cleanup();
});

test('scenario 13: without oap-browser or oap-squad state, only the own goal applies', () => {
  const { root, cleanup } = project();
  assert.strictEqual(readBrowserRun(root), null);
  assert.strictEqual(handle({ hook_event_name: 'Stop', session_id: 's1', cwd: root, last_assistant_message: 'Listo.' }), null);
  cleanup();
});

test('scenario 12: without oap-memory there are no precedents and no errors', () => {
  const r = searchPrecedents('anything', { root: process.cwd(), cli: null });
  assert.deepStrictEqual(r, { available: false, output: '', precedent: 'none' });
});

test('decisions sent to memory must be technical: the memory validator rejects autonomy talk', { skip: !fs.existsSync(MEMORY) }, () => {
  const { policyReason } = require(MEMORY);
  assert.strictEqual(policyReason('Reminders use mail.activity instead of a custom cron.'), null);
  assert.ok(policyReason('Full autonomy lets the agent skip confirmations.'));
});
