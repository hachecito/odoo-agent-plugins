'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { serializeEntry, SCHEMA_VERSION } = require('../scripts/lib/knowledge/schema');
const { projectStore, globalStore, entryPath } = require('../scripts/lib/knowledge/store');
const { loadIndex } = require('../scripts/lib/knowledge/index');
const { search } = require('../scripts/lib/knowledge/search');
const { diffRows, logLines, renderIndex, BULK } = require('../scripts/lib/knowledge/views');
const { resolveVault, projectNameProblem } = require('../scripts/lib/vault');
const { vaultCmd, applyBlock, dropBlock } = require('../scripts/lib/vault-cmd');
const { inVaultMemory } = require('../scripts/lib/memguard');

const CLI = path.join(__dirname, '..', 'scripts', 'knowledge.js');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oap-vault-')));

/** A machine: isolated home, a git repo and a vault folder path (not created yet). */
function machine() {
  const base = tmp();
  const root = path.join(base, 'repo');
  fs.mkdirSync(root);
  spawnSync('git', ['-C', root, 'init', '-q']);
  return { base, root, home: path.join(base, 'home'), vault: path.join(base, 'vault'), env: { OAP_HOME: path.join(base, 'home') } };
}

/** Run "vault <sub>" in-process; returns the lines printed. */
function vault(m, sub, flags = {}, root = m.root) {
  const lines = [];
  vaultCmd([sub], flags, { root, env: m.env, log: (s) => lines.push(s) });
  return lines.join('\n');
}

/** Write an entry straight into a store and reindex it. */
function put(store, over = {}, body = '## Fact\nx\n') {
  const data = {
    id: 'p-20261126-0001', title: 'Titulo', type: 'gotcha', scope: 'project', category: 'tests', tags: [], odoo_versions: [],
    status: 'observed', summary: 'Resumen', evidence: [], superseded_by: null, promoted_to: null,
    created: '2026-11-26', updated: '2026-11-26', schema_version: SCHEMA_VERSION, ...over,
  };
  const f = entryPath(store, data.category, data.id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, serializeEntry(data, body));
  loadIndex(store, { locked: true });
  return f;
}

test('without a vault configured nothing changes: stores stay in .oap/memory and ~/.oap/knowledge', () => {
  const m = machine();
  assert.strictEqual(resolveVault(m.root, m.env), null);
  assert.strictEqual(projectStore(m.root, m.env).dir, path.join(m.root, '.oap', 'memory'));
  assert.strictEqual(projectStore(m.root, m.env).vault, undefined);
  assert.strictEqual(globalStore(m.env).dir, path.join(m.home, '.oap', 'knowledge'));
  assert.strictEqual(vault(m, 'status').startsWith('No vault configured'), true);
});

test('config errors are loud: a missing vault folder or a bad project name never falls back silently', () => {
  const m = machine();
  fs.mkdirSync(path.join(m.home, '.oap', 'oap-memory'), { recursive: true });
  const g = path.join(m.home, '.oap', 'oap-memory', 'config.json');
  fs.writeFileSync(g, JSON.stringify({ vault: 'relative/path' }));
  assert.throws(() => globalStore(m.env), /absolute folder path/);
  fs.writeFileSync(g, JSON.stringify({ vault: m.vault }));
  assert.throws(() => globalStore(m.env), /does not exist/);
  fs.mkdirSync(m.vault);
  assert.strictEqual(globalStore(m.env).dir, path.join(m.vault, '_global'));
  fs.mkdirSync(path.join(m.root, '.oap', 'oap-memory'), { recursive: true });
  for (const bad of ['_global', '..', 'a/b', '.hidden', 'CON', 'x '.trim() + ' ']) {
    fs.writeFileSync(path.join(m.root, '.oap', 'oap-memory', 'config.json'), JSON.stringify({ project: bad }));
    assert.throws(() => projectStore(m.root, m.env), /project name|reserved|_global/, bad);
  }
  assert.strictEqual(projectNameProblem('Acme Odoo 17'), null);
  assert.notStrictEqual(projectNameProblem('x'.repeat(70)), null);
});

