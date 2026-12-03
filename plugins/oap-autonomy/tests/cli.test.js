'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { project } = require('./helpers');

const CLI = path.join(__dirname, '..', 'scripts', 'autonomy.js');
const HOOK = path.join(__dirname, '..', 'scripts', 'hook.js');

/**
 * Run the CLI in a project.
 * @param {string} root - project root
 * @param {string[]} args - arguments
 * @returns {{code: number, out: string, err: string}} result
 */
function cli(root, args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--dir', root], { encoding: 'utf8', env: { ...process.env, OAP_MEMORY_CLI: '', CLAUDE_CONFIG_DIR: root } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('goal lifecycle through the CLI', () => {
  const { root, cleanup } = project();
  assert.strictEqual(cli(root, ['goal', 'start', '--objective', 'X']).code, 1);
  assert.strictEqual(cli(root, ['goal', 'start', '--objective', 'X', '--criterion', 'a', '--criterion', 'b']).code, 0);
  assert.strictEqual(cli(root, ['goal', 'start', '--objective', 'Y', '--criterion', 'a']).code, 1);
  assert.match(cli(root, ['goal', 'check', 'c1', '--status', 'done']).err, /needs --evidence/);
  assert.strictEqual(cli(root, ['goal', 'check', 'c1', '--status', 'done', '--evidence', 'file.py']).code, 0);
  assert.strictEqual(cli(root, ['goal', 'assume', 'UTC', 'dates']).code, 0);
  assert.strictEqual(cli(root, ['goal', 'decision', '--text', 'Use mail.activity', '--category', '2', '--why', 'standard']).code, 0);
  assert.match(cli(root, ['goal', 'close', '--status', 'completed']).err, /open criteria c2/);
  assert.match(cli(root, ['goal', 'show']).out, /Assumption 1: UTC dates/);
  assert.strictEqual(cli(root, ['goal', 'close', '--status', 'abandoned', '--note', 'scope changed']).code, 0);
  assert.match(cli(root, ['status']).out, /No open goal/);
  cleanup();
});

test('decide and explain work without oap-memory (scenario 12)', () => {
  const { root, cleanup } = project();
  const r = cli(root, ['decide', '--about', 'mail templates', '--reversibility', 'easy', '--confidence', '0.8']);
  assert.strictEqual(r.code, 0);
  assert.match(r.out, /Category 1/);
  assert.match(cli(root, ['decide', '--json', '{"data":"production","production":true}']).out, /Category 5/);
  assert.match(cli(root, ['explain']).out, /medium risk/);
  cleanup();
});

test('profile set is a user action: the CLI saves it, the hook asks before Claude runs it', () => {
  const { root, cleanup } = project();
  const ev = { hook_event_name: 'PreToolUse', cwd: root, tool_name: 'Bash', tool_input: { command: `node "${CLI}" profile set full-autonomy` } };
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(ev), encoding: 'utf8' });
  assert.strictEqual(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask');
  assert.strictEqual(cli(root, ['profile', 'set', 'full-autonomy']).code, 0);
  assert.strictEqual(cli(root, ['profile']).out.trim(), 'full-autonomy');
  assert.strictEqual(cli(root, ['profile', 'set', 'yolo']).code, 1);
  cleanup();
});

test('the hook process never breaks on bad input', () => {
  for (const input of ['', 'not json', '{"hook_event_name":"Stop"}']) {
    const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', cwd: require('os').tmpdir() });
    assert.strictEqual(r.status, 0);
  }
});
