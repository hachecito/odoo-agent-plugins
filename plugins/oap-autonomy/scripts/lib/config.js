'use strict';
// Autonomy config: decision profile and limits. Global file (~/.oap/autonomy/config.json) with an optional per-repo
// override (.oap/oap-autonomy/config.json). Execution permissions (oap-browser push_staging/yolo, Claude Code
// permission modes) are NOT configured here: this plugin only decides when to ask and when a task is finished.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeFileAtomic, readFileStable } = require('./fsatomic');

const PROFILES = ['conservative', 'balanced', 'full-autonomy'];
const SAFETY_LEVELS = ['ask', 'deny'];
const PLUGIN_DIR = path.join('.oap', 'oap-autonomy');

const DEFAULTS = {
  // false: no guidance, no continuity, no question handling; the human gate (safety) stays on.
  enabled: true,
  profile: 'balanced',
  // Per-profile overrides of the decision matrix thresholds, e.g. {"balanced": {"low": {"act": 0.7}}}; "ask the user" cells stay fixed.
  thresholds: {},
  continuity: { enabled: true, max_continuations: 20, max_no_progress: 3, max_same_failure: 3, max_minutes: null },
  questions: { intercept_trivial: true },
  memory: { use_precedents: true },
  // Only "ask" or the stricter "deny": the config can tighten the human gate, never loosen it.
  safety: { destructive: 'ask', security_changes: 'ask', production_patterns: [] },
};

/**
 * Home folder holding the global ~/.oap (OAP_HOME overrides it, e.g. in tests).
 * @returns {string} absolute path
 */
function homeDir() {
  return path.resolve(process.env.OAP_HOME || os.homedir());
}

/**
 * Global config file.
 * @returns {string} absolute path
 */
function globalConfigPath() {
  return path.join(homeDir(), '.oap', 'autonomy', 'config.json');
}

/**
 * Per-repo config file.
 * @param {string} root - project root
 * @returns {string} absolute path
 */
function projectConfigPath(root) {
  return path.join(root, PLUGIN_DIR, 'config.json');
}

/**
 * Project root: nearest folder with a project .oap/ (any OAP plugin's), else CLAUDE_PROJECT_DIR when it contains the
 * folder, else the git top level, else the folder itself.
 * @param {string} [startDir] - folder to start from
 * @param {{git?: boolean, env?: object}} [opts] - git: false skips the git call (hooks on the hot path)
 * @returns {string} absolute root
 */
function findProjectRoot(startDir, opts = {}) {
  const env = opts.env || process.env;
  const start = path.resolve(startDir || process.cwd());
  // The home folder's ~/.oap holds global data, not a project.
  const homes = new Set([homeDir().toLowerCase(), path.resolve(os.homedir()).toLowerCase()]);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (!homes.has(dir.toLowerCase()) && fs.existsSync(path.join(dir, '.oap'))) return dir;
    if (path.dirname(dir) === dir) break;
  }
  if (env.CLAUDE_PROJECT_DIR) {
    const p = path.resolve(env.CLAUDE_PROJECT_DIR);
    if ((start.toLowerCase() + path.sep).startsWith(p.toLowerCase() + path.sep)) return p;
  }
  if (opts.git !== false) {
    const res = spawnSync('git', ['-C', start, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000 });
    if (res.status === 0 && res.stdout.trim()) return path.resolve(res.stdout.trim());
  }
  return start;
}

/**
 * Add .oap/ to .git/info/exclude (local only; the project's .gitignore is not touched), as the other OAP plugins do.
 * @param {string} root - project root
 * @returns {boolean} true if the line was added
 */
