'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { project } = require('./helpers');
const { loadConfig, saveProfile, globalConfigPath, projectConfigPath } = require('../scripts/lib/config');

test('defaults: balanced, continuity on, human gate on ask', () => {
  const { root, cleanup } = project();
  const { config, problems } = loadConfig(root);
  assert.strictEqual(config.profile, 'balanced');
  assert.strictEqual(config.continuity.enabled, true);
  assert.strictEqual(config.safety.destructive, 'ask');
  assert.deepStrictEqual(problems, []);
  cleanup();
});

test('the repo file overrides the global one', () => {
  const { root, cleanup } = project();
  saveProfile('full-autonomy');
  saveProfile('conservative', { root, project: true });
  assert.strictEqual(loadConfig(root).config.profile, 'conservative');
  fs.rmSync(projectConfigPath(root));
  assert.strictEqual(loadConfig(root).config.profile, 'full-autonomy');
  cleanup();
});

test('a looser or broken config falls back to the defaults and says why', () => {
  const { root, cleanup } = project();
  fs.mkdirSync(path.dirname(globalConfigPath()), { recursive: true });
  fs.writeFileSync(globalConfigPath(), JSON.stringify({ profile: 'full-autonomy', safety: { destructive: 'allow' } }));
  let r = loadConfig(root);
  assert.strictEqual(r.config.profile, 'balanced');
  assert.ok(r.problems.some((p) => /safety.destructive/.test(p)));
  fs.writeFileSync(globalConfigPath(), '{ broken');
  r = loadConfig(root);
  assert.strictEqual(r.config.profile, 'balanced');
  assert.ok(r.problems.length);
  assert.throws(() => saveProfile('yolo'), /Unknown profile/);
  cleanup();
});

test('writing goal or project config excludes .oap/ from git; root is found from subfolders', () => {
  const { root, cleanup } = project();
  fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true });
  fs.rmSync(path.join(root, '.oap'), { recursive: true });
  const ledger = require('../scripts/lib/ledger');
  ledger.saveGoal(root, ledger.newGoal({ objective: 'x', criteria: ['y'] }));
  assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.oap\/$/m);
  const { findProjectRoot } = require('../scripts/lib/config');
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  assert.strictEqual(findProjectRoot(path.join(root, 'a', 'b'), { git: false }), root);
  cleanup();
});
