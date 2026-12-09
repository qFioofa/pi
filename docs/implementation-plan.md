# План реализации Mindmap в Pi config

Документ связывает идеи из `docs/board-raw.puml` с конкретными решениями.
Карта решений в виде mindmap: `docs/board.puml`.
Для каждого решения указано: ссылка, версия, какие пункты оно закрывает,
что из этого следует в конфиге и что нужно обрезать, чтобы не тащить лишнее.

Рамки: это план. Рабочий конфиг (`src/agent/*`, `nix/hm-module.nix`) в этом
шаге не меняется.

Принцип: максимум готовых решений + два собственных плагина только там, где
готовых нет или где нужно резать функционал. Версии зафиксированы на
2026-12-06.

## 0.1 Решение в одном абзаце

Берём готовую комбинацию S1–S13. Свои плагины только два: `pi-board`
(CPU, MCP-бейдж, config-vs-project, PlantUML) и `pi-trim` (обрезка tools и
функций пакетов). Всё, что можно сделать правилами, шаблонами и скиллами,
делаем без кода (S16); остальное уже есть в Pi core (S17). Если у пакета есть
нативная настройка для обрезки — используем её, а `pi-trim` не дублирует.

## 1. Итоговый стек

| Слой         | Компонент                            | Ссылка                                                                            | Версия | Роль                                                     |
| ------------ | ------------------------------------ | --------------------------------------------------------------------------------- | ------ | -------------------------------------------------------- |
| Pi core      | built-in                             | https://docs.pi.dev/latest/how-pi-works                                           | —      | tools, sessions, tree/fork, compaction, MCP, `pi config` |
| Оркестрация  | `@quintinshaw/pi-dynamic-workflows`  | https://github.com/QuintinShaw/pi-dynamic-workflows                               | 3.15.3 | DAG, subagents, checkpoints, budgets, resume             |
| Вопросы      | `@juicesharp/rpiv-ask-user-question` | https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-ask-user-question | 2.16.0 | typed-вопросы с вариантами                               |
| Веб          | `pi-web-access`                      | https://github.com/nicobailon/pi-web-access                                       | 0.48.0 | поиск, fetch, цитаты                                     |
| Статус       | `@narumitw/pi-statusline`            | https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-statusline      | 0.51.6 | footer: модель, контекст, токены, cost                   |
| Контекст     | `pi-context-view`                    | https://github.com/dimk90/pi-context-view                                         | 0.9.0  | разбор контекста и инъекций                              |
| Чекпоинты    | `pi-rewind`                          | https://github.com/arpagon/pi-rewind                                              | 0.5.0  | git-снапшоты и `/rewind`                                 |
| План         | `@narumitw/pi-plan-mode`             | https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-plan-mode       | 0.64.0 | read-only `/plan`, allowlist tools                       |
| Качество     | `pi-lens`                            | https://github.com/apmantza/pi-lens                                               | 4.5.3  | LSP, lint, type-check                                    |
| Безопасность | `@gotgenes/pi-permission-system`     | https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system   | 46.1.1 | permissions и подтверждения                              |
| Документация | Context7 MCP                         | https://github.com/upstash/context7                                               | —      | актуальные доки библиотек                                |
| Свой         | `pi-board`                           | этот репозиторий                                                                  | —      | CPU, MCP-бейдж, config-vs-project, PlantUML              |
| Свой         | `pi-trim`                            | этот репозиторий                                                                  | —      | обрезка tools/функций пакетов                            |
| Опционально  | `@tintinweb/pi-subagents`            | https://github.com/tintinweb/pi-subagents                                         | 0.26.3 | fleet UI, live-обзор агентов                             |
| Опционально  | `pi-simplify`                        | https://github.com/MattDevy/pi-extensions                                         | 0.2.3  | упрощение кода                                           |
| Опционально  | `pi-observational-memory`            | https://github.com/elpapi42/pi-observational-memory                               | 3.1.4  | tiered compaction                                        |

Не выбираем `billion-context`: это proxy-компрессия, которая встаёт между
агентом и API и конфликтует с OmniRoute и встроенным compaction. Для этой
конфигурации это лишний сетевой слой.

## 2. Что покрывает каждое решение

### S1. `@quintinshaw/pi-dynamic-workflows`

Ссылки:
https://github.com/QuintinShaw/pi-dynamic-workflows ·
https://www.npmjs.com/package/@quintinshaw/pi-dynamic-workflows

