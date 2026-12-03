'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { project, writeRun } = require('./helpers');
const { handle } = require('../scripts/hook');
const ledger = require('../scripts/lib/ledger');
const { saveProfile } = require('../scripts/lib/config');

const stop = (root, extra = {}) => handle({ hook_event_name: 'Stop', session_id: 's1', cwd: root, stop_hook_active: false, last_assistant_message: 'Done.', ...extra });
const start = (root, criteria = ['Model and view', 'Tests pass']) => ledger.saveGoal(root, ledger.newGoal({ objective: 'Notifications', criteria }));

test('scenario 9: an unfinished task does not end the turn', () => {
  const { root, cleanup } = project();
  start(root);
  const out = stop(root);
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /c1 \[pending\] Model and view/);
  assert.strictEqual(ledger.loadGoal(root).session_id, 's1');
  cleanup();
});

test('scenario 10: a finished task ends the turn and the goal is archived as completed', () => {
  const { root, cleanup } = project();
  start(root);
  const g = ledger.loadGoal(root);
  ledger.setCriterion(g, 'c1', 'done', 'models/notify.py');
  ledger.setCriterion(g, 'c2', 'n/a', 'covered by c1 tests');
  ledger.saveGoal(root, g);
  assert.strictEqual(stop(root), null);
  assert.strictEqual(ledger.loadGoal(root), null);
  cleanup();
});

test('scenarios 7-8: a failing test keeps the criterion open and repeated errors ask for a new strategy', () => {
  const { root, cleanup } = project();
  start(root, ['Tests pass']);
  let g = ledger.loadGoal(root);
  ledger.setCriterion(g, 'c1', 'failed', '2 failures in test_notify');
  ledger.saveGoal(root, g);
  for (let i = 0; i < 3; i++) {
    handle({ hook_event_name: 'PostToolUseFailure', session_id: 's1', cwd: root, tool_name: 'Bash', error: `Exit code 1\nAssertionError at line ${40 + i}` });
  }
  g = ledger.loadGoal(root);
  assert.strictEqual(Object.values(g.failures)[0].count, 3);
  const out = stop(root);
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /c1 \[failed\]/);
  assert.match(out.reason, /change strategy/);
  cleanup();
});

test('scenario 11: no progress across stops ends with one explanation turn, then stops', () => {
  const { root, cleanup } = project();
  start(root);
  const outs = [stop(root), stop(root, { stop_hook_active: true }), stop(root, { stop_hook_active: true }), stop(root, { stop_hook_active: true })];
  assert.deepStrictEqual(outs.slice(0, 3).map((o) => o.decision), ['block', 'block', 'block']);
  assert.match(outs[3].reason, /Automatic continuation stops here/);
  assert.strictEqual(stop(root, { stop_hook_active: true }), null);
  assert.strictEqual(ledger.loadGoal(root), null);
  cleanup();
});

test('progress resets the stagnation counter', () => {
  const { root, cleanup } = project();
  start(root, ['a', 'b', 'c', 'd']);
  for (const id of ['c1', 'c2', 'c3']) {
    stop(root);
    stop(root);
    const g = ledger.loadGoal(root);
    ledger.setCriterion(g, id, 'done', 'ok');
    ledger.saveGoal(root, g);
  }
  assert.strictEqual(stop(root).decision, 'block');
  assert.strictEqual(ledger.loadGoal(root).stop.no_progress, 0);
  cleanup();
});

test('a recorded human blocker lets the turn end once', () => {
  const { root, cleanup } = project();
  start(root);
  const g = ledger.loadGoal(root);
  g.blocker = { needs: 'user', question: 'Drop the legacy table?' };
  ledger.saveGoal(root, g);
  assert.strictEqual(stop(root), null);
  assert.strictEqual(ledger.loadGoal(root).blocker, null);
  assert.strictEqual(stop(root).decision, 'block');
  cleanup();
});

test('the continuation budget and the time budget stop the loop', () => {
  const { root, cleanup } = project();
  start(root);
  const g = ledger.loadGoal(root);
  g.stop.continuations = 20;
  ledger.saveGoal(root, g);
  assert.match(stop(root).reason, /20 automatic continuations/);
  const g2 = ledger.newGoal({ objective: 'x', criteria: ['y'], maxMinutes: 1 });
  g2.created_at = new Date(Date.now() - 5 * 60000).toISOString();
  ledger.saveGoal(root, g2);
  assert.match(stop(root).reason, /time budget/);
  cleanup();
});

test('a goal of another session is ignored; background work lets the turn end', () => {
  const { root, cleanup } = project();
  start(root);
  stop(root);
  assert.strictEqual(stop(root, { session_id: 's2' }), null);
  assert.strictEqual(stop(root, { background_tasks: [{ id: 'b1', status: 'running' }] }), null);
  cleanup();
});

test('conservative reminds once per goal; full-autonomy keeps blocking', () => {
  const { root, cleanup } = project();
  saveProfile('conservative');
  start(root);
  assert.strictEqual(stop(root).decision, 'block');
  assert.strictEqual(stop(root), null);
  saveProfile('full-autonomy');
  start(root, ['other']);
  ledger.saveGoal(root, Object.assign(ledger.loadGoal(root), {}));
  assert.strictEqual(stop(root).decision, 'block');
  cleanup();
});