function ensureExcluded(root) {
  const gitDir = path.join(root, '.git');
  try {
    if (!fs.statSync(gitDir).isDirectory()) return false;
  } catch {
    return false;
  }
  const file = path.join(gitDir, 'info', 'exclude');
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (existing.split(/\r?\n/).some((l) => ['.oap/', '.oap'].includes(l.trim()))) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}.oap/\n`, 'utf8');
  return true;
}

/**
 * Read a JSON file; a broken file is reported, not thrown.
 * @param {string} file - path
 * @returns {{data: object|null, error: string|null}} parsed content or error
 */
function readJson(file) {
  try {
    const data = readFileStable(file, JSON.parse);
    if (data !== null && (typeof data !== 'object' || Array.isArray(data))) return { data: null, error: `${file}: not a JSON object` };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: `${file}: ${err.message}` };
  }
}

/**
 * Merge a partial config over a base, one level deep for object sections.
 * @param {object} base - base config
 * @param {object} over - partial config
 * @returns {object} merged config
 */
function mergeConfig(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])
      ? { ...base[k], ...v } : v;
  }
  return out;
}

/**
 * Validate a merged config.
 * @param {object} c - config
 * @returns {string[]} problems (empty when valid)
 */
function validateConfig(c) {
  const problems = [];
  if (typeof c.enabled !== 'boolean') problems.push('enabled must be true or false.');
  if (!PROFILES.includes(c.profile)) problems.push(`profile must be one of ${PROFILES.join(', ')}.`);
  const k = c.continuity || {};
  for (const key of ['max_continuations', 'max_no_progress', 'max_same_failure']) {
    if (!Number.isInteger(k[key]) || k[key] < 1) problems.push(`continuity.${key} must be an integer >= 1.`);
  }
  if (k.max_minutes !== null && k.max_minutes !== undefined && !(Number.isFinite(k.max_minutes) && k.max_minutes > 0)) {
    problems.push('continuity.max_minutes must be a positive number or null.');
  }
  if (typeof k.enabled !== 'boolean') problems.push('continuity.enabled must be true or false.');
  if (typeof (c.questions || {}).intercept_trivial !== 'boolean') problems.push('questions.intercept_trivial must be true or false.');
  const s = c.safety || {};
  for (const key of ['destructive', 'security_changes']) {
    if (!SAFETY_LEVELS.includes(s[key])) problems.push(`safety.${key} must be "ask" or "deny" (it can only be stricter than the default).`);
  }
  if (!Array.isArray(s.production_patterns) || s.production_patterns.some((p) => {
    try { new RegExp(p, 'i'); return typeof p !== 'string'; } catch { return true; }
  })) problems.push('safety.production_patterns must be a list of valid regular expressions.');
  if (!c.thresholds || typeof c.thresholds !== 'object' || Array.isArray(c.thresholds)) problems.push('thresholds must be an object.');
  return problems;
}

/**
 * Load the effective config: defaults, then the global file, then the repo file. An invalid result falls back to
 * the defaults (never to something looser) and reports why.
 * @param {string} root - project root
 * @returns {{config: object, problems: string[], sources: string[]}} effective config
 */
function loadConfig(root) {
  const problems = [];
  const sources = [];
  let merged = DEFAULTS;
  for (const file of [globalConfigPath(), root ? projectConfigPath(root) : null].filter(Boolean)) {
    const { data, error } = readJson(file);
    if (error) problems.push(error);
    if (data) {
      merged = mergeConfig(merged, data);
      sources.push(file);
    }
  }
  const invalid = validateConfig(merged);
  if (invalid.length) return { config: DEFAULTS, problems: [...problems, ...invalid, 'Using the default config.'], sources };
  return { config: merged, problems, sources };
}

/**
 * Set the profile in the global or the repo config file.
 * @param {string} profile - one of PROFILES
 * @param {{root?: string, project?: boolean}} opts - project: write the repo file instead of the global one
 * @returns {string} file written
 */
function saveProfile(profile, opts = {}) {
  if (!PROFILES.includes(profile)) throw new Error(`Unknown profile "${profile}". Valid: ${PROFILES.join(', ')}`);
  return saveKeys({ profile }, opts);
}

/**
 * Turn the plugin on or off (guidance, continuity and question handling; the human gate always stays).
 * @param {boolean} enabled - true = on
 * @param {{root?: string, project?: boolean}} opts - project: write the repo file instead of the global one
 * @returns {string} file written
 */
function saveEnabled(enabled, opts = {}) {
  return saveKeys({ enabled: Boolean(enabled) }, opts);
}

/**
 * Merge top-level keys into the global or the repo config file.
 * @param {object} keys - keys to set
 * @param {{root?: string, project?: boolean}} opts - project: write the repo file
 * @returns {string} file written
 */
function saveKeys(keys, opts) {
  const file = opts.project ? projectConfigPath(opts.root) : globalConfigPath();
  const { data, error } = readJson(file);
  if (error) throw new Error(error);
  writeFileAtomic(file, `${JSON.stringify({ ...(data || {}), ...keys }, null, 2)}\n`);
  if (opts.project) ensureExcluded(opts.root);
  return file;
}

module.exports = {
  PROFILES, DEFAULTS, PLUGIN_DIR, homeDir, globalConfigPath, projectConfigPath, findProjectRoot, ensureExcluded, loadConfig,
  validateConfig, mergeConfig, saveProfile, saveEnabled,
};
