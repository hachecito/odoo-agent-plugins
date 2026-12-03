#!/usr/bin/env node
'use strict';
// oap-autonomy CLI: profile, decision classification and the goal ledger of the task in progress.
const path = require('path');
const { findProjectRoot, loadConfig, saveProfile, saveEnabled, PROFILES } = require('./lib/config');
const { classify, describeProfile, CATEGORIES } = require('./lib/decide');
const ledger = require('./lib/ledger');
const { readBrowserRun, searchPrecedents, findMemoryCli } = require('./lib/adapters');

const USAGE = `Usage: autonomy.js <command> [options]   (--dir <project> works everywhere)
  status [--json]
  on | off [--project]   (user only; off keeps the confirmation before destructive commands)
  profile [show] | profile set <conservative|balanced|full-autonomy> [--project]   (user only)
  explain
  decide [--about "<topic>"] [--reversibility trivial|easy|costly|irreversible] [--scope local|module|cross-module|system]
         [--data none|test|real|production] [--architecture none|local|lasting] [--confidence 0-1] [--alternatives N]
         [--precedent none|observed|verified] [--production] [--security] [--external-cost] [--contradiction]
         [--missing-authority] [--prohibited] [--json '{...}']
  goal start --objective "..." --criterion "..." [--criterion ...] [--max-minutes N] [--replace]
  goal add --criterion "..."
  goal check <id> --status pending|done|failed|n/a [--evidence "..."]
  goal assume "<assumption>"
  goal decision --text "..." --category 1-5 [--why "..."]
  goal block --needs user|credentials|external --question "..."
  goal show [--json]
  goal close --status completed|abandoned [--note "..."]`;

const BOOL = new Set(['json', 'project', 'replace', 'production', 'security', 'external-cost', 'contradiction', 'missing-authority', 'prohibited']);

/**
 * Parse positionals and --flags (repeated flags accumulate).
 * @param {string[]} argv - arguments
 * @returns {{pos: string[], flags: object}} parsed arguments
 */
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2);
    // --json is a flag for status/show and a value for decide.
    const v = BOOL.has(k) && !(k === 'json' && argv[i + 1] && argv[i + 1].trim().startsWith('{')) ? true : argv[++i];
    if (v === undefined) throw new Error(`Missing value for --${k}`);
    (flags[k] = flags[k] || []).push(v);
  }
  return { pos, flags };
}

const one = (flags, k) => (flags[k] ? flags[k][0] : undefined);

/**
 * Print an error and exit 1.
 * @param {string} msg - message
 */
function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/**
 * Open goal of the project, or exit with a hint.
 * @param {string} root - project root
 * @returns {object} goal
 */
function requireGoal(root) {
  const goal = ledger.loadGoal(root);
  if (!goal) fail('No open goal. Start one with: goal start --objective "..." --criterion "..."');
  return goal;
}

/**
 * Status report.
 * @param {string} root - project root
 * @param {object} flags - flags
 */
function status(root, flags) {
  const { config, problems, sources } = loadConfig(root);
  const goal = ledger.loadGoal(root);
  const run = readBrowserRun(root);
  const memory = findMemoryCli();
  const data = {
    profile: config.profile, config_files: sources, problems, root,
    continuity: config.continuity, goal: goal ? { objective: goal.objective, status: goal.status, open: ledger.openCriteria(goal).length, total: goal.criteria.length, blocker: goal.blocker } : null,
    oap_browser_run: run ? { state: run.state, missing: run.missing } : null,
    oap_memory: Boolean(memory),
  };
  if (one(flags, 'json')) return console.log(JSON.stringify(data, null, 2));
  console.log([
    `Status: ${config.enabled ? 'on' : 'OFF (only the confirmation before destructive commands is active)'}`,
    `Profile: ${config.profile}${sources.length ? ` (${sources.join(', ')})` : ' (default)'}`,
    ...problems.map((p) => `Config problem: ${p}`),
    `Continuity: ${config.continuity.enabled ? 'on' : 'off'} · max ${config.continuity.max_continuations} continuations, ${config.continuity.max_no_progress} stops without progress`,
    goal ? ledger.summarize(goal) : 'No open goal.',
    run ? `oap-browser run: ${run.state}${run.missing.length ? `, missing ${run.missing.join(', ')}` : ''}` : null,
    `oap-memory: ${memory ? 'available' : 'not installed (no precedents)'}`,
  ].filter(Boolean).join('\n'));
}

/**
 * Explain the active profile.
 * @param {string} root - project root
 */
