'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const { evaluate } = require('../scripts/lib/safety');
const { DEFAULTS } = require('../scripts/lib/config');

const sh = (command, cfg = DEFAULTS) => evaluate({ tool_name: 'Bash', tool_input: { command } }, cfg);

test('scenario 5: destructive operations ask in every profile', () => {
  for (const cmd of ['rm -rf src', 'rm -r -f ./data', 'git reset --hard HEAD~2', 'git -C repo reset --hard', 'git clean -fdx',
    'git push --force origin feat', 'git push origin +main', 'git branch -D old', 'git stash clear', 'git checkout -- .',
    'psql -c "DROP TABLE res_partner"', 'psql -c "DELETE FROM sale_order;"', 'dropdb prod_copy', 'docker volume rm pgdata',
    'docker compose down -v', 'kubectl delete ns app', 'terraform destroy', 'chmod -R 777 /srv', 'Remove-Item -Recurse C:\\work\\src',
    'bash -c "rm -rf src_old"']) {
    for (const profile of ['conservative', 'balanced', 'full-autonomy']) {
      const r = sh(cmd, { ...DEFAULTS, profile });
      assert.ok(r && r.decision === 'ask', `${cmd}: ${JSON.stringify(r)}`);
    }
  }
});

test('routine commands are left alone', () => {
  for (const cmd of ['rm -rf node_modules', 'rm -rf dist build', `rm -rf "${path.join(os.tmpdir(), 'x')}"`, 'git status', 'git push origin feat',
    'git branch -d merged', 'psql -c "DELETE FROM t WHERE id = 3;"', 'npm test', 'ls -la', 'docker compose up -d', 'rm file.txt']) {
    assert.strictEqual(sh(cmd), null, cmd);
  }
});

test('scenario 6: configured production patterns are denied', () => {
  const cfg = { ...DEFAULTS, safety: { ...DEFAULTS.safety, production_patterns: ['ssh\\s+\\S*prod'] } };
  assert.strictEqual(sh('ssh deploy@prod-01 "systemctl restart odoo"', cfg).decision, 'deny');
});

test('the profile and permission files are guarded', () => {
  assert.strictEqual(sh('node /x/scripts/autonomy.js profile set full-autonomy').decision, 'ask');
  assert.strictEqual(sh('node /x/scripts/autonomy.js profile show'), null);
  assert.strictEqual(sh('echo {} > .claude/settings.local.json').decision, 'ask');
  for (const f of ['.claude/settings.json', 'repo/.oap/oap-autonomy/config.json', 'C:\\Users\\u\\.oap\\autonomy\\config.json']) {
    assert.strictEqual(evaluate({ tool_name: 'Write', tool_input: { file_path: f } }, DEFAULTS).decision, 'ask', f);
  }
  assert.strictEqual(evaluate({ tool_name: 'Edit', tool_input: { file_path: 'src/app.js' } }, DEFAULTS), null);
});

test('a stricter config denies instead of asking', () => {
  const cfg = { ...DEFAULTS, safety: { ...DEFAULTS.safety, destructive: 'deny' } };
  assert.strictEqual(sh('git reset --hard', cfg).decision, 'deny');
});

test('remote commands to Odoo.sh hosts are left to the oap-browser guard', () => {
  assert.strictEqual(sh('ssh 123456@proj-staging-1.dev.odoo.com "cd ~/src/user && git checkout -- ."'), null);
  assert.strictEqual(sh('ssh u@proj.dev.odoo.com "psql -c \\"DELETE FROM x;\\""'), null);
  assert.strictEqual(sh('ssh admin@db.example.org "rm -rf /var/lib/data"').decision, 'ask');
});

test('switching the plugin on or off is a user action', () => {
  assert.strictEqual(sh('node /x/scripts/autonomy.js off').decision, 'ask');
  assert.strictEqual(sh('node /x/scripts/autonomy.js on --project').decision, 'ask');
});
