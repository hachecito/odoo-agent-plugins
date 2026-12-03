'use strict';
// Stop decision: keep working while the open goal (or an active oap-browser run) has pending work, let the turn end
// on a recorded human blocker, completion, stagnation or budget. Deterministic and model-free on purpose.
const { openCriteria } = require('./ledger');
const { endsWithTrivialQuestion } = require('./questions');

const ALLOW = null;

/**
 * Block result for a Stop hook.
 * @param {string} reason - what is missing and what to do
 * @returns {{decision: string, reason: string}} hook output
 */
function block(reason) {
  return { decision: 'block', reason: `[oap-autonomy] ${reason}` };
}

/**
 * Pending work of a goal and/or a run, as text lines, plus a progress fingerprint.
 * @param {object|null} goal - open goal
 * @param {object|null} run - active oap-browser run (adapters.readBrowserRun)
 * @returns {{lines: string[], fingerprint: string}} pending work
 */
function pendingWork(goal, run) {
  const lines = [];
  if (goal) {
    for (const c of openCriteria(goal)) lines.push(`${c.id} [${c.status}] ${c.text}`);
    if (!goal.criteria.length && goal.kind !== 'run') lines.push('The goal has no acceptance criteria: add them (goal add) or close it.');
  }
  if (run) {
    if (run.missing.length) lines.push(`oap-browser run (${run.state}): missing evidence ${run.missing.join(', ')}`);
    if (run.failed.length) lines.push(`oap-browser run: failed evidence ${run.failed.join(', ')}`);
    if (run.skipped.length) lines.push(`oap-browser run: skipped evidence ${run.skipped.join(', ')}`);
    if (!run.missing.length && !run.failed.length && !run.skipped.length) {
      lines.push(`oap-browser run (${run.state}): reach COMPLETED through FINAL_VERIFICATION, or close it with run-state close`);
    }
  }
  const fingerprint = JSON.stringify([
    goal ? goal.updated_at : null,
    goal ? goal.criteria.map((c) => `${c.id}:${c.status}`) : null,
    run ? run.fingerprint : null,
  ]);
  return { lines, fingerprint };
}

/**
 * Decide the Stop hook answer. Returns the hook output (or null to let Claude stop) and the goal changes to persist.
 * @param {object} event - Stop input {session_id, stop_hook_active, last_assistant_message, background_tasks}
 * @param {{config: object, goal: object|null, run: object|null, now?: number}} ctx - effective config, open goal, run
 * @returns {{output: object|null, goal: object|null, goalChanged: boolean, close?: string, note?: string}} decision
 */