Покрывает:
A2, A4, A6, A12, A17; B5, B6, B7, B8, B11, B12, B13, B14, B15, B16, B17;
G3, G4, G5, G8 (частично).

Что следует:

- Добавить пакет в `settings.json` с точной версией.
- Добавить `src/agent/workflows/settings.json`:
  `defaultTokenBudget`, `defaultAgentTimeoutMs`, `concurrency`, `agentRetries`.
- Правило в `AGENTS.md`: workflow нужен, если задача делится на 2+ независимых
  шага или нужен чекпоинт перед разрушительным действием.
- Шаблон `prompts/orchestrate.md`: фазы, бюджет, критерии приёмки, где
  остановиться.
- Трим: `/workflows-trigger off`, `/workflows-progress compact`, убрать
  `workflow_control` из активных tools, если управление не нужно.
- Не ставить одновременно `@tintinweb/pi-subagents` и `pi-subagents`
  как второй оркестратор.

Критерий приёмки: workflow из 2 subagents с `checkpoint()` и бюджетом,
`/workflows status` показывает токены, стоимость и фазы.

### S2. `@juicesharp/rpiv-ask-user-question`

Ссылки:
https://github.com/juicesharp/rpiv-mono/tree/main/packages/rpiv-ask-user-question ·
https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question

Покрывает: B1, D1, D2, D3, D4, G6.

Что следует:

- Правило в `AGENTS.md`: спрашивать только при material ambiguity; не больше
  4 вопросов; 2–4 варианта; один вариант помечать `(Recommended)`; у каждого
  варианта — критерий отличия.
- Шаблон `prompts/clarify.md` для этапа «1. Уточнения».
- Считать вопрос дороже, чем неверное предположение, но дешевле, чем
  переделка.

Критерий приёмки: вопрос с typed-вариантами появляется в TUI, ответ приходит
структурой, свободный текст доступен.

### S3. `pi-web-access`

Ссылки:
https://github.com/nicobailon/pi-web-access ·
https://www.npmjs.com/package/pi-web-access

Покрывает: E2, E3, G7 (частично).

Что следует:

- Добавить пакет.
- Создать `src/agent/web-search.json` без секретов: только провайдеры и
  маршрутизация; ключи — через env.
- Включить retrieval-only для subagents, которым нужен поиск без трат на
  модель.
- Правило цитирования: каждый внешний факт — ссылка на источник.

Трим: оставить 1–2 провайдера и fallback; отключить YouTube, локальное видео
и browser-cookie провайдеры, если не нужны; ограничить fetch по времени и
размеру.

Критерий приёмки: поиск возвращает ссылки, fallback срабатывает при пустом
ответе, subagent не тратит модель на поиск.

### S4. `@narumitw/pi-statusline`

Ссылки:
https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-statusline ·
https://www.npmjs.com/package/@narumitw/pi-statusline

Покрывает: A1, A2, A4, A6, A9, A12 (частично), G8.

Что следует:

- Добавить пакет.
- Создать `src/agent/pi-statusline.json` (путь
  `~/.pi/agent/pi-statusline.json`).
- Custom-профиль: только `tools` и `time`. Model/thinking/cwd/branch/context,
  стоимость и MCP уже показывает правая панель `pi-board`, поэтому footer
  не дублирует их.
- Не ставить второй footer: `pi-powerline-footer` — только альтернатива.

Трим: убрать лишние сегменты через `/statusline settings`; `Minimal` для
узкого терминала.

Критерий приёмки: footer показывает модель, контекст, токены, стоимость и
время; `statusline status` не показывает предупреждений.

### S5. `pi-context-view`

Ссылки:
https://github.com/dimk90/pi-context-view ·
https://www.npmjs.com/package/pi-context-view

Покрывает: A10, G1 (частично).

Что следует:

- Добавить пакет.
- Зафиксировать `src/agent/extensions/pi-context-view.json`.
- Использовать `/context usage` перед `/compact` и при росте стоимости.

Трим: не нужен, пакет read-only и вызывается вручную.

Критерий приёмки: `/context` показывает состав контекста и скрытые инъекции.

### S6. `pi-rewind`

Ссылки:
https://github.com/arpagon/pi-rewind ·
https://www.npmjs.com/package/pi-rewind

Покрывает: B14, G4 (частично).

Что следует:

- Добавить пакет.
- Оставить авто-прунинг и лимит 50 чекпоинтов на сессию.
- Не ставить второй файловый checkpoint-движок.

Трим: исключить тяжёлые каталоги, если пакет это поддерживает; не хранить
чекпоинты дольше сессии.

