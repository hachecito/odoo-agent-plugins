'use strict';
// Reminders in a repo linked to a vault, with no plugin task running.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { decide, FAILURE_HINT_EVERY_MS } = require('../scripts/lib/memory-hook');
const { noteSave, TURNS, TOOLS, EVERY_MS } = require('../scripts/lib/reminder');
const { startSession } = require('../scripts/lib/session');

const HOOK = path.join(__dirname, '..', 'scripts', 'memory-hook.js');
const CLI = path.join(__dirname, '..', 'scripts', 'knowledge.js');
const T0 = 1_800_000_000_000;

/** Repo linked to a vault, and a function that sends it hook events. */
function linked(config = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oap-remind-'));
  const [root, home, vault] = ['repo', 'home', 'vault'].map((d) => path.join(base, d));
  for (const d of [path.join(root, '.oap', 'oap-memory'), path.join(home, '.oap', 'oap-memory'), vault]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(home, '.oap', 'oap-memory', 'config.json'), JSON.stringify({ vault }));
  fs.writeFileSync(path.join(root, '.oap', 'oap-memory', 'config.json'), JSON.stringify({ project: 'demo', ...config }));
  const send = (name, now, over = {}) => decide({ hook_event_name: name, session_id: 's1', cwd: root, ...over }, { findRoot: () => root, now, env: { OAP_HOME: home } });
  return { base, root, home, vault, stop: (now, over) => send('Stop', now, over), failure: (now, over) => send('PostToolUseFailure', now, over) };
}

/** Send n quiet Stop events; each must stay silent. */
function quiet(m, n, now) {
  for (let i = 0; i < n; i++) assert.strictEqual(m.stop(now + i), null, `stop ${i + 1}`);
}

test('stop: asks after a few answers, not after the first, and not again until there is new work and time has passed', () => {
  const m = linked();
  quiet(m, TURNS - 1, T0);
  const r = m.stop(T0 + 10);
  assert.strictEqual(r.decision, 'block');
  assert.match(r.reason, /decided or ruled out, a client requirement/);
  assert.strictEqual(m.stop(T0 + 11, { stop_hook_active: true }), null);
  quiet(m, TURNS + 2, T0 + 20);
  assert.strictEqual(m.stop(T0 + 10 + EVERY_MS).decision, 'block');
  assert.strictEqual(m.stop(T0 + 11 + 2 * EVERY_MS), null, 'time alone is not enough');
});

test('stop: one long answer or a failure is enough work; each conversation counts on its own', () => {
  const m = linked();
  const transcript = path.join(m.base, 't.jsonl');
  const call = '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}\n';
  // A new transcript already holds a lot of setup: size is not work.
  fs.writeFileSync(transcript, `${'x'.repeat(400 * 1024)}\n${call.repeat(TOOLS - 1)}`);
  assert.strictEqual(m.stop(T0, { transcript_path: transcript }), null);
  fs.appendFileSync(transcript, call);
  assert.strictEqual(m.stop(T0 + 1, { transcript_path: transcript }).decision, 'block', 'calls add up across answers');
  assert.strictEqual(m.stop(T0, { session_id: 's2' }), null);
  const f = linked();
  assert.match(f.failure(T0).hookSpecificOutput.additionalContext, /oap-memory:save/);
  assert.strictEqual(f.failure(T0 + 1), null);
  assert.strictEqual(f.stop(T0 + 2).decision, 'block');
  assert.ok(f.failure(T0 + FAILURE_HINT_EVERY_MS));
  assert.strictEqual(f.failure(T0 + 3 * FAILURE_HINT_EVERY_MS, { agent_id: 'a' }), null);
});

test('stop: saving starts the count again; plan mode and background work postpone it', () => {
  const m = linked();
  quiet(m, TURNS - 1, T0);
  noteSave(m.root, T0 + 5);
  assert.strictEqual(m.stop(T0 + 6), null);
  quiet(m, TURNS - 1, T0 + 7);
  // Saved within the very first answer of a conversation: nothing to ask, although it took many calls.
  const first = linked();
  const transcript = path.join(first.base, 't.jsonl');
  fs.writeFileSync(transcript, '{"type":"tool_use"}\n'.repeat(TOOLS * 2));
  noteSave(first.root, Date.now() + 1000);
  assert.strictEqual(first.stop(Date.now() + 2000, { transcript_path: transcript }), null);
  const p = linked();
  quiet(p, TURNS - 1, T0);
  assert.strictEqual(p.stop(T0 + 5, { permission_mode: 'plan' }), null);
  assert.strictEqual(p.stop(T0 + 6, { background_tasks: [{ id: 'x' }] }), null);
  assert.strictEqual(p.stop(T0 + 7).decision, 'block');
});

test('silent when the repo is not linked, reminders are off or the vault is not there; a plugin task keeps its own rule', () => {
  const off = linked({ reminders: false });
  quiet(off, TURNS + 1, T0);
  assert.strictEqual(off.failure(T0), null);
  const gone = linked();
  fs.rmSync(gone.vault, { recursive: true });
  quiet(gone, TURNS + 1, T0);
  const plain = linked();
  fs.rmSync(path.join(plain.root, '.oap', 'oap-memory', 'config.json'));
  quiet(plain, TURNS + 1, T0);
  const task = linked();
  startSession(task.root, { source: 'oap-browser' }, T0);
  assert.match(task.stop(T0 + 1).reason, /Before finishing/);
});

test('hook script and CLI end to end: the third answer asks, unless something was saved before', () => {
  const run = (save) => {
    const m = linked();
    const env = { ...process.env, OAP_HOME: m.home };
    const stop = () => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'e2e', cwd: m.root }), encoding: 'utf8', env }).stdout;
    assert.strictEqual(stop() + stop(), '');
    if (save) {
      const add = spawnSync(process.execPath, [CLI, 'add', '--title', 'Nota', '--summary', 'Algo decidido', '--category', 'decisions', '--type', 'decision', '--keywords', 'decision', '--dir', m.root], { encoding: 'utf8', env });
      assert.strictEqual(add.status, 0, add.stderr);
    }
    return stop();
  };
  assert.strictEqual(JSON.parse(run(false)).decision, 'block');
  assert.strictEqual(run(true), '');
});
