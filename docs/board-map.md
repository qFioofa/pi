# Pi Config — карта решений

Источник: `Доска им. Ф.М. Достоевского.csv` (54 пункта).
Рамки этого захода: **только документация и диаграммы**. Рабочий конфиг
(`src/agent/*`, `nix/hm-module.nix`) не меняется.

Детальный план внедрения с фазами, ссылками и trim-слоем:
[`implementation-plan.md`](./implementation-plan.md).

Диаграммы: [`board-raw.puml`](./board-raw.puml) — исходная доска,
[`board.puml`](./board.puml) — mindmap решений,
[`board-categories.puml`](./board-categories.puml) — панели по категориям
(цвет карточки = статус механизма; слой темы — [`panels/`](./panels/README.md)).

«Best practices нейросетей» здесь — практики агентных LLM: экономия контекста,
plan → act → verify, изоляция subagents, детерминированный граф, чекпоинты,
структурированные вопросы, grounding, наблюдаемость, безопасность,
воспроизводимость.

## 1. Сводка по веткам

| Ветка | Пунктов | Основной механизм | Пробел |
|---|---:|---|---|
| Наблюдаемость и состояние | 17 | statusline + context-view + usage + `/session` | CPU, MCP-бейдж, config-vs-project |
| Оркестрация и контроль | 17 | `pi-dynamic-workflows` + plan mode + `pi-rewind` | эвристики делегирования в AGENTS.md |
| Экономия и переиспользование | 6 | built-in compaction + один compression-пакет + lazy MCP | выбор одного пакета |
| Вопросы и выбор | 6 | `rpiv-ask-user-question` | критерии сравнения вариантов в промпте |
| Знания и grounding | 4 | Context7 MCP + `pi-web-access` | конвенция ссылок `file:line` |
| Формат и полнота | 4 | prompt/skill output contract | PlantUML-инструмент |
| Best practices (overlay) | 10 | правила AGENTS.md + пакеты | evals |

## 2. Best practices overlay

| Практика | Зачем | Куда |
|---|---|---|
| Context budget + progressive disclosure | меньше токенов, стабильный фокус | skills, lazy MCP, один compression-пакет, ранний `/compact` |
| Plan → Act → Verify + acceptance gates | меньше неверных правок | plan mode + `pi-lens` + тесты + критерии в шаблоне |
| Контракты subagents: вход/выход/лимиты | предсказуемая делегация, нет утечки контекста | AGENTS.md + agent types в workflows |
| DAG + идемпотентные чекпоинты | воспроизводимость и resume | `pi-dynamic-workflows` + `pi-rewind` |
| Loop guard: rounds / budget / timeout | нет бесконечных review-циклов и перерасхода | `loopUntilDry`, `maxRounds`, `tokenBudget`, `timeoutMs` |
| Structured elicitation | меньше ложных допущений | `rpiv-ask-user-question` + правило «спрашивать только при material ambiguity» |
| Grounding: citations + freshness | корректность и актуальность | Context7 + `pi-web-access` + ссылки на источники |
| Observability | контроль стоимости, latency, tool calls, MCP | statusline + usage dashboard + метрики workflows |
| Safety: trust / least privilege / secret scan | меньше риска от стороннего кода | project trust + permission-пакет + `cc-safety-net` (опционально) |
| Reproducibility | одинаковый результат на другой машине | pinned versions + конфиг в git + HM + evals |

## 3. Карта: пункт → механизм

Статусы: `built-in` — уже есть в Pi; `package` — готовый пакет; `config` —
правило/шаблон/скилл; `custom` — минимальный `pi-board`; `optional` —
необязательно.

Порядок и цвет карточек в `board-categories.puml` берутся отсюда: панель =
категория, карточка = пункт, цвет = статус (палитра в
[`panels/README.md`](./panels/README.md)).

### Наблюдаемость и состояние

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| Текущее состояние | baseline observability | `/session` + statusline | package |
| Замер по времени | latency / turn timing | statusline + метрики workflows | package |
| Другая статистика с моделями | per-model usage | `@tmustier/pi-usage-extension` или `@narumitw/pi-usage` | optional |
| Токены | token accounting | built-in usage + statusline + `pi-dynamic-workflows` | built-in + package |
| CPU | host metrics | `pi-board`: `/proc/loadavg` | custom |
| Сколько потрачено на модель | cost | `cost` в `models.json` + statusline/workflows | package |
| Состояние MCP | MCP health | built-in `/mcp` + бейдж `pi-board` | built-in + custom |
| life компоненты | live widgets | `ctx.ui.setWidget` + FleetView `@tintinweb/pi-subagents` | built-in + package |
| Статус-бар | footer | один из `@narumitw/pi-statusline` / `pi-powerline-footer` | package |
| Подробная информация | drill-down | `pi-context-view` + `/session` + `/board` | package + custom |
| Саммаризация результатов | compaction / branch summaries | built-in + опционально memory-пакет | built-in |
| Общая картина | dashboard | `/board` + `/workflows` + usage dashboard | package + custom |
| Отдельное окно | overlay / WebView | `ctx.ui.custom`, `glimpseui` или `pi-agent-swarm` | optional |
| Global/local | scope | `pi config` (Tab — scope) | built-in |
| Визуально: конфиг vs проект | scope badge | `pi-board`: settings + trust | custom |
| Tree | session tree | `/tree`, `/fork`, `/clone` | built-in |
| Graph | DAG | `pi-dynamic-workflows` | package |

