---
name: save
description: Saves to the project memory what later work must know - a surprise or quirk, a decision and its reason, a client requirement, how the user wants things done, where something lives - or whatever the user asks to remember. Use right when it happens, not at the end, and whenever the user says remember, note down or save this.
---

# Save to the memory

Language: instructions are in English; reply to the user in the language they use.

Goal: the next session finds this instead of rediscovering it. Save it at once: a task that gets blocked or cut off still keeps it.

`knowledge.js` below means `node "${CLAUDE_PLUGIN_ROOT}/scripts/knowledge.js"`. The full rules (what to record, observed against verified, subagents) are in the `oap-memory:memory-rules` skill.

## What to save

| When | `--type` | `--category` |
| --- | --- | --- |
| Something turned out different from expected, or failed for a reason worth knowing | `gotcha`, `behavior`, `solution` | the topic |
| Something was decided: an approach chosen or ruled out, a proposal accepted or rejected | `decision` | `decisions` |
| The client asked for, confirmed or ruled out something that shapes the work | `requirement` | `requirements` |
| The user corrected how you work, or confirmed a way of working | `feedback` | `workflow` |
| Who is who: the contact for a subject, whom to write to when something is done | `reference` | `contacts` |
| Where something lives: a document, a ticket, a dashboard | `reference` | `references` |
| How the project is built or run | `config`, `pattern`, `procedure` | `config`, `architecture` |

Not worth saving: what the code, the git history or `CLAUDE.md` already say, an idea nobody settled, and what matters only in this conversation. A decision is saved once the user has made it, not when you propose it.

## Steps

1. Check it is new: `knowledge.js search "<words>"`. If an entry already covers it, update that one. Keep the ids of the ones that explain this or depend on it.
2. Save it:
   `knowledge.js add --title "<short fact>" --summary "I thought X, actually Y; do Z" --type <type> --category <category> --tag <area> --tag <technique> --keywords "<English search terms>" [--why "<reason>"] [--how "<how to apply it>"] [--related <id>,<id>] [--odoo 18.0] [--evidence "<command, log or file:line>"]`
   - The category is the subject, never the task name. Subjects that can become global knowledge: `odoo`, `odoo-sh`, `editor`, `tests`, `tooling`, `migration`, `debugging`. Anything else (`config`, `architecture`, `decisions`, ...) stays in this project.
   - Write title, summary and text in the language the user speaks: they read these notes. Keep names, commands, error messages and interface labels exactly as they are.
   - `--keywords` is metadata for the search, which matches words and not meaning: 4 to 8 terms, comma-separated, in English, that the text does not already use: the translation, synonyms, technical names (`duplicate lot, import, serial number, stock.lot`).
   - A decision, a requirement or feedback needs `--why`: without the reason, a later session cannot tell whether it still applies. Write dates in full (`2026-12-22`, not "yesterday").
   - `--related` links the entries kept in step 1: the requirement behind a decision, the decision behind a quirk. A later session follows the links, and the user sees them in the Obsidian graph. Link what explains or depends on this, not everything on the same module.
   - Keep the context that makes the note useful: who asked, their e-mail or phone, the amount, the date, whom to tell when it is done. These are the user's own notes. From a long message, save what it settles and where it is, not the whole text.
   - Names and contact details stay in this project: leave them out of an entry on a reusable subject (`odoo`, `tests`, ...), which may be copied to the global knowledge, and put them in the requirement, decision or contact it relates to.
   - Add 2 to 4 tags: the Odoo module or area (`stock`, `website`, `account`) and the technique (`qweb`, `cron`, `owl`). Reuse the tags the search results show, or see them all with `knowledge.js stats`; tags weigh as much as the title in the search, and two spellings of one tag split it.
   - When the user asks you to remember something, keep their meaning, with the type that fits.
   - It is saved as `observed`. If a similar entry exists the command refuses and names it: update that one with `knowledge.js update <id> ...` instead.
3. When this run proved it (a test that reproduces it, command output, the Odoo source of that version with file:line): `knowledge.js update <id> --status verified --evidence "<proof>"`. A verified entry on a reusable subject that names nothing of the project is also copied to the global knowledge; the command says so, or why it stayed here. Tell the user when that happens.
4. If an entry turned out false or outdated: `knowledge.js deprecate <id> [--by <id>]`, and tell the user.

## Rules

- Never save passwords, tokens or keys, not even when asked: say where they are kept instead. Nor ways around the safeguards of the plugins. The command rejects what it recognises of both.
- Say in one line what was saved and where, so the user can find it in the vault.
- A subagent cannot write while a task session is open: it hands the lesson back to the main agent, which saves it.
