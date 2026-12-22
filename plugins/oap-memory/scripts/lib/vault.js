'use strict';
// Optional Obsidian vault: where the memory lives once the user links it. Without the global config nothing here
// changes anything: the stores stay in <repo>/.oap/memory and ~/.oap/knowledge.
//   global config   <home>/.oap/oap-memory/config.json   { "vault": "<absolute folder>" }       (one per machine)
//   project config  <repo>/.oap/oap-memory/config.json   { "project": "<folder name>" }         (one per linked repo)
// Layout of the vault: <vault>/_global/ for the knowledge shared by every project, <vault>/<project>/ for each linked repo.
const fs = require('fs');
const os = require('os');
const path = require('path');

const GLOBAL_DIR = '_global';
// Owner marker inside each project folder of the vault: which repo the folder belongs to.
const MARKER = '.oap-project.json';
// Folder-name safe on Windows and macOS, never starts with "_" (reserved for system folders such as _global).
const PROJECT_RE = /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,62}[A-Za-z0-9_-])?$/;

/**
 * Home folder of the global config (OAP_HOME overrides it, e.g. in tests).
 * @param {object} [env] - environment variables
 * @returns {string} absolute path
 */
function homeOf(env = process.env) {
  return path.resolve(env.OAP_HOME || os.homedir());
}

/**
 * Path of the machine-wide config.
 * @param {object} [env] - environment variables
 * @returns {string} absolute path
 */
function globalConfigPath(env = process.env) {
  return path.join(homeOf(env), '.oap', 'oap-memory', 'config.json');
}

/**
 * Path of a repo's config.
 * @param {string} root - repo root
 * @returns {string} absolute path
 */
function projectConfigPath(root) {
  return path.join(root, '.oap', 'oap-memory', 'config.json');
}

/**
 * Read a JSON file, null when it is missing or unreadable.
 * @param {string} file - path
 * @returns {object|null} parsed object
 */
function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Tell whether a folder exists.
 * @param {string} dir - path
 * @returns {boolean} true for an existing directory
 */
function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Check a project folder name; returns the problem, or null when valid.
 * @param {string} name - name
 * @returns {string|null} problem
 */
function projectNameProblem(name) {
  if (typeof name !== 'string' || !PROJECT_RE.test(name)) {
    return 'The project name must be 1-64 characters: letters, digits, spaces, "." "_" "-"; it starts with a letter or digit and does not end with a space or dot.';
  }
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) return `"${name}" is a reserved name on Windows.`;
  return null;
}

/**
 * Vault settings of this machine and, when a repo is given, of that repo.
 * @param {string|null} root - repo root (null for the machine-wide part only)
 * @param {object} [env] - environment variables
 * @returns {{vault: string, missing: boolean, file: string, globalDir: string, project: string|null, projectDir: string|null}|null}
 *   null when no vault is configured; missing=true when its folder is not there (a drive not mounted)
 * @throws {Error} the config is invalid (a relative vault path, a bad project name)
 */
function resolveVault(root, env = process.env) {
  const file = globalConfigPath(env);
  const g = readJson(file);
  if (!g || g.vault === undefined) return null;
  if (typeof g.vault !== 'string' || !path.isAbsolute(g.vault)) throw new Error(`oap-memory: "vault" in ${file} must be an absolute folder path.`);
  const vault = path.resolve(g.vault);
  let project = null;
  if (root) {
    const p = readJson(projectConfigPath(root));
    if (p && p.project !== undefined) {
      const problem = projectNameProblem(p.project);
      if (problem || String(p.project).toLowerCase() === GLOBAL_DIR) {
        throw new Error(`oap-memory: invalid project name in ${projectConfigPath(root)}. ${problem || 'It cannot be _global.'}`);
      }
      project = p.project;
    }
  }
  return { vault, missing: !isDir(vault), file, globalDir: path.join(vault, GLOBAL_DIR), project, projectDir: project ? path.join(vault, project) : null };
}

/**
 * Error text for a store that needs the vault while its folder is missing. The memory must not silently fall back to
 * another place: that would look live and be stale.
 * @param {{vault: string, file: string}} v - result of resolveVault
 * @returns {string} message
 */
function missingMessage(v) {
  return `oap-memory: the Obsidian vault ${v.vault} (set in ${v.file}) does not exist. Mount or restore it, or point to another folder: knowledge.js vault init --path <folder>`;
}

/**
 * Light check for the hooks (run on every tool call): the vault folder if one is configured, else null. Never throws.
 * @param {object} [env] - environment variables
 * @returns {string|null} absolute vault folder
 */
function vaultRoot(env = process.env) {
  try {
    const g = readJson(globalConfigPath(env));
    return g && typeof g.vault === 'string' && path.isAbsolute(g.vault) ? path.resolve(g.vault) : null;
  } catch {
    return null;
  }
}

module.exports = {
  GLOBAL_DIR, MARKER, missingMessage, homeOf, globalConfigPath, projectConfigPath, readJson, isDir, projectNameProblem, resolveVault, vaultRoot,
};