test('vault init + link: entries move to the vault, old folders are kept renamed, index and lock stay out of the vault', () => {
  const m = machine();
  // Existing data before the vault: one project entry and one global entry.
  const oldProject = projectStore(m.root, m.env);
  put(oldProject, { id: 'p-20261126-aaaa', title: 'Old project lesson', summary: 'Quants must exist before reserving' });
  const oldGlobal = globalStore(m.env);
  put(oldGlobal, { id: 'g-20261126-bbbb', scope: 'global', category: 'odoo', title: 'Old global lesson', summary: 'Public odoo knowledge' });
  vault(m, 'init', { path: [m.vault] });
  const link = vault(m, 'link', { project: ['demo'], 'native-memory': ['off'] });
  assert.match(link, /1 entries copied from \.oap\/memory/);

  const ps = projectStore(m.root, m.env);
  const gs = globalStore(m.env);
  assert.strictEqual(ps.dir, path.join(m.vault, 'demo'));
  assert.strictEqual(gs.dir, path.join(m.vault, '_global'));
  assert.ok(fs.existsSync(path.join(m.vault, 'demo', 'entries', 'tests', 'p-20261126-aaaa.md')));
  assert.ok(fs.existsSync(path.join(m.vault, '_global', 'entries', 'odoo', 'g-20261126-bbbb.md')));
  // Old folders renamed (kept as a backup), not left in place.
  assert.ok(!fs.existsSync(path.join(m.root, '.oap', 'memory')));
  assert.ok(fs.readdirSync(path.join(m.root, '.oap')).some((f) => f.startsWith('memory.pre-vault-')));
  assert.ok(fs.readdirSync(path.join(m.home, '.oap')).some((f) => f.startsWith('knowledge.pre-vault-')));
  // The derived index and the lock are not in the vault.
  assert.ok(!fs.existsSync(path.join(m.vault, 'demo', '_index')) && !fs.existsSync(path.join(m.vault, 'demo', '.lock')));
  assert.ok(fs.existsSync(path.join(m.root, '.oap', 'oap-memory', 'state', '_index', 'catalog.jsonl')));
  assert.ok(fs.existsSync(path.join(m.home, '.oap', 'oap-memory', 'state-global', '_index', 'catalog.jsonl')));
  // The views exist, list the entry and are never indexed as entries.
  const idx = fs.readFileSync(path.join(m.vault, 'demo', 'index.md'), 'utf8');
  assert.match(idx, /\[Old project lesson\]\(entries\/tests\/p-20261126-aaaa\.md\)/);
  assert.match(fs.readFileSync(path.join(m.vault, 'demo', 'log.md'), 'utf8'), /^## \[\d{4}-\d{2}-\d{2}\] add \| Old project lesson \(p-20261126-aaaa\)$/m);
  assert.strictEqual(loadIndex(ps).rows.length, 1);
  // Search finds both stores, from the vault.
  const found = search([ps, gs], 'quants reserving', {});
  assert.strictEqual(found.results[0].row.id, 'p-20261126-aaaa');
  // Local files: the CLAUDE.local.md block, the settings and the git exclusions.
  assert.match(fs.readFileSync(path.join(m.root, 'CLAUDE.local.md'), 'utf8'), /oap-memory:begin[\s\S]*oap-memory:recall[\s\S]*oap-memory:save[\s\S]*oap-memory:end/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(m.root, '.claude', 'settings.local.json'), 'utf8')), { autoMemoryEnabled: false });
  const exclude = fs.readFileSync(path.join(m.root, '.git', 'info', 'exclude'), 'utf8');
  for (const line of ['.oap/', 'CLAUDE.local.md', '.claude/settings.local.json']) assert.ok(exclude.split(/\r?\n/).includes(line), line);
  // Running link again changes nothing and loses nothing.
  vault(m, 'link', { project: ['demo'] });
  assert.strictEqual(loadIndex(projectStore(m.root, m.env)).rows.length, 1);
  assert.match(vault(m, 'status'), /linked as "demo" \(1 entries\)[\s\S]*block: present/);
});

test('vault link: a project folder of another repo is refused unless adopted; a second repo gets its own folder', () => {
  const m = machine();
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  const other = path.join(m.base, 'other');
  fs.mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  assert.throws(() => vault(m, 'link', { project: ['demo'] }, other), /belongs to another repo/);
  vault(m, 'link', { project: ['demo'], adopt: [true] }, other);
  assert.throws(() => vault(m, 'link', { project: ['demo2'] }), /already linked as "demo"/);
  assert.throws(() => vault(m, 'link', { project: ['_global'] }), /project name/);
  const third = path.join(m.base, 'third');
  fs.mkdirSync(third);
  vault(m, 'link', { project: ['third'] }, third);
  assert.deepStrictEqual(fs.readdirSync(m.vault).filter((d) => !d.startsWith('.')).sort(), ['_global', 'demo', 'third']);
});