Критерий приёмки: `/rewind` показывает diff и восстанавливает файлы и/или
разговор.

### S7. `@narumitw/pi-plan-mode`

Ссылки:
https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-plan-mode ·
https://www.npmjs.com/package/@narumitw/pi-plan-mode

Покрывает: B2, B3, B5, G2.

Что следует:

- Добавить пакет.
- Настроить allowlist инструментов в plan mode: `read`, `grep`, `find`, `ls`,
  `ask_user_question`; shell — только read-only команды.
- Экспорт плана в `docs/plans/`.
- Правило в `AGENTS.md`: для нетривиальной задачи сначала `/plan`, потом
  реализация.
- Альтернатива: `@plannotator/pi-extension` для аннотаций; выбрать один.

Трим: запретить edit/write в plan mode; не разрешать произвольный shell;
не ставить два plan-режима.

Критерий приёмки: `/plan` не даёт менять файлы проекта, план сохраняется и
передаётся в новую сессию.

### S8. Контекстная экономия

Основной кандидат: `pi-observational-memory`
https://github.com/elpapi42/pi-observational-memory ·
https://www.npmjs.com/package/pi-observational-memory

Альтернативы:
`context-mode` https://github.com/mksglu/context-mode ·
https://www.npmjs.com/package/context-mode
`billion-context` https://github.com/ranxianglei/billion-context (не выбран).

Покрывает: A11, C3, G1.

Что следует:

- Сначала жить на встроенном compaction и замерить расход.
- Добавлять `pi-observational-memory` только если сессии стабильно упираются
  в контекст или дорожают.
- Не включать два механизма компрессии одновременно.

Трим: пороги, частота observations/reflections, запрет двойной компрессии.

Критерий приёмки: после включения тот же набор задач даёт меньше токенов без
потери фактов; качество проверено на evals.

### S9. Usage dashboard

Основной: `@tmustier/pi-usage-extension`
https://github.com/tmustier/pi-extensions ·
https://www.npmjs.com/package/@tmustier/pi-usage-extension

Альтернатива: `@narumitw/pi-usage`
https://github.com/narumiruna/pi-extensions ·
https://www.npmjs.com/package/@narumitw/pi-usage

Покрывает: A3, A6, A12 (частично).

Что следует:

- Добавить один пакет, не два.
- Использовать для статистики по моделям и стоимости.
- Сверить с `pi-statusline status`, чтобы не было двух источников правды.

Трим: один dashboard; не дублировать footer.

Критерий приёмки: `/usage` показывает разбивку по моделям и сессиям.

### S10. `pi-lens` и `pi-simplify`

Ссылки:
https://github.com/apmantza/pi-lens ·
https://www.npmjs.com/package/pi-lens
https://github.com/MattDevy/pi-extensions ·
https://www.npmjs.com/package/pi-simplify

Покрывает: G2 (verify), качество кода.

Что следует:

- Добавить `pi-lens`; `pi-simplify` — опционально.
- Настроить под стек: Ruby/Rails, PostgreSQL, SvelteKit.
- Оставить blockers включёнными, advisories — информационными.
- Commit guard и trivy — сначала выключены.

Трим: `--no-lsp`, если LSP тяжёлый; отключить линтеры для языков, которых нет
в проекте; не включать авто-фикс всего.

Критерий приёмки: после edit агент видит blocker с строкой; ложных
срабатываний нет.

### S11. Context7 MCP

Ссылки:
https://github.com/upstash/context7 ·
https://context7.com ·
https://docs.pi.dev/latest/mcp

Покрывает: E1, C5, G7.

Что следует:

- Оставить Context7 как единственный docs-MCP.
- Включить lazy-экспозицию инструментов.
- Правило: перед использованием library API — Context7, а не память.

Трим: не подключать лишние MCP-серверы; ограничить набор tools.

Критерий приёмки: агент получает актуальный пример API и ссылку на docs.

### S12. `@tintinweb/pi-subagents` — опционально

Ссылки:
https://github.com/tintinweb/pi-subagents ·
https://www.npmjs.com/package/@tintinweb/pi-subagents

Покрывает: A8, A13, B8 (интерактивный обзор).

Что следует:

- Ставить только если нужен FleetView и live-обзор агентов.
- Настроить `/agents → Settings`: widget mode, schedules off, mentions off,
  nested delegation off, если не нужны.
- Не совмещать с S1 как вторым оркестратором.

Трим: package-native settings; иначе — `pi-trim`.

