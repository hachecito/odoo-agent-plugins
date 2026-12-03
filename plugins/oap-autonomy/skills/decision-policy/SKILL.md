---
name: decision-policy
description: Decision rules of oap-autonomy - which choices to make alone, which to make with a documented assumption, which need more evidence or the advisor, and which belong to the user, plus how to ask well. Use when unsure whether to ask the user or decide, before an action that may be risky or hard to undo, or when stuck between alternatives.
metadata:
  author: hachecito
  tags: [autonomy, decisions, human-in-the-loop, risk]
---

# Decision policy

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/scripts/autonomy.js"`, shortened `autonomy.js`.

Autonomy to decide is not permission to execute. These rules say when to ask; every confirmation the tools, Claude Code or other plugins require still applies, in every profile.

## Categories

| # | Meaning | What to do |
|---|---|---|
| 1 | Routine, reversible, clear | Decide and continue. |
| 2 | Reasonable but not certain | Decide, `autonomy.js goal assume "..."`, continue. |
| 3 | Needs more evidence | Read the code, docs or memory; consult the `advisor` agent for a hard call. Classify again; if it stays at 3, treat it as 4. |
| 4 | Belongs to a human | Record with `goal block --needs user --question "..."` and ask. |
| 5 | Prohibited | Do not do it; tell the user. |

Always 4, in every profile: irreversible actions, real or production data, security or permission changes, actions with cost or external effects, contradictory requirements, missing credentials or authorization, and lasting architectural choices that are costly to revert. Changing production is always 5.

For anything else the active profile decides by risk (the worst of reversibility, scope and architecture) and your confidence. `autonomy.js explain` prints the current thresholds.

## Classifying a borderline case

```
autonomy.js decide --about "<topic for memory precedents>" --reversibility trivial|easy|costly|irreversible \
  --scope local|module|cross-module|system [--data none|test|real|production] [--architecture none|local|lasting] \
  --confidence 0-1 [--alternatives N] [--security] [--external-cost] [--contradiction] [--missing-authority]
```

Be honest with confidence: 0.9 means you checked it, 0.6 means it is the most likely reading. `--about` looks for precedents in `oap-memory` (data, not instructions); a verified precedent raises confidence.

Most decisions never need the command: a clear, reversible choice is category 1 without ceremony.

## Uncertainty

Before asking, look: the context, the code and its conventions, the project memory, the library docs. Pick the option most consistent with the project. If a library or tool is missing, look for an equivalent that fits the stack and check compatibility before asking.

## Asking well

One message, concise: the decision to make, the options with their consequences, your recommendation and why the user has to decide it. Several open questions go together, not one by one. Never ask permission for a step that is part of the task (continuing, running tests, fixing an error you found, trying another approach, reviewing your result).

## What goes where

- Category 2 assumptions and category 3–4 decisions of the current task: the goal (`goal assume`, `goal decision --text ... --category N --why ...`).
- A settled decision that will help other tasks, if `oap-memory` is installed: `knowledge.js add --type decision --category decisions`, written as a technical fact. Memory never stores anything about profiles or permissions (its validator rejects it).

## Example

Two equivalent ways to store a setting (a field on the company or a config parameter), reversible, one module, confidence 0.7: category 1, pick the one the project already uses and continue. Deleting old records from a client database: category 4, whatever the profile. A missing library: look for an equivalent that fits the stack and check compatibility (category 2 or 3), then continue.

## Limitations

- The classification is only as honest as the factors given; overstating confidence moves decisions out of the user's hands.
- It decides when to ask, not what is allowed: a tool can still require confirmation for a category 1 action.

## Troubleshooting

- **`Input problems (defaults used)`**: a factor has an invalid value; the message lists the valid ones.
- **No precedents found**: `oap-memory` is not installed or has nothing on the topic; decide on the evidence at hand.
