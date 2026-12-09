---
description: Think through a problem before writing code
argument-hint: "[problem]"
---
Think this through before touching code: ${@:-the current request}.

Use the `brainstorming` skill when it is available; otherwise follow the steps
below. Do not edit files.

1. What we know and what is genuinely ambiguous.
2. Two to four options with tradeoffs (complexity, operability, cost,
   migration risk, familiarity).
3. A recommendation and why the others lose.
4. The riskiest assumption and the cheapest way to validate it.
5. A short implementation plan with a verification command per step.

Prefer boring, proven technology. Call out what you would not build yet.
Ask at most four typed questions, and only if a material ambiguity remains.
