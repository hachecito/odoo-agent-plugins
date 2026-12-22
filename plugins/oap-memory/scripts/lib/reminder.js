'use strict';
// Reminders in a repo linked to an Obsidian vault, outside plugin tasks (there is no memory session there).
// The Stop hook runs at the end of every answer, not of the conversation, so "once per session" would fire after the
// first message and never again. Instead it is due when enough work has piled up since the last save or reminder.
//   <repo>/.oap/oap-memory/state/reminders.json   { "<Claude session id>": {turns, tools, offset, at, failed, failure_hint_ms} }
//   <repo>/.oap/oap-memory/state/last-save.json   { "at": <ms> }   written by knowledge.js
const fs = require('fs');
const path = require('path');
const { writeFileAtomic } = require('./fsatomic');
const { isDir, projectConfigPath, readJson, vaultRoot } = require('./vault');

// Enough work to ask about: this many answers, or this many tool calls (one long task is a single answer). The size of
// the transcript is no measure: a new one already holds hundreds of KB of setup.
const TURNS = 3;
const TOOLS = 15;
// Never ask more often than this in one conversation.
const EVERY_MS = 30 * 60 * 1000;
const FORGET_MS = 7 * 24 * 3600 * 1000;

const stateFile = (root, name) => path.join(root, '.oap', 'oap-memory', 'state', name);

/**
 * Tell whether reminders apply: the repo is linked, the vault is there and the user did not turn them off.
 * @param {string} root - repo root
 * @param {object} [env] - environment variables
 * @returns {boolean} true to remind
 */
function remindersOn(root, env = process.env) {
  const cfg = readJson(projectConfigPath(root));
  if (!cfg || typeof cfg.project !== 'string' || cfg.reminders === false) return false;
  const vault = vaultRoot(env);
  return Boolean(vault) && isDir(vault);
}

/**
 * Record that something was saved, so the next reminder waits for new work.
 * @param {string} root - repo root
 * @param {number} [nowMs] - current epoch ms
 */
function noteSave(root, nowMs = Date.now()) {
  try { writeFileAtomic(stateFile(root, 'last-save.json'), `${JSON.stringify({ at: nowMs })}\n`); } catch { /* only a reminder */ }
}

/**
 * State of one Claude conversation, and a function to store it (old conversations are dropped).
 * @param {string} root - repo root
 * @param {string} id - Claude session id
 * @param {number} nowMs - current epoch ms
 * @returns {{s: object, save: function}} state
 */
function load(root, id, nowMs) {
  const all = readJson(stateFile(root, 'reminders.json')) || {};
  const s = all[id] || { turns: 0, tools: 0, offset: 0, at: 0, failed: false, failure_hint_ms: 0 };
  const save = () => {
    s.seen = nowMs;
    const keep = Object.fromEntries(Object.entries(all).filter(([k, v]) => k !== id && nowMs - (v.seen || 0) < FORGET_MS));
    writeFileAtomic(stateFile(root, 'reminders.json'), `${JSON.stringify({ ...keep, [id]: s })}\n`);
  };
  return { s, save };
}

/**
 * Tool calls added to the transcript after an offset. Its format is internal to Claude Code: if it changes this counts
 * none, and only the number of answers matters.
 * @param {string} file - transcript path
 * @param {number} offset - bytes already counted
 * @returns {{tools: number, offset: number, born: number}} new calls, new offset, and when the file was created (epoch ms)
 */
function readTranscript(file, offset) {
  let fd;
  try {
    const st = fs.statSync(file);
    const from = offset <= st.size ? offset : 0;
    const buf = Buffer.alloc(st.size - from);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, buf.length, from);
    return { tools: buf.toString('latin1').split('"type":"tool_use"').length - 1, offset: st.size, born: st.birthtimeMs || 0 };
  } catch {
    return { tools: 0, offset, born: Infinity };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Count the end of an answer and tell whether to ask now.
 * @param {string} root - repo root
 * @param {object} event - Stop hook input
 * @param {number} nowMs - current epoch ms
 * @returns {boolean} true when a reminder is due
 */
function stopDue(root, event, nowMs) {
  const { s, save } = load(root, String(event.session_id || 'unknown'), nowMs);
  const t = readTranscript(event.transcript_path, s.offset || 0);
  const reset = (at) => { Object.assign(s, { turns: 0, tools: 0, at, failed: false }); save(); };
  s.offset = t.offset;
  const saved = readJson(stateFile(root, 'last-save.json'));
  // Saved during this answer (before the first one ends, since the conversation began).
  if (saved && saved.at > (s.seen || t.born)) { reset(s.at); return false; }
  s.turns++;
  s.tools += t.tools;
  const enough = s.turns >= TURNS || s.tools >= TOOLS || s.failed;
  // Waiting on background work, or in plan mode (nothing can be written): ask later.
  const later = (event.background_tasks || []).length > 0 || event.permission_mode === 'plan';
  if (!enough || later || nowMs - s.at < EVERY_MS) { save(); return false; }
  reset(nowMs);
  return true;
}

/**
 * Tell whether to give the hint after a failed tool call, at most once per interval; the next Stop is then due.
 * @param {string} root - repo root
 * @param {object} event - PostToolUseFailure hook input
 * @param {number} nowMs - current epoch ms
 * @param {number} everyMs - interval
 * @returns {boolean} true to hint
 */
function failureDue(root, event, nowMs, everyMs) {
  const { s, save } = load(root, String(event.session_id || 'unknown'), nowMs);
  if (nowMs - (s.failure_hint_ms || 0) < everyMs) return false;
  s.failure_hint_ms = nowMs;
  s.failed = true;
  save();
  return true;
}

module.exports = { remindersOn, noteSave, stopDue, failureDue, TURNS, TOOLS, EVERY_MS };
