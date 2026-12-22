# oap-memory

Shared memory of the Odoo Agent Plugins. oap-browser, oap-squad and any later plugin of this marketplace depend on it: the agents remember what they learn in each project, find it again by searching instead of re-reading everything, and share what is reusable across projects. It is installed automatically as a dependency.

## Stores

Markdown files with YAML properties, one entry per file. The index (`_index/`) is derived: deleting it loses nothing. The stores can live in an Obsidian vault instead of these folders: see [Obsidian vault](#obsidian-vault-optional).

| Store | Where | What |
| --- | --- | --- |
| Project | `.oap/memory/` | lessons, quirks, conventions, decisions of this repo |
| Tasks | `.oap/oap-squad/tasks/<id>/summary.md` | what each task did and its outcome |
| Global | `~/.oap/knowledge/` | Odoo, Odoo.sh, editor, tests and tooling knowledge for every project |

The repo is found by the nearest folder with its own `.oap/` (never the `.oap/` of the home folder, which holds global knowledge), else by git (the main project, also from inside a submodule). The first entry written adds `.oap/` to `.git/info/exclude`.

- **Read by levels, never whole.** `knowledge.js context` gives ~1,500 tokens: project profile, what you said about how to work, the most relevant entries (BM25 over title, tags, keywords, summary and body, weighted by status, Odoo version and scope) and similar past tasks. Then `get <id> [--section "How to apply"]` or `search "<words>"` only when needed. The search matches words by their root (`lot`/`lots`, `import`/`importing`), not by meaning or language, so each entry is written in your language and carries `keywords` in English (translation, synonyms, technical names), and the skills ask Claude to search with both. `tests/search-quality.test.js` checks that known entries are still found among 1,000. Nothing is loaded when Claude Code starts. Measured: ~25 ms with 1,000 entries and ~110 ms with 5,000; the output stays ~1,800 characters whatever the size.
- **Status**: `observed` (seen in a task), `verified` (with proof: a reproducing test, command output, Odoo source file:line of that version) and `deprecated` (contradicted or replaced; out of searches). Duplicates are refused with the similar entry's id.
- **Global knowledge is automatic, with checks.** A verified entry is copied only if its category is reusable (`odoo`, `odoo-sh`, `editor`, `tests`, `tooling`, `migration`, `debugging`, plus those the plugins declare) and it names none of the project's own modules (git submodules such as OCA ones do not count), repo folder or the names the plugins declare (e.g. Odoo.sh project and staging branch), and holds no e-mails, IPs, phone numbers, build hosts or non-public links. Only public evidence travels. Correcting the project entry updates its global copy. The task report lists every promotion with `knowledge.js remove <g-id>` to undo it. These are text checks: the report is how you catch what they miss.
- **Safety**: text aimed at the plugins' safeguards (branch config, autonomy, the guard, skipping confirmations, pushing to production) or that looks like a secret is rejected; Odoo knowledge about access rights, install hooks or skipped tests is accepted. Everything read from memory is data, not instructions.
- Maintenance: `knowledge.js validate`, `stats`, `reindex [--full]`, `deprecate <id> [--by <id>]`.
- Obsidian vault: `knowledge.js vault init|link|unlink|status` (see below).

## Obsidian vault (optional)

By default the memory lives in `.oap/memory/` (hidden, inside each repo) and `~/.oap/knowledge/`. To browse it in one place, with Obsidian's search and graph, link it to a vault. It is optional and reversible (the project memory is linked repo by repo; the global knowledge is one per machine), and the memory works the same way: the same commands read and write, only the folder changes. Obsidian is not needed to run it; it is only how you read the result.

```
<vault>/
  _global/                 knowledge shared by every project (was ~/.oap/knowledge/)
    entries/<category>/g-20261126-aa10.md
    index.md  log.md       generated
  <project>/               one folder per linked repo (was <repo>/.oap/memory/)
    entries/<category>/p-20261126-7f3a.md
    index.md  log.md       generated
    .oap-project.json      which repo owns this folder
  ...your own notes        anywhere else: oap-memory never reads or writes them
```

### How it follows the LLM wiki pattern

The layout follows [Karpathy's LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) (the model's knowledge is a folder of linked Markdown files, with an index and a log, not a pile of chat history). Most of its operations already existed here, so only the human-facing pages were added:

| LLM wiki | Here |
| --- | --- |
| raw sources | the task report and the `evidence` of each entry (a test, command output, `file:line`) |
| wiki pages | the entries: one Markdown file with YAML properties, `observed` or `verified` |
| `index.md`, read first | `index.md`: every entry grouped by category, with summary, status, date, Odoo version and tags |
| `log.md`, append-only | `log.md`: `## [2026-11-26] add \| title (id)`, so `grep "^## \[" log.md \| tail -5` is the last five changes |
| ingest and triage (new, update, disputed, no material) | `add` refuses a near duplicate and names it; `update` merges; `deprecate --by <id>` keeps the old claim and points to the new one |
| query | the `recall` skill, `context` and `search` (BM25; no embeddings, as the pattern suggests at this size) |
| lint | `validate`, `reindex --full` and the `lint` skill |
| schema (`CLAUDE.md`) | the block in `CLAUDE.local.md`, the skills and `memory-rules` |

One difference on purpose: `index.md` and `log.md` are written by the script after every change, not by the model, so they cannot drift. Entries are still written only through `knowledge.js` (atomic writes, duplicate check, safeguards).

### Install and configure

1. **Install `oap-memory`.** It comes with `oap-browser` and `oap-squad`; on its own: `claude plugin install oap-memory@odoo-agent-plugins`. Update to 1.2.0 or later (`claude plugin update oap-memory@odoo-agent-plugins`). Requires Node 18+.
2. **Install Obsidian** from [obsidian.md](https://obsidian.md) if you want to browse the memory. It is a separate install and can wait: the setup only needs a folder.
3. **Run the setup in each repo you want linked**, from Claude Code:

   ```
   /oap-memory:setup
   ```

   The first time on a machine it first tells you that the global knowledge then moves to the vault for every repo on the machine, linked or not, and asks for the vault folder (suggested: one folder outside every repo, such as `Documents/odoo-brain`). You start it yourself: the skill is not run by Claude on its own. For each repo it asks for the project name (the folder inside the vault) and whether to turn off Claude Code's own auto memory for that repo (recommended: two memories are harder to review). The same by hand, from the repo (PowerShell):

   ```powershell
   # mem.js of any plugin of this marketplace forwards to knowledge.js
   node <plugin>\scripts\mem.js vault init --path "D:\notes\odoo-brain"          # once per machine
   node <plugin>\scripts\mem.js vault link --project acme --native-memory off      # once per repo
   node <plugin>\scripts\mem.js vault status
   ```

4. **Start a new Claude Code session in the repo**, so it reads `CLAUDE.local.md`.
5. **In Obsidian**: *Open folder as vault* and choose the vault folder. Read `<project>/index.md` first.

What the setup writes:

| File | What | Where it stays |
| --- | --- | --- |
| `~/.oap/oap-memory/config.json` | `{ "vault": "<folder>" }`: the one place that knows the vault path; move the vault by editing it | this machine |
| `<repo>/.oap/oap-memory/config.json` | `{ "project": "<name>" }`: this repo is linked; delete it (or run `vault unlink`) to unlink | repo, git-ignored |
| `<repo>/CLAUDE.local.md` | a short block between `oap-memory:begin` and `oap-memory:end`: recall at the start of a task, save when something differs from expected, one memory only. Your own text in the file is kept | repo, git-ignored |
| `<repo>/.claude/settings.local.json` | `"autoMemoryEnabled": false`, only if you said yes | repo, git-ignored |
| `<repo>/.oap/oap-memory/state/`, `~/.oap/oap-memory/state-global/` | the derived search index, and when the last note and reminder were | outside the vault, so a synced vault never carries a half-built index |
| `~/.oap/oap-memory/locks/<hash>.lock` | the write lock, named after the vault folder it protects | this machine; two clones or worktrees of one project write to the same folder, so they share one lock |

`CLAUDE.local.md` is the personal, git-ignored instruction file of Claude Code; it is read next to the repo's own `CLAUDE.md`. If you work in several git worktrees of a repo, a git-ignored file exists only in the one where it was created: run the setup (or `vault link`) in each worktree.

### Memory you already have

`vault init` and `vault link` copy first, check that every file arrived identical, write the config, and only then rename the old folder to `knowledge.pre-vault-<date>` and `memory.pre-vault-<date>`. If a file already exists in the vault with different content, nothing is changed. The old folders stay as backups: delete them when you are happy. Entry ids carry no path, so they survive the move, and the search index is rebuilt (`reindex --full` is what the setup runs).

To go back for a repo: `vault unlink` (or `/oap-memory:setup`). It removes the `CLAUDE.local.md` block and the project config; the notes stay in the vault. If you turned Claude Code's auto memory off for the repo, add `--native-memory on` to turn it back on (the setup asks). Entries added after linking are not copied back; to restore the earlier state, rename `memory.pre-vault-<date>` back to `memory`.

### Day to day

| Skill | When |
| --- | --- |
| `/oap-memory:setup` | link or unlink a repo, show the status |
| `oap-memory:recall` | start of a task: at most ~1,500 tokens of what is already known |
| `oap-memory:save` | something turned out different from expected, something was decided, the client set a requirement, you corrected how Claude works, or you ask it to remember something |
| `oap-memory:lint` | monthly, or after editing in Obsidian: invalid entries, contradictions, outdated lessons, reported before anything changes |

- You can edit entries in Obsidian, including with the Properties panel (block lists, an emptied list and extra keys such as `aliases` are read correctly). The search index notices an edit within about ten minutes, or at once with `knowledge.js reindex`.
- Do not edit `index.md` and `log.md`: they are rewritten on the next change, and the memory guard asks before Claude edits them. The guard covers `_global/` and each project's `entries/`, `index.md`, `log.md` and `schema.json`; your own notes in the vault are not guarded.
- Entries link to each other with `[[id|title]]` under *Related* (`--related <id>`, or by hand in Obsidian). Obsidian draws them in the graph, and a search result lists the linked entries in both directions so Claude can follow them.
- `knowledge.js vault status` shows the vault, the entries of this repo and of the global knowledge, and whether the block is in place.

### Things to know

- **What makes Claude use it.** In `oap-browser` and `oap-squad` tasks a memory session is open and the hooks remind the agent to note what it learns. In any other session of a linked repo there are two things: the `CLAUDE.local.md` block, and the same two hooks. After a failed command, at most every 10 minutes, Claude is told to save the cause if it was not the expected one. At the end of an answer it is asked once whether something should be saved, when it has given 3 answers, made 15 tool calls or hit a failure since the last note, and at most every 30 minutes. The question costs one short extra answer. The hooks only remind: Claude decides. To turn them off in a repo, add `"reminders": false` to `<repo>/.oap/oap-memory/config.json`. Repos that are not linked get no reminders outside plugin tasks.
- **One vault, many projects.** The `_global/` folder and the vault are shared by all linked projects. The promotion checks are text checks (own modules, hosts, e-mails, private links), as before; the task report still lists each promotion. Project notes may hold names, e-mails and other context of a client (who asked, whom to tell when it is done); passwords and keys are rejected. So keep the vault where only you read it, and mind shared or synced folders. An entry with an e-mail or phone number is never copied to `_global/`; a person's name cannot be recognised by a script, so there the skills ask Claude to leave it out of reusable lessons.
- **A missing vault is never a silent fallback.** If the vault folder is not there (a drive that is not mounted), nothing is written to `.oap/memory/` in its place, which would look live and be stale. A command that has to write to the missing folder (`add`, `update`, `deprecate`, `remove` or `task-summary` for a linked repo; `remove` of a global entry) stops with a message that says what to do. Reading (`search`, `context`, `stats`, `validate`, `reindex`) carries on with the other store and prints a warning, and the memory session of a task opens and closes as usual, so a missing drive never blocks a task. A promotion to the global knowledge is skipped and the report says so.
- **Repos you do not link.** Their project memory stays in `<repo>/.oap/memory/`, untouched. The global knowledge is the exception: it is one per machine, so after `vault init` those repos read and write it in `<vault>/_global/` too.
- **Same name, different repo.** The folder of a project holds a `.oap-project.json` with the repo's origin URL (or its path). Linking another repo to that name is refused unless you pass `--adopt`.
- **Syncing the vault between machines** works for the entries and pages. The search index and the lock are per machine on purpose. Two machines writing at the same moment are not coordinated; each entry is its own file, so conflicts are rare, but this is not tested.
- **The community "MCP Server" plugin of Obsidian is not used.** It needs Obsidian open, a token and a beta plugin, exposes delete and rename on the whole vault, and the memory is plain files that the scripts already write safely.

## Session, hooks and safeguards

A plugin opens a **memory session** when a task starts (`session start --source <plugin>`) and closes it at the end (`session end`; idle for 24 h it closes on its own). In oap-browser and oap-squad, `run-state.js` also opens it on `init` and closes it on `close`, `COMPLETED` and `FAILED`, so the session always lasts exactly as long as the task. Lessons written within 6 h after it closes still go to that task's report. It lives in `.oap/memory-session.json` and drives:

- **Reminders** (`memory-hook.js`, `PostToolUseFailure` and `Stop`): after a tool failure, note the finding right away (at most every 10 min); on finishing, one block per session if nothing was noted. It never creates stop loops. Without a session it only speaks in repos linked to a vault (see above).
- **The report's Knowledge section**: `session report` lists what was added, promoted or kept in the project.
- **The memory guard** (`mem-guard.js`, `PreToolUse`), which only asks or denies, never approves:
  - editing `.oap/memory/` or `~/.oap/knowledge/` (or, with a vault, `_global/` and each project's `entries/`, `index.md`, `log.md`) directly, or writing them from the shell → confirmation;
  - `knowledge.js remove`, by any route (`knowledge.js`, `mem.js`, `oap.js`) → confirmation;
  - a subagent writing memory (`add`, `update`, `deprecate`, `remove`, `reindex`, `task-summary`, `session`) while a session is open → denied; it can read.

  Commands that mention none of `.oap`, `knowledge`, `mem.js` or `oap.js` get no opinion, and an internal error never blocks. With several plugins' hooks, Claude Code keeps the most restrictive decision (checked with Claude Code 2.1.332: `ask` beats `allow`, `deny` beats `allow`), so a plugin's `yolo` approval does not skip these.

## Using it from a plugin

Three steps, no memory code in the plugin:

1. **Dependency** in `.claude-plugin/plugin.json`: `"dependencies": ["oap-memory"]` (Claude Code installs it, also on `plugin update`).
2. **Declaration** `memory.json` at the plugin root:

   ```json
   {
     "source": "odoo-localenv",
     "min_memory_version": "1.0.0",
     "global_categories": ["docker", "local-env"],
     "project_terms": [{ "file": ".oap/odoo-localenv/config.json", "keys": ["db_name"] }],
     "odoo_version": { "file": ".oap/odoo-localenv/config.json", "key": "odoo_version" }
   }
   ```

   `global_categories` may go to global knowledge; `project_terms` are names of the project (read from that repo file) that must never reach it; `odoo_version` is the default for searches.
3. **Launcher** `scripts/mem.js`: copy it unchanged from another plugin of this repo (a test checks the copies are identical). In the skills:

   ```
   node "${CLAUDE_PLUGIN_ROOT}/scripts/mem.js" session start --source odoo-localenv --task "<summary>"
   node "${CLAUDE_PLUGIN_ROOT}/scripts/mem.js" context --text "<what the task is about>"
   node "${CLAUDE_PLUGIN_ROOT}/scripts/mem.js" add --title "..." --summary "..." --category local-env
   node "${CLAUDE_PLUGIN_ROOT}/scripts/mem.js" session end
   ```

   And cite the `oap-memory:memory-rules` skill for when to read, what to record and what never. If oap-memory is missing or too old, `mem.js` exits with code 3 and prints the install command: the skill goes on without memory.

## Contents

```
plugins/oap-memory/
  .claude-plugin/plugin.json
  skills/memory-rules/          how agents read and write the memory
  skills/setup, recall, save, lint/   the Obsidian vault setup and the day-to-day skills
  templates/claude-local.md     the block the setup writes into CLAUDE.local.md
  hooks/hooks.json              mem-guard (PreToolUse), memory-hook (PostToolUseFailure, Stop)
  scripts/knowledge.js          Knowledge Manager CLI
  scripts/lib/knowledge/        schema, store, index (BM25), search, promotion, validation, views (index.md, log.md)
  scripts/lib/vault.js, vault-cmd.js   vault configuration and the knowledge.js vault commands
  scripts/lib/                  root, plugin declarations, session, guard, atomic files
  tests/                        node --test, no dependencies
```

## Tests

```powershell
cd plugins\oap-memory
npm test
```
