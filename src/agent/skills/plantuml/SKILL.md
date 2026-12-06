---
name: plantuml
description: Render PlantUML diagrams with the local `plantuml` tool. Use when the user asks for a diagram, mindmap, architecture, flow, graph, or visual comparison.
---

# PlantUML

Use the `plantuml` tool instead of writing diagram files by hand.

1. Put one diagram in the `source` argument.
2. Set `name` to a short file name and `format` to `svg` (default) or `png`.
3. The tool writes to `docs/rendered/` and returns the path.
4. If the tool reports a syntax error, fix the source and retry once.

Prefer tables for comparisons. Use PlantUML for structure: mindmap,
component, sequence, state, or flow diagrams.

Keep diagrams readable: short labels, one concern per diagram, and a title.