### Оркестрация и контроль

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| 1. Уточнения | structured elicitation | `rpiv-ask-user-question` + правило в AGENTS.md | package + config |
| Постановка плана | plan mode | `@plannotator/pi-extension` или `@narumitw/pi-plan-mode` + prompt | package |
| 2. Сверка As-Is | read-only recon | built-in `read`/`grep`/`find` + скилл | built-in |
| 2. Сверка критериев To-Be | acceptance criteria | шаблон плана + AGENTS.md | config |
| 3. Соотношение изменений и рисков | risk gate | шаблон плана + `checkpoint()` | config + package |
| 4. Выполнение | atomic execution | built-in tools + subagents | built-in + package |
| Оркестратор агентов | orchestrator | `pi-dynamic-workflows` (primary) | package |
| subagents | delegation | `pi-dynamic-workflows` или `pi-subagents` | package |
| Можно ли разделить на subagents? | delegation heuristic | AGENTS.md / скилл | config |
| Атомное выполнение задачи | small verifiable steps | AGENTS.md + todo-пакет | config + package |
| Переход по графу строго в направлении | deterministic DAG | `pi-dynamic-workflows` | package |
| Строгий переход между точками | phase gates | `phase()`, `verify()` | package |
| Graph-flow | JS workflow | `pi-dynamic-workflows` | package |
| Переходы контрольных точек | human approval | `checkpoint()` + `pi-rewind` | package |
| Двигаемся к след. контрольной точке | budgeted progression | phases + `tokenBudget` | package |
| Без зацикливания | loop guard | `loopUntilDry`, `maxRounds`, budget, timeout + AGENTS.md | package + config |
| Участки проекта | scoped agents | `agentType`, `cwd`, `isolation: worktree` | package |

### Экономия и переиспользование

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| Задачи выполняются максимально просто и лениво | laziest sufficient solution | AGENTS.md + опционально `@dietrichgebert/ponytail` | config |
| Максимальное переиспользование уже имеющегося | reuse before build | шортлист пакетов + AGENTS.md | config |
| Максимальная экономия | context/token economy | один из `billion-context` / `context-mode` / `pi-observational-memory` + compaction | package |
| На каждом шаге 20% усилий → 80% результата | highest-leverage step | шаблон плана + AGENTS.md | config |
| Ресурсы находятся близко | proximity | Context7 + скиллы + `docs/` в репозитории | package + built-in |
| tools | lazy tool exposure | built-in `tool_search` + MCP exposure controls | built-in |

### Вопросы и выбор

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| Задавать вопросы | ask only on material ambiguity | `rpiv-ask-user-question` + AGENTS.md | package + config |
| Четкий выбор вариантов ответа (однозначный) | typed single-select | `rpiv-ask-user-question` | package |
| Открытый вопрос с фокусом на X | focused free-form | `rpiv-ask-user-question` / `ctx.ui.input` | package |
| Максимально обширные варианты ответов | broad option set | `rpiv-ask-user-question` | package |
| Разносторонний вариант ответов | diverse options | критерии в промпте | config |
| Отличия вариантов строго по критериям | explicit criteria per option | шаблон/скилл | config |

### Знания и grounding

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| Доступ к актуальной документации | live docs | Context7 MCP (уже подключён) | MCP |
| Доступ в интернет | web access | `pi-web-access` | package |
| Источники как при самостоятельном поиске в Google | search quality / failover | провайдеры `pi-web-access` | package |
| Можно сослаться на внутренний шаг | internal references | конвенция `file:line` в AGENTS.md | config |

### Формат и полнота

| Пункт | Практика | Механизм | Статус |
|---|---|---|---|
| Полный набор фич | completeness | эта карта + roadmap | docs |
| Другие категории | extensibility | Pi packages / resources | built-in |
| Оформление в таблички | tables | output contract в AGENTS.md/скилле | config |
| Оформление в PlantUML | diagrams | `pi-board`: tool `plantuml` + скилл | custom |

## 4. Шортлист пакетов

Версии — на момент составления карты. Ставить **точные** версии.

