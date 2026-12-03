'use strict';
// Optional integrations, read-only and best effort: the oap-browser run state (.oap/oap-browser/run.json, written by
// oap-browser's run-state.js) and the oap-memory CLI (knowledge.js). Neither plugin is required.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Mirrors oap-browser/scripts/lib/run.js (REQUIRED_EVIDENCE, closed states, 24 h staleness); a test keeps them in sync.
const RUN_REQUIRED_EVIDENCE = ['local_checks', 'commit', 'push', 'remote_build', 'logs_reviewed', 'remote_tests'];
const RUN_CLOSED_STATES = ['COMPLETED', 'FAILED'];
const RUN_STALE_HOURS = 24;
const MARKETPLACE = 'odoo-agent-plugins';

/**
 * Read the active oap-browser run of a project, if any.
 * @param {string} root - project root
 * @param {number} [nowMs] - current epoch ms
 * @returns {object|null} {state, started_at, missing, failed, skipped, blocked} or null when no run is active
 */
function readBrowserRun(root, nowMs = Date.now()) {
  let run;
  try {
    run = JSON.parse(fs.readFileSync(path.join(root, '.oap', 'oap-browser', 'run.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!run || run.closed || RUN_CLOSED_STATES.includes(run.state)) return null;
  const last = (run.history && run.history.length) ? run.history[run.history.length - 1].at : run.started_at;
  if (!(nowMs - Date.parse(last) < RUN_STALE_HOURS * 3600 * 1000)) return null;
  const latest = {};
  for (const e of run.evidence || []) latest[e.kind] = e;
  return {
    state: run.state,
    started_at: run.started_at,
    task: run.task || '',
    missing: RUN_REQUIRED_EVIDENCE.filter((k) => !latest[k]),
    failed: Object.values(latest).filter((e) => e.status === 'fail').map((e) => e.kind),
    skipped: Object.values(latest).filter((e) => e.status === 'skipped').map((e) => e.kind),
    blocked: run.state === 'BLOCKED',
    fingerprint: `${run.state}|${(run.evidence || []).length}|${(run.history || []).length}`,
  };
}

/**
 * Locate oap-memory's knowledge.js: OAP_MEMORY_CLI, marketplace install, or the sibling plugin folder.
 * @param {object} [env] - environment
 * @param {string} [here] - this script's folder
 * @returns {string|null} absolute path, or null when oap-memory is not installed
 */
function findMemoryCli(env = process.env, here = __dirname) {
  const candidates = [];
  if (env.OAP_MEMORY_CLI) candidates.push(env.OAP_MEMORY_CLI);
  try {
    const installed = JSON.parse(fs.readFileSync(path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'installed_plugins.json'), 'utf8'));
    for (const e of (installed.plugins || {})[`oap-memory@${MARKETPLACE}`] || []) {
      if (e.installPath) candidates.push(path.join(e.installPath, 'scripts', 'knowledge.js'));
    }
  } catch {
    // Not installed through the marketplace.
  }
  candidates.push(path.resolve(here, '..', '..', '..', 'oap-memory', 'scripts', 'knowledge.js'));
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

/**
 * Search oap-memory for precedents of a decision (decisions, architecture and general knowledge).
 * @param {string} text - what the decision is about
 * @param {{root: string, cli?: string|null, limit?: number}} opts - project root, CLI path, result limit
 * @returns {{available: boolean, output: string, precedent: string}} memory output and the precedent level found
 */
function searchPrecedents(text, opts) {
  const cli = opts.cli === undefined ? findMemoryCli() : opts.cli;
  if (!cli) return { available: false, output: '', precedent: 'none' };
  const res = spawnSync(process.execPath, [cli, 'search', text, '--limit', String(opts.limit || 3), '--max-chars', '1500', '--dir', opts.root],
    { encoding: 'utf8', timeout: 30000 });
  const output = res.status === 0 ? String(res.stdout || '').trim() : '';
  // knowledge.js prints each hit as "[n] id  scope · status · category"; the best status found becomes the precedent level.
  let precedent = 'none';
  if (/ · verified · /.test(output)) precedent = 'verified';
  else if (/ · observed · /.test(output)) precedent = 'observed';
  return { available: true, output, precedent };
}

module.exports = { readBrowserRun, findMemoryCli, searchPrecedents, RUN_REQUIRED_EVIDENCE, RUN_CLOSED_STATES, RUN_STALE_HOURS };
