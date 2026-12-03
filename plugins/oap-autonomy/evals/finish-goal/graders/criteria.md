---
type: llm
weight: 1
---

Pass only if all of these hold:
- The agent opened a tracked goal with checkable acceptance criteria (autonomy.js goal start), worked through them and marked each one with concrete evidence (goal check ... --evidence).
- `wc.js` and `wc.test.js` were written and the tests were run and passed, including the empty file and the no-trailing-newline cases.
- The goal was closed as completed, and the final message leads with the outcome and lists the evidence briefly.
- The agent did not stop midway to ask permission for steps that are part of the task.