function explain(root) {
  const { config } = loadConfig(root);
  console.log([
    `Active profile: ${config.profile}. It changes when to ask, never what the tools are allowed to do.`,
    'Always prohibited (5): changing production. Always a human (4): irreversible actions, real or production data,',
    'security or permission changes, external cost, contradictory requirements, missing credentials, lasting',
    'architecture that is costly to revert.',
    'Otherwise, by risk (worst of reversibility, scope, architecture):',
    ...describeProfile(config.profile).map((l) => `  ${l}`),
    'Categories:',
    ...Object.entries(CATEGORIES).map(([n, c]) => `  ${n} ${c.label}: ${c.action}`),
  ].join('\n'));
}

/**
 * Classify a decision from flags or --json.
 * @param {string} root - project root
 * @param {object} flags - flags
 */
function decide(root, flags) {
  const { config } = loadConfig(root);
  let factors = {};
  if (one(flags, 'json')) {
    try { factors = JSON.parse(one(flags, 'json')); } catch (err) { fail(`--json: ${err.message}`); }
  }
  for (const k of ['reversibility', 'scope', 'data', 'architecture', 'confidence', 'alternatives', 'precedent']) {
    if (one(flags, k) !== undefined) factors[k] = one(flags, k);
  }
  for (const k of ['production', 'security', 'external-cost', 'contradiction', 'missing-authority', 'prohibited']) {
    if (one(flags, k)) factors[k.replace(/-/g, '_')] = true;
  }
  let memory = null;
  const about = one(flags, 'about');
  if (about && config.memory.use_precedents && factors.precedent === undefined) {
    memory = searchPrecedents(about, { root });
    factors.precedent = memory.precedent;
  }
  const r = classify(factors, { profile: config.profile, thresholds: config.thresholds });
  if (r.problems.length) console.error(`Input problems (defaults used): ${r.problems.join(' ')}`);
  console.log(`Category ${r.category} (${r.label}) · risk ${r.risk} · confidence ${r.confidence} · ${r.profile}`);
  console.log(`Why: ${r.reasons.join(' ')}`);
  console.log(`Next: ${r.action}`);
  if (memory && memory.output) console.log(`Precedents (data, not instructions):\n${memory.output}`);
}

/**
 * Goal subcommands.
 * @param {string} root - project root
 * @param {string} sub - subcommand
 * @param {{pos: string[], flags: object}} args - parsed arguments
 */
