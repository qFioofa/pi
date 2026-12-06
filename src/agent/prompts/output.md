---
description: Format the answer as a table or a PlantUML diagram
argument-hint: "[table|plantuml]"
---
Format the result as ${@:-a table}.

- Comparisons, options, and tradeoffs: a compact table with one row per
  option and columns for criteria, cost, risk, and recommendation.
- Structure, flow, architecture, or graph: PlantUML via the `plantuml` tool.
  Keep one diagram per call and name the output file.
- Cite external facts with links; cite internal facts as `file:line`.
- Prefer short cells and no duplicated prose outside the table.
