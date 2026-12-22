'use strict';
// Memory safeguards for every plugin that uses oap-memory. This hook only restricts (ask/deny) and never approves:
// Claude Code keeps the most restrictive decision of all PreToolUse hooks (checked with Claude Code 2.1.332).
const path = require('path');
const { splitCommand, programName } = require('./shell');
const fs = require('fs');
const { vaultRoot, GLOBAL_DIR, MARKER } = require('./vault');

const ASK = 'ask';
const DENY = 'deny';
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
// Project memory (.oap/memory/) and global knowledge (~/.oap/knowledge/).
const MEMORY_FILE = /(^|[\\/])\.oap[\\/](memory|knowledge)[\\/]/;
const MEMORY_PATH = /\.oap[\\/](memory|knowledge)[\\/]/;
// Commands mentioning none of these words cannot touch the memory: the hook stays silent (it runs in every session).
const RELEVANT = /\.oap|knowledge|mem\.js|oap\.js/i;
const WRITER_PROGRAMS = new Set(['tee', 'cp', 'mv', 'rm', 'del', 'copy', 'move', 'set-content', 'add-content', 'out-file', 'copy-item', 'move-item', 'remove-item', 'new-item', 'sc', 'ac', 'ni']);
const KNOWLEDGE_WRITES = new Set(['add', 'update', 'deprecate', 'remove', 'reindex', 'task-summary', 'session', 'vault']);
const DECISION_RANK = { [DENY]: 2, [ASK]: 1 };

/**
 * Normalize a path for comparing: forward slashes, Git Bash /c/... turned into c:/..., lower case on Windows.
 * @param {string} p - path or text
 * @returns {string} normalized text
 */