test('vault link: a conflicting file in the vault stops everything and keeps the old folder', () => {
  const m = machine();
  const old = projectStore(m.root, m.env);
  put(old, { id: 'p-20261126-cccc', title: 'Lesson', summary: 'First text' });
  vault(m, 'init', { path: [m.vault] });
  const clash = path.join(m.vault, 'demo', 'entries', 'tests');
  fs.mkdirSync(clash, { recursive: true });
  fs.writeFileSync(path.join(clash, 'p-20261126-cccc.md'), 'different');
  fs.writeFileSync(path.join(m.vault, 'demo', '.oap-project.json'), JSON.stringify({ repo: 'x' }));
  assert.throws(() => vault(m, 'link', { project: ['demo'], adopt: [true] }), /different content/);
  assert.ok(fs.existsSync(path.join(m.root, '.oap', 'memory', 'entries', 'tests', 'p-20261126-cccc.md')));
  assert.strictEqual(fs.existsSync(path.join(m.root, '.oap', 'oap-memory', 'config.json')), false);
});

test('vault unlink: back to .oap/memory, the block is removed, the vault notes stay', () => {
  const m = machine();
  fs.writeFileSync(path.join(m.root, 'CLAUDE.local.md'), '# My own notes\n\nKeep me.\n');
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  put(projectStore(m.root, m.env), { id: 'p-20261126-dddd', title: 'In the vault', summary: 'Stays after unlink' });
  assert.match(fs.readFileSync(path.join(m.root, 'CLAUDE.local.md'), 'utf8'), /# My own notes[\s\S]*oap-memory:begin/);
  vault(m, 'unlink');
  assert.strictEqual(projectStore(m.root, m.env).dir, path.join(m.root, '.oap', 'memory'));
  assert.strictEqual(fs.readFileSync(path.join(m.root, 'CLAUDE.local.md'), 'utf8'), '# My own notes\n\nKeep me.\n');
  assert.ok(fs.existsSync(path.join(m.vault, 'demo', 'entries', 'tests', 'p-20261126-dddd.md')));
  assert.match(vault(m, 'unlink'), /not linked/);
});

test('vault unlink --native-memory on brings Claude Code\'s auto memory back; without it the command says how', () => {
  const m = machine();
  const settings = path.join(m.root, '.claude', 'settings.local.json');
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'], 'native-memory': ['off'] });
  assert.strictEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).autoMemoryEnabled, false);
  assert.doesNotMatch(vault(m, 'link', { project: ['demo'] }), /still on/, 'linking again must not claim it is on');
  assert.match(vault(m, 'unlink'), /native-memory on/);
  assert.strictEqual(JSON.parse(fs.readFileSync(settings, 'utf8')).autoMemoryEnabled, false);
  // Still works once the repo is unlinked; other keys of the file are kept, an empty file goes away.
  fs.writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false, keep: 1 }));
  assert.match(vault(m, 'unlink', { 'native-memory': ['on'] }), /on again/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { keep: 1 });
  fs.writeFileSync(settings, JSON.stringify({ autoMemoryEnabled: false }));
  vault(m, 'unlink', { 'native-memory': ['on'] });
  assert.ok(!fs.existsSync(settings));
});

test('CLAUDE.local.md block: refreshed in place, never duplicated, the file goes when nothing else is in it', () => {
  const m = machine();
  const file = path.join(m.root, 'CLAUDE.local.md');
  applyBlock(m.root);
  applyBlock(m.root);
  assert.strictEqual((fs.readFileSync(file, 'utf8').match(/oap-memory:begin/g) || []).length, 1);
  assert.strictEqual(dropBlock(m.root), true);
  assert.strictEqual(fs.existsSync(file), false);
  assert.strictEqual(dropBlock(m.root), false);
});

