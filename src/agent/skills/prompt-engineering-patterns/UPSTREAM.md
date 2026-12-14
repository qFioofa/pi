# Upstream

Vendored verbatim (no local edits) from **wshobson/agents**.

- repo: <https://github.com/wshobson/agents>
- path: `plugins/llm-application-dev/skills/prompt-engineering-patterns/`
- commit: `5f9deaac0f4162d47171d2ba67981ef7ddac9252`
- license: MIT (`LICENSE.md`, copied from the repo root)

## Files

```text
SKILL.md                              # entry: capabilities + best practices + pitfalls
references/system-prompts.md          # structure [Role + Expertise + Guidelines + Output + Constraints]
references/prompt-optimization.md     # iteration loop, A/B, metrics, token budget
references/prompt-templates.md        # interpolation, composition, multi-turn
references/chain-of-thought.md        # CoT, self-consistency, verification steps
references/few-shot-learning.md       # example selection, count vs context window
references/details.md                 # long-form patterns (read when the rest is not enough)
assets/prompt-template-library.md     # copy-paste templates
assets/few-shot-examples.json         # example pairs
scripts/optimize-prompt.py            # upstream helper (Python, optional — not wired to Pi)
```

## Notes for this harness

- Trigger: `/skill:prompt-engineering-patterns` (chip flow, `pi-skill`), or plain mention.
- Examples in the upstream text are Python/LangChain-flavoured; the patterns
  (structure, constraints, evals, few-shot, CoT) apply regardless of runtime.
- Verification of a prompt is not included here — pair with `promptfoo` or the
  RED→GREEN loop from `obra/superpowers` `writing-skills`.
- Do not hand-edit files in this directory: re-vendor from the pinned commit
  above and bump the commit hash in this file.
