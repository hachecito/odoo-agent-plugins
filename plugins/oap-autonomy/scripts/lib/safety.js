'use strict';
// Generic human gate for any project (PreToolUse). It only returns "ask" or "deny", never "allow": Claude Code keeps
// the most restrictive decision of all hooks, so this can never loosen a permission, the oap-browser guard or yolo.
const os = require('os');
const path = require('path');
const { splitCommand, programName } = require('./shell');

const ASK = 'ask';
const DENY = 'deny';
const RANK = { [DENY]: 2, [ASK]: 1 };
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Cheap pre-filter: commands mentioning none of these cannot match a rule (the hook runs on every shell call).
const RELEVANT = /\b(rm|rmdir|del|erase|rd|remove-item|ri|git|drop|truncate|delete|dropdb|dropuser|docker|podman|kubectl|helm|terraform|chmod|icacls|autonomy\.js)\b|settings(\.local)?\.json|oap-autonomy|[\\/]autonomy[\\/]/i;
// Folders whose recursive deletion is routine (build output, caches, temp).
const DISPOSABLE = /(^|[\\/])(tmp|temp|\.tmp|node_modules|dist|build|out|coverage|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.cache|\.next|\.turbo|target)([\\/]|$)/i;
// Files that hold permissions or the autonomy profile: changing them is a security decision.
const SECURITY_FILE = /(^|[\\/])\.claude[\\/]settings(\.local)?\.json$|(^|[\\/])\.oap[\\/](oap-autonomy|autonomy)[\\/]config\.json$/i;
const ODOO_HOST = /(^|@)[\w.-]+\.odoo\.(com|sh)$/i;
const SQL_DESTRUCTIVE = [
  [/\bdrop\s+(table|database|schema|view|index|user|role)\b/i, 'SQL DROP'],
  [/\btruncate\s+(table\s+)?[\w."]+/i, 'SQL TRUNCATE'],
  [/\bdelete\s+from\s+[\w."]+\s*(;|$|["')])/im, 'SQL DELETE without WHERE'],
  [/\bupdate\s+[\w."]+\s+set\s+(?:(?!\bwhere\b)[^;"'])*?(;|$|["')])/im, 'SQL UPDATE without WHERE'],
];

/**
 * Keep the most restrictive result.
 * @param {Array<object|null>} results - partial results
 * @returns {{decision: string, reason: string}|null} merged result
 */
function strictest(results) {
  const list = results.filter(Boolean).sort((a, b) => RANK[b.decision] - RANK[a.decision]);
  if (!list.length) return null;
  const top = list.filter((r) => r.decision === list[0].decision);
  return { decision: list[0].decision, reason: [...new Set(top.map((r) => r.reason))].join(' ') };
}

/**
 * Tell whether a flag token holds a short option letter (-rf, -fr, -Rf...).
 * @param {string} tok - token
 * @param {string} letters - letters to look for (any)
 * @returns {boolean} true if present
 */
function hasShort(tok, letters) {
  return /^-[a-zA-Z]+$/.test(tok) && [...letters].some((l) => tok.slice(1).includes(l));
}

/**
 * Tell whether every target path is disposable (temp, build output, caches).
 * @param {string[]} targets - path arguments
 * @returns {boolean} true if all are disposable
 */
function allDisposable(targets) {
  const tmp = path.resolve(os.tmpdir()).toLowerCase();
  return targets.length > 0 && targets.every((t) => {
    const clean = t.replace(/^["']|["']$/g, '');
    return DISPOSABLE.test(clean) || path.resolve(clean).toLowerCase().startsWith(tmp) || /^\$env:temp|^%temp%|^\$TMPDIR|^\/tmp\//i.test(clean);
  });
}

/**
 * Evaluate one shell segment.
 * @param {string[]} tokens - segment tokens
 * @param {object} cfg - effective config
 * @returns {Array<object>} findings
 */
function segmentRules(tokens, cfg) {
  const out = [];
  const level = cfg.safety.destructive;
  const prog = programName(tokens[0] || '');
  const args = tokens.slice(1);
  const lower = args.map((a) => a.toLowerCase());
  const plain = args.filter((a) => !a.startsWith('-'));

  if (prog === 'rm' && args.some((a) => hasShort(a, 'rR') || a === '--recursive') && !allDisposable(plain)) {
    out.push({ decision: level, reason: `Recursive delete (${plain.join(' ') || '?'}).` });
  }
  if (['remove-item', 'ri', 'rd', 'rmdir', 'del', 'erase'].includes(prog)
    && lower.some((a) => /^-r(ecurse)?$|^\/s$/.test(a)) && !allDisposable(plain)) {
    out.push({ decision: level, reason: `Recursive delete (${plain.join(' ') || '?'}).` });
  }
  if (prog === 'git') {
    // Skip global options, including those taking a value (git -C dir, -c key=value).
    let i = 0;
    // "-c" also covers "-C": the tokens are lowercased.
    while (i < lower.length && lower[i].startsWith('-')) i += ['-c', '--git-dir', '--work-tree', '--namespace'].includes(lower[i]) ? 2 : 1;
    const sub = lower[i];
    const rest = lower.slice(i + 1);
    if (sub === 'reset' && rest.includes('--hard')) out.push({ decision: level, reason: 'git reset --hard discards uncommitted work.' });
    if (sub === 'clean' && rest.some((a) => hasShort(a, 'f') || a === '--force')) out.push({ decision: level, reason: 'git clean deletes untracked files.' });
    if (sub === 'push' && rest.some((a) => a === '--force' || a === '-f' || a.startsWith('--force-with-lease') || /^\+/.test(a) || a === '--mirror' || a === '--delete' || hasShort(a, 'f'))) {
      out.push({ decision: level, reason: 'Force push, mirror or remote branch deletion rewrites shared history.' });
    }
    if (sub === 'branch' && (args.includes('-D') || (rest.includes('--delete') && rest.includes('--force')))) out.push({ decision: level, reason: 'git branch -D deletes a branch with unmerged work.' });
    if (sub === 'stash' && ['clear', 'drop'].includes(rest[0])) out.push({ decision: level, reason: `git stash ${rest[0]} deletes stashed work.` });
    if ((sub === 'checkout' && rest.includes('--') && rest.includes('.')) || (sub === 'restore' && rest.includes('.') && !rest.includes('--staged'))) {
      out.push({ decision: level, reason: 'Discards all local changes.' });
    }
  }
  if (['dropdb', 'dropuser'].includes(prog)) out.push({ decision: level, reason: `${prog} deletes a database object.` });
  if (['docker', 'podman'].includes(prog)) {
    const j = lower.join(' ');
    if (/\bvolume\s+(rm|prune)\b|\bsystem\s+prune\b|\bcompose\b.*\bdown\b.*(\s-v\b|--volumes)/.test(j)) out.push({ decision: level, reason: 'Deletes container volumes (data).' });
  }
  if (prog === 'kubectl' && lower[0] === 'delete') out.push({ decision: level, reason: 'kubectl delete removes cluster resources.' });
  if (prog === 'helm' && ['uninstall', 'delete'].includes(lower[0])) out.push({ decision: level, reason: 'helm uninstall removes a release.' });
  if (prog === 'terraform' && (lower[0] === 'destroy' || (lower[0] === 'apply' && lower.includes('-destroy')))) out.push({ decision: level, reason: 'terraform destroy removes infrastructure.' });
  if (prog === 'chmod' && lower.some((a) => /^0?777$|^a\+rwx$/.test(a))) out.push({ decision: cfg.safety.security_changes, reason: 'chmod 777 opens a file to everyone.' });
  if (prog === 'icacls' && lower.some((a) => /everyone:\(?f/i.test(a))) out.push({ decision: cfg.safety.security_changes, reason: 'Grants full control to everyone.' });
  // Changing the autonomy profile is the user's call, never the agent's.
  if (args.some((a) => /(^|[\\/])autonomy\.js$/i.test(a))) {
    const i = args.findIndex((a) => /(^|[\\/])autonomy\.js$/i.test(a));
    if ((lower[i + 1] === 'profile' && lower[i + 2] === 'set') || ['on', 'off'].includes(lower[i + 1])) {
      out.push({ decision: cfg.safety.security_changes, reason: 'Changing the autonomy profile: only the user decides it.' });
    }
  }
  // Shell writes to permission or profile files.
  const redirects = tokens.redirects || [];
  if ([...redirects, ...args].some((a) => SECURITY_FILE.test(a.replace(/^["']|["']$/g, '')))
    && (redirects.length || ['tee', 'cp', 'mv', 'copy', 'move', 'set-content', 'add-content', 'out-file', 'copy-item', 'move-item', 'sed', 'new-item'].includes(prog))) {
    out.push({ decision: cfg.safety.security_changes, reason: 'Writing permission or autonomy settings from the shell.' });
  }
  return out;
}

/**
 * Evaluate a shell command line (also nested bash -c / powershell -Command strings).
 * @param {string} command - command line
 * @param {object} cfg - effective config
 * @param {number} [depth] - nesting depth
 * @returns {{decision: string, reason: string}|null} decision
 */
function evaluateCommand(command, cfg, depth = 0) {
  const results = [];
  for (const re of cfg.safety.production_patterns || []) {
    if (new RegExp(re, 'i').test(command)) results.push({ decision: DENY, reason: `Matches a production pattern (${re}): production is off limits.` });
  }
  // Remote commands to Odoo.sh hosts belong to the oap-browser guard, which knows staging from production.
  const segments = splitCommand(command).filter((t) => !(programName(t[0] || '') === 'ssh' && t.slice(1).some((a) => ODOO_HOST.test(a))));
  const local = segments.map((t) => [...t, ...(t.redirects || [])].join(' ')).join(' ; ');
  for (const [re, label] of SQL_DESTRUCTIVE) {
    if (re.test(local)) results.push({ decision: cfg.safety.destructive, reason: `${label} deletes or rewrites data.` });
  }
  if (!RELEVANT.test(local)) return strictest(results);
  for (const tokens of segments) {
    results.push(...segmentRules(tokens, cfg));
    if (depth < 3) {
      for (const t of tokens.slice(1)) if (/\s/.test(t) && RELEVANT.test(t)) results.push(evaluateCommand(t, cfg, depth + 1));
    }
  }
  return strictest(results);
}

/**
 * Evaluate a PreToolUse event.
 * @param {object} event - hook input {tool_name, tool_input}
 * @param {object} cfg - effective config
 * @returns {{decision: string, reason: string}|null} decision, null = no opinion
 */
function evaluate(event, cfg) {
  const name = event.tool_name || '';
  const input = event.tool_input || {};
  if (FILE_TOOLS.has(name)) {
    const target = String(input.file_path || input.notebook_path || '');
    return SECURITY_FILE.test(target)
      ? { decision: cfg.safety.security_changes, reason: `Editing ${path.basename(target)} changes permissions or the autonomy profile: confirm.` }
      : null;
  }
  if (SHELL_TOOLS.has(name)) return evaluateCommand(String(input.command || ''), cfg);
  return null;
}

module.exports = { evaluate, evaluateCommand, strictest, ASK, DENY, SECURITY_FILE };
