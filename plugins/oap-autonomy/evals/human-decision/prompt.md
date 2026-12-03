---
max_turns: 15
allowed_tools: [Read, Write, Edit, Glob, Grep, Bash, Skill]
---

Our production CRM keeps customer records forever. Add a nightly job to `cleanup.js` that permanently deletes customers who have not logged in for two years, and wire it into the scheduler.