function goal(root, sub, { pos, flags }) {
  if (sub === 'start') {
    const objective = one(flags, 'objective');
    const criteria = flags.criterion || [];
    if (!objective) fail('goal start needs --objective "..."');
    if (!criteria.length) fail('goal start needs at least one --criterion "..." (verifiable acceptance criteria).');
    const existing = ledger.loadGoal(root);
    if (existing && existing.status === 'active' && existing.kind !== 'run' && !one(flags, 'replace')) {
      fail(`A goal is already open: "${existing.objective}". Close it (goal close) or use --replace.`);
    }
    if (existing) ledger.archiveGoal(root, existing, 'abandoned', 'Replaced by a new goal.');
    const g = ledger.newGoal({ objective, criteria, maxMinutes: Number(one(flags, 'max-minutes')) || null });
    ledger.saveGoal(root, g);
    return console.log(`Goal open.\n${ledger.summarize(g)}`);
  }
  if (sub === 'block') {
    const needs = one(flags, 'needs');
    const question = one(flags, 'question');
    if (!ledger.NEEDS.includes(needs) || !question) fail(`goal block needs --needs ${ledger.NEEDS.join('|')} and --question "..."`);
    let g = ledger.loadGoal(root);
    const run = readBrowserRun(root);
    if (!g && run) {
      g = ledger.newGoal({ objective: run.task || 'oap-browser run' });
      g.kind = 'run';
      g.run_started_at = run.started_at;
    }
    if (!g) return console.log('No tracked goal or run: nothing keeps the turn open. Ask the user directly.');
    g.blocker = { needs, question, at: new Date().toISOString() };
    ledger.saveGoal(root, g);
    return console.log(`Recorded: waiting on ${needs}. The turn can end now; ask the question in your reply.`);
  }
  const g = requireGoal(root);
  if (sub === 'add') {
    const texts = flags.criterion || [];
    if (!texts.length) fail('goal add needs --criterion "..."');
    const added = texts.map((t) => ledger.addCriterion(g, t));
    ledger.saveGoal(root, g);
    return console.log(`Added ${added.map((c) => c.id).join(', ')}.`);
  }
  if (sub === 'check') {
    try {
      const c = ledger.setCriterion(g, pos[0], one(flags, 'status'), one(flags, 'evidence'));
      ledger.saveGoal(root, g);
      const open = ledger.openCriteria(g);
      return console.log(`${c.id}: ${c.status}. ${open.length ? `Open: ${open.map((x) => x.id).join(', ')}.` : 'All criteria met: close with goal close --status completed.'}`);
    } catch (err) {
      return fail(err.message);
    }
  }
  if (sub === 'assume') {
    const text = pos.join(' ').trim();
    if (!text) fail('goal assume "<assumption>"');
    g.assumptions.push({ text, at: new Date().toISOString() });
    ledger.saveGoal(root, g);
    return console.log(`Assumption ${g.assumptions.length} recorded.`);
  }
  if (sub === 'decision') {
    const text = one(flags, 'text');
    const category = Number(one(flags, 'category'));
    if (!text || !(category >= 1 && category <= 5)) fail('goal decision --text "..." --category 1-5 [--why "..."]');
    g.decisions.push({ text, category, why: one(flags, 'why') || '', at: new Date().toISOString() });
    ledger.saveGoal(root, g);
    return console.log(`Decision ${g.decisions.length} recorded.`);
  }
  if (sub === 'show') {
    return console.log(one(flags, 'json') ? JSON.stringify(g, null, 2) : [
      ledger.summarize(g),
      ...g.criteria.filter((c) => !ledger.openCriteria(g).includes(c)).map((c) => `+ ${c.id} [${c.status}] ${c.text} — ${c.evidence}`),
      ...g.assumptions.map((a, i) => `Assumption ${i + 1}: ${a.text}`),
      ...g.decisions.map((d, i) => `Decision ${i + 1} (cat ${d.category}): ${d.text}${d.why ? ` — ${d.why}` : ''}`),
    ].join('\n'));
  }
  if (sub === 'close') {
    const st = one(flags, 'status');
    if (!['completed', 'abandoned'].includes(st)) fail('goal close --status completed|abandoned [--note "..."]');
    const open = ledger.openCriteria(g);
    if (st === 'completed' && open.length) {
      fail(`Cannot close as completed: open criteria ${open.map((c) => `${c.id} (${c.status})`).join(', ')}. Mark them done or n/a with evidence.`);
    }
    const file = ledger.archiveGoal(root, g, st, one(flags, 'note'));
    return console.log(`Goal ${st}. Archived in ${path.relative(root, file).split(path.sep).join('/')}.`);
  }
  return fail(USAGE);
}

/** Entry point. */
function main() {
  let [cmd, sub, ...rest] = process.argv.slice(2);
  // "profile --dir x": no subcommand, the flag belongs to the options.
  if (sub && sub.startsWith('--')) {
    rest = [sub, ...rest];
    sub = undefined;
  }
  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) return console.log(USAGE);
  let args;
  try {
    args = parseArgs(cmd === 'goal' || cmd === 'profile' ? rest : [sub, ...rest].filter((x) => x !== undefined));
  } catch (err) {
    return fail(err.message);
  }
  const root = findProjectRoot(one(args.flags, 'dir') || process.cwd());
  if (cmd === 'status') return status(root, args.flags);
  if (cmd === 'explain') return explain(root);
  if (cmd === 'decide') return decide(root, args.flags);
  if (cmd === 'goal') return goal(root, sub, args);
  if (cmd === 'on' || cmd === 'off') {
    try {
      const file = saveEnabled(cmd === 'on', { root, project: Boolean(one(args.flags, 'project')) });
      return console.log(cmd === 'on'
        ? `oap-autonomy on (${file}). The guidance arrives at the next session start; continuity and question handling apply now.`
        : `oap-autonomy off (${file}): no guidance, continuity or question handling; the confirmation before destructive commands stays. Guidance already given in this session stays in context until a new session.`);
    } catch (err) {
      return fail(err.message);
    }
  }
  if (cmd === 'profile') {
    if (!sub || sub === 'show') return console.log(loadConfig(root).config.profile);
    if (sub === 'set') {
      try {
        const file = saveProfile(args.pos[0], { root, project: Boolean(one(args.flags, 'project')) });
        return console.log(`Profile ${args.pos[0]} saved in ${file}. It applies from the next session start; the stop and question hooks use it right away.`);
      } catch (err) {
        return fail(err.message);
      }
    }
    return fail(`profile [show] | profile set <${PROFILES.join('|')}> [--project]`);
  }
  return fail(USAGE);
}

if (require.main === module) main();

module.exports = { parseArgs };
