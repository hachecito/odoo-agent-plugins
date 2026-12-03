'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { slugify, newTask, setStatus, readIndex, findRoot } = require('../scripts/tasks');

/**
 * Create a temp repo with an .oap folder.
 * @returns {string} repo root
 */
function tmpRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oap-squad-'));
  fs.mkdirSync(path.join(root, '.oap', 'oap-browser'), { recursive: true });
  fs.writeFileSync(path.join(root, '.oap', 'oap-browser', 'config.json'), '{}');
  return root;
}

test('slugify: accents, symbols and length', () => {
  assert.strictEqual(slugify('Vistas y menús: corrección #2'), 'vistas-y-menus-correccion-2');
  assert.strictEqual(slugify('!!!'), 'task');
  assert.ok(slugify('x'.repeat(80)).length <= 40);
});

test('newTask: folder with task, findings and index line; unique ids; status updates', () => {
  const root = tmpRepo();
  const date = new Date('2026-01-02T10:00:00Z');
  const a = newTask(root, { title: 'Campo nuevo', body: '# Tarea\ntexto', date });
  const b = newTask(root, { title: 'Campo nuevo', date });
  assert.strictEqual(a.id, '20260102-campo-nuevo');
  assert.strictEqual(b.id, '20260102-campo-nuevo-2');
  assert.strictEqual(fs.readFileSync(path.join(a.dir, 'task.md'), 'utf8'), '# Tarea\ntexto');
  assert.ok(fs.existsSync(path.join(a.dir, 'hallazgos.md')));
  assert.strictEqual(setStatus(root, a.id, 'completed'), true);
  assert.strictEqual(setStatus(root, a.id, 'done'), false);
  assert.strictEqual(setStatus(root, 'missing', 'completed'), false);
  assert.strictEqual(setStatus(root, b.id, 'bloqueada'), false);
  assert.strictEqual(setStatus(root, b.id, 'blocked'), true);
  assert.deepStrictEqual(readIndex(root).map((e) => [e.id, e.status]), [[a.id, 'completed'], [b.id, 'blocked']]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('findRoot: needs the oap-browser config, a bare .oap folder is not a project', () => {
  const root = tmpRepo();
  fs.mkdirSync(path.join(root, 'sub', '.oap'), { recursive: true });
  assert.strictEqual(findRoot(path.join(root, 'sub')), root);
  fs.rmSync(root, { recursive: true, force: true });
});
