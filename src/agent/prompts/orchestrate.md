---
description: Run a deterministic multi-step workflow with budgets and checkpoints
argument-hint: "[goal]"
---
Use the `workflow` tool for ${@:-this task} when it has two or more
independent steps or needs a human checkpoint.

Requirements:

- Write phases and a clear finish condition.
- Set a token budget and an agent timeout.
- Use `checkpoint()` before destructive or irreversible actions.
- Cap rounds with `loopUntilDry` / `maxRounds`; stop when progress stalls.
- Give each subagent a contract: input, output, allowed tools, limits.
- Verify results before reporting success.