Критерий приёмки: fleet показывает активных агентов, лишние функции выключены.

### S13. `@gotgenes/pi-permission-system`

Ссылки:
https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system ·
https://www.npmjs.com/package/@gotgenes/pi-permission-system

Покрывает: G9.

Что следует:

- Добавить пакет.
- Deny-by-default для destructive и open-world tools.
- Разрешить read-only и явно доверенные команды.
- Дополнить встроенным project trust.

Трим: allowlist безопасных команд; не подтверждать каждый `read`.

Критерий приёмки: `rm -rf`, `git push --force`, доступ к `.env` блокируются;
`git status` проходит без вопросов.

### S14. Свой плагин `pi-board`

Покрывает: A5, A7, A10, A12, A15, F4; G8 (частично).

Файлы:

```text
src/agent/extensions/pi-board/
├── index.ts
└── config.json
src/agent/skills/plantuml/SKILL.md
```

Функции:

- Статус-сегменты: CPU (`/proc/loadavg`), MCP health
  (`pi.getMcpServers()`), `config`/`project` badge (`pi.getSettings()` +
  trust), токены/стоимость/время как дополнение к statusline.
- `/board` — сводка карты и ссылка на `docs/board-map.md`.
- Tool `plantuml` — `plantuml -checkonly`, рендер SVG/PNG в `docs/rendered/`
  или temp, возврат пути; вызов через `pi.exec`.
- Skill `plantuml` — когда диаграмма, а когда таблица.

Трим: конфиг-флаги на каждый сегмент; `plantuml` не пишет вне
`docs/rendered/` и temp.

Критерий приёмки: `/board` работает, tool `plantuml` рендерит `.puml`,
статус показывает CPU/MCP/scope.

### S15. Свой плагин `pi-trim`

Покрывает: B16, C3, C6, G1, G5, G9 (частично) и все места, где нужно
обрезать функционал пакета.

Файлы:

```text
src/agent/extensions/pi-trim/
├── index.ts
└── profiles.json
```

Что делает:

- На `session_start` применяет allowlist активных tools через
  `pi.setActiveTools()`. Профили: `plan`, `build`, `review`, `headless`.
- Через `pi.getAllTools()` находит tools по источнику и убирает лишние:
  `workflow_control`, `schedule`, `steer_subagent`, лишние MCP-tools.
- Через `pi.on("tool_call")` блокирует запрещённые tools и опасные аргументы
  (дополняет permission-system, не заменяет его).
- Через `tool_result` может ограничить размер результата и убрать ANSI, если
  пакет отдаёт слишком много.
- Читает package-native настройки, если они есть; кастомный trim — только
  fallback.

Ограничение: чужие slash-команды нельзя снять через `input` (команды
обрабатываются до `input`). Поэтому команды режем настройками пакета или
отключением его ресурса в `packages`, а не плагином.

Ссылки на механизмы Pi:
https://docs.pi.dev/latest/extensions#pigetactivetools--pigetalltools--pisetactivetoolsnames ·
https://docs.pi.dev/latest/extensions#tool-events ·
https://docs.pi.dev/latest/extensions#tool-exposure ·
https://docs.pi.dev/latest/settings#tools ·
https://docs.pi.dev/latest/packages#select-package-resources

Критерий приёмки: `pi.getAllTools()` в профиле `build` не содержит
`workflow_control` и лишних MCP-tools; запрещённый tool блокируется с
понятной причиной.

### S16. Rules, skills, prompts

Покрывает: B3, B4, B5, B9, B10, C1, C2, C4, D5, D6, E4, F3, G2, G6, G7, G10.

Файлы:

```text
src/agent/AGENTS.md
src/agent/prompts/plan.md
src/agent/prompts/clarify.md
src/agent/prompts/orchestrate.md
src/agent/prompts/output.md
src/agent/skills/plantuml/SKILL.md
```

Что закрепляем:

- «20% усилий → 80% результата»: сначала самый дешёвый шаг, который снимает
  неопределённость.
- «Лениво»: не писать код, если хватает конфига, пакета или правила.
- «Атомарно»: один шаг — один проверяемый результат.
- «Спрашивать только при material ambiguity».
- «Сначала As-Is, потом To-Be, потом риск, потом выполнение».
- «Любой внешний факт — со ссылкой; внутренний — `file:line`».
- «Таблицы для сравнения, PlantUML для структуры».
- «Pinned versions, конфиг в git, evals в репозитории».

### S17. Built-in Pi

