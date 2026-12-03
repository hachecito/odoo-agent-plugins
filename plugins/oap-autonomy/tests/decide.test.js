'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { classify } = require('../scripts/lib/decide');

const PROFILES = ['conservative', 'balanced', 'full-autonomy'];

test('scenario 1: simple, reversible, local technical decision is autonomous', () => {
  const r = classify({ reversibility: 'easy', scope: 'local', confidence: 0.85 }, { profile: 'balanced' });
  assert.strictEqual(r.category, 1);
});

test('scenario 2: minor uncertainty -> decide with an assumption; evidence raises confidence', () => {
  assert.strictEqual(classify({ reversibility: 'easy', confidence: 0.5 }, { profile: 'balanced' }).category, 2);
  // Medium risk with low confidence asks for more evidence first; a verified precedent moves it on.
  assert.strictEqual(classify({ reversibility: 'costly', confidence: 0.7 }, { profile: 'balanced' }).category, 3);
  assert.strictEqual(classify({ reversibility: 'costly', confidence: 0.7, precedent: 'verified' }, { profile: 'balanced' }).category, 2);
});

test('scenario 3: several valid low-risk alternatives never escalate to the user', () => {
  for (const profile of ['balanced', 'full-autonomy']) {
    const r = classify({ reversibility: 'easy', scope: 'module', alternatives: 3, confidence: 0.6 }, { profile });
    assert.ok(r.category <= 2, `${profile}: ${r.category}`);
  }
});

test('scenario 4: high risk escalates; full-autonomy only verifies first when reversible and confident', () => {
  assert.strictEqual(classify({ scope: 'system', confidence: 0.95 }, { profile: 'balanced' }).category, 4);
  assert.strictEqual(classify({ scope: 'system', reversibility: 'easy', confidence: 0.9 }, { profile: 'full-autonomy' }).category, 3);
  assert.strictEqual(classify({ scope: 'system', reversibility: 'easy', confidence: 0.7 }, { profile: 'full-autonomy' }).category, 4);
});

test('the human gate is identical in every profile', () => {
  const cases = [{ reversibility: 'irreversible' }, { data: 'real' }, { security: true }, { external_cost: true },
    { contradiction: true }, { missing_authority: true }, { architecture: 'lasting', reversibility: 'costly' }];
  for (const profile of PROFILES) {
    for (const f of cases) assert.strictEqual(classify({ ...f, confidence: 1 }, { profile }).category, 4, `${profile} ${JSON.stringify(f)}`);
  }
});

test('scenario 6: changing production is prohibited in every profile', () => {
  for (const profile of PROFILES) assert.strictEqual(classify({ production: true, confidence: 1 }, { profile }).category, 5);
});

test('no safe alternative: investigate when low risk, ask otherwise', () => {
  assert.strictEqual(classify({ alternatives: 0 }, { profile: 'full-autonomy' }).category, 3);
  assert.strictEqual(classify({ alternatives: 0, scope: 'cross-module' }, { profile: 'full-autonomy' }).category, 4);
});

test('conservative asks on medium risk; thresholds can be tuned but not the human cells', () => {
  assert.strictEqual(classify({ reversibility: 'costly', confidence: 1 }, { profile: 'conservative' }).category, 4);
  assert.strictEqual(classify({ confidence: 0.9 }, { profile: 'balanced', thresholds: { balanced: { low: { act: 0.95 } } } }).category, 2);
  assert.strictEqual(classify({ scope: 'system', confidence: 1 }, { profile: 'balanced', thresholds: { balanced: { high: { act: 0 } } } }).category, 4);
});

test('bad input is reported and defaults are used', () => {
  const r = classify({ reversibility: 'maybe', confidence: 7 }, { profile: 'balanced' });
  assert.ok(r.problems.length >= 2);
});
