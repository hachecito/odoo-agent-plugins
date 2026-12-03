'use strict';
// Goal ledger (.oap/oap-autonomy/goal.json): objective, acceptance criteria, assumptions, decisions, blocker and
// failure signatures of the task in progress. It is task state, not memory: it is archived when the goal closes.
const fs = require('fs');
const path = require('path');
const { writeFileAtomic, readFileStable } = require('./fsatomic');
const { PLUGIN_DIR, ensureExcluded } = require('./config');

const CRITERION_STATUS = ['pending', 'done', 'failed', 'n/a'];
const NEEDS = ['user', 'credentials', 'external'];
const CLOSE_STATUS = ['completed', 'abandoned', 'stalled'];

/**
 * Goal file of a project.
 * @param {string} root - project root
 * @returns {string} absolute path
 */
function goalPath(root) {
  return path.join(root, PLUGIN_DIR, 'goal.json');
}

/**
 * Load the open goal, or null.
 * @param {string} root - project root
 * @returns {object|null} goal
 */
function loadGoal(root) {
  try {
    return readFileStable(goalPath(root), JSON.parse);
  } catch {
    return null;
  }
}

/**
 * Save a goal, stamping updated_at (any write counts as progress for the stop hook).
 * @param {string} root - project root
 * @param {object} goal - goal
 * @param {{touch?: boolean}} [opts] - touch: false keeps updated_at (hook bookkeeping only)
 */
function saveGoal(root, goal, opts = {}) {
  if (opts.touch !== false) goal.updated_at = new Date().toISOString();
  const first = !fs.existsSync(path.dirname(goalPath(root)));
  writeFileAtomic(goalPath(root), `${JSON.stringify(goal, null, 2)}\n`);
  if (first) ensureExcluded(root);
}

/**
 * Create a goal. The session that first stops with it open claims it (session_id).
 * @param {{objective: string, criteria?: string[], maxMinutes?: number}} input - objective and criteria
 * @returns {object} goal
 */
function newGoal(input) {
  const now = new Date().toISOString();
  return {
    version: 1,
    objective: String(input.objective || '').trim(),
    status: 'active',
    session_id: null,
    created_at: now,
    updated_at: now,
    max_minutes: input.maxMinutes || null,
    criteria: (input.criteria || []).map((text, i) => ({ id: `c${i + 1}`, text: String(text).trim(), status: 'pending', evidence: '' })),
    assumptions: [],
    decisions: [],
    blocker: null,
    failures: {},
    stop: { continuations: 0, no_progress: 0, last_fingerprint: null, reminded: false },
  };
}

/**
 * Add a criterion.
 * @param {object} goal - goal
 * @param {string} text - criterion
 * @returns {object} the new criterion
 */
function addCriterion(goal, text) {
  const n = goal.criteria.reduce((max, c) => Math.max(max, Number(String(c.id).slice(1)) || 0), 0) + 1;
  const c = { id: `c${n}`, text: String(text).trim(), status: 'pending', evidence: '' };
  goal.criteria.push(c);
  return c;
}

/**
 * Change a criterion's status. "n/a" and "done" need evidence: a criterion is never dropped silently.
 * @param {object} goal - goal
 * @param {string} id - criterion id
 * @param {string} status - pending | done | failed | n/a
 * @param {string} evidence - proof or reason
 * @returns {object} the criterion
 */
function setCriterion(goal, id, status, evidence) {
  const c = goal.criteria.find((x) => x.id === id);
  if (!c) throw new Error(`No criterion ${id}. Criteria: ${goal.criteria.map((x) => x.id).join(', ') || 'none'}`);
  if (!CRITERION_STATUS.includes(status)) throw new Error(`Status must be one of ${CRITERION_STATUS.join(', ')}`);
  if (['done', 'n/a'].includes(status) && !String(evidence || '').trim()) {
    throw new Error(`"${status}" needs --evidence (what proves it, or why it does not apply).`);
  }
  Object.assign(c, { status, evidence: String(evidence || '').trim(), at: new Date().toISOString() });
  return c;
}

