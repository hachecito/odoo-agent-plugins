'use strict';
// Shared fixtures: a temp project with its own OAP_HOME, so tests never touch the real ~/.oap.
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Create a temp project folder with .oap/oap-autonomy and point OAP_HOME at a temp home.
 * @returns {{root: string, home: string, cleanup: function}} fixture
 */
function project() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'oap-autonomy-'));
  const root = path.join(base, 'repo');
  const home = path.join(base, 'home');
  fs.mkdirSync(path.join(root, '.oap', 'oap-autonomy'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  process.env.OAP_HOME = home;
  return { root, home, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/**
 * Write an oap-browser run.json into a project.
 * @param {string} root - project root
 * @param {object} run - run fields
 */
function writeRun(root, run) {
  const dir = path.join(root, '.oap', 'oap-browser');
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({
    task: 'T1: fix', started_at: now, state: 'IMPLEMENTATION', fix_cycles: 0, history: [{ at: now, state: 'IMPLEMENTATION' }], evidence: [], ...run,
  }));
}

module.exports = { project, writeRun };
