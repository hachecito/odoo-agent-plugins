'use strict';
// Decision engine: ordered gates plus a per-profile matrix. Predictable and explainable on purpose: every result says
// which rule decided it. Gates 1-2 (prohibited, human required) are the same in every profile and not configurable.

const REVERSIBILITY = ['trivial', 'easy', 'costly', 'irreversible'];
const SCOPE = ['local', 'module', 'cross-module', 'system'];
const DATA = ['none', 'test', 'real', 'production'];
const ARCHITECTURE = ['none', 'local', 'lasting'];
const PRECEDENT = ['none', 'observed', 'verified'];
const PRECEDENT_BONUS = { none: 0, observed: 0.05, verified: 0.15 };
const RISK = ['low', 'medium', 'high'];

const CATEGORIES = {
  1: { label: 'autonomous', action: 'Decide and continue. Nothing to record.' },
  2: { label: 'autonomous-with-assumption', action: 'Decide, record the assumption (autonomy.js goal assume "...") and continue.' },
  3: { label: 'needs-check', action: 'Gather more evidence (code, docs, memory) or consult the advisor agent, then classify again. If it stays here, treat it as category 4.' },
  4: { label: 'human-required', action: 'Stop and ask the user: the decision, the options with their consequences, your recommendation and why you cannot decide alone. Record it with autonomy.js goal block --needs user.' },
  5: { label: 'prohibited', action: 'Do not do it. Tell the user what was blocked and why.' },
};

// Matrix per profile and risk level: "human" means category 4. act -> 1, assume -> 2, check (with max_reversibility)
// -> 3; below the lowest threshold low/medium give 3 and high gives 4. An act/assume of 2 is never reached.
const MATRIX = {
  conservative: { low: { act: 0.8, assume: 0.6 }, medium: 'human', high: 'human' },
  balanced: { low: { act: 0.6, assume: 0 }, medium: { act: 2, assume: 0.8 }, high: 'human' },
  'full-autonomy': {
    low: { act: 0.6, assume: 0 },
    medium: { act: 2, assume: 0.6 },
    high: { act: 2, assume: 2, check: 0.85, max_reversibility: 'easy' },
  },
};

/**
 * Normalize and validate the decision factors.
 * @param {object} f - raw factors
 * @returns {{factors: object, problems: string[]}} normalized factors and input problems
 */
function normalize(f = {}) {
  const problems = [];
  const pick = (key, list, def) => {
    if (f[key] === undefined || f[key] === null || f[key] === '') return def;
    if (!list.includes(f[key])) problems.push(`${key} must be one of ${list.join(', ')}.`);
    return list.includes(f[key]) ? f[key] : def;
  };
  const bool = (key) => f[key] === true || f[key] === 'true';
  const confidence = f.confidence === undefined ? 0.5 : Number(f.confidence);
  if (!(confidence >= 0 && confidence <= 1)) problems.push('confidence must be a number between 0 and 1.');
  const alternatives = f.alternatives === undefined || f.alternatives === null ? null : Number(f.alternatives);
  if (alternatives !== null && !(Number.isInteger(alternatives) && alternatives >= 0)) problems.push('alternatives must be an integer >= 0.');
  return {
    factors: {
      reversibility: pick('reversibility', REVERSIBILITY, 'easy'),
      scope: pick('scope', SCOPE, 'local'),
      data: pick('data', DATA, 'none'),
      architecture: pick('architecture', ARCHITECTURE, 'none'),
      precedent: pick('precedent', PRECEDENT, 'none'),
      production: bool('production'),
      prohibited: bool('prohibited'),
      security: bool('security'),
      external_cost: bool('external_cost'),
      contradiction: bool('contradiction'),
      missing_authority: bool('missing_authority'),
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.5,
      alternatives: Number.isInteger(alternatives) ? alternatives : null,
    },
    problems,
  };
}

/**
 * Risk level: the worst of reversibility, scope and architecture.
 * @param {object} f - normalized factors
 * @returns {string} low | medium | high
 */
function riskLevel(f) {
  const levels = [
    { trivial: 0, easy: 0, costly: 1, irreversible: 2 }[f.reversibility],
    { local: 0, module: 0, 'cross-module': 1, system: 2 }[f.scope],
    { none: 0, local: 0, lasting: 2 }[f.architecture],
    { none: 0, test: 0, real: 2, production: 2 }[f.data],
  ];
  return RISK[Math.max(...levels)];
}