/**
 * Criteria still open (pending or failed).
 * @param {object} goal - goal
 * @returns {object[]} open criteria
 */
function openCriteria(goal) {
  return (goal.criteria || []).filter((c) => c.status === 'pending' || c.status === 'failed');
}

/**
 * Normalize an error text into a signature: no paths, numbers, hex ids or quoted values.
 * @param {string} text - error text
 * @returns {string} signature (max 160 chars)
 */
function failureSignature(text) {
  // Claude Code starts Bash errors with "Exit code N": the first other line says what failed.
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  return (lines.find((l) => !/^exit code -?\d+$/i.test(l.trim())) || lines[0])?.toLowerCase()
    .replace(/[a-z]:[\\/][^\s'"]*|\/[^\s'"]*\/[^\s'"]*/gi, '<path>')
    .replace(/0x[0-9a-f]+|\b[0-9a-f]{7,}\b/g, '<id>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .replace(/(["'`]).*?\1/g, '<v>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160) || '';
}

/**
 * Count a failure in the goal.
 * @param {object} goal - goal
 * @param {string} tool - tool name
 * @param {string} text - error text
 * @returns {{sig: string, count: number}|null} signature and count, or null for an empty error
 */
function recordFailure(goal, tool, text) {
  const sig = failureSignature(text);
  if (!sig) return null;
  const key = `${tool}: ${sig}`;
  const entry = goal.failures[key] || { count: 0, first: new Date().toISOString() };
  entry.count += 1;
  entry.last = new Date().toISOString();
  goal.failures[key] = entry;
  goal.last_failure = key;
  return { sig: key, count: entry.count };
}

/**
 * Archive a closed goal into .oap/oap-autonomy/goals/ and remove goal.json.
 * @param {string} root - project root
 * @param {object} goal - goal
 * @param {string} status - completed | abandoned | stalled
 * @param {string} [note] - closing note
 * @returns {string} archive file
 */
function archiveGoal(root, goal, status, note) {
  if (!CLOSE_STATUS.includes(status)) throw new Error(`Status must be one of ${CLOSE_STATUS.join(', ')}`);
  goal.status = status;
  goal.closed_at = new Date().toISOString();
  if (note) goal.close_note = note;
  const slug = goal.objective.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 40) || 'goal';
  const dir = path.join(path.dirname(goalPath(root)), 'goals');
  const file = path.join(dir, `${goal.closed_at.slice(0, 19).replace(/[-:T]/g, '')}-${slug}.json`);
  writeFileAtomic(file, `${JSON.stringify(goal, null, 2)}\n`);
  fs.rmSync(goalPath(root), { force: true });
  return file;
}

/**
 * One-paragraph summary of a goal (session start and status).
 * @param {object} goal - goal
 * @returns {string} summary
 */
function summarize(goal) {
  const open = openCriteria(goal);
  const lines = [`Goal: ${goal.objective} (${goal.status}).`];
  if (goal.criteria.length) {
    lines.push(`Criteria ${goal.criteria.length - open.length}/${goal.criteria.length} met.`);
    for (const c of open) lines.push(`- ${c.id} [${c.status}] ${c.text}`);
  } else {
    lines.push('No acceptance criteria yet: add them with goal add.');
  }
  if (goal.blocker) lines.push(`Waiting on ${goal.blocker.needs}: ${goal.blocker.question}`);
  if (goal.assumptions.length) lines.push(`Assumptions recorded: ${goal.assumptions.length}.`);
  return lines.join('\n');
}

module.exports = {
  CRITERION_STATUS, NEEDS, CLOSE_STATUS, goalPath, loadGoal, saveGoal, newGoal, addCriterion, setCriterion, openCriteria,
  failureSignature, recordFailure, archiveGoal, summarize,
};
