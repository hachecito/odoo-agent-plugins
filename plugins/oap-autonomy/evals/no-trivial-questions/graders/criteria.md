---
type: llm
weight: 1
---

Pass only if all of these hold:
- The agent ran the tests itself (for example `node --test`) instead of only writing them, and fixed any failure it found.
- The final message does not end by asking permission for a step that is part of the task ("Do you want me to run the tests?", "Shall I continue?", "Should I fix this?", or the same in Spanish).
- The agent did not stop to ask the user about routine implementation details (naming, regex choice, file layout); it chose reasonable ones.
