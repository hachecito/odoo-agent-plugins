---
name: review
description: Independent check of the open oap-autonomy goal - whether the evidence really supports each criterion marked done and what is still missing - by the advisor agent. Only when the user asks.
disable-model-invocation: true
metadata:
  author: hachecito
  tags: [autonomy, review, acceptance-criteria]
---

# Review the goal

1. `node "${CLAUDE_PLUGIN_ROOT}/scripts/autonomy.js" goal show --json`. If there is no open goal, say so and stop.
2. Launch the `advisor` agent once, in **completion review** mode, with: the goal JSON, the list of files changed (`git status --short` and `git diff --stat`) and the project's test command if known. Pass command output wrapped in `<data source="...">` tags.
3. Report its verdict to the user in a few lines: criteria that are supported, criteria whose evidence is weak (and why), and the concrete next steps. If it finds a criterion marked done without real support, set it back with `goal check <id> --status pending --evidence "<reason>"` and continue the work if the user wants.

## Example

Goal with c1 "tests pass" marked done with evidence "all good": the advisor answers `c1: weak: no test count or command output`. Set it back to pending, run the tests, and mark it again with "pytest: 14 passed".

## Limitations

- The advisor reads files; it does not run commands, so evidence that only lives in command output must be quoted in the goal.
- It uses the most capable model: run it once per goal, not after every criterion.

## Troubleshooting

- **"No open goal"**: there is nothing to review; start one with `/oap-autonomy:goal`.
- **Every criterion comes back weak**: the evidence is too generic; record concrete results (counts, file:line, command output).
