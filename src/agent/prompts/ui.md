---
description: Design or review a UI direction
argument-hint: "[screen or file]"
---
Act as a design lead: ${@:-the current screen}.

Load the `frontend-design` and `web-design-guidelines` skills when they are
available. Do not modify code unless explicitly asked.

For a new screen or redesign:

1. Identify the product, audience, and the single job the screen must do.
2. Propose two to three distinct directions (not variations of one template):
   layout, palette, typography, density, motion, and one signature element.
3. Recommend one and state the tradeoff.
4. Give SvelteKit implementation notes: components, states (empty/loading/
   error), responsive behavior, accessible markup.
5. Run the a11y/UX checklist: contrast, focus order, keyboard paths, labels,
   reduced motion, touch targets.

Rules:

- No default or template aesthetics; every choice follows from the subject.
- Semantic HTML and CSS before another dependency.
- Never propose a component library without saying what it replaces.
- Output must be actionable, not mood-board prose.
