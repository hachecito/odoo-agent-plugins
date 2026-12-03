---
name: mode
description: Shows or changes the oap-autonomy profile (conservative, balanced, full-autonomy) and explains what it does. Only when the user asks.
argument-hint: "[status | set <conservative|balanced|full-autonomy> [--project] | explain]"
disable-model-invocation: true
---

# Autonomy profile

Request: $ARGUMENTS

The CLI is `node "${CLAUDE_PLUGIN_ROOT}/scripts/autonomy.js"`.

- Empty or `status`: run `autonomy.js status` and summarise it in a few lines (profile, where it comes from, open goal, config problems).
- `explain`: run `autonomy.js explain` and explain it in plain words, with one example per category.
- `set <profile>`: run `autonomy.js profile set <profile>` (add `--project` if the user asked for this repo only). A confirmation prompt appears because only the user changes the profile; that is expected. Then say what changes: the profile affects when Claude asks and how long it keeps going, never what tools are allowed. `full-autonomy` is not yolo: confirmations and the human gate stay.

Reply in the user's language, briefly.