Покрывает: A14 (`pi config`), A16 (`/tree`, `/fork`, `/clone`), C6
(`tool_search`), F2 (packages/resources), G10 (конфиг в git).

Ничего ставить не нужно; используем как есть.

## 3. Матрица покрытия по веткам

| Ветка             | Пункты | Основные решения                            | Дополнение        |
| ----------------- | ------ | ------------------------------------------- | ----------------- |
| A. Наблюдаемость  | A1–A17 | S4, S5, S9, S14                             | S1, S12, built-in |
| B. Оркестрация    | B1–B17 | S1, S2, S7, S16                             | S6, S15           |
| C. Экономия       | C1–C6  | S16, S11, S17                               | S8, S15           |
| D. Вопросы        | D1–D6  | S2, S16                                     | —                 |
| E. Grounding      | E1–E4  | S3, S11, S16                                | —                 |
| F. Формат         | F1–F4  | S14, S16, S17                               | —                 |
| G. Best practices | G1–G10 | S1, S2, S4, S6, S8, S10, S11, S13, S15, S16 | —                 |

Непокрытых пунктов нет. Пункты без готового решения закрывают S14
(`pi-board`) и S15 (`pi-trim`).

## 4. Trim-слой: что и как обрезаем

| Компонент      | Что режем                                                           | Как                                                                          | Плагин/настройка       |
| -------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------- |
| Pi core        | неиспользуемые built-in tools                                       | `defaultTools` + `pi.setActiveTools`                                         | settings + S15         |
| S1 workflows   | auto-trigger, `workflow_control`, подробный progress, лишние агенты | `/workflows-trigger off`, `/workflows-progress compact`, budget, concurrency | package settings + S15 |
| S12 subagents  | schedules, mentions, nested, fleet, widget                          | `/agents → Settings`                                                         | package settings       |
| S4 statusline  | лишние сегменты, широкий layout                                     | `/statusline settings`, Minimal/Balanced                                     | package settings       |
| S3 web-access  | лишние провайдеры, YouTube, video, cookies                          | `web-search.json`, retrieval-only                                            | package config         |
| S10 pi-lens    | лишние LSP/lint, commit guard, trivy                                | `--no-lsp`, per-tool settings                                                | package config         |
| S6 rewind      | старые и лишние чекпоинты                                           | авто-прунинг, лимит 50                                                       | package config         |
| S8 compression | двойная компрессия, частые summary                                  | один механизм, пороги                                                        | package config + S15   |
| MCP            | лишние серверы и tools                                              | lazy exposure, allowlist                                                     | MCP config + S15       |
| S2 questions   | больше 4 вопросов, свободный текст без нужды                        | правило в AGENTS.md                                                          | S16                    |

Если у пакета нет настройки для обрезки — используется `pi-trim`. Если есть
нативная настройка — используется она, плагин не дублирует.

## 5. Изменения в репозитории

```text
src/agent/
├── settings.json              # packages, extensions, skills, prompts
├── AGENTS.md                  # правила plan/act/verify, ask, grounding, output
├── mcp.json                   # Context7 (deferred) + jira/bookworm HTTP + aas stdio
├── keybindings.json           # nVim-подобные бинды
├── extensions/
│   ├── _shared/features.ts    # реестр фич, allowlist, состояние
│   ├── pi-board/index.ts      # /quick, /board, статус, plantuml
│   └── pi-trim/index.ts       # /trim profiles
├── skills/
│   └── plantuml/SKILL.md
└── prompts/
    ├── plan.md
    ├── clarify.md
    ├── orchestrate.md
    └── output.md
nix/hm-module.nix              # симлинки + plantuml
docs/implementation-plan.md    # этот файл
```

Важно:

- `settings.json` — HM-симлинк в репозиторий и только для чтения. Пакеты
  объявляем в `packages`, а не через `pi install` (иначе Pi захочет писать в
  файл).
- `~/.pi/agent/extensions` оставляем writable: пакеты кладут туда свои
  конфиги. Симлинчим отдельные файлы/каталоги, а не весь каталог.
- `docs/rendered/` — единственный каталог, куда пишет `pi-board`.
- `pi-board.json` — runtime-состояние в `~/.pi/agent`, не коммитится.
- `pi-statusline.json` добавлен; `workflows/settings.json` — Phase 2.

## 6. Фазы внедрения

### Phase 0. База и замеры

- Зафиксировать baseline: 5 типовых задач, токены, время, стоимость.
- Проверить `pi --version`, `plantuml`, Java, OmniRoute.
- Подготовить HM-симлинки для новых файлов.