/**
 * Build a result object.
 * @param {number} category - 1..5
 * @param {string[]} reasons - why
 * @param {object} extra - risk, confidence, profile
 * @returns {object} decision
 */
function result(category, reasons, extra) {
  return { category, ...CATEGORIES[category], reasons, ...extra };
}

/**
 * Classify a decision.
 * @param {object} rawFactors - factors (see normalize)
 * @param {{profile: string, thresholds?: object}} opts - active profile and optional threshold overrides
 * @returns {object} {category, label, action, reasons, risk, confidence, profile, problems}
 */
function classify(rawFactors, opts = {}) {
  const profile = MATRIX[opts.profile] ? opts.profile : 'balanced';
  const { factors: f, problems } = normalize(rawFactors);
  const confidence = Math.min(1, f.confidence + PRECEDENT_BONUS[f.precedent]);
  const risk = riskLevel(f);
  const extra = { risk, confidence: Math.round(confidence * 100) / 100, profile, problems };

  // Gate 1: prohibited in every profile.
  if (f.prohibited) return result(5, ['The action is forbidden by a safety rule.'], extra);
  if (f.production) return result(5, ['The action changes production.'], extra);

  // Gate 2: a human decides, in every profile.
  const human = [];
  if (f.reversibility === 'irreversible') human.push('It cannot be undone.');
  if (f.data === 'real' || f.data === 'production') human.push(`It touches ${f.data} data.`);
  if (f.security) human.push('It changes security, permissions or credentials.');
  if (f.external_cost) human.push('It has external or economic consequences.');
  if (f.contradiction) human.push('The requirements contradict each other.');
  if (f.missing_authority) human.push('Credentials or authorization are missing.');
  if (f.architecture === 'lasting' && ['costly', 'irreversible'].includes(f.reversibility)) {
    human.push('It is a lasting architectural choice that is costly to revert.');
  }
  if (human.length) return result(4, human, extra);

  // No safe alternative found.
  if (f.alternatives === 0) {
    return risk === 'low'
      ? result(3, ['No safe alternative found yet: look for one before acting.'], extra)
      : result(4, ['No safe alternative and the risk is not low.'], extra);
  }

  // Gate 3: the profile matrix.
  const cell = { ...(MATRIX[profile][risk] === 'human' ? {} : MATRIX[profile][risk]), ...((opts.thresholds || {})[profile] || {})[risk] };
  if (MATRIX[profile][risk] === 'human') return result(4, [`Risk ${risk}: the ${profile} profile asks the user.`], extra);
  const why = `Risk ${risk}, confidence ${extra.confidence} (${profile}).`;
  if (confidence >= cell.act) return result(1, [why], extra);
  if (confidence >= cell.assume) return result(2, [why, 'Reasonable but not certain: document the assumption.'], extra);
  if (cell.check !== undefined) {
    const revOk = REVERSIBILITY.indexOf(f.reversibility) <= REVERSIBILITY.indexOf(cell.max_reversibility || 'easy');
    return confidence >= cell.check && revOk
      ? result(3, [why, 'High risk but reversible: verify before acting.'], extra)
      : result(4, [why, 'High risk without enough confidence or reversibility.'], extra);
  }
  return risk === 'high'
    ? result(4, [why], extra)
    : result(3, [why, 'Confidence too low to act: investigate first.'], extra);
}

/**
 * Human-readable summary of a profile's matrix (for "explain").
 * @param {string} profile - profile name
 * @returns {string[]} lines
 */
function describeProfile(profile) {
  const m = MATRIX[profile];
  if (!m) return [];
  const cell = (c) => {
    if (c === 'human') return 'ask the user';
    const parts = [];
    if (c.act <= 1) parts.push(`confidence >= ${c.act}: decide`);
    if (c.assume <= 1) parts.push(`>= ${c.assume}: decide with assumption`);
    if (c.check !== undefined) parts.push(`>= ${c.check} and reversible: verify first`);
    parts.push('otherwise: ' + (c.check !== undefined ? 'ask the user' : 'investigate'));
    return parts.join('; ');
  };
  return RISK.map((r) => `${r} risk: ${cell(m[r])}`);
}

module.exports = { classify, normalize, riskLevel, describeProfile, CATEGORIES, MATRIX, REVERSIBILITY, SCOPE, DATA, ARCHITECTURE, PRECEDENT };