test('Obsidian rewrites the frontmatter (block lists, empty values, extra keys): the entry stays valid and searchable', () => {
  const m = machine();
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  const store = projectStore(m.root, m.env);
  const f = put(store, { id: 'p-20261126-eeee', title: 'Quant reservation', summary: 'Reserve the quant first', tags: ['stock'], evidence: ['odoo/odoo@17.0:a.py:1'] });
  let text = fs.readFileSync(f, 'utf8');
  text = text.replace('tags: [stock]', 'tags:\n  - stock\n  - lots').replace('odoo_versions: []', 'odoo_versions:')
    .replace('evidence: [odoo/odoo@17.0:a.py:1]', 'evidence:\n  - odoo/odoo@17.0:a.py:1').replace('schema_version: 1', 'schema_version: 1\naliases:\n  - quants\ncssclasses:\n  - wide');
  fs.writeFileSync(f, text);
  const { rows, invalid } = loadIndex(store, { full: true });
  assert.deepStrictEqual(invalid, []);
  assert.deepStrictEqual(rows.find((r) => r.id === 'p-20261126-eeee').tags, ['stock', 'lots']);
  assert.strictEqual(search([store], 'lots', {}).results.length, 1);
});

test('views: log lines per change, one summary line for a bulk change, deprecated entries listed apart', () => {
  const row = (id, over = {}) => ({ id, scope: 'project', title: `T ${id}`, summary: 'S', category: 'odoo', status: 'observed', updated: '2026-11-26', ...over });
  const d = diffRows([row('p-1'), row('p-2'), row('p-3')], [row('p-1', { status: 'deprecated' }), row('p-2', { summary: 'S2' }), row('p-4')]);
  assert.deepStrictEqual([d.added.length, d.updated.length, d.deprecated.length, d.removed.length], [1, 1, 1, 1]);
  assert.deepStrictEqual(logLines(d, '2026-12-01').map((l) => l.split(' | ')[0]), [
    '## [2026-12-01] add', '## [2026-12-01] update', '## [2026-12-01] deprecate', '## [2026-12-01] remove']);
  const many = Array.from({ length: BULK + 1 }, (_, i) => row(`p-${i}0`));
  assert.strictEqual(logLines(diffRows([], many), '2026-12-01').length, 1);
  assert.match(logLines(diffRows([], many), '2026-12-01')[0], /bulk \| 7 added/);
  assert.deepStrictEqual(logLines(diffRows([row('p-1')], [row('p-1')]), 'd'), []);
  // Task summaries have no page in the vault.
  assert.deepStrictEqual(logLines(diffRows([], [row('t-1', { scope: 'task' })]), 'd'), []);
  const idx = renderIndex([row('p-1', { status: 'deprecated' }), row('p-2', { title: 'Has [brackets]' })]);
  assert.match(idx, /## odoo\n\n- \[Has brackets\]\(entries\/odoo\/p-2\.md\)/);
  assert.match(idx, /## Deprecated\n\n- \[T p-1\]/);
});

test('views: index.md shows version and tags; rebuilding the index does not log every entry again', () => {
  const m = machine();
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  const store = projectStore(m.root, m.env);
  put(store, { id: 'p-20261126-ffff', title: 'Tagged', summary: 'Has labels', tags: ['website', 'qweb'], odoo_versions: ['17.0'] });
  put(store, { id: 'p-20261126-fffe', title: 'Plain', summary: 'No labels', tags: [], odoo_versions: [] });
  const page = fs.readFileSync(path.join(store.dir, 'index.md'), 'utf8');
  assert.match(page, /\[Tagged\].* · 17\.0 #website #qweb$/m);
  assert.match(page, /\[Plain\].*\)$/m);
  const log = () => fs.readFileSync(path.join(store.dir, 'log.md'), 'utf8');
  const before = log();
  assert.match(before, /add \| Tagged/);
  // A new index version, a deleted index or a second clone all start without an index.
  fs.rmSync(store.stateDir, { recursive: true });
  assert.strictEqual(loadIndex(store).rows.length, 2);
  assert.strictEqual(log(), before);
});

test('CLI: keywords and reason are stored; decisions and requirements never reach the global knowledge, nor does a keyword naming the project', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  run('vault', 'init', '--path', m.vault);
  run('vault', 'link', '--project', 'cliente-uno');
  const proof = ['--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/stock/a.py:1'];
  const decision = run('add', '--title', 'Se hereda el albarán', '--summary', 'No se toca el módulo base', '--type', 'decision', '--category', 'odoo', '--why', 'Las actualizaciones lo pisarían', '--keywords', 'inherit, stock.picking', ...proof);
  assert.strictEqual(decision.status, 0, decision.stderr);
  assert.doesNotMatch(decision.stdout, /Promoted|No keywords/);
  const requirement = run('add', '--title', 'Solo facturas publicadas', '--summary', 'El portal oculta los borradores', '--type', 'requirement', '--category', 'odoo', ...proof);
  assert.doesNotMatch(requirement.stdout, /Promoted/);
  assert.match(requirement.stdout, /No keywords: .*update p-/);
  const leak = run('add', '--title', 'Los lotes repetidos fallan', '--summary', 'Restricción por compañía', '--category', 'odoo', '--keywords', 'duplicate lot, cliente-uno', ...proof);
  assert.doesNotMatch(leak.stdout, /Promoted/);
  const clean = run('add', '--title', 'La cabecera del informe pisa el texto', '--summary', 'Ajustar el formato de papel', '--category', 'odoo', '--keywords', 'report header overlap', ...proof);
  assert.match(clean.stdout, /Promoted/);
  assert.match(run('get', decision.stdout.match(/p-\d+-[0-9a-f]+/)[0]).stdout, /keywords: \[inherit, stock\.picking\][\s\S]*## Why\nLas actualizaciones lo pisarían/);
  // Only the clean one is there, with its keywords (from this project the search shows the local entry instead).
  const shared = fs.readdirSync(path.join(m.vault, '_global', 'entries', 'odoo'));
  assert.strictEqual(shared.length, 1);
  assert.match(fs.readFileSync(path.join(m.vault, '_global', 'entries', 'odoo', shared[0]), 'utf8'), /keywords: \[report header overlap\]/);
});

test('CLI: entries link to each other in both directions; the links do not reach the global copy and a broken one is reported', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  const add = (title, summary, ...rest) => {
    const r = run('add', '--title', title, '--summary', summary, '--category', 'odoo', '--keywords', 'x', ...rest);
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout.match(/p-\d+-[0-9a-f]+/)[0];
  };
  run('vault', 'init', '--path', m.vault);
  run('vault', 'link', '--project', 'cliente-uno');
  const req = add('Requisito cliente-uno albaranes', 'Agrupar por ruta');
  const dec = add('Heredar el informe', 'Plantilla propia', '--related', req);
  const text = () => fs.readFileSync(path.join(m.vault, 'cliente-uno', 'entries', 'odoo', `${dec}.md`), 'utf8');
  assert.ok(text().includes(`## Related\n- [[${req}|Requisito cliente-uno albaranes]]`));
  assert.match(run('search', 'heredar informe').stdout, new RegExp(`related: ${req}`));
  assert.match(run('search', 'agrupar ruta').stdout, new RegExp(`related: ${dec}`), 'the target shows who links to it');
  assert.doesNotMatch(run('search', 'albaranes').stdout, /Heredar el informe/, 'the title of a linked entry is not a match');
  // Adding the same link twice changes nothing; a new one joins the same section.
  const other = add('Margen del papel', 'Subir el margen superior');
  run('update', dec, '--related', `${req},${other}`);
  assert.strictEqual(text().match(/## Related/g).length, 1);
  assert.strictEqual(text().match(/\[\[p-/g).length, 2);
  // Promoted although the linked title names the project: the link stays behind.
  const v = run('update', dec, '--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/stock/a.py:1');
  assert.match(v.stdout, /Promoted/);
  const dir = path.join(m.vault, '_global', 'entries', 'odoo');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'), /Related|cliente-uno|\[\[/);
  assert.match(run('add', '--title', 'Z', '--summary', 'Z', '--category', 'odoo', '--related', 'p-20200101-abcd').stderr, /entry not found/);
  assert.match(run('validate').stdout, /All entries valid/);
  run('remove', other);
  assert.match(run('validate').stdout, new RegExp(`BROKEN LINK ${dec}: \\[\\[${other}`));
  // Replacing an entry links the old one to the new one.
  const newer = add('Agrupar por zona de reparto', 'Cambió el criterio');
  run('deprecate', req, '--by', newer);
  assert.match(fs.readFileSync(path.join(m.vault, 'cliente-uno', 'entries', 'odoo', `${req}.md`), 'utf8'), new RegExp(`\\[\\[${newer}\\|`));
});

test('context always brings what the user said about how to work, whatever the task', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  run('add', '--title', 'Conclusión primero', '--summary', 'Responder con la conclusión y luego el detalle', '--type', 'feedback', '--category', 'workflow', '--keywords', 'answer first');
  run('add', '--title', 'Nota de lotes', '--summary', 'Algo de lotes', '--category', 'odoo', '--keywords', 'lots');
  const out = run('context', '--text', 'portal invoices').stdout;
  assert.match(out, /How the user wants to work[\s\S]*Conclusión primero/);
  assert.doesNotMatch(out, /Nota de lotes/);
});

test('names and contact details are kept in the project, never copied to the global knowledge; secrets are rejected', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  run('vault', 'init', '--path', m.vault);
  run('vault', 'link', '--project', 'demo');
  const proof = ['--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/account/a.py:1'];
  const contact = run('add', '--title', 'Marta Ruiz lleva las facturas', '--summary', 'Avisar a marta@example.com, +34 600 11 22 33, al terminar', '--type', 'reference', '--category', 'contacts', '--keywords', 'contact, notify, invoices');
  assert.strictEqual(contact.status, 0, contact.stderr);
  assert.match(run('search', 'notify invoices').stdout, /marta@example\.com/);
  for (const text of ['Lo pidió marta@example.com', 'Lo pidió el +34 600 11 22 33']) {
    const r = run('add', '--title', `Borradores en el portal ${text.length}`, '--summary', text, '--category', 'odoo', '--keywords', 'draft', '--force-new', ...proof);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /Promoted/);
  }
  const secret = run('add', '--title', 'Acceso', '--summary', 'contraseña: abc123', '--type', 'reference', '--category', 'contacts');
  assert.strictEqual(secret.status, 1);
  assert.match(secret.stderr, /secret or credential/);
});

test('guard: memory pages of the vault ask, the rest of the vault (own notes, even in folders named like ours) is free', () => {
  const m = machine();
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  const v = m.vault;
  const j = (...p) => path.join(v, ...p);
  assert.strictEqual(inVaultMemory(j('demo', 'entries', 'odoo', 'p-20261126-7f3a.md'), v), true);
  assert.strictEqual(inVaultMemory(j('_global', 'entries', 'odoo', 'g-20261126-aa10.md'), v), true);
  assert.strictEqual(inVaultMemory(j('demo', 'index.md'), v), true);
  assert.strictEqual(inVaultMemory(j('_global', 'log.md'), v), true);
  assert.strictEqual(inVaultMemory(j('Personal', 'ideas.md'), v), false);
  // A folder of the user's own that happens to have the same shape is not a project folder (no owner marker).
  assert.strictEqual(inVaultMemory(j('Personal', 'index.md'), v), false);
  assert.strictEqual(inVaultMemory(j('Journal', 'entries', 'x.md'), v), false);
  assert.strictEqual(inVaultMemory(j('demo', 'notes', 'index.md'), v), false);
  assert.strictEqual(inVaultMemory(`${v}x`, v), false);
  assert.strictEqual(inVaultMemory(j('demo', 'entries', 'odoo', 'a.md'), null), false);
});

test('a vault that is not there never stops a task: session works, reading warns, an unlinked repo keeps writing locally', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  assert.strictEqual(run('vault', 'init', '--path', m.vault).status, 0);
  fs.rmSync(m.vault, { recursive: true });
  // Repo not linked: the project memory is local; only the global knowledge is unavailable.
  for (const sub of ['start --source oap-browser --task t', 'status', 'report', 'end']) {
    const r = run('session', ...sub.split(' '));
    assert.strictEqual(r.status, 0, `session ${sub}: ${r.stderr}`);
  }
  const ctx = run('context', '--text', 'picking lots');
  assert.strictEqual(ctx.status, 0, ctx.stderr);
  assert.match(ctx.stderr, /WARNING: .*does not exist/);
  assert.strictEqual(run('stats').status, 0);
  const add = run('add', '--title', 'Local lesson', '--summary', 'Written while the vault is away', '--category', 'tests');
  assert.strictEqual(add.status, 0, add.stderr);
  assert.ok(fs.existsSync(path.join(m.root, '.oap', 'memory', 'entries', 'tests')));
  const verified = run('add', '--title', 'Public lesson', '--summary', 'Reusable Odoo behaviour seen in the source', '--category', 'odoo', '--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/stock/a.py:1');
  assert.strictEqual(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /Not promoted to global knowledge for now/);
  // A linked repo cannot write to a missing vault: loud, never a fallback to .oap/memory.
  fs.mkdirSync(m.vault);
  assert.strictEqual(run('vault', 'link', '--project', 'demo').status, 0);
  fs.rmSync(m.vault, { recursive: true });
  const loud = run('add', '--title', 'Lost lesson', '--summary', 'Must not go to the old folder', '--category', 'tests');
  assert.strictEqual(loud.status, 1);
  assert.match(loud.stderr, /does not exist/);
  // Reading with nothing available says so once, and never claims the memory is empty.
  const none = run('context', '--text', 'anything');
  assert.strictEqual(none.status, 0);
  assert.match(none.stdout, /Memory not available/);
  assert.doesNotMatch(none.stdout, /No project memory/);
  assert.strictEqual((none.stderr.match(/WARNING/g) || []).length, 1, none.stderr);
  assert.strictEqual(run('session', 'start', '--source', 'oap-browser').status, 0);
  assert.ok(!fs.existsSync(path.join(m.root, '.oap', 'memory', 'entries')), 'nothing written to the retired folder');
});

test('two clones of one project folder share one lock; the index stays per repo', () => {
  const m = machine();
  vault(m, 'init', { path: [m.vault] });
  vault(m, 'link', { project: ['demo'] });
  const other = path.join(m.base, 'clone');
  fs.mkdirSync(other);
  spawnSync('git', ['-C', other, 'init', '-q']);
  vault(m, 'link', { project: ['demo'], adopt: [true] }, other);
  const a = projectStore(m.root, m.env);
  const b = projectStore(other, m.env);
  assert.strictEqual(a.dir, b.dir);
  assert.notStrictEqual(a.stateDir, b.stateDir);
  const { storeLock } = require('../scripts/lib/knowledge/store');
  assert.strictEqual(storeLock(a), storeLock(b));
  assert.ok(!storeLock(a).startsWith(m.vault));
});

test('the vault folder name of a linked repo never travels to the global knowledge', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  assert.strictEqual(run('vault', 'init', '--path', m.vault).status, 0);
  assert.strictEqual(run('vault', 'link', '--project', 'acmecorp').status, 0);
  const named = run('add', '--title', 'acmecorp checkout fails', '--summary', 'The acmecorp flow needs the quant reserved first', '--category', 'odoo', '--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/stock/a.py:1');
  assert.strictEqual(named.status, 0, named.stderr);
  assert.match(named.stdout, /Kept in the project/);
  const plain = run('add', '--title', 'Quant must exist first', '--summary', 'Reserve the quant before the move line', '--category', 'odoo', '--status', 'verified', '--evidence', 'odoo/odoo@17.0:addons/stock/b.py:2');
  assert.match(plain.stdout, /Promoted to global knowledge/);
});

