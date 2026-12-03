---
name: goal
description: Runs a multi-step task to completion against explicit acceptance criteria - opens a tracked goal, works through it deciding routine matters alone, records assumptions, and keeps going until every criterion is met or a real human decision is needed. Use when the user hands over a task to be finished end to end, or asks Claude to keep working until it is done.
argument-hint: "<objective, or path to a task .md>"
metadata:
  author: hachecito
  tags: [autonomy, task-completion, acceptance-criteria, continuity]
---

# Work a task to completion

Task: $ARGUMENTS

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/scripts/autonomy.js"`, shortened below as `autonomy.js`.

## 1. Frame the goal

Read the task and enough of the project to understand it (code, conventions, and `oap-memory` context if it is installed: `knowledge.js context --text "<task>"`). Then write 2–8 acceptance criteria that can be checked with evidence: a behaviour that works, tests that pass, a file that exists, a check that is green. Include the checks the project already uses (tests, linters, build). Avoid criteria that only restate the work ("write the code").

```
autonomy.js goal start --objective "<one sentence>" --criterion "<checkable result>" --criterion "..."
```

If the task is ambiguous in a way that would lead to materially different work, ask once before starting, with your recommended reading. Otherwise pick the most reasonable reading, record it with `autonomy.js goal assume "..."` and start.

## 2. Work

Investigate, implement, run the checks, fix what fails and run them again. These steps belong to the task: do them without asking. When you hit a choice, decide it yourself if it is routine; for a borderline one, `autonomy.js decide --about "<topic>" --reversibility ... --scope ... --confidence ...` classifies it (rules in the `decision-policy` skill).

As each criterion is met, mark it with the evidence that proves it:

```
autonomy.js goal check c1 --status done --evidence "pytest: 14 passed (tests/test_notify.py)"
```

A criterion that turns out not to apply is marked `n/a` with the reason; new work you discover is added with `goal add --criterion "..."`. A failing check is `--status failed` until it passes.

The stop hook keeps the turn open while criteria are pending, and lets it end when nothing changes after several attempts, so record progress as it happens.

## 3. When a human is needed

Only for what the decision policy reserves to a human (data loss, production, security, cost, contradictory requirements, missing access, lasting architecture), or a real blocker. Record it, then ask in your reply:

```
autonomy.js goal block --needs user|credentials|external --question "<the question>"
```

The question states the decision, the options and their consequences, your recommendation, and why you cannot decide alone. When the user answers, continue the same goal.

## 4. Close

When every criterion is `done` or `n/a`: `autonomy.js goal close --status completed`. If the user drops the task: `--status abandoned`.

Report briefly: the outcome first, then what was done, the evidence per criterion, the assumptions you made, and anything left unverified. Keep it proportionate to the task; no padding.

If `oap-memory` is installed and a category 3–4 decision was settled in a way that helps future tasks, record it as a technical fact (`knowledge.js add --type decision --category decisions ...`); assumptions stay in the goal.

## Limitations

- Criteria are only as good as their wording: a criterion that cannot be checked with evidence will stall the goal.
- The stop hook acts per session; a second session in the same repo does not continue this goal.
- With the plugin switched off (`/oap-autonomy:mode off`) the goal is still recorded but nothing keeps the turn open.

## Troubleshooting

- **"A goal is already open"**: close it (`goal close --status completed|abandoned`) or start with `--replace`.
- **"needs --evidence"**: `done` and `n/a` require the proof or the reason; add `--evidence "..."`.
- **The turn ended with criteria pending ("Automatic continuation stops here")**: no criterion changed in several attempts, or the same error kept repeating. Tell the user what blocks it; after their answer, continue the same goal.
- **"Cannot close as completed"**: some criteria are still `pending` or `failed`; finish them or mark them `n/a` with the reason.