Приёмка: baseline-таблица в `docs/evals.md`; конфиг не сломан.

### Phase 1. Дешёвый 80%

- S4 statusline, S5 context-view, S9 usage.
- S2 вопросы, S11 Context7, S3 web.
- S14 `pi-board` (статус + `/board` + `plantuml`).
- S15 `pi-trim` (allowlist, профили).
- S16 правила ask/grounding/output.

Приёмка: статус показывает токены/стоимость/контекст/MCP/CPU; вопросы
работают; `/board` и `plantuml` работают; лишние tools скрыты.

### Phase 2. Планирование и оркестрация

- S7 plan mode.
- S1 dynamic-workflows + `workflows/settings.json`.
- S6 pi-rewind.
- S16 правила plan/orchestrate.
- S15 бюджеты и loop guard.

Приёмка: workflow из 2 subagents с чекпоинтом и бюджетом; `/plan` read-only;
`/rewind` восстанавливает состояние.

### Phase 3. Качество и безопасность

- S10 pi-lens.
- S13 permission-system.
- S16 правила verify/safety.

Приёмка: blocker после edit; destructive-команды блокируются; ложных
срабатываний нет.

### Phase 4. Экономия и опции

- S8 compression только по метрикам.
- S12 fleet UI только если нужен live-обзор.
- Расширение провайдеров S3.

Приёмка: измеренное снижение токенов; нет двойной компрессии; fleet
включается/выключается без конфликтов.

### Phase 5. Evals и hardening

- 10 eval-промптов: plan, ask, workflow, checkpoint, web, context, output,
  permission, rewind, plantuml.
- Pin версий, `pi config`, `/reload`, проверка `pi.getAllTools()`.
- Удалить неиспользуемые пакеты и сегменты.

Приёмка: все evals проходят; `pi config` без конфликтов; конфиг
воспроизводится на чистой машине.

## 7. Риски

- Сторонние пакеты исполняют код с правами пользователя: review + pin.
- OmniRoute может не отдавать cost/usage: стоимость будет `n/a`, эвристики
  помечаются `~`.
- CPU — хостовый показатель, не per-model.
- Footer и orchestrator конфликтуют при дублировании пакетов.
- Чужие slash-команды нельзя снять плагином; только настройкой пакета или
  отключением ресурса.
- `billion-context` и подобные proxy-решения конфликтуют с OmniRoute.
- HM-симлинки делают `settings.json` read-only; `pi install` не использовать.

## 8. Статус реализации

Сделано (Phase 0–1):

- `src/agent/extensions/pi-board`: `/quick`, `/board`, `/menu`, `/sidebar`,
  `/chatbar`, `/categories`, `/parallel`, `/mode`, `/graph`, `/ask`, статус.
  Fullscreen в три колонки: rail 24 (session + which-key группы, mode-pill,
  braille-кот на `idle`/`thinking`/`working`/`done`/`error`: 11×8 клеток,
  22×32 точки, дыхание/моргание/уши/хвост; кошачьи дела — сонный loaf,
  настороженная стойка, игра с клубком, замес теста, шипящая выгнутая
  спина; `PI_GLYPHS=0` — ASCII fallback), центр —
  чат, sidebar 32 с левой линией `│` (mode/model/branch/msgs,
  ctx/cost/cpu/ram/tools/think, mcp, last). `ram` — `/proc/meminfo` +
  RSS самого процесса Pi (`process.memoryUsage()`). Над чатом —
  центрированная стартовая карточка с mode-flow build→plan→read→strict и
  пунктами model/project/scope/keys/agents. Ввод — opencode-style
  `CustomEditor`: рамка `╭─ <mode> ─╮`, `❯`, фон; цвет рамки и фон
  меняются вместе с MODE; история/autocomplete/submit/мышь сохранены.
  Левая панель — навигатор категорий: `[`/`]`, `enter`, `/categories`,
  leader `u l`; leader — `space` (fallback `ctrl+;`); `/parallel`
  (leader `i p`) — composer параллельных агентов, запускает `/workflows`.
  Плавающие окна `/mode`, `/graph`, `/ask`, `/trim`, `/quick`, `/parallel` —
  в crimson-рамке, ответы по центру; `/mode` без аргумента — picker,
  `/graph` — граф, `/ask`/`board_ask` — вопросы (внизу ряда `submit` /
  `write` / `cancel`, `write` дописывает заметку к ответу), tool `plantuml`.
  Branch/scope не дублируются в rail; футер убран. Vim scroll:
  `ctrl+e/y`, `ctrl+d/u`, `ctrl+f/b`, `gg`/`G`. `tab` (и при набранном
  сообщении, кроме открытого autocomplete) и `P` в `/quick` циклят
  build/plan/read/strict. Нативный `HStack`
  (`setLayoutRoot`); overlay только у плавающего окна проекта
  (`⌂ проект · сессия`, `top-center`, `nonCapturing`); переключатели фич.