function normPath(p) {
  let s = String(p).replace(/\\/g, '/');
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(s);
  if (m && process.platform === 'win32') s = `${m[1]}:/${m[2]}`;
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

/**
 * Tell whether a path is memory inside the Obsidian vault: <vault>/_global/**, <vault>/<project>/entries/** and the
 * generated index.md, log.md and schema.json of a store folder. The rest of the vault (the user's own notes) is not guarded.
 * @param {string} target - absolute path
 * @param {string|null} vault - vault folder, null when none is configured
 * @returns {boolean} true for a memory page
 */
function inVaultMemory(target, vault) {
  if (!vault) return false;
  const root = normPath(vault).replace(/\/+$/, '');
  const t = normPath(target);
  if (!t.startsWith(`${root}/`)) return false;
  const parts = t.slice(root.length + 1).split('/');
  if (parts[0] === GLOBAL_DIR) return true;
  // A project folder is told from the user's own folders by its owner marker.
  if (parts.length < 2 || !(parts[1] === 'entries' || (parts.length === 2 && ['index.md', 'log.md', 'schema.json'].includes(parts[1])))) return false;
  try {
    return fs.existsSync(path.join(vault, parts[0], MARKER));
  } catch {
    return false;
  }
}

/**
 * Command text with Git Bash drive paths (/c/Users/...) turned into c:/Users/... (Windows only).
 * @param {string} text - command text
 * @returns {string} text
 */
function driveForm(text) {
  return process.platform === 'win32' ? String(text).replace(/(^|[\s"'=<>(;|&])\/([a-zA-Z])\//g, '$1$2:/') : String(text);
}

/**
 * Tell whether a shell command mentions the vault or one of the usual memory words.
 * @param {string} command - command text
 * @param {string|null} vault - vault folder
 * @returns {boolean} true if worth evaluating
 */
function relevant(command, vault) {
  return RELEVANT.test(command) || Boolean(vault && normPath(driveForm(command)).includes(normPath(vault)));
}

/**
 * Keep the most restrictive of several decisions.
 * @param {Array<object|null>} results - partial results
 * @returns {{decision: string, reason: string}|null} merged result
 */
function merge(results) {
  return results.filter(Boolean).sort((a, b) => DECISION_RANK[b.decision] - DECISION_RANK[a.decision])[0] || null;
}

/**
 * Resolve a cd target (also /c/... paths of Git Bash on Windows).
 * @param {string} base - current folder
 * @param {string} p - target
 * @returns {string} absolute folder
 */
function resolveDir(base, p) {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  if (m && process.platform === 'win32') return path.resolve(`${m[1]}:${m[2] || '/'}`);
  return path.resolve(base, p);
}

/**
 * Find the knowledge command a segment runs: knowledge.js directly, or through oap.js / mem.js.
 * @param {string[]} tokens - segment tokens
 * @returns {{tool: string, sub: string|undefined, args: string[]}|null} knowledge command
 */
function memoryCommand(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const base = t.replace(/\\/g, '/').split('/').pop().toLowerCase();
    if (base === 'knowledge.js') return { tool: 'knowledge', sub: tokens[i + 1], args: tokens.slice(i + 2) };
    if (base === 'oap.js' && /^knowledge(\.js)?$/.test(tokens[i + 1] || '')) {
      return { tool: 'knowledge', sub: tokens[i + 2], args: tokens.slice(i + 3) };
    }
    // mem.js forwards everything to knowledge.js.
    if (base === 'mem.js') return { tool: 'knowledge', sub: tokens[i + 1], args: tokens.slice(i + 2) };
  }
  return null;
}

/**
 * Evaluate one shell segment.
 * @param {string[]} tokens - segment tokens (with .redirects)
 * @param {{subagent: boolean, sessionActive: function, dir: string}} ctx - context
 * @returns {{decision: string, reason: string}|null} decision
 */
function evaluateSegment(tokens, ctx) {
  const results = [];
  const mc = memoryCommand(tokens);
  if (mc && mc.sub === 'remove') results.push({ decision: ASK, reason: 'knowledge.js remove: confirm with the user.' });
  if (mc && ctx.subagent && ctx.sessionActive(ctx.dir)) {
    const readOnly = (mc.sub === 'session' && ['status', 'report'].includes(mc.args[0])) || (mc.sub === 'vault' && mc.args[0] === 'status');
    if (KNOWLEDGE_WRITES.has(mc.sub) && !readOnly) {
      results.push({ decision: DENY, reason: `knowledge.js ${mc.sub} from a subagent blocked: hand the lesson back to the orchestrator, which records it.` });
    }
  }
  // Only real writes count: a redirection to a memory file or a writing program naming it (reading is free).
  const prog = programName(tokens[0] || '');
  const writer = WRITER_PROGRAMS.has(prog) || (prog === 'sed' && tokens.some((t) => /^(-i|--in-place)/.test(t) || /^-[a-zA-Z]*i/.test(t)));
  const isMemory = (t) => MEMORY_PATH.test(t) || inVaultMemory(t, ctx.vault);
  if ((tokens.redirects || []).some(isMemory) || (writer && tokens.slice(1).some(isMemory))) {
    results.push({ decision: ASK, reason: 'Changing the project memory or global knowledge from the shell: confirm (use knowledge.js).' });
  }
  // Nested shells (bash -c "...", powershell -Command "..."): evaluate the quoted command too.
  if ((ctx.depth || 0) < 3) {
    for (const t of tokens.slice(1)) {
      if (/\s/.test(t) && relevant(t, ctx.vault)) results.push(evaluateCommand(t, { ...ctx, depth: (ctx.depth || 0) + 1 }));
    }
  }
  return merge(results);
}

/**
 * Evaluate a shell command line.
 * @param {string} command - command line
 * @param {{subagent: boolean, sessionActive: function, dir: string, depth?: number}} ctx - context
 * @returns {{decision: string, reason: string}|null} decision
 */
function evaluateCommand(command, ctx) {
  if (!relevant(command, ctx.vault)) return null;
  const results = [];
  let dir = ctx.dir;
  for (const tokens of splitCommand(command)) {
    const prog = programName(tokens[0] || '');
    const rest = tokens.slice(1).filter((t) => !t.startsWith('-'));
    if (['cd', 'set-location', 'pushd', 'sl'].includes(prog) && rest[0]) {
      dir = resolveDir(dir, rest[0]);
      continue;
    }
    results.push(evaluateSegment(tokens, { ...ctx, dir }));
  }
  return merge(results);
}

/**
 * Evaluate a PreToolUse event.
 * @param {object} event - hook input {tool_name, tool_input, cwd, agent_id}
 * @param {{sessionActive: function, vault?: string|null}} deps - sessionActive(dir) tells whether a memory session is
 *   open there; vault is the Obsidian vault folder (read from the global config when not given)
 * @returns {{decision: string, reason: string}|null} decision, null = no opinion
 */
function evaluate(event, deps) {
  const vault = deps.vault !== undefined ? deps.vault : vaultRoot();
  const name = event.tool_name || '';
  const input = event.tool_input || {};
  if (FILE_TOOLS.has(name)) {
    const target = String(input.file_path || input.notebook_path || '');
    return MEMORY_FILE.test(target) || inVaultMemory(target, vault)
      ? { decision: ASK, reason: `Direct edit of ${path.basename(target)} in the memory: confirm with the user (use knowledge.js).` }
      : null;
  }
  if (SHELL_TOOLS.has(name)) {
    return evaluateCommand(String(input.command || ''), { subagent: Boolean(event.agent_id), sessionActive: deps.sessionActive, dir: event.cwd || process.cwd(), vault });
  }
  return null;
}

module.exports = { evaluate, evaluateCommand, memoryCommand, inVaultMemory, ASK, DENY, MEMORY_FILE };