| Роль | Primary | Версия | Альтернативы | Замечание |
|---|---|---|---|---|
| Оркестрация, граф, чекпоинты, бюджеты | `@quintinshaw/pi-dynamic-workflows` | 3.15.3 | `@tintinweb/pi-subagents` 0.26.3, `pi-subagents` 0.90.0 | ставить только один основной оркестратор |
| Интерактивный fleet UI | `@tintinweb/pi-subagents` | 0.26.3 | — | опционально, если нужен live-обзор агентов |
| Статус-бар / footer | `@narumitw/pi-statusline` | 0.51.6 | `pi-powerline-footer` 0.22.0 | только один footer |
| Контекстное окно | `pi-context-view` | 0.9.0 | — | показывает скрытые части контекста |
| Скорость токенов | `pi-token-speed` | 0.13.1 | — | опционально |
| Usage dashboard | `@tmustier/pi-usage-extension` | 0.10.2 | `@narumitw/pi-usage` 0.70.6 | для статистики по моделям |
| Вопросы | `@juicesharp/rpiv-ask-user-question` | 2.16.0 | — | typed options вместо свободного текста |
| Веб | `pi-web-access` | 0.48.0 | `pi-auto-web-search` | failover провайдеров |
| Сжатие контекста | `billion-context` | 0.1.218 | `context-mode` 2.2.7, `pi-observational-memory` 3.1.4 | выбрать один |
| Чекпоинты файлов | `pi-rewind` | 0.5.0 | — | не дублировать другим checkpoint-движком |
| Plan review | `@plannotator/pi-extension` | 0.29.20 | `@narumitw/pi-plan-mode` 0.64.0 | один режим планирования |
| Качество кода | `pi-lens` | 4.5.3 | `pi-simplify` 0.2.3 | LSP/lint/типы |
| Трейсинг | `@braintrust/pi-extension` | 2.4.0 | `@langfuse/pi-observability-plugin` 0.1.2 | опционально, внешний сервис |

Не ставить одновременно:

- несколько statusline/footer-пакетов;
- несколько оркестраторов subagents;
- несколько compression-пакетов;
- несколько plan mode;
- `pi-rewind` и другой файловый checkpoint-движок.

## 5. Кастомный слой: `pi-board`

Минимальный extension закрывает только реальные пробелы. Всё остальное —
пакеты.

Расположение (следующий заход):

```text
src/agent/extensions/pi-board/
└── index.ts
```

Функции:

- **Статус-сегменты**: токены (`contextUsage(ctx)` из `_shared/ctx.ts` —
  обёртка над `ctx.getContextUsage()` с оценкой по проекции, пока после
  compact ядро отдаёт `tokens: null`; тон — `ctxTone`: доля бюджета compact,
  green ≤50k → yellow 150k →
  red ≥250k при окне 1M), `compactAt(window)` = `min(300k, 60% окна)` —
  от него же считает `pi-compact`, стоимость по модели,
  время, CPU (`/proc/loadavg`), MCP-здоровье (`pi.getMcpServers()`),
  бейдж `config` / `project` по `pi.getSettings()` и project trust.
- **`/board`**: краткая сводка карты и ссылка на `docs/board-map.md`.
- **Tool `plantuml`**: принимает текст `.puml`, проверяет
  `plantuml -checkonly`, рендерит SVG/PNG в `docs/rendered/` или temp,
  возвращает путь. Вызов через `pi.exec`; имя файла санитизируется.
- **Скилл `plantuml`**: когда просить диаграмму, а когда таблицу.

Ограничения:

- никаких фоновых таймеров в factory — только `session_start` /
  `session_shutdown`;
- без сети и секретов;
- не подменять built-in tools;
- `plantuml` и Java должны быть в PATH (в Nix — добавить в HM).

## 6. Риски

- Сторонние пакеты исполняют код с правами пользователя. Нужен review
  исходников и точные версии.
- OmniRoute может не отдавать usage/cost: тогда стоимость будет `n/a`, а
  эвристические оценки workflows помечаются `~`.
- CPU — хостовый показатель, не per-model. Подписывать явно.
- Частый polling MCP-здоровья создаёт нагрузку. Проверять по требованию.
- `settings.json` в HM — симлинк в репозиторий и только для чтения.
  Пакеты нужно объявлять в файле, а не через `pi install`, либо делать
  writable overlay.
- Конфликты footer/widget и дублирующиеся tools при нескольких пакетах
  одной категории.

## 7. Следующие шаги

1. Выбрать по одному пакету: оркестратор, statusline, compression.
2. Добавить `packages`, `extensions`, `skills`, `prompts` в
   `src/agent/settings.json` с точными версиями.
3. Реализовать `pi-board`, скилл `plantuml` и шаблоны `plan` / `ask` /
   `output`.
4. Обновить `nix/hm-module.nix`: симлинки на новые каталоги, `plantuml` и
   Java в пакеты.
5. `pi config` + `/reload`; smoke-тесты: `/board`, tool `plantuml`, статус,
   `/workflows`, вопрос с вариантами.
6. Добавить 10 eval-промптов и зафиксировать результаты.

## 8. Нормализация исходной доски

В диаграмме исправлены опечатки без изменения смысла: `Татус` → `Статус`,
`Рерусры` → `Ресурсы`, `Актистратор` → `Оркестратор`, `инфомрация` →
`информация`, `запущего` → `запущено`, `впроекте` → `в проекте`.
