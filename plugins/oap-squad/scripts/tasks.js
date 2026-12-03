#!/usr/bin/env node
'use strict';
// Task folders of oap-squad: .oap/oap-squad/tasks/<AAAAMMDD-slug>/{task,plan,hallazgos}.md plus a one-line-per-task index.
// Usage: node tasks.js new --title "..." [--from task.md] | status <id> <status> | list   [--dir path]
const fs = require('fs');
const path = require('path');

const STATUSES = ['in-progress', 'completed', 'blocked', 'abandoned'];
const INDEX_HEADER = '# Squad tasks\n\nOne line per task: id · status · title. Each task folder holds task.md, aclaraciones.md (clarifications), plan.md and hallazgos.md (findings).\n\n';
const LINE_RE = /^- (\S+) · (\S+) · (.*)$/;
const FINDINGS_HEADER = '# Task findings\n\nDetails that only apply to this task. Reusable lessons go to the project memory (knowledge.js add).\n\n';

/**
 * Write a file atomically (temp file in the same folder, then rename). If Windows keeps refusing the rename (target
 * held open), it writes in place as before. oap-squad has no runtime dependency on oap-browser, so this mirrors
 * the writer in its fsatomic.js.
 * @param {string} file - target path
 * @param {string} data - content (utf8)
 */
function writeFileAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`);
  fs.writeFileSync(tmp, data, { encoding: 'utf8', flag: 'wx' });
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
        if (attempt >= 10) {
          fs.writeFileSync(file, data, 'utf8');
          return;
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 + Math.floor(Math.random() * 25 * (attempt + 1)));
      }
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* renamed, or already gone */ }
  }
}

/**
 * Find the configured repo root (.oap/oap-browser/config.json), walking up from a directory.
 * A bare .oap/ folder (e.g. a future global ~/.oap/) does not count.
 * @param {string} start - starting directory
 * @returns {string|null} root, or null
 */
function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.oap', 'oap-browser', 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Tasks directory of a repo.
 * @param {string} root - repo root
 * @returns {string} absolute path
 */
function tasksDir(root) {
  return path.join(root, '.oap', 'oap-squad', 'tasks');
}

/**
 * Turn a title into a short folder slug.
 * @param {string} title - task title
 * @returns {string} slug (a-z, 0-9, dashes; max 40)
 */
function slugify(title) {
  const s = title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'task';
}

/**
 * Read the index entries.
 * @param {string} root - repo root
 * @returns {Array<{id: string, status: string, title: string}>} entries in file order
 */
function readIndex(root) {
  const p = path.join(tasksDir(root), 'index.md');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).map((l) => LINE_RE.exec(l)).filter(Boolean)
    .map((m) => ({ id: m[1], status: m[2], title: m[3] }));
}

/**
 * Write the index entries.
 * @param {string} root - repo root
 * @param {Array<object>} entries - index entries
 */
function writeIndex(root, entries) {
  fs.mkdirSync(tasksDir(root), { recursive: true });
  const lines = entries.map((e) => `- ${e.id} · ${e.status} · ${e.title.replace(/[\r\n]+/g, ' ')}`);
  writeFileAtomic(path.join(tasksDir(root), 'index.md'), `${INDEX_HEADER}${lines.join('\n')}${lines.length ? '\n' : ''}`);
}

/**
 * Create a task folder and register it in the index.
 * @param {string} root - repo root
 * @param {{title: string, body?: string, date?: Date}} task - title, task text and creation date
 * @returns {{id: string, dir: string}} new task id and folder
 */
function newTask(root, task) {
  const date = (task.date || new Date()).toISOString().slice(0, 10).replace(/-/g, '');
  const base = `${date}-${slugify(task.title)}`;
  let id = base;
  for (let n = 2; fs.existsSync(path.join(tasksDir(root), id)); n++) id = `${base}-${n}`;
  const dir = path.join(tasksDir(root), id);
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, 'task.md'), task.body || `# ${task.title}\n`);
  writeFileAtomic(path.join(dir, 'hallazgos.md'), FINDINGS_HEADER);
  writeIndex(root, [...readIndex(root), { id, status: 'in-progress', title: task.title }]);
  return { id, dir };
}

/**
 * Change the status of an indexed task.
 * @param {string} root - repo root
 * @param {string} id - task id
 * @param {string} status - one of STATUSES
 * @returns {boolean} true if updated
 */
function setStatus(root, id, status) {
  const entries = readIndex(root);
  const hit = entries.find((e) => e.id === id);
  if (!hit || !STATUSES.includes(status)) return false;
  hit.status = status;
  writeIndex(root, entries);
  return true;
}

/**
 * Read the value following a --flag.
 * @param {string[]} args - arguments
 * @param {string} name - flag name without dashes
 * @returns {string|undefined} value
 */
function opt(args, name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Entry point. */
function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const root = findRoot(opt(args, 'dir') || process.cwd());
  if (!root) {
    console.error('No .oap/oap-browser/config.json: run /oap-browser:setup first.');
    process.exit(1);
  }
  if (cmd === 'new') {
    const title = opt(args, 'title');
    if (!title) {
      console.error('Usage: tasks.js new --title "..." [--from task.md]');
      process.exit(1);
    }
    const from = opt(args, 'from');
    const { id, dir } = newTask(root, { title, body: from ? fs.readFileSync(path.resolve(from), 'utf8') : undefined });
    console.log(JSON.stringify({ id, dir: path.relative(root, dir).split(path.sep).join('/') }));
  } else if (cmd === 'status') {
    if (!setStatus(root, args[0], args[1])) {
      console.error(`Invalid task or status. Statuses: ${STATUSES.join(', ')}`);
      process.exit(1);
    }
    console.log(`${args[0]}: ${args[1]}`);
  } else if (cmd === 'list') {
    const entries = readIndex(root);
    console.log(entries.length ? entries.map((e) => `${e.id} · ${e.status} · ${e.title}`).join('\n') : 'No tasks.');
  } else {
    console.error('Usage: tasks.js new --title "..." [--from task.md] | status <id> <status> | list  [--dir path]');
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { slugify, newTask, setStatus, readIndex, findRoot, STATUSES };