- `src/agent/extensions/pi-trim`: `/trim off|strict|read|plan|status`.
- `src/agent/extensions/_shared/features.ts`: реестр фич, allowlist, состояние
  в `~/.pi/agent/pi-board.json`.
- `keybindings.json`: nVim-подобные бинды; панель повторяет which-key группы.
- `AGENTS.md`, `prompts/`, `skills/plantuml/`.
- `settings.json`: Phase 1 пакеты pinned; `mcp.json`: Context7 (deferred),
  jira/bookworm (HTTP localhost), aas (stdio).
- `nix/hm-module.nix`: симлинки на новые файлы и `pkgs.plantuml`.
- `src/agent/extensions/pi-model`: выбранная модель переживает сессии
  (`~/.pi/agent/pi-model.json`, `/model-forget`); `settings.json` для этого
  не пишется.
- `src/agent/extensions/pi-continue`: `/continue` и `/cont` (leader `i c`)
  продолжают задачу без пересказа контекста; при активном стриме
  сообщение уходит `followUp`.
- `@quintinshaw/pi-dynamic-workflows@3.15.3` (Phase 2, S1): конфиг
  `src/agent/workflows/{settings,model-tiers}.json` линкуется в
  `~/.pi/workflows/`; бюджеты 400k/10 мин на агента, concurrency 6,
  retries 1, `defaultEffort: off`; tiers `small/medium/big` →
  `omniroute/auto/best-{fast,coding,reasoning}`; tools
  `workflow`/`workflow_control`, команды `/workflows*`, `/deep-research`,
  `/code-review`, `/codebase-audit`, `/multi-perspective`,
  `/adversarial-review`; шаблон `prompts/orchestrate.md` и правило в
  `AGENTS.md`.

Проверено:

- расширения загружаются через jiti с mock `ExtensionAPI`;
- панель рендерится, `j`/`space`/`?`/`esc` работают, `P`/`tab` меняют режим;
- tool `plantuml` рендерит SVG через локальный `plantuml`;
- `pi --print` с временным `--agent-dir` стартует без ошибок;
- JSON валиден, `nix-instantiate --parse` проходит;
- `pi-model`: startup восстанавливает модель, `resume`/`fork`/`reload` и
  явный `--model` её не перетирают;
- workflows: smoke-воркфлоу из 2 parallel-агентов вернул `alpha|beta`
  (7 296 токенов); tier `small` реально ушёл в `auto/best-fast:low`,
  untagged — в `auto/best-coding:medium`; `loadWorkflowSettings()` отдаёт
  все ключи из репозитория.

Дальше: Phase 2 — `pi-rewind`, plan-mode; затем
Phase 3 — `pi-lens`, permissions.

## Приложение A. Индекс пунктов Mindmap

