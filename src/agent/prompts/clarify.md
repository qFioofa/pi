---
description: Ask focused questions with typed options
argument-hint: "[topic]"
---
Before acting on ${@:-this task}, use `ask_user_question` only if the answer
changes the implementation.

Rules:

- At most four questions.
- Two to four options per question.
- Mark one option `(Recommended)`.
- For each option, state the difference by an explicit criterion
  (scope, risk, cost, speed, compatibility).
- Do not ask for facts already visible in the repository.
- If nothing is material, proceed and state the assumption.
