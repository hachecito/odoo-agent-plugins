'use strict';
// "knowledge.js vault ..." : link the memory to an Obsidian vault (optional). Every step that touches existing data
// copies first, checks the copy, writes the config and only then renames the old folder, so nothing is lost on a failure.
//   vault init --path <folder>            this machine: choose the vault; ~/.oap/knowledge moves to <vault>/_global
//   vault link --project <name>           this repo: keep its memory in <vault>/<name>, add the CLAUDE.local.md block
//   vault unlink [--native-memory on]     this repo: back to .oap/memory (the vault folder is left as it is); on = Claude Code's auto memory back on
//   vault status
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { writeFileAtomic } = require('./fsatomic');
const { ensureExcluded } = require('./root');
const V = require('./vault');
const { listSources, vaultProjectStore, vaultGlobalStore } = require('./knowledge/store');
const { loadIndex } = require('./knowledge/index');

const TEMPLATE = path.join(__dirname, '..', '..', 'templates', 'claude-local.md');
const BEGIN = '<!-- oap-memory:begin';
const END = '<!-- oap-memory:end -->';
const MARKER = V.MARKER;

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Copy the entries of a store folder into another one. Everything is checked before the first copy: an existing file
 * with different content stops the whole operation.
 * @param {string} srcDir - source store folder (entries/<category>/*.md, schema.json)
 * @param {string} dstDir - destination store folder
 * @returns {number} entries in the source
 */
function copyStore(srcDir, dstDir) {
  const src = listSources({ dir: srcDir, tasksDir: null });
  for (const s of src) {
    const dst = path.join(dstDir, s.rel);
    if (fs.existsSync(dst) && !fs.readFileSync(dst).equals(fs.readFileSync(s.file))) {
      throw new Error(`${s.rel} already exists in ${dstDir} with different content. Nothing was changed.`);
    }
  }
  for (const s of src) {
    const dst = path.join(dstDir, s.rel);
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(s.file, dst);
  }
  const schema = path.join(srcDir, 'schema.json');
  if (fs.existsSync(schema) && !fs.existsSync(path.join(dstDir, 'schema.json'))) {
    fs.mkdirSync(dstDir, { recursive: true });
    fs.copyFileSync(schema, path.join(dstDir, 'schema.json'));
  }
  const bad = src.filter((s) => !fs.existsSync(path.join(dstDir, s.rel)) || !fs.readFileSync(path.join(dstDir, s.rel)).equals(fs.readFileSync(s.file)));
  if (bad.length) throw new Error(`The copy to ${dstDir} does not match the source (${bad.map((b) => b.rel).join(', ')}). The old folder was kept.`);
  return src.length;
}

/**
 * Rename a folder to <name>.pre-vault-<date>, so a stale copy cannot be mistaken for the live memory.
 * @param {string} dir - folder
 * @returns {string|null} new path, or null if it could not be renamed
 */
function retire(dir) {
  let target = `${dir}.pre-vault-${today()}`;
  for (let i = 2; fs.existsSync(target); i++) target = `${dir}.pre-vault-${today()}-${i}`;
  try {
    fs.renameSync(dir, target);
    return target;
  } catch {
    return null;
  }
}

/**
 * Move a store folder to the vault: copy, verify, reindex, then (the caller writes the config in between) retire it.
 * @param {string} srcDir - old store folder
 * @param {object} dstStore - vault-backed store descriptor
 * @returns {{count: number, invalid: number}} what was copied
 */
function copyAndIndex(srcDir, dstStore) {
  const count = fs.existsSync(srcDir) ? copyStore(srcDir, dstStore.dir) : 0;
  const { invalid } = loadIndex(dstStore, { full: true });
  return { count, invalid: invalid.length };
}

/**
 * Identity of a repo: its origin URL, else its absolute path. Two repos with the same project name are told apart by it.
 * @param {string} root - repo root
 * @returns {string} identity
 */
function repoIdentity(root) {
  const r = spawnSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', timeout: 5000 });
  const url = r.status === 0 ? r.stdout.trim() : '';
  return (url || path.resolve(root)).toLowerCase().replace(/\\/g, '/').replace(/\.git$/, '');
}

/**
 * Insert or refresh the managed block of CLAUDE.local.md (the personal, git-ignored instructions of the repo).
 * @param {string} root - repo root
 * @returns {string} file path
 */
function applyBlock(root) {
  const file = path.join(root, 'CLAUDE.local.md');
  const block = fs.readFileSync(TEMPLATE, 'utf8').trim();
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const re = new RegExp(`${BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const next = re.test(cur) ? cur.replace(re, () => block) : `${cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n` : ''}${block}\n`;
  if (next !== cur) writeFileAtomic(file, next);
  return file;
}

/**
 * Remove the managed block from CLAUDE.local.md (the file goes away when nothing else is in it).
 * @param {string} root - repo root
 * @returns {boolean} true if a block was removed
 */
function dropBlock(root) {
  const file = path.join(root, 'CLAUDE.local.md');
  if (!fs.existsSync(file)) return false;
  const cur = fs.readFileSync(file, 'utf8');
  const re = new RegExp(`\\n*${BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n*`);
  if (!re.test(cur)) return false;
  const next = cur.replace(re, '\n').trim();
  if (next) writeFileAtomic(file, `${next}\n`);
  else fs.unlinkSync(file);
  return true;
}

/**
 * Turn off Claude Code's own auto memory for this repo (.claude/settings.local.json), so there is one memory.
 * @param {string} root - repo root
 * @returns {string} file path
 */
function disableNativeMemory(root) {
  const file = path.join(root, '.claude', 'settings.local.json');
  let cur = {};
  if (fs.existsSync(file)) {
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not valid JSON: set "autoMemoryEnabled": false in it by hand.`); }
  }
  if (cur.autoMemoryEnabled !== false) writeFileAtomic(file, `${JSON.stringify({ ...cur, autoMemoryEnabled: false }, null, 2)}\n`);
  ensureExcluded(root, '.claude/settings.local.json');
  return file;
}

/**
 * Write the machine-wide config and move ~/.oap/knowledge to <vault>/_global.
 * @param {object} flags - parsed flags
 * @param {object} ctx - {root, env, log}
 */
function init(flags, ctx) {
  const given = flags.path && flags.path[0];
  if (!given) throw new Error('vault init needs --path <vault folder> (an absolute path; the folder is created if missing).');
  const vault = path.resolve(given);
  fs.mkdirSync(vault, { recursive: true });
  const file = V.globalConfigPath(ctx.env);
  const old = V.readJson(file);
  const legacy = path.join(V.homeOf(ctx.env), '.oap', 'knowledge');
  const store = vaultGlobalStore(path.join(vault, V.GLOBAL_DIR), ctx.env);
  const moving = fs.existsSync(legacy);
  fs.mkdirSync(store.dir, { recursive: true });
  const { count, invalid } = moving ? copyAndIndex(legacy, store) : { count: 0, invalid: 0 };
  writeFileAtomic(file, `${JSON.stringify({ ...(old || {}), vault }, null, 2)}\n`);
  const kept = moving ? retire(legacy) : null;
  ctx.log(`Vault: ${vault}`);
  ctx.log(moving
    ? `Global knowledge: ${count} entries copied to ${store.dir}${invalid ? ` (${invalid} invalid: run "knowledge.js validate")` : ''}; the old folder is now ${kept || `${legacy} (could not be renamed: remove it by hand)`}.`
    : `Global knowledge: ${store.dir}`);
  if (old && old.vault && path.resolve(old.vault) !== vault) ctx.log(`The vault path was ${old.vault}. Only the path changed: move the folder yourself if you want its notes in the new place.`);
  ctx.log('Open this folder as a vault in Obsidian ("Open folder as vault"), then link each project: knowledge.js vault link --project <name>');
}

/**
 * Link the repo to a folder of the vault.
 * @param {object} flags - parsed flags
 * @param {object} ctx - {root, env, log}
 */
function link(flags, ctx) {
  const v = V.resolveVault(ctx.root, ctx.env);
  if (!v) throw new Error('No vault yet. Run once per machine: knowledge.js vault init --path <vault folder>');
  if (v.missing) throw new Error(V.missingMessage(v));
  const name = flags.project && flags.project[0];
  if (!name) throw new Error('vault link needs --project <name> (the folder of this repo inside the vault).');
  const problem = V.projectNameProblem(name) || (name.toLowerCase() === V.GLOBAL_DIR ? '"_global" is reserved.' : null);
  if (problem) throw new Error(problem);
  if (v.project && v.project !== name) throw new Error(`This repo is already linked as "${v.project}". Run "knowledge.js vault unlink" first.`);
  const dir = path.join(v.vault, name);
  const identity = repoIdentity(ctx.root);
  const marker = V.readJson(path.join(dir, MARKER));
  if (marker && marker.repo !== identity && !flags.adopt) {
    throw new Error(`The folder "${name}" in the vault belongs to another repo (${marker.repo}). Pick another name, or pass --adopt if it is the same repo cloned elsewhere.`);
  }
  if (!marker && fs.existsSync(path.join(dir, 'entries')) && !flags.adopt) {
    throw new Error(`The folder "${name}" already holds memory entries but no owner marker. Pass --adopt to use it for this repo.`);
  }
  ensureExcluded(ctx.root);
  const store = vaultProjectStore(ctx.root, dir, ctx.env);
  const legacy = path.join(ctx.root, '.oap', 'memory');
  const moving = fs.existsSync(legacy);
  const { count, invalid } = copyAndIndex(legacy, store);
  writeFileAtomic(path.join(dir, MARKER), `${JSON.stringify({ repo: identity, linked: today() }, null, 2)}\n`);
  writeFileAtomic(V.projectConfigPath(ctx.root), `${JSON.stringify({ ...(V.readJson(V.projectConfigPath(ctx.root)) || {}), project: name }, null, 2)}\n`);
  const kept = moving ? retire(legacy) : null;
  const block = applyBlock(ctx.root);
  ensureExcluded(ctx.root, 'CLAUDE.local.md');
  ctx.log(`Linked to ${dir}`);
  if (moving) ctx.log(`Memory: ${count} entries copied from .oap/memory${invalid ? ` (${invalid} invalid: run "knowledge.js validate")` : ''}; the old folder is now ${kept || `${legacy} (could not be renamed: remove it by hand)`}.`);
  ctx.log(`Instructions for Claude written to ${block} (git-ignored).`);
  if (String(flags['native-memory'] && flags['native-memory'][0]).toLowerCase() === 'off') {
    ctx.log(`Claude Code's own auto memory is off for this repo: ${disableNativeMemory(ctx.root)}`);
  } else if ((V.readJson(path.join(ctx.root, '.claude', 'settings.local.json')) || {}).autoMemoryEnabled !== false) {
    ctx.log('Claude Code\'s built-in auto memory is still on for this repo. To keep a single memory, re-run with --native-memory off (or set "autoMemoryEnabled": false in .claude/settings.local.json).');
  }
}

/**
 * Bring Claude Code's own auto memory back for this repo when the user asks (--native-memory on); otherwise say how.
 * @param {object} flags - parsed flags
 * @param {object} ctx - {root, env, log}
 */
function restoreNativeMemory(flags, ctx) {
  const file = path.join(ctx.root, '.claude', 'settings.local.json');
  const settings = V.readJson(file);
  if (!settings || settings.autoMemoryEnabled !== false) return;
  if (String(flags['native-memory'] && flags['native-memory'][0]).toLowerCase() === 'on') {
    const { autoMemoryEnabled, ...others } = settings;
    if (Object.keys(others).length) writeFileAtomic(file, `${JSON.stringify(others, null, 2)}\n`);
    else fs.unlinkSync(file);
    ctx.log('Claude Code\'s own auto memory is on again for this repo (removed "autoMemoryEnabled" from .claude/settings.local.json).');
  } else {
    ctx.log('Claude Code\'s auto memory is still off for this repo: run "vault unlink --native-memory on" to bring it back.');
  }
}

/**
 * Take the repo out of the vault: the store goes back to .oap/memory. The vault folder is not touched.
 * @param {object} flags - parsed flags (--native-memory on: also turn Claude Code's auto memory back on)
 * @param {object} ctx - {root, env, log}
 */
function unlink(flags, ctx) {
  const file = V.projectConfigPath(ctx.root);
  const cfg = V.readJson(file);
  if (!cfg || cfg.project === undefined) {
    ctx.log('This repo is not linked to a vault.');
    restoreNativeMemory(flags, ctx);
    return;
  }
  const { project, ...rest } = cfg;
  if (Object.keys(rest).length) writeFileAtomic(file, `${JSON.stringify(rest, null, 2)}\n`);
  else fs.unlinkSync(file);
  const dropped = dropBlock(ctx.root);
  ctx.log(`Unlinked from the vault folder "${project}": its notes stay there. Memory is .oap/memory again (empty unless you restore a .oap/memory.pre-vault-* folder by renaming it back).`);
  if (dropped) ctx.log('The oap-memory block was removed from CLAUDE.local.md.');
  restoreNativeMemory(flags, ctx);
}

/**
 * Show what is linked.
 * @param {object} flags - parsed flags
 * @param {object} ctx - {root, env, log}
 */
function status(flags, ctx) {
  let v;
  try {
    v = V.resolveVault(ctx.root, ctx.env);
  } catch (err) {
    ctx.log(err.message);
    return;
  }
  if (!v) { ctx.log('No vault configured on this machine: memory is in .oap/memory (project) and ~/.oap/knowledge (global).'); return; }
  if (v.missing) { ctx.log(V.missingMessage(v)); return; }
  const count = (store) => { const { rows, invalid } = loadIndex(store); return `${rows.filter((r) => r.scope !== 'task').length} entries${invalid.length ? `, ${invalid.length} invalid` : ''}`; };
  ctx.log(`Vault: ${v.vault}`);
  ctx.log(`Global knowledge: ${v.globalDir} (${count(vaultGlobalStore(v.globalDir, ctx.env))})`);
  if (v.project) {
    ctx.log(`This repo: linked as "${v.project}" (${count(vaultProjectStore(ctx.root, v.projectDir, ctx.env))})`);
    const local = path.join(ctx.root, 'CLAUDE.local.md');
    ctx.log(`CLAUDE.local.md block: ${fs.existsSync(local) && fs.readFileSync(local, 'utf8').includes(BEGIN) ? 'present' : 'MISSING (run vault link again)'}`);
    const settings = V.readJson(path.join(ctx.root, '.claude', 'settings.local.json'));
    ctx.log(`Claude Code auto memory in this repo: ${settings && settings.autoMemoryEnabled === false ? 'off' : 'on (a second memory; --native-memory off turns it off)'}`);
  } else {
    ctx.log('This repo: not linked (memory is in .oap/memory). Link it with: knowledge.js vault link --project <name>');
  }
}

/**
 * Entry point of "knowledge.js vault".
 * @param {string[]} pos - positionals (the subcommand first)
 * @param {object} flags - parsed flags
 * @param {{root: string, env?: object, log?: function}} ctx - repo root, environment, output function
 */
function vaultCmd(pos, flags, ctx) {
  const c = { env: process.env, log: console.log, ...ctx };
  const sub = pos[0];
  const table = { init, link, unlink, status };
  if (!table[sub]) throw new Error('Usage: vault init --path <vault folder> | vault link --project <name> [--native-memory off] [--adopt] | vault unlink [--native-memory on] | vault status');
  table[sub](flags, c);
}

module.exports = { vaultCmd, copyStore, applyBlock, dropBlock, repoIdentity };
