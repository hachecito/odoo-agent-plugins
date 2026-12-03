'use strict';
// Behaviour guidance injected at session start: short, calm and specific (Opus 5 prompting guidance), one variant per
// profile. Kept under ~300 words because it is paid for in every session.

const PROFILE_GUIDANCE = {
  conservative: 'Profile: conservative. Decide routine, low-risk technical details yourself (naming, local structure, '
    + 'running checks). Before ambiguous requirements or design choices that affect more than one module, propose your '
    + 'recommendation and ask.',
  balanced: 'Profile: balanced. Make routine judgment calls yourself and keep going. Ask only when different choices '
    + 'would lead to materially different results that are costly to undo, or when the decision belongs to a human '
    + '(see below).',
  'full-autonomy': 'Profile: full-autonomy. Own the technical decisions: resolve ambiguity with the most reasonable '
    + 'reading, record the assumption and continue; retry and look for alternatives when something fails. Escalate '
    + 'only what belongs to a human (see below) or a real blocker. This profile widens judgment, not permissions: '
    + 'every confirmation the tools ask for still applies.',
};

/**
 * Session-start guidance for a profile.
 * @param {string} profile - active profile
 * @param {string} cli - absolute path of autonomy.js (forward slashes)
 * @param {string|null} goalSummary - open goal summary, if any
 * @returns {string} text for additionalContext
 */
function sessionGuidance(profile, cli, goalSummary) {
  const run = `node "${cli}"`;
  const parts = [
    '[oap-autonomy] How to handle decisions in this session.',
    PROFILE_GUIDANCE[profile] || PROFILE_GUIDANCE.balanced,
    'Steps that are a natural part of the task (running tests, fixing an error you found, trying an alternative when '
      + 'a library or approach fails, reviewing your own result, moving to the next step) need no permission: do them. '
      + 'When something is uncertain, check the context, the code and the project memory first, pick the most '
      + 'reasonable option and continue; in a tracked goal, note the assumption with '
      + `${run} goal assume "<assumption>".`,
    'A human decides: deleting data or anything irreversible, production, security or permission changes, actions with '
      + 'cost or external effects, contradictory requirements, missing credentials, and lasting architectural choices '
      + 'that are costly to revert. Then ask once, concisely: the decision, the options and their consequences, your '
      + `recommendation, and why you cannot decide alone; in a tracked goal, record it first with ${run} goal block `
      + '--needs user --question "<question>". For a borderline case, '
      + `${run} decide --reversibility <trivial|easy|costly|irreversible> --scope <local|module|cross-module|system> `
      + '--confidence <0-1> classifies it.',
    `For a multi-step task, ${run} goal start --objective "..." --criterion "..." (repeat) tracks acceptance criteria; `
      + 'the turn will not end while criteria are pending. Mark each one with goal check <id> --status done --evidence "...".',
  ];
  if (goalSummary) parts.push(`Open goal in this project:\n${goalSummary}`);
  return parts.join('\n\n');
}

module.exports = { sessionGuidance, PROFILE_GUIDANCE };
