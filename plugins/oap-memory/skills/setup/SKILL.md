---
name: setup
description: Links the oap-memory memory to an Obsidian vault - asks for the vault folder and the project name, moves the existing memory over safely, and writes the memory instructions into CLAUDE.local.md. Also unlinks a repo and shows the status. Run by the user with /oap-memory:setup; it renames folders, so Claude does not start it on its own.
disable-model-invocation: true
---

# Link the memory to an Obsidian vault (optional)

Language: instructions are in English; reply to the user in the language they use.

Goal: the memory of this repo, and the global knowledge shared by every project, live as plain Markdown in one vault folder the user can browse in Obsidian. Without this setup nothing changes: the memory stays in `.oap/memory/` of the repo and in `~/.oap/knowledge/`.

`knowledge.js` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge.js"`. Run the `vault` commands as they are: they copy first, check the copy, write the config and only then rename the old folders, so an interrupted run loses nothing. Do not write the config files, the `CLAUDE.local.md` block or the settings by hand.

## Steps

1. **See where things stand**: `knowledge.js vault status`. If the repo is already linked, say so and ask what the user wants (nothing, unlink, change something). If it reports a vault that does not exist, the vault folder is not mounted or was moved: ask for the new path and run step 3.
2. **Obsidian itself is not needed to run the setup.** The vault is a normal folder. If the user wants to browse it, they install Obsidian from obsidian.md themselves and use "Open folder as vault" on that folder afterwards.
3. **No vault on this machine yet** (first time). This step changes the whole machine, not only this repo, so say it in plain words before asking for the folder: the global knowledge is one per machine, so after this every repo here, linked or not, reads and writes it in `<vault>/_global/`; the existing `~/.oap/knowledge/` is copied there and renamed `knowledge.pre-vault-<date>` (kept as a backup); the project memory of repos that are not linked stays where it is. Ask whether to go on. If the user says no, stop: nothing was changed. If yes, ask for the folder, with AskUserQuestion. Propose a folder outside every repo, for example `Documents/odoo-brain`, and say why: one folder for all projects gives one search and one graph in Obsidian. Then:
   `knowledge.js vault init --path "<folder>"`
   This creates `_global/` and copies the existing `~/.oap/knowledge/` into it, checks the copy, and only then renames the old folder.
4. **Link this repo**: ask for the project name (default: the repo folder name; run `ls` on the vault to avoid a name already in use). Ask also whether to turn off Claude Code's own auto memory for this repo; recommend yes, because two memories are harder to review. Then:
   `knowledge.js vault link --project "<name>" --native-memory off`
   (leave out `--native-memory off` if the user prefers to keep it). If it says the folder belongs to another repo, choose another name, or use `--adopt` only when the user confirms it is the same repo cloned somewhere else. The existing `.oap/memory/` is copied into `<vault>/<name>/` and renamed `memory.pre-vault-<date>`.
5. **Check**: `knowledge.js vault status` and `knowledge.js validate`. Report the number of entries moved and any invalid ones.
6. **Tell the user**:
   - Start a new Claude Code session in this repo: `CLAUDE.local.md` is read when a session starts.
   - Open the vault folder in Obsidian to browse `<name>/index.md` (what is known) and `<name>/log.md` (what changed). Both are written by the plugin: edits to `index.md` and `log.md` are overwritten. Entries can be edited in Obsidian; the search index notices within about ten minutes, or at once with `knowledge.js reindex`.
   - Privacy: the vault is shared by every linked project, and `_global/` is read by all of them. Project notes may hold names, e-mails and other client context, so keep the vault where only the user reads it (mind a shared or synced folder). Passwords and keys never belong in it. The global promotion only copies entries that name nothing of the project, and the task report lists each one.
   - The old folders (`*.pre-vault-<date>`) are backups. Delete them only when the user says so.

## Unlink

`knowledge.js vault unlink` puts the repo back on `.oap/memory/` and removes the block from `CLAUDE.local.md`. The notes stay in the vault. If Claude Code's own auto memory was turned off for this repo, ask whether to turn it back on (recommend yes: without it and without the vault the repo keeps no memory); if yes, add `--native-memory on` to the command, or run `knowledge.js vault unlink --native-memory on` afterwards. Entries added after linking are not copied back: tell the user, and if they want the earlier state, restore the `memory.pre-vault-<date>` folder by renaming it back to `memory`.

## Rules

- Ask before every choice (folder, name, native memory); never infer them.
- If a command fails, show its message as it is and stop: the old data is untouched.
- Never delete `*.pre-vault-*` folders or anything in the vault without the user's say-so.
