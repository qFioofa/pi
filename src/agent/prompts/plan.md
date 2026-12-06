---
description: Plan a non-trivial change before editing
argument-hint: "[focus]"
---
Plan this change: ${@:-the current request}.

Follow the order:

1. As-Is: read the relevant files and state the current behavior.
2. To-Be: state the target behavior and acceptance criteria.
3. Risks: list what can break, what is irreversible, and what needs a
   checkpoint.
4. Steps: small atomic steps, each with a verification command.
5. 20/80: mark the cheapest step that removes the most uncertainty.

Do not edit files yet. Ask at most four typed questions only if a material
ambiguity remains.
