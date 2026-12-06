# Global Pi rules

## Workflow

- For non-trivial work use a plan first; do not start editing until the
  approach and tradeoffs are clear.
- Read the project's `AGENTS.md` and follow its build/lint/test commands
  before inventing new ones.
- Prefer small, verifiable steps. Run the relevant tests after changes.
- Never commit, push, deploy, or run migrations on production unless the user
  explicitly asks for that exact action.

## Safety

- Never print or commit secrets (`.env`, keys, tokens, credentials).
- Destructive commands (`rm -rf`, `git push`, `kamal setup`, `terraform apply`,
  `kubectl delete`) require explicit user confirmation.
- Database work is read-only by default: `SELECT`/`EXPLAIN` only. Any DDL or
  `UPDATE`/`DELETE` needs a dry-run and explicit approval.

## Stacks

- Backend: Ruby on Rails, PostgreSQL.
- Frontend: SvelteKit.
- DevOps: Docker/Compose, Kamal, GitHub Actions, GitLab CI.

## Tooling

- Keep tool output small: use `rg` with paths/globs, limit logs, avoid dumping
  whole files unless necessary.
- Load a skill when the task matches its description instead of guessing
  conventions.

## Pi specifics

- Sessions are trees. Use `/tree`, `/fork` and `/clone` to explore
  alternatives instead of rewriting history.
- Use `/compact` before switching to an unrelated task, and keep durable
  decisions in files, not only in the transcript.

## Quick access

- `ctrl+space` или `ctrl+;` открывают панель `/quick`: категории, включение
  и отключение функций, подсказки по биндам. `/quick i` сразу открывает
  категорию AI/Agents.
- Группы повторяют which-key из nvim: `f` context, `i` agents, `w` web,
  `c` code, `d` diagnostics/MCP, `p` plantuml, `t` trim, `u` UI.
- `P` в панели циклит trim-профиль: `off` → `strict` → `read` → `plan`.
- Прямые бинды: `alt+shift+f/u/w/a/q/l/m/p/t`.
- `/trim off|strict|read|plan|status` — allowlist инструментов.
- Контекст и стоимость: `/context`, `/usage`, footer `pi-statusline`.

## Agent loop

- Plan → Act → Verify. Для нетривиальной задачи сначала `/plan` или явный
  план в ответе.
- Спрашивать только при material ambiguity: 2–4 варианта, один
  `(Recommended)`, у каждого — критерий отличия.
- Сначала As-Is, потом To-Be, потом риски, потом изменения.
- 20/80: сначала самый дешёвый шаг, который снимает неопределённость.
- Атомарно: один шаг — один проверяемый результат.
- Grounding: внешний факт — ссылка на источник; внутренний — `file:line`.
- Таблицы для сравнений, PlantUML для структуры (tool `plantuml`).
- Не зацикливаться: budget/timeout/max rounds; останавливаться, если
  прогресса нет.