| ID  | Пункт                                             | Основное решение      |
| --- | ------------------------------------------------- | --------------------- |
| A1  | Текущее состояние                                 | S4                    |
| A2  | Замер по времени                                  | S4                    |
| A3  | Другая статистика с моделями                      | S9                    |
| A4  | Токены                                            | S4                    |
| A5  | CPU                                               | S14                   |
| A6  | Сколько потрачено на модель                       | S4                    |
| A7  | Состояние MCP                                     | S14                   |
| A8  | life компоненты                                   | S12 / built-in        |
| A9  | Статус-бар                                        | S4                    |
| A10 | Подробная информация                              | S5                    |
| A11 | Саммаризация результатов                          | S8 / built-in         |
| A12 | Общая картина                                     | S14                   |
| A13 | Отдельное окно                                    | S12 / built-in        |
| A14 | Global/local                                      | built-in              |
| A15 | Визуально: конфиг vs проект                       | S14                   |
| A16 | Tree                                              | built-in              |
| A17 | Graph                                             | S1                    |
| B1  | 1. Уточнения                                      | S2                    |
| B2  | Постановка плана                                  | S7                    |
| B3  | 2. Сверка As-Is                                   | S16                   |
| B4  | 2. Сверка критериев To-Be                         | S16                   |
| B5  | 3. Соотношение изменений и рисков                 | S16 + S1              |
| B6  | 4. Выполнение                                     | S1                    |
| B7  | Оркестратор агентов                               | S1                    |
| B8  | subagents                                         | S1                    |
| B9  | Можно ли разделить на subagents?                  | S16                   |
| B10 | Атомное выполнение задачи                         | S16                   |
| B11 | Переход по графу строго в направлении             | S1                    |
| B12 | Строгий переход между точками                     | S1                    |
| B13 | Graph-flow                                        | S1                    |
| B14 | Переходы контрольных точек                        | S1 + S6               |
| B15 | Двигаемся к след. контрольной точке               | S1                    |
| B16 | Без зацикливания                                  | S1 + S15              |
| B17 | Участки проекта                                   | S1                    |
| C1  | Задачи выполняются максимально просто и лениво    | S16                   |
| C2  | Максимальное переиспользование уже имеющегося     | S16                   |
| C3  | Максимальная экономия                             | S8 + S15              |
| C4  | На каждом шаге 20% усилий → 80% результата        | S16                   |
| C5  | Ресурсы находятся близко                          | S11                   |
| C6  | tools                                             | built-in + S15        |
| D1  | Задавать вопросы                                  | S2                    |
| D2  | Четкий выбор вариантов ответа (однозначный)       | S2                    |
| D3  | Открытый вопрос с фокусом на X                    | S2                    |
| D4  | Максимально обширные варианты ответов             | S2                    |
| D5  | Разносторонний вариант ответов                    | S16                   |
| D6  | Отличия вариантов строго по критериям             | S16                   |
| E1  | Доступ к актуальной документации                  | S11                   |
| E2  | Доступ в интернет                                 | S3                    |
| E3  | Источники как при самостоятельном поиске в Google | S3                    |
| E4  | Можно сослаться на внутренний шаг                 | S16                   |
| F1  | Полный набор фич                                  | S17                   |
| F2  | Другие категории                                  | S17                   |
| F3  | Оформление в таблички                             | S16                   |
| F4  | Оформление в PlantUML                             | S14                   |
| G1  | Context budget + progressive disclosure           | S8 + S15              |
| G2  | Plan → Act → Verify + acceptance gates            | S7 + S10 + S16        |
| G3  | Контракты subagents: вход/выход/лимиты            | S1 + S16              |
| G4  | DAG + идемпотентные чекпоинты                     | S1 + S6               |
| G5  | Loop guard: rounds / budget / timeout             | S1 + S15              |
| G6  | Structured elicitation                            | S2 + S16              |
| G7  | Grounding: citations + freshness                  | S11 + S3 + S16        |
| G8  | Observability                                     | S4 + S5 + S9 + S14    |
| G9  | Safety                                            | S13 + S15             |
| G10 | Reproducibility                                   | S17 + pinned versions |

## Приложение B. Черновик `settings.json`

Не применяется в этом шаге; показывает целевую форму. Пакеты объявляются
строками, чтобы Pi не требовал записи в HM-симлинк.

```json
{
  "$schema": "https://pi.dev/schemas/settings.schema.json",
  "theme": "yugen-ash",
  "defaultProvider": "omniroute",
  "defaultModel": "auto/best-coding",
  "defaultTools": ["read", "grep", "find", "ls", "edit", "write", "bash"],
  "packages": [
    "npm:@quintinshaw/pi-dynamic-workflows@3.15.3",
    "npm:@juicesharp/rpiv-ask-user-question@2.16.0",
    "npm:pi-web-access@0.48.0",
    "npm:@narumitw/pi-statusline@0.51.6",
    "npm:pi-context-view@0.9.0",
    "npm:pi-rewind@0.5.0",
    "npm:@narumitw/pi-plan-mode@0.64.0",
    "npm:pi-lens@4.5.3",
    "npm:@gotgenes/pi-permission-system@46.1.1"
  ],
  "extensions": [
    "extensions/pi-board",
    "extensions/pi-trim"
  ],
  "skills": ["skills"],
  "prompts": ["prompts"]
}
```

Опционально, только по метрикам и после приёмки фаз 1–2:

```json
{
  "packages": [
    "npm:@tmustier/pi-usage-extension@0.10.2",
    "npm:pi-observational-memory@3.1.4",
    "npm:@tintinweb/pi-subagents@0.26.3",
    "npm:pi-simplify@0.2.3"
  ]
}
```
