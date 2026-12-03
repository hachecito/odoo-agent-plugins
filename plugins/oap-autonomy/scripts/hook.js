#!/usr/bin/env node
'use strict';
// Single hook entry point of oap-autonomy: SessionStart (guidance), Stop (continuity), PreToolUse (human gate and
// trivial AskUserQuestion), PostToolUseFailure (failure signatures). Never returns "allow"; never breaks a session.
const path = require('path');
const { findProjectRoot, loadConfig } = require('./lib/config');
const { loadGoal, saveGoal, newGoal, archiveGoal, recordFailure, summarize } = require('./lib/ledger');
const { readBrowserRun } = require('./lib/adapters');
const { decideStop } = require('./lib/continuity');
const { askIsTrivial } = require('./lib/questions');
const safety = require('./lib/safety');
const { sessionGuidance } = require('./lib/guidance');

const CLI = path.join(__dirname, 'autonomy.js').split(path.sep).join('/');
// Same staleness rule as an oap-browser run.
const GOAL_STALE_HOURS = 24;

/**
 * Goal of this session, if any (a goal claimed by another session is ignored).
 * @param {string} root - project root
 * @param {object} event - hook input
 * @returns {object|null} goal
 */
function ownGoal(root, event, now = Date.now()) {
  const goal = loadGoal(root);
  if (!goal || goal.status === 'completed') return null;
  // A goal idle for a day (e.g. left open by an interrupted session) is not adopted by a new session.
  const last = Math.max(Date.parse(goal.updated_at) || 0, Date.parse((goal.stop || {}).last_stop_at) || 0);
  if (now - last > GOAL_STALE_HOURS * 3600 * 1000) {
    archiveGoal(root, goal, 'abandoned', `Idle for more than ${GOAL_STALE_HOURS} h.`);
    return null;
  }
  if (goal.session_id && event.session_id && goal.session_id !== event.session_id) return null;
  return goal;
}

/**
 * Handle one hook event.
 * @param {object} event - hook input
 * @param {{now?: number}} [deps] - test overrides
 * @returns {object|null} hook output JSON, or null for no opinion
 */
function handle(event, deps = {}) {
  const name = event.hook_event_name;
  const cwd = event.cwd || process.cwd();
  // Hot path (every tool call): no git call to find the root.
  const root = findProjectRoot(cwd, { git: name === 'SessionStart' });
  const { config } = loadConfig(root);
  // Switched off: only the human gate keeps working (it only asks for confirmation, never decides).
  if (config.enabled === false) {
    if (name !== 'PreToolUse' || event.tool_name === 'AskUserQuestion') return null;
    const result = safety.evaluate(event, config);
    return result ? preToolUse(result.decision, result.reason) : null;
  }

  if (name === 'SessionStart') {
    const goal = ownGoal(root, event);
    return {
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: sessionGuidance(config.profile, CLI, goal ? summarize(goal) : null),
      },
    };
  }

  if (name === 'PreToolUse') {
    if (event.tool_name === 'AskUserQuestion') {
      if (config.profile === 'conservative' || !config.questions.intercept_trivial) return null;
      const goal = ownGoal(root, event);
      if (goal && goal.blocker) return null;
      if (!askIsTrivial(event.tool_input)) return null;
      return preToolUse('deny', 'This question only asks permission for a step that is part of the task. Do it now '
        + 'without asking; ask only when the answer needs a human (data loss, production, security, cost, contradictory '
        + 'requirements, missing access).');
    }
    const result = safety.evaluate(event, config);
    return result ? preToolUse(result.decision, result.reason) : null;
  }

  if (name === 'PostToolUseFailure') {
    const goal = ownGoal(root, event);
    if (!goal || event.agent_id) return null;
    recordFailure(goal, event.tool_name || 'tool', event.error || (event.tool_response && JSON.stringify(event.tool_response)) || '');
    saveGoal(root, goal, { touch: false });
    return null;
  }

  if (name === 'Stop') {
    let goal = ownGoal(root, event, deps.now);
    const run = readBrowserRun(root, deps.now);
    // An active oap-browser run without a goal gets a ledger of kind "run" to hold the loop counters.
    if (!goal && run && !run.blocked && config.continuity.enabled && !loadGoal(root)) {
      goal = newGoal({ objective: run.task || 'oap-browser run' });
      goal.kind = 'run';
      goal.run_started_at = run.started_at;
    }
    // A blocked run waits for the user: nothing to enforce.
    if (goal && goal.kind === 'run' && run && run.blocked) return null;
    // The run behind a "run" ledger has ended: close the ledger with it.
    if (goal && goal.kind === 'run' && (!run || run.started_at !== goal.run_started_at)) {
      archiveGoal(root, goal, 'completed', 'oap-browser run closed.');
      goal = null;
    }
    const d = decideStop(event, { config, goal, run, now: deps.now });
    if (d.goal && d.close) archiveGoal(root, d.goal, d.close, d.note);
    else if (d.goal && d.goal.session_id === event.session_id) {
      d.goal.stop.last_stop_at = new Date(deps.now || Date.now()).toISOString();
      saveGoal(root, d.goal, { touch: false });
    }
    return d.output;
  }
  return null;
}

/**
 * PreToolUse output.
 * @param {string} decision - ask | deny
 * @param {string} reason - reason shown to Claude and the user
 * @returns {object} hook output
 */
function preToolUse(decision, reason) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: `[oap-autonomy] ${reason}` } };
}

/** Read the event from stdin and print the answer. Errors never block, except a safety check that crashed. */
function main() {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { data += c; });
  process.stdin.on('end', () => {
    let event = {};
    try {
      event = JSON.parse(data || '{}');
      const out = handle(event);
      if (out) process.stdout.write(JSON.stringify(out));
    } catch (err) {
      // A crashed safety check asks instead of silently allowing a command it may have matched.
      if (event.hook_event_name === 'PreToolUse' && ['Bash', 'PowerShell'].includes(event.tool_name)
        && /\b(rm|git|drop|truncate|delete|docker|kubectl|terraform|chmod)\b/i.test(String((event.tool_input || {}).command || ''))) {
        process.stdout.write(JSON.stringify(preToolUse('ask', `Safety check error (${err.message}); confirm manually.`)));
      }
    }
    process.exit(0);
  });
}

if (require.main === module) main();

module.exports = { handle };
