# oap-autonomy

Decision and continuity policy for Claude Code, in any project:

- **Fewer needless questions.** Claude decides routine technical matters itself and does the steps that are part of the task (running tests, fixing an error it found, trying another approach) without asking.
- **Human decisions still reach you.** Deleting data, production, security, cost, contradictory requirements, missing access and lasting architecture always go to the user, in every profile.
- **Tasks get finished.** A tracked goal with acceptance criteria keeps the turn open until every criterion is met, a real human decision is needed, or progress stalls.
- **No infinite loops.** Stagnation, repeated errors, a continuation budget and an optional time budget end the loop with an explanation.

**Autonomy to decide is not permission to execute.** The plugin's hooks only answer `block`, `ask` or `deny`; they never approve a tool call. Claude Code permission modes, `auto`, the `oap-browser` guard and its `yolo` mode work exactly as before.

## Install

```powershell
claude plugin marketplace add hachecito/odoo-agent-plugins
claude plugin install oap-autonomy@odoo-agent-plugins
```

No dependencies. With `oap-memory` installed it reads decision precedents; with `oap-browser`/`oap-squad` it enforces the continuity of their runs.

## Commands

| Command | What it does |
|---|---|
| `/oap-autonomy:goal <task>` | Frames the task as checkable acceptance criteria and works until they are met. |
| `/oap-autonomy:mode [status \| on \| off \| set <profile> [--project] \| explain]` | Shows or changes the profile, or switches the plugin off when you want full control. |
| `/oap-autonomy:review` | Independent check (advisor agent, Opus) of whether the goal's evidence supports each criterion. |
| `decision-policy` skill | Loaded by Claude when it is unsure whether to decide or ask. |
| `advisor` agent | Opus advisor for hard technical calls outside oap-squad (the squad keeps `squad-advisor`). |

The CLI behind them, `node <plugin>/scripts/autonomy.js`: `status`, `profile`, `explain`, `decide`, `goal start|add|check|assume|decision|block|show|close`. Its absolute path is given to Claude at session start.

## Profiles

| | conservative | balanced (default) | full-autonomy |
|---|---|---|---|
| Low-risk technical choices | decides when confident | decides | decides |
| Medium risk | asks | decides with a documented assumption when confident, else investigates | decides with an assumption, else investigates |
| High risk | asks | asks | verifies first if reversible and confident, else asks |
| Pending criteria at the end of a turn | one reminder | keeps working | keeps working |
| "Do you want me to run the tests?" | allowed | sent back: do it | sent back: do it |
| Human gate (destructive commands, settings) | asks | asks | asks |

`full-autonomy` is not `yolo`: it widens judgment, never permissions.

## Decision engine

`autonomy.js decide` classifies a decision from its factors (reversibility, scope, data, architecture, confidence, alternatives, precedent, and flags for production, security, external cost, contradiction and missing authority) into:

1. **Autonomous**: decide and continue.
2. **Autonomous with assumption**: decide, record the assumption.
3. **Needs a check**: more evidence or the advisor, then classify again.
4. **Human**: record the blocker and ask (decision, options, consequences, recommendation, why).
5. **Prohibited**: changing production.

Categories 4 and 5 are fixed gates, equal in every profile and not configurable. Below them a small matrix per profile, by risk (worst of reversibility, scope, architecture) and confidence, decides. A verified precedent in `oap-memory` raises confidence. `autonomy.js explain` prints the active matrix.

## Continuity

`/oap-autonomy:goal` (or `autonomy.js goal start`) writes `.oap/oap-autonomy/goal.json`: objective, criteria, assumptions, decisions, blocker and failure signatures. It is task state, not memory, and is archived to `.oap/oap-autonomy/goals/` when it closes.

At the end of each turn the `Stop` hook (a script, no model call):

1. lets the turn end if there is no goal or `oap-browser` run (except a trivial permission question, which is sent back once);
2. lets it end while background work runs, or once after `goal block` records a human blocker;
3. closes the goal as completed when every criterion is `done` or `n/a`;
4. otherwise keeps Claude working with the list of pending items;
5. stops the loop, giving Claude one turn to explain, after 3 stops without progress, 20 continuations or the time budget; a repeated error signature asks for a change of strategy.

An active `oap-browser` run (`.oap/oap-browser/run.json`) is read, never written: its missing evidence counts as pending work until it reaches `COMPLETED` or is closed. To wait for the user (a merge, a build) record `goal block --needs user`.

The built-in `/goal` command remains available as a manual complement; it sends the conversation to a model every turn, so it is not used by default.

## Human gate

For any project, in every profile, `ask` before: recursive deletes outside temp and build folders, `git reset --hard`, `git clean -f`, force push, `git branch -D`, `git stash clear`, discarding all changes, SQL `DROP`/`TRUNCATE`/`DELETE` or `UPDATE` without `WHERE`, `dropdb`, deleting Docker volumes, `kubectl delete`, `terraform destroy`, `chmod 777`, and editing `.claude/settings*.json` or the autonomy config (so Claude cannot change its own profile). `safety.production_patterns` adds commands to deny. It still applies under `yolo` and `bypassPermissions`.

## On / off

`/oap-autonomy:mode off` (global) or `off --project` (this repo) switches off the guidance, the automatic continuation and the question handling, so you keep full control, without uninstalling. The confirmation before destructive commands stays. `on` brings it back. Guidance already given in a session stays in its context until a new session starts.

## Configuration

Global `~/.oap/autonomy/config.json`, overridden per repo by `.oap/oap-autonomy/config.json`:

```json
{
  "enabled": true,
  "profile": "balanced",
  "thresholds": {},
  "continuity": { "enabled": true, "max_continuations": 20, "max_no_progress": 3, "max_same_failure": 3, "max_minutes": null },
  "questions": { "intercept_trivial": true },
  "memory": { "use_precedents": true },
  "safety": { "destructive": "ask", "security_changes": "ask", "production_patterns": [] }
}
```

`safety` accepts only `ask` or the stricter `deny`. An invalid config falls back to the defaults and `autonomy.js status` says why. Threshold overrides look like `{"balanced": {"low": {"act": 0.7}}}`; cells that ask the user cannot be changed.

The Claude Code permission mode is not configured here: it belongs to Claude Code.

## With the other plugins

- **oap-memory**: the only memory. Precedents are read with `knowledge.js search`; settled decisions useful elsewhere are written as `--type decision --category decisions`, phrased as technical facts (the memory validator rejects anything about autonomy or confirmations, on purpose).
- **oap-squad**: keeps its orchestration, agents and `squad-advisor`. oap-autonomy only adds the stop enforcement of its runs.
- **oap-browser**: its guard, production protection, `push_staging` and `yolo` are untouched; the strictest hook decision wins.

## Tests

```powershell
cd plugins/oap-autonomy; npm test
```

Behaviour evals for `claude plugin eval` live in `evals/`. On Windows `claude plugin eval` refuses to grant Bash (it needs an OS sandbox), so only `human-decision` runs there; the other cases need Linux or macOS.

## Known limitations

- Trivial questions are detected by phrases (Spanish and English). It errs on the side of letting a question through.
- Claude has to mark criteria as it meets them; without updates the loop ends as stalled after 3 stops, by design.
- The `Stop` hook runs per turn: it cannot tell a finished task from a paused one unless a goal or run is tracked.
- A goal belongs to the first session that stops with it open; a second session in the same repo ignores it.