test('trivial question at the end of a turn is nudged once, not in conservative', () => {
  const { root, cleanup } = project();
  const msg = 'Corregí el import. ¿Quieres que ejecute los tests?';
  assert.strictEqual(stop(root, { last_assistant_message: msg }).decision, 'block');
  assert.strictEqual(stop(root, { last_assistant_message: msg, stop_hook_active: true }), null);
  assert.strictEqual(stop(root, { last_assistant_message: '¿Quieres que borre la base de datos de pruebas?' }), null);
  saveProfile('conservative');
  assert.strictEqual(stop(root, { last_assistant_message: msg }), null);
  cleanup();
});

test('an active oap-browser run is enforced through its evidence, read-only', () => {
  const { root, cleanup } = project();
  writeRun(root, { evidence: [{ kind: 'local_checks', status: 'pass' }] });
  const out = stop(root);
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /missing evidence commit, push, remote_build/);
  assert.strictEqual(ledger.loadGoal(root).kind, 'run');
  // The run closes: its ledger closes with it.
  writeRun(root, { closed: true });
  assert.strictEqual(stop(root), null);
  assert.strictEqual(ledger.loadGoal(root), null);
  // A blocked run waits for the user.
  writeRun(root, { state: 'BLOCKED' });
  assert.strictEqual(stop(root), null);
  cleanup();
});

test('AskUserQuestion: trivial ones are denied with a reason, real ones pass, never allowed', () => {
  const { root, cleanup } = project();
  const ask = (questions) => handle({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: root, tool_name: 'AskUserQuestion', tool_input: { questions } });
  const trivial = ask([{ question: '¿Quieres que continúe con los tests?', options: [{ label: 'Sí' }, { label: 'No' }] }]);
  assert.strictEqual(trivial.hookSpecificOutput.permissionDecision, 'deny');
  assert.strictEqual(ask([{ question: '¿Qué tarifa se aplica a los clientes mayoristas?', options: [{ label: 'A' }, { label: 'B' }] }]), null);
  saveProfile('conservative');
  assert.strictEqual(ask([{ question: '¿Quieres que continúe?', options: [{ label: 'Sí' }] }]), null);
  cleanup();
});

test('scenario 11b: an error loop between stops stalls after the change-strategy warning', () => {
  const { root, cleanup } = project();
  start(root, ['Tests pass']);
  const fail = () => handle({ hook_event_name: 'PostToolUseFailure', session_id: 's1', cwd: root, tool_name: 'Bash', error: 'Exit code 1\nModuleNotFoundError: No module named foo' });
  const outs = [];
  for (let i = 0; i < 4; i++) {
    fail();
    outs.push(stop(root, { stop_hook_active: i > 0 }));
    // Some ledger activity between stops, so only the repeated error can stall it.
    const g = ledger.loadGoal(root);
    ledger.saveGoal(root, g);
  }
  assert.match(outs[2].reason, /change strategy/);
  assert.match(outs[3].reason, /same error keeps repeating/);
  cleanup();
});

test('failure signatures skip the "Exit code" header and normalise values', () => {
  assert.strictEqual(ledger.failureSignature('Exit code 2\nls: cannot access \'/x/y/z\': No such file or directory'), 'ls: cannot access <v>: no such file or directory');
  assert.strictEqual(ledger.failureSignature('Exit code 1'), 'exit code <n>');
  assert.notStrictEqual(ledger.failureSignature('Exit code 1\nError A'), ledger.failureSignature('Exit code 1\nError B'));
});

test('a goal idle for more than a day is archived, not adopted', () => {
  const { root, cleanup } = project();
  start(root);
  const g = ledger.loadGoal(root);
  g.updated_at = new Date(Date.now() - 30 * 3600 * 1000).toISOString();
  ledger.saveGoal(root, g, { touch: false });
  assert.strictEqual(stop(root), null);
  assert.strictEqual(ledger.loadGoal(root), null);
  cleanup();
});

test('an oap-browser run is found from a subfolder of the repo', () => {
  const { root, cleanup } = project();
  require('fs').rmSync(require('path').join(root, '.oap', 'oap-autonomy'), { recursive: true });
  writeRun(root, {});
  const sub = require('path').join(root, 'addons', 'mod');
  require('fs').mkdirSync(sub, { recursive: true });
  assert.strictEqual(stop(sub).decision, 'block');
  cleanup();
});

test('switched off: no guidance, no continuity, no question handling; the human gate stays', () => {
  const { root, cleanup } = project();
  require('../scripts/lib/config').saveEnabled(false);
  start(root);
  assert.strictEqual(stop(root), null);
  assert.strictEqual(stop(root, { last_assistant_message: '¿Quieres que ejecute los tests?' }), null);
  assert.strictEqual(handle({ hook_event_name: 'SessionStart', cwd: root, source: 'startup' }), null);
  assert.strictEqual(handle({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '¿Sigo?' }] } }), null);
  const gate = handle({ hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Bash', tool_input: { command: 'git reset --hard' } });
  assert.strictEqual(gate.hookSpecificOutput.permissionDecision, 'ask');
  require('../scripts/lib/config').saveEnabled(true, { root, project: true });
  assert.strictEqual(stop(root).decision, 'block');
  cleanup();
});
