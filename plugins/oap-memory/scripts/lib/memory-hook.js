'use strict';
const path = require('path');
const { loadSession, saveSession, isSessionActive } = require('./session');
const { remindersOn, stopDue, failureDue } = require('./reminder');

const FAILURE_HINT_EVERY_MS = 10 * 60 * 1000;
const KNOWLEDGE_JS = path.resolve(__dirname, '..', 'knowledge.js').split(path.sep).join('/');
const ADD_CMD = `node "${KNOWLEDGE_JS}" add --title "<short fact>" --summary "I thought X, actually Y; do Z" --category <topic> --keywords "<English search terms>"`;

/**
 * Tell whether an entry was added to the knowledge store since the session started (knowledge.js records it).
 * @param {string} root - repo root (unused, kept for the call signature)
 * @param {object} s - memory session
 * @returns {boolean} true if an entry was added during this session
 */
function memoryTouchedSinceStart(root, s) {
  return (s.items || []).some((k) => k.action === 'added');
}

/**
 * Answer in a repo linked to a vault when no plugin task is running.
 * @param {string} root - repo root
 * @param {object} event - hook input
 * @param {number} now - current epoch ms
 * @returns {object|null} hook output JSON, or null for no opinion
 */
function decideLinked(root, event, now) {
  if (event.hook_event_name === 'Stop') {
    if (event.stop_hook_active || !stopDue(root, event, now)) return null;
    return {
      decision: 'block',
      reason: '[oap-memory] Since the last note, did something come up that later work must know: a surprise or a failure with a cause worth knowing, something the user decided or ruled out, a client requirement, a correction to how you work? '
        + 'If so, and the memory does not have it, save it with the oap-memory:save skill (0 to 3 notes) and say so in one line. If not, finish with one short line; do not repeat your previous answer.',
    };
  }
  if (event.hook_event_name === 'PostToolUseFailure' && !event.agent_id && failureDue(root, event, now, FAILURE_HINT_EVERY_MS)) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PostToolUseFailure',
        additionalContext: '[oap-memory] If you solve this failure and the cause was not the expected one, save it right away with the oap-memory:save skill.',
      },
    };
  }
  return null;
}

/**
 * Decide what a Stop / PostToolUseFailure hook event should answer. Pure apart from the session bookkeeping.
 * @param {object} event - hook input {hook_event_name, stop_hook_active, cwd, agent_id}
 * @param {{findRoot: function, now?: number}} deps - dependencies (findRoot(dir) returns the repo root or null; env: environment variables)
 * @returns {object|null} hook output JSON, or null for no opinion
 */
function decide(event, deps) {
  const now = deps.now || Date.now();
  const root = deps.findRoot(event.cwd || process.cwd());
  if (!root) return null;
  if (!isSessionActive(root, now)) return remindersOn(root, deps.env) ? decideLinked(root, event, now) : null;
  const s = loadSession(root);

  if (event.hook_event_name === 'Stop') {
    // stop_hook_active: Claude is already continuing because of a Stop hook; never loop. One reminder per session.
    if (event.stop_hook_active || s.memory_reminded || memoryTouchedSinceStart(root, s)) return null;
    s.memory_reminded = true;
    saveSession(root, s);
    return {
      decision: 'block',
      reason: `[oap-memory] Before finishing: did anything in this task turn out different from what you expected (a failing command, a path, a slow test, a tool quirk), or was something decided or asked for that later work must respect? `
        + `If you saw it and it will help other tasks in this project, record it (0 to 5 lines) with ${ADD_CMD}. Details that only matter for this task do not go to memory. If there is nothing to record, just finish.`,
    };
  }

  if (event.hook_event_name === 'PostToolUseFailure') {
    // Subagents cannot write memory (mem-guard): they hand the lesson back, without using the main thread's hint window.
    if (event.agent_id) {
      if (now - (s.last_subagent_hint_ms || 0) < FAILURE_HINT_EVERY_MS) return null;
      s.last_subagent_hint_ms = now;
      saveSession(root, s);
      return {
        hookSpecificOutput: {
          hookEventName: 'PostToolUseFailure',
          additionalContext: '[oap-memory] If you solve this failure and the cause was not the expected one, include it as [LESSON] in your answer to the orchestrator (do not write memory yourself).',
        },
      };
    }
    if (now - (s.last_failure_hint_ms || 0) < FAILURE_HINT_EVERY_MS) return null;
    s.last_failure_hint_ms = now;
    saveSession(root, s);
    return {
      hookSpecificOutput: {
        hookEventName: 'PostToolUseFailure',
        additionalContext: `[oap-memory] If you solve this failure and the cause was not the expected one, record it right away with ${ADD_CMD}.`,
      },
    };
  }
  return null;
}

module.exports = { decide, memoryTouchedSinceStart, FAILURE_HINT_EVERY_MS };