function decideStop(event, ctx) {
  const { config } = ctx;
  const now = ctx.now || Date.now();
  const profile = config.profile;
  const k = config.continuity;
  let goal = ctx.goal;
  let goalChanged = false;
  const ret = (output, extra = {}) => ({ output, goal, goalChanged, ...extra });

  // A goal opened by another session is not ours; an unclaimed one is claimed by the first session that stops.
  if (goal && goal.session_id && event.session_id && goal.session_id !== event.session_id) goal = null;
  if (goal && !goal.session_id && event.session_id) {
    goal.session_id = event.session_id;
    goalChanged = true;
  }
  // A stall was already reported to Claude in the previous stop: now the turn ends and the goal closes.
  if (goal && goal.status === 'stalled') return ret(ALLOW, { close: 'stalled', note: goal.stall_note || 'Stalled.' });
  const run = ctx.run && !ctx.run.blocked ? ctx.run : null;
  const tracked = Boolean(goal || run);

  // Without tracked work, only the trivial-question nudge applies (once per turn).
  if (!tracked || !k.enabled) {
    if (profile !== 'conservative' && config.questions.intercept_trivial && !event.stop_hook_active) {
      const q = endsWithTrivialQuestion(event.last_assistant_message);
      if (q) {
        return ret(block(`You ended by asking "${q}". That step is a natural part of the task: do it now instead of asking. `
          + 'Ask only when the answer needs a human (data loss, production, security, cost, contradictory requirements, missing access); then say why.'));
      }
    }
    return ret(ALLOW);
  }

  // Background work (subagents, shells) still running: the turn ends while waiting for it.
  if ((event.background_tasks || []).some((t) => !t.status || t.status === 'running')) return ret(ALLOW);

  // A recorded human blocker lets the turn end once; the user's answer starts the next one.
  if (goal && goal.blocker) {
    goal.blocker.released_at = new Date(now).toISOString();
    goal.last_blocker = goal.blocker;
    goal.blocker = null;
    goal.stop.no_progress = 0;
    goalChanged = true;
    return ret(ALLOW);
  }

  const { lines, fingerprint } = pendingWork(goal, run);
  if (!lines.length) {
    // Everything met: the goal closes as completed.
    return goal ? ret(ALLOW, { close: 'completed', note: 'All acceptance criteria met.' }) : ret(ALLOW);
  }

  // Loop guards (counters live in the goal; hook.js gives an active run without goal a ledger of kind "run").
  if (goal) {
    const st = goal.stop;
    const minutes = (now - Date.parse(goal.created_at)) / 60000;
    const maxMinutes = goal.max_minutes || k.max_minutes;
    st.no_progress = st.last_fingerprint === fingerprint ? st.no_progress + 1 : 0;
    st.last_fingerprint = fingerprint;
    goalChanged = true;
    const statuses = JSON.stringify(goal.criteria.map((c) => c.status));
    const fails = goal.last_failure ? (goal.failures[goal.last_failure] || {}).count || 0 : 0;
    let stall = null;
    if (maxMinutes && minutes > maxMinutes) stall = `the time budget of ${maxMinutes} min is used up`;
    else if (st.continuations >= k.max_continuations) stall = `it reached ${k.max_continuations} automatic continuations`;
    else if (st.no_progress >= k.max_no_progress) stall = `nothing changed in the last ${st.no_progress} attempts to finish`;
    // The same error again after the change-strategy warning, with no criterion progress: an error loop.
    else if (st.warned_failure === goal.last_failure && fails > st.warned_count && st.warned_criteria === statuses) {
      stall = `the same error keeps repeating (${goal.last_failure}, ${fails} times)`;
    }
    if (!stall && fails >= k.max_same_failure && st.warned_failure !== goal.last_failure) {
      Object.assign(st, { warned_failure: goal.last_failure, warned_count: fails, warned_criteria: statuses });
    }
    if (stall) {
      // One last turn to explain; the next stop ends it and archives the goal as stalled.
      goal.status = 'stalled';
      goal.stall_note = stall;
      return ret(block(`Automatic continuation stops here: ${stall}. Pending:\n- ${lines.join('\n- ')}\n`
        +'Do not keep working. Tell the user, briefly: what is still pending, what you tried, what blocks it and what you need from them.'));
    }
    // Conservative: one reminder per goal, then the user decides.
    if (profile === 'conservative') {
      if (st.reminded) return ret(ALLOW);
      st.reminded = true;
    }
    st.continuations += 1;
  }

  const repeated = goal && goal.last_failure && (goal.failures[goal.last_failure] || {}).count >= k.max_same_failure
    ? ` The same error has repeated ${(goal.failures[goal.last_failure] || {}).count} times (${goal.last_failure}): change strategy or consult the advisor agent instead of retrying it.`
    : '';
  return ret(block(`The task is not finished. Pending:\n- ${lines.join('\n- ')}\n`
    + 'Continue with the next pending item and record progress (goal check <id> --status done --evidence "..."). '
    + 'If you truly need the user, record it with goal block --needs user --question "..." and then ask; '
    + `if an item does not apply, mark it n/a with the reason.${repeated}`));
}

module.exports = { decideStop, pendingWork };