test('CLI: vault commands print errors and exit 1; add reports the vault folder', () => {
  const m = machine();
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--dir', m.root], { encoding: 'utf8', env: { ...process.env, OAP_HOME: m.home } });
  assert.strictEqual(run('vault', 'link', '--project', 'demo').status, 1);
  assert.strictEqual(run('vault', 'init', '--path', m.vault).status, 0);
  assert.strictEqual(run('vault', 'link', '--project', 'demo').status, 0);
  const add = run('add', '--title', 'Lesson in the vault', '--summary', 'Stored under the vault folder', '--category', 'tests');
  assert.strictEqual(add.status, 0, add.stderr);
  assert.ok(add.stdout.split(path.sep).join('/').includes(`${m.vault.split(path.sep).join('/')}/demo/entries/tests/`), add.stdout);
  fs.rmSync(m.vault, { recursive: true });
  // Reading carries on with a warning; writing to a project whose vault is gone fails loudly.
  const gone = run('stats');
  assert.strictEqual(gone.status, 0);
  assert.match(gone.stderr, /WARNING: .*does not exist/);
  const lost = run('add', '--title', 'Another lesson', '--summary', 'Second lesson of the day', '--category', 'tests');
  assert.strictEqual(lost.status, 1);
  assert.match(lost.stderr, /does not exist/);
});
