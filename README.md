# qFioofa Pi config

Персональная конфигурация [Pi](https://pi.dev) — минималистичного agent
harness. Репозиторий — source of truth; Home Manager раскладывает файлы в
`~/.pi/agent`, не трогая runtime-состояние (sessions, auth, logs).

## Структура

```text
src/
└── agent/
    ├── AGENTS.md              # глобальные правила + agent loop
    ├── settings.json          # тема, provider/model, packages, resources
    ├── models.json            # OmniRoute (OpenAI-compatible, localhost:20128); генерируется scripts/models-sync.mjs
    ├── mcp.json               # Context7 + pg-docs (deferred) + jira/bookworm/aas
    ├── subagents.json         # pi-subagents: виджет/свой workflow выкл, maxTokens
    ├── pi-lsp.json            # pi-lsp: полный каталог (28 серверов) + ruby-lsp; генерируется scripts/lsp-sync.mjs
    ├── keybindings.json       # nVim-подобные бинды Pi
    ├── extensions/
    │   ├── _shared/features.ts
    │   ├── _shared/glyphs.ts # проверка глифов по шрифту
    │   ├── _shared/clock.ts  # ASCII-часы: стрелки, состояния, детали
    │   ├── _shared/engineer.ts # TF2-инженер: ranch, раздатчик, саппéр
    │   ├── _shared/cat-art.ts # tamagotchi-кот для rail: 11×8 braille-геометрия
    │   ├── _shared/cat.ts     # состояния кота + ASCII-fallback
    │   ├── _shared/overlay.ts # crimson-рамка + центрированный select
    │   ├── _shared/leader.ts  # nVim <leader>xy: реестр действий + which-key
    │   ├── _shared/sandbox.ts # граница записи: пути + эвристики команд
    │   ├── _shared/float.ts   # окно lazygit/nvim: бинарники, геометрия, tmux-argv
    │   ├── _shared/keys.ts    # ctrl+k/j → стрелки (в плавающем окне выключено)
    │   ├── _shared/ctx.ts     # бюджет 300k: compactAt, contextUsage, ctxTone, ctxShare, ctxMeter
    │   ├── _shared/markdown.ts # fences → hairline + кнопка копирования, h3+ → h2
    │   ├── _shared/copy.ts    # элементы копирования, APC-маркеры кнопок ⧉, inline-кнопки
    │   ├── _shared/selection.ts # выделение только в чате + маска overlay-элементов
    │   ├── _shared/palette.ts # сгенерирован theme-sync: OC для rail/chips/чата
    │   ├── pi-board/index.ts  # /quick, /mode, панели, plantuml
    │   ├── pi-messages/index.ts # /messages: мои промпты + финальные ответы
    │   ├── pi-copy/index.ts # /copy-el, alt+y: копирование ``, кода, сообщения
    │   ├── pi-model/index.ts  # запоминает выбранную модель между сессиями
    │   ├── pi-continue/index.ts # /continue, /cont, /clean: прерванный ход
    │   ├── pi-compact/index.ts  # auto-compact на 300k (или 60% окна), потолок сабагента
    │   ├── pi-name/index.ts   # автоимя сессии по первому промпту (best-fast)
    │   ├── pi-history/index.ts # /history: нативный пикер /resume
    │   ├── pi-skill/index.ts  # skill-чип над вводом вместо автоотправки
    │   ├── pi-guard/index.ts  # permission-гейт bash + потолок tool-output
    │   ├── pi-sandbox/index.ts # запись только в /tmp/pi вне build
    │   ├── pi-float/index.ts  # lazygit и nvim в плавающем окне (tmux relay)
    │   └── pi-trim/index.ts   # /trim profiles
    ├── agents/                # pi-subagents: architect, reviewer, ui-designer, db-optimizer
    ├── prompts/               # plan, clarify, orchestrate, output, think, ui, gems, db, deploy-check
    ├── workflows/             # конфиг pi-dynamic-workflows (~/.pi/workflows)
    │   ├── settings.json      # бюджеты, concurrency, trigger, effort
    │   └── model-tiers.json   # small / medium / big → auto/*
    ├── skills/                # plantuml, postgres-safety, rails-gem-selection, devops-runbook, ascii-*, book-to-skill, prompt-engineering-patterns
    └── themes/                # генерируется scripts/theme-sync.mjs
        ├── yugen-ash.json      # базовая, из opencode yugen-ash
        ├── yugen-ash-chroma.json
        ├── yugen-ash-frost.json
        ├── yugen-ash-glow.json
        └── yugen-ash-ink.json
nix/hm-module.nix              # Home Manager module
flake.nix                      # flake output
scripts/
├── theme-sync.mjs             # opencode themes → pi themes + PlantUML-палитра
├── models-sync.mjs            # opencode.jsonc + OmniRoute /v1/models → src/agent/models.json
├── lsp-sync.mjs               # встроенный каталог pi-lsp → src/agent/pi-lsp.json
├── skill-chip.mts             # инварианты skill-чипа (перехват /skill:)
├── compact-check.mts         # инварианты contextUsage и auto-compact (не абортит турн)
├── copy-check.mts            # инварианты копирования: кнопки ⧉, чистое выделение, overlay-маска
├── chat-preview.mts           # рендер сэмпл-транскрипта без TTY (fences, карточка, тулы)
├── agents-preview.mts         # правая колонка agents: превью + инварианты (turns/ctx%/↻)
├── sandbox-check.mts          # инварианты границы записи (/tmp/pi)
├── float-check.mts            # окно lazygit/nvim: бинарники, геометрия, e2e
└── deploy.sh                  # деплой в ~/.pi/agent без Nix
docs/
├── board.puml                 # mindmap решений
├── board-raw.puml             # исходная доска
├── board-categories.puml       # панели по категориям + статусы
├── panels/                    # общая тема и карточки для диаграмм
├── to-be.puml                 # целевая архитектура
├── transitions.puml           # граф переходов режимов
├── board-map.md               # карта решений: пункт → механизм
├── implementation-plan.md     # фазы, ссылки на пакеты, trim-слой
└── render.sh                  # рендер SVG/PNG
```

## Быстрый доступ

`/quick` открывает панель категорий: включение и отключение функций,
подсказки по биндам, текущий режим. `/quick i` сразу переходит к
категории AI/Agents (любая буква группы).

| Клавиши | Действие |
|---|---|
| `ctrl+space` | открыть `/quick` |
| `space` | nVim-подобный leader (`space` → группа → действие); `ctrl+;` — резервный триггер |
| `[` / `]` | переключить категорию в левой панели (когда редактор пуст) |
| `enter` | открыть выбранную категорию; внутри — включить/отключить фичи |
| `alt+g` | окно `/messages` (когда редактор пуст) |
| `alt+y` | выбор элемента для копирования (``, код, сообщение) |
| `j` / `k`, `↑` / `↓` | перемещение |
| `space` / `enter` | включить или отключить (внутри палитры/категории) |
| `f i w c d p t u` | перейти к группе which-key |
| `tab` | цикл режима: `build` → `plan` → `read` → `strict`; работает и при уже набранном сообщении (кроме открытого autocomplete) |
| `P` | цикл режима в `/quick` |
| `?` | показать полную карту биндов |
| `esc` / `q` | закрыть |
| `alt+shift+c` | показать/скрыть левую панель последнего чата |
| `alt+shift+s` | показать/скрыть правую инфо-панель |
| `alt+shift+g` | граф переходов режимов |
| `ctrl+alt+m` | показать/скрыть секцию KEYS в левой панели |

Группы повторяют which-key из `qf/nvim`: `f` Find/Context, `i` AI/Agents,
`w` Workspace/Web, `c` Code, `d` Diagnostics/MCP, `p` PlantUML, `t` Trim,
`u` UI/Status, `y` Yank/Copy. Прямые бинды: `alt+shift+f/u/w/a/q/l/m/p/t/s/g`.

Vim-скролл чата (когда редактор пуст): `ctrl+e/y` — строка,
`ctrl+d/u` — полстраницы, `ctrl+f/b` — страница, `gg`/`G` — верх/низ.

`/mode` без аргумента открывает интерактивный выбор режима с графом
переходов; `/mode build|plan|read|strict|next` переключает явно. Режим —
это граница записи, а не список запрещённых тулов: `build` пишет куда
угодно, `plan` не урезает набор тулов (планирование — это команды) и
отличается только песочницей, `read` — чтение плюс правки в песочнице,
`strict` — core + включённые фичи; все трое пишут только внутрь `/tmp/pi`
(см. «Песочница записи»). Режим принадлежит сессии: `/mode` в одном окне
не меняет режим другого. Профиль пишется в запись сессии и в
`~/.pi/agent/pi-board-modes/<session-id>.json`; новая сессия стартует в
`build`, resume/fork и сабагенты наследуют свой или родительский режим.
`/graph` показывает тот же граф переходов,
`/ask Вопрос? | Вариант A | Вариант B` —
интерактивный вопрос в стиле opencode: под вариантами — ряд
`submit · write · cancel`, `write` открывает строку ввода и дописывает
заметку к выбранному варианту, ответ попадает в редактор как
`вариант` + `user notes: …` (`w`/`s`/`c` — те же действия с клавиатуры).
`/trim` и
`/trim-status` управляют allowlist напрямую. `/board` открывает панель.
`/continue` (алиас `/cont`, leader `i c`) продолжает прерванный ход без
нового пользовательского сообщения: сбойные и прерванные ответы
(`error`/`aborted`) отбрасываются из контекста запроса, инструкция
«continue from where you left off» передаётся через системный промпт на
один ход, а после завершения хода сбойные записи фиксируются как
`context_edit` с `replacement: null`. Если последний ответ уже завершён,
команда ничего не отправляет; во время стрима просит дождаться конца.
`/clean` выполняет ту же очистку контекста по команде и перестраивает чат.

`/messages` (или `alt+g`) открывает окно истории в две панели: слева
список сообщений текущей ветки (что написал я — `you`, что ответил агент
в конце — `agent`, без промежуточных tool-вызовов), справа — выбранное
сообщение, отрендеренное как markdown. `j`/`k` — выбор, `tab` — перевести
фокус в правую панель и листать сообщение (`j`/`k`, `ctrl+d/u`,
`ctrl+f/b`, `g`/`G`), `enter` — закрыть окно и прокрутить транскрипт к
выбранному сообщению, `f` — форк от этого места (`F` — clone `at`,
дублирует ветку без восстановления промпта), `ctrl+f` — фильтр
`all` → `you` → `agent`, `esc` — закрыть. Аргумент: `/messages you`,
`/messages agent`.

### Песочница записи (`/tmp/pi`)

Режим — это граница записи, а не список запрещённых инструментов.
`build` пишет куда угодно; `plan`, `read` и `strict` пишут только внутрь
`/tmp/pi` (`PI_SANDBOX` переопределяет корень), а `build` — единственный
режим, который меняет сам проект, и переключает его человек.

Зачем: plan mode должен уметь запускать команды (`rg`, тесты, `git status`,
`plantuml`), а не только читать. Раньше он выпадал из allowlist вместе с
`edit`/`write` и bash; теперь тулы на месте, но цель записи — песочница:
скопировал файл, поправил копию, прогнал — репозиторий чистый.

Что гардит `extensions/pi-sandbox` (логика — `_shared/sandbox.ts`):

| Вход | Проверка |
|---|---|
| `edit`, `write`, `apply_patch`, `lsp_fix(write: true)` | путь после `realpath` (ближайший существующий предок): симлинк из `/tmp/pi` наружу не помогает |
| `bash` | редиректы `>`/`>>`/`2>`, `rm`/`rmdir`/`mv`/`tee`/`touch`/`mkdir`/`chmod`/`truncate`, `cp`/`ln`/`rsync` (приёмник), `sed -i`/`perl -i`, `git`-писатели (`-C` учитывается), форматтеры с `--fix`/`-a`, установка пакетов (`npm`/`bundle`/`pip`/`apt install`), `find -delete`, `dd of=`, `tar -x`/`unzip`, `sh -c …` рекурсивно |
| `plantuml` | вне build рисует в `/tmp/pi/docs/rendered` |

Блок возвращает причину и путь: `pi-sandbox · plan mode writes only inside
/tmp/pi`, а дальше — `cp src/a.rb /tmp/pi/` и работа с копией. Переключаться
на build модель не может — это выбор пользователя. Инварианты (93 случая:
что должно пройти и что должно упереться) гоняются без Pi:

```bash
node scripts/sandbox-check.mts          # 93 invariants hold
node scripts/sandbox-check.mts --trace  # каждый разобранный случай
```

Честные границы: это эвристика по командной строке, а не jail. Inline-код
интерпретаторов (`python -c`, `node -e`, `ruby -e`) в песочных режимах
запрещён, потому что путь в нём не виден; установка зависимостей
(`npm`/`bundle`/`pip`/`apt install`) блокируется по cwd, а кэши компилятора
и тестов (`target/`, `~/.npm`, `tmp/`) не полицейские — они не меняют
исходники проекта. Собранный бинарь и MCP-сервер тоже вне проверки:
граница начинается там, где заканчивается `bash`.

### Leader (`space`)

`space` на пустом редакторе открывает which-key в стиле nVim: сначала
буква группы, потом действие — это те же две клавиши, что и после
`<leader>` в `~/qf/nvim`. `ctrl+;` оставлен резервным триггером.
`esc` — отмена, `backspace` — снять префикс. Полная карта: `/keys`.

| Клавиши | Действие | Команда |
|---|---|---|
| `f m` | история сообщений | `/messages` |
| `f c` | панель команд (Find Commands) | `/quick` |
| `f h` | сводка/справка | `/board` |
| `f k` | панель KEYS (keymaps) | `/menu` |
| `g m` | граф переходов режимов | `/graph` |
| `i a` | вопрос с вариантами (вставляет `/ask `) | `/ask` |
| `i c` | продолжить прерванный ход без нового сообщения | `/continue` |
| `i g` | subagents: статусы и детали | `/agent` |
| `i m` | история: только ответы агента | `/messages agent` |
| `i o` | оркестрация (вставляет `/orchestrate `) | `/orchestrate` |
| `i p` | composer параллельных агентов | `/parallel` |
| `i q` | панель команд, группа AI/Agents | `/quick i` |
| `i w` | навигатор workflow (вставляет `/workflows `) | `/workflows` |
| `m m` | выбор режима | `/mode` |
| `m s` | статус режима | `/trim-status` |
| `m t` | выбор trim-профиля | `/trim` |
| `t t` | включить/выключить trim | `/trim strict\|off` |
| `u s` | правая инфо-панель | `/sidebar` |
| `u c` | левая панель чата | `/chatbar` |
| `u k` | панель KEYS | `/menu` |
| `u l` | категории левой панели | `/categories` |
| `y c` | выбор элемента для копирования (``, код, сообщение) | `/copy-el` |
| `w g` | lazygit в плавающем окне | `/lazygit` |
| `w e` | nvim в плавающем окне | `/nvim` |

Pi работает в `fullscreen` в три колонки (rail · chat · sidebar) плюс
появляющаяся справа колонка `agents`. Имя проекта — в плавающем окне
поверх сессии: `⌂ <проект> · <сессия> · ◔ <токены> · ↪ <ветка>[*] · ⚙ N ·
⠋ 2.4s · Σ 12m30s <glyph>` ровно по центру chat-колонки, а не терминала
(non-capturing overlay `top-center` + `offsetX = (rail − sidebar − agents)/2`,
поэтому при раскрытии правой колонки agents чип сдвигается вместе с чатом;
ширина по контенту, на фоне терминала (без заливки), в рамке `╭─╮ │ ╰─╯` цветом режима — три
строки, верхние строки header-карточки он накрывает). Контекст показан токенами с
градиентом green → yellow → red: цвет меряет долю бюджета compact
(`_shared/ctx.ts`), поэтому на окне 1M ступеньки — ≤50k green, 100k,
150k yellow, 200k, ≥250k red, а на маленьком окне сжимаются вместе с ним.
Бюджет — `compactAt(window)` = `min(300k, 60% окна)`, на нём же срабатывает
`pi-compact`, поэтому раскрытые детали читаются как `92k/300k 31%`:
100% = сработал compact. Токены читаются через `contextUsage(ctx)`: сразу после
сжатия ядро отдаёт `tokens: null`, пока не придёт ответ модели, и на это окно
берётся оценка по проекции — поэтому `n/a` после compact не появляется (раньше
висело целый ход). Сам `pi-compact` на `turn_end` не сжимает: `ctx.compact()` —
ручная точка входа, она начинается с `abort()` и не продолжает прерванный турн
(сжатие из `turn_end` останавливало работу посреди задачи). Внутри прогона
порог держит ядро, а `pi-compact` добирает бюджет на `agent_settled`, когда
сессия уже idle; тумблер `auto-compact 300k` отменяет и пороговое сжатие ядра.
Тот же `pi-compact` грузится и в дочерних сессиях
субагентов: компакция там на том же бюджете, а жёсткий потолок
`maxTokens` из `subagents.json` (400k по умолчанию, не выше 90% окна)
обрывает агента, если бюджет не удержал.
Ветка получает `*` при незакоммиченных изменениях, рядом — счётчик активных
инструментов, таймер хода (`⠋ 2.4s`, сброс на каждом `turn_start`) и часы
всей задачи `Σ 12m30s`: стартуют по промпту, живут сквозь внутренние ходы
и инструменты, останавливаются на `agent_end` и остаются приглушёнными,
чтобы последний замер читался до следующего промпта. После старта сессии, `/name`, fork или смены
ветки окно на 4 с разворачивает детали (`92k/300k 31%`, `▸ N msgs`); на
узком терминале сегменты режутся справа налево, но проект, имя сессии и
MCP-аларм `↪ N!` остаются. Окно не
скроллится с чатом, не перекрывает rail/sidebar, ввод остаётся в редакторе
и скрывается на время диалогов. Сессии — нативный `/resume`
(палитра → `resume session`) и его алиас `/history` — тот же
`SessionSelectorComponent` (Tab — другие каталоги, Ctrl+D — удаление,
переименование), после выбора `ctx.switchSession`. Слева rail 24 колонки —
activity, `1 session` и категории which-key с `вкл/всего`,
внизу mode-pill и tamagotchi-кот. Кот (11×8 клеток) — braille-арт на
22×32 точках и живёт кошачьими делами: в `idle` спит калачиком с Zzz и
закрытыми глазами, в `thinking` лежит на спине и лапами пинает клубок —
клубок катается по кругу, в `working` лижет миску с едой, в `done` сидит
довольный с `w` и искорками, в `error` напуган и взъерошен: спина дугой с
торчащей шерстью, распушённый хвост, блюдца вместо глаз и `!`. Он дышит, моргает, шевелит ушами и хвостом. `PI_GLYPHS=0`
возвращает ASCII-кота. Арт центрируется блоком.
Кот нарисован слоями и раскрашен не одним тоном: `fur` берёт цвет
состояния (`muted`/`blue`/`accent`/`green`/`red`), а `ink` — `accent`
зрачков, `shadow` — `border` эллипса на полу, `prop` — `gold` для
`z`/`?`/`!`/искорок/еды, `yarn` — `coral` клубка, `thread` — `muted`
нитки, `bowl` — `violet` миски. Глаз — блок 2×2 точки, который владеет
целой braille-клеткой: точка-зрачок внутри заливки была бы того же
цвета, что шерсть, и читалась бы дыркой. Арт остаётся без ANSI
(`cat-art.ts` возвращает имена слоёв), цвета ставит rail.
Центр — нативный чат, размеченный по ролям (`extensions/pi-chat`): промпт
открывается `` `▌ you` `` инлайн-кодом, работа агента — `⋮ work · N tools`
цитатой со спиной `│`, финальный ответ — карточка `--- / ✦ answer · done /
---`, закрытая строкой `` `✓ turn 03 · 41s` ``; think-блок — `◌ thinking`,
summary — `▣ compaction|branch`, custom-блок — `◆ custom` (`⌁ skill · name`,
если блок раскрыл `pi-skill`). Code block рисуется hairline-рамкой
`── ts ────` вместо литеральных ```` ``` ````, а заголовки h3+ демоутятся в
h2 (`_shared/markdown.ts`, патч `Markdown.prototype.render`).
Tool-строки без своего рендерера (MCP, web, agents, plantuml, board_ask)
получают глиф семейства (`⇄` `↪` `☰` `?` `◈`) + аргументы + футер
`✓ 0.3s · 3 lines` / `✕ failed` / `⠹ running`; встроенные bash/read/edit/grep
сохраняют своё тело (`$ cmd`, пути, диффы, подсветка, таймеры), но шапку
получают от `pi-chat`: `❯ bash · ✓ 320ms · bun test`, `◈ read · ✓ 40ms ·
path:540-559`, `✎ edit · ⠋ running · path`. Имя сессии ставит `pi-name`:
`omniroute/auto/best-fast` отвечает 2–5 словами на первый промпт;
`/name` всегда перебивает и выключает автонейминг. Справа sidebar 32 колонки с левой линией `│`:
activity (с `▸ queued`, когда сообщения ждут доставки), `session`
(mode/model/branch/scope/msgs), `usage`
(ctx/cost/turn/task/cpu/ram/tools/think), `mcp · N` с живыми статус-точками, `last`
(you/ai). Статус MCP честный: зелёный — есть не-hidden
`mcp__<server>__*` tools, красный — проба упала (`econnrefused`,
`timeout`, `http 5xx`), жёлтый — `needs-auth` (401/403), приглушённый —
неизвестно (stdio, который не подключался). `probeMcpServers` шлёт один
HTTP `initialize` на каждый url-сервер при старте и раз в 60 с, поэтому
лежащий `bookworm` читается как `● bookworm econnrefused`, а не зелёным.
`ram` —
`used/total g %` из `/proc/meminfo` плюс `pi <rss>` — сколько занимает
сам процесс Pi (`process.memoryUsage()`); жёлтый ≥70 %, красный ≥90 %.
`turn` — токены, стоимость и время текущего хода (после `agent_end`
остаются от последнего хода, сбрасываются на `agent_start`), поэтому
`cost` читается как сессия, а `turn` — как один запрос; `task` — время всей
задачи (промпт → `agent_end`, акцентом пока идёт, приглушённо после).
Над чатом — центрированная стартовая карточка: `✦ qFioofa pi ✦`, rule,
mode-flow `[build] → [plan] → [read] → [strict]`, затем пункты `model`,
`project`, `scope`, `keys` друг за другом. Строка `agents`
(`/parallel · /workflows · /orchestrate`) убрана: она дублировала палитру
команд. У `context` рядом с процентами стоит метр бюджета
`▰▰▰▱▱▱▱▱` — та же рампа, но клетками; раскрытый чип показывает
укороченный (`▰▰▱▱▱`).
Ввод оформлен как в opencode: округлённая рамка `╭─ <mode> ─…─╮` с
подписью режима, `│ ❯ текст` и нижней линией `╰─…─╯`. Фон ввода — общий
фон терминала (без заливки), цвет рамки и промпта берутся из текущего MODE,
поэтому `tab`/`/mode` перекрашивают ввод; история, autocomplete,
submit и мышь сохранены. Плавающие окна `/mode`, `/graph`, `/ask`,
`/trim`, `/quick`, `/parallel` — в crimson-рамке, варианты ответов по
центру, выбранный пункт — акцентом и bold (без фоновой плашки). Футер убран.

### Выделение и копирование элементов (`pi-copy`)

Выделение мышью в чате изолировано от UI: `_shared/selection.ts` патчит
`TuiAltScreen` — не-capturing overlay (плавающий чип проекта) больше не
делает драг выделением всего экрана, старт возможен только внутри
основного scroll view чата, а `applySelection` маскирует прямоугольники
видимых overlay-элементов, поэтому они не заливаются reverse-видео.
Скопированный выделением текст очищается от служебных кнопок.

Для точечного копирования у элементов есть кнопка `⧉` (нулевая APC-метка
перед глифом хранит id исходника):

| Элемент | Кнопка | Что копируется |
|---|---|---|
| `` `inline` `` | после каждого inline-кода в сообщении | ``inline`` без обёртки |
| код-блок | в шапке `── lang ─── ⧉` | исходный код без рамки и отступа |
| сообщение/блок | после тега `▌ you …`, `✦ answer …`, `⋮ work …` и т.п. | исходный markdown сообщения |

Клик по `⧉` копирует чистый источник, автоматически выделяет элемент в
чате и показывает `Copied!`. Тот же список доступен через `alt+y`
(`/copy-el`, leader `y c`): первая строка (самое свежее сообщение)
выделена автоматически, `j`/`k` — выбор, `tab` или `1`–`4` — фильтр
все / message / code / inline, `enter` или клик по строке — копировать.
Инварианты — `node scripts/copy-check.mts`.

### Настройки дисплея

`settings.json` держит то, что не рисует ни один extension:

| Настройка | Значение | Зачем |
|---|---|---|
| `fullscreenScrollbar` | `always` | чат — главная колонка, тень скроллбара видна всегда |
| `terminal.clearOnShrink` | `true` | не оставляет ghost-строк после скрытия rail/sidebar/оверлея |
| `terminal.showTerminalProgress` | `true` | OSC 9;4 в табе терминала: ход виден на свёрнутом окне |
| `warnings.anthropicExtraUsage` | `false` | не печатать предупреждение об Anthropic-подписке |
| `notices.*` | `false` | не печатать cache-miss/cache-warming/compaction-cost/reasoning-drop уведомления |

Главный экран не показывает предупреждений вообще: `_shared/main-screen.ts`
патчит прототип `InteractiveMode` (пакет экспортирует его, alias загрузчика
указывает на тот же класс, что у живого TUI): `showWarning`, trust-баннер,
версия/пакеты, compaction/cache/reasoning notices и диагностика
`showLoadedResources` при скрытом listing не рисуются; `showError` остаётся.
Наши расширения шлют только `info`/`error` — уровень `warning` в `notify`
больше не используется.

Диалоги `/mode`, `/ask`, `/quick`, `/parallel`, `/messages`, категории и
`selectOverlay` передают в `ctx.ui.custom` `blocked: { kind: "question" }`,
поэтому терминал, понимающий OSC 7501, показывает в табе «ждёт ответа», а
не «работает». В теме `scrollbarThumb` — `primary`: после отказа от футера
это единственный скролл-индикатор.
Unicode-глифы (`▓ ░ ⚠ ♪ ✷ ✓ ✦ ×`) включены по умолчанию и подменяются
ASCII-парой той же ширины в одну колонку, если `PI_GLYPHS=0|auto`
(`auto` — определение по `fc-match monospace`). Состояние арта можно
зафиксировать для отладки: `PI_BOARD_ART=idle|thinking|working|success|error pi`.
Vim scroll: `ctrl+e/y` — строка, `ctrl+d/u` — полстраницы, `ctrl+f/b` —
страница, `gg`/`G` — верх/низ. `ctrl+k`/`ctrl+j` двигают как `↑`/`↓` на
всех экранах: глобальный input-listener (`_shared/keys.ts`) переписывает
клавишу в стрелочную последовательность до того, как её получит
сфокусированный компонент, поэтому палитра, `/mode`, `/ask`, `/parallel`,
списки категорий, `/resume`, `/tree`, `/mcp`, селектор моделей и сам
редактор двигаются и стрелками, и ими. В редакторе это стоит `ctrl+k`
(удалить до конца строки) и `ctrl+j` (перевод строки) — их забрали
стрелки.
Левая панель — навигатор категорий: `[`/`]` двигают курсор (когда редактор
пуст), `enter` открывает категорию списком фич с тумблерами, `/categories`
открывает её напрямую (`/categories i`), leader — `u l`. Номер строки в
rail совпадает с номером категории. Branch/scope больше не дублируются в
левой панели. MCP-блок показывает все
серверы с exposure и статус-точкой (green/red/yellow/dim, перепроверка
раз в 60 с), подсказку `tool_search` для deferred/codemode и
`/mcp manage`. `alt+shift+c` или `/chatbar` скрывают левую панель,
`alt+shift+s` или `/sidebar` — правую, `/menu` — только секцию KEYS. Панели
встроены в нативный layout Pi через `HStack` (`setLayoutRoot`);
чат не перекрывается, overlay только у плавающего окна проекта. Левая
панель скрывается меньше 120 колонок, правая —
меньше 100; чат занимает освободившееся место.

Справа от sidebar — живая колонка `agents` (`@tintinweb/pi-subagents` через
`pi.events`): она появляется только когда в сессии есть агенты (running /
queued или завершённые не более 5 минут назад) и терминал ≥ 128 колонок,
поэтому ширина чата не тратится впустую. На агента — `3–4` строки:
тип и статус со спиннером, `N turns`, токены, `ctx%` (цвет: ≥70% yellow,
≥85% red), `↻N` компакций и описание; `ctx%`/turns/стоимость
подтягиваются из живого record (`Symbol.for("pi-subagents:manager")`),
лоскут рабочих events — из `subagents:*`. Каждое событие сразу тянет
record (`getSessionStats`) и перерисовывает колонку без ожидания
`AGENT_DETAIL_MS`, а `subagents:usage` суммируется как дельта сообщения
(input+output+cacheWrite, без cacheRead; turn +1), поэтому синхронизация не
отстаёт. Вложенные агенты идут с отступом и `parentAgentId`. `/agent` или
leader `i g` открывают список и полную карточку выбранного (`/agent` не
спорит с `/agents` самого пакета).

Состояние панели (тумблеры фич, `baseTools`) хранится в
`~/.pi/agent/pi-board.json` (writable, не в git); режим сессии — отдельно,
в `~/.pi/agent/pi-board-modes/<session-id>.json` и в записи сессии.

### Плавающее окно: lazygit и nvim

`/lazygit` (или `/lg`, leader `w g`) и `/nvim [путь]` (или `/vim`,
leader `w e`) открывают настоящий lazygit / nvim почти на весь экран поверх
чата — рамка `╭─ lazygit ─…─╮`, приложение остаётся интерактивным.

Прямо в Pi pty нет (`node-pty` не поставляется, нативный модуль расширению
не подлинковать), поэтому окно — relay: приложение живёт в отдельной
tmux-сессии на приватном сокете (`tmux -L pi-float -f /dev/null`, без
пользовательского конфига), размер панели равен размеру окна;
`capture-pane -p -e` раз в `PI_FLOAT_POLL_MS` (120 мс) отдаёт кадр со
SGR-цветами, `send-keys -H` отправляет нажатия сырыми байтами. Кадр
разбирается **один раз на capture**, а не на каждый `render()` (pi зовёт
`render()` на каждом своём фрейме, и построчный `sanitizeLine`/`fit` там
стоил ~3.5 мс синхронного JS — теперь рендер из кеша ~0.02 мс), и
перерисовка запрашивается только когда текст панели, курсор или статус
правда изменились: в простое окно не рисуется вовсе, кадры идут только от
анимации самого приложения. Нажатия копятся 6 мс и уходят одним вызовом
вместе с захватом кадра (`send-keys -H … ; capture-pane …`), эхо клавиши
читается через 10 мс — от нажатия до нового кадра ~30 мс, а не полный
период опроса. В окно
уходят все клавиши, поэтому `ctrl+k`/`ctrl+j` там — не стрелки, а
привычные `ctrl+k`/`ctrl+j` (`rawKeys` в `_shared/keys.ts` на время окна
выключает глобальный alias); закрывает окно только `ctrl+q`. Ресайз
терминала пересчитывает геометрию и делает `resize-window`.

Fallback'и, чтобы отсутствие инструмента не оставляло чёрное окно:

- `nvim` → `$VISUAL` → `$EDITOR` → `vim` → `vi`: окно работает с любым,
  в заголовке видно, что именно запущено (`nvim · vim`); если не нашлось
  ничего — `notify` с пакетом (`pkgs.neovim`).
- `lazygit` без fallback'ов (единственный git-TUI) — при отсутствии
  `notify` с `pkgs.lazygit` и подсказкой про `PI_LAZYGIT`.
- нет `tmux` или терминал слишком мал — приложение забирает терминал
  целиком (`tui.stop()`/`tui.start()`, тот же путь, что у `ctrl+g` в core),
  Pi возвращается на экран после выхода из приложения.
- приложение вышло — остаётся последний кадр и подсказка
  `lazygit exited · ctrl+q closes`; осиротевшие сессии от упавшего Pi
  подчищаются на старте (по pid в имени сессии).

Окно — только для человека: инструмента нет, поэтому модель не может
править файлы через nvim в обход песочницы. Выключатель — `PI_FLOAT=0`,
backend — `PI_FLOAT_SOCKET` / `PI_FLOAT_TMUX`, бинарники — `PI_LAZYGIT` /
`PI_NVIM`; `/float` показывает, что найдено.

### Почему окно не тормозит

Задержка в плавающем окне складывается из трёх вещей, и каждая закрыта
отдельным механизмом:

- **Рендер.** `tui.requestRender()` поднимает `contentChanged`, и Pi
  перерисовывает всё дерево компоновки — чат, панели, редактор. Окно же
  меняется только внутри себя, а оверлеи композитятся на каждом кадре и
  без `contentChanged` (`compositeOverlays` зовёт `render()` сам), поэтому
  окно просит `requestViewRender()`: чат остаётся на кеше, а каждая 40-я
  перерисовка — принудительный полный кадр на случай, если будущая версия
  начнёт кешировать и оверлеи (`PI_FLOAT_FULL_RENDER=1` возвращает старый
  путь). Кадр панели при этом разбирается **один раз на capture**, а не на
  каждый `render()`, — иначе построчный `sanitizeLine`/`fit` стоил ~3.5 мс
  синхронного JS на кадр (теперь рендер из кеша ~0.02 мс).
- **Ввод.** Нажатия копятся 6 мс и уходят одним tmux-вызовом вместе с
  захватом кадра (`send-keys -H … ; capture-pane …`), эхо читается через
  10 мс. Замер: `j` в lazygit → первый байт в терминале через **17 мс**
  (до этого — ~44 мс).
- **Трафик.** Удержание клавиши в lazygit меняет всю панель диффа —
  ~19 КБ на нажатие. Поэтому окно рисует не чаще, чем раз в 55 мс
  (`MIN_PAINT_MS`), а последний захват переиспользуется: 12 быстрых
  нажатий дают 37 КБ вместо 228 КБ, при этом одиночное нажатие рисуется
  сразу.

Отдельно нашлась общая причина «тяжести» — не в окне: тикер `pi-board`
каждые 160 мс звал `requestRender()`, если виден sidebar, то есть
перерисовывал **всё дерево** 6 раз в секунду ради cpu/ram в углу. Теперь
полный кадр при простое — раз в секунду (`SIDE_TICK_MS`), а 160 мс
остались только там, где в компоновке действительно есть анимация: кот в
rail, колонка agents, спиннер `⠋ working` во время хода. Замер на живой
сессии с большим транскриптом: простой **11.5% → 1.5%** CPU, с открытым
окном **17.2% → 5.8%**, при наборе **22.5% → 6.5%**.

### Скиллы: чип вместо автоотправки

Скилл в Pi — это core-команда `/skill:name`: выбрал её в меню `/` или
нажал enter на голой строке — и она тут же уходит агенту как ход. Чтобы
выбор стал обратимым, `extensions/pi-skill` перехватывает такой ввод до
раскрытия (`input`-событие, `docs/extensions.md`) и держит скилл как
состояние, а не как сообщение:

```text
╭─ build ─────────────────────────╮
│ ⌁ skill:ascii-animation  × alt+x │
│ ❯ сделай hero-фон                │
╰─────────────────────────────────╯
```

- `/skill` — оверлей-пикер (имя + описание, стрелки/`j`/`k`, enter);
  `/skill <name>` — прицепить, `/skill off` — снять, `alt+x` — снять
  глобально, leader `i s` — тот же пикер;
- отправка голой строки `/skill:name` **перехватывается** (`handled`), чип
  появляется, хода нет; неизвестное имя пропускается к core, чтобы ошибку
  показал он;
- при отправке чип превращается в `/skill:name <ваш текст>`, поэтому
  `SKILL.md`, каталог скилла и аргументы разворачивает сам Pi — расширение
  ничего не дублирует и не знает про формат скилла;
- строка, которая уже сама начинается с `/skill:`, к core и уходит, чип при
  этом сбрасывается; `source !== "interactive"` (сообщения от расширений)
  не трогаются — петель нет;
- чип живёт в памяти сессии: `session_start` и отправка его очищают,
  а `/reload` просто поднимает расширение без состояния.

## Пакеты

`settings.json` объявляет pinned-пакеты; Pi устанавливает их при старте.
Не используйте `pi install`: `settings.json` — read-only симлинк из Home
Manager.

- `pi-context-view` — `/context`;
- `@tmustier/pi-usage-extension` — `/usage`;
- `@juicesharp/rpiv-ask-user-question` — typed-вопросы;
- `pi-web-access` — поиск и fetch;
- `@quintinshaw/pi-dynamic-workflows` — оркестратор: DAG, subagents,
  чекпоинты, бюджеты, resume (см. «Мультиагентство»);
- `@tintinweb/pi-subagents` — `Agent`-тул, fleet view, steering. Он везёт
  свой скилл `workflow-authoring`, который уже даёт `pi-dynamic-workflows`,
  поэтому в `settings.json` пакет записан объектом с
  `skills: ["!skills/workflow-authoring"]`. Без фильтра Pi печатает на старте
  `[Skill warnings] "workflow-authoring" collision` (побеждает workflows,
  tintinweb пропускается); остальные ресурсы пакета грузятся как раньше.

`mcp.json` подключает Context7 с `exposure: deferred`, чтобы tools не
раздували контекст, плюс `jira` и `bookworm` (streamable HTTP на
`localhost:8765`/`9292`) и `aas` (stdio: `node .../aas-mcp.js`).

## Мультиагентство

Оркестратор — `@quintinshaw/pi-dynamic-workflows@3.15.3`. Pi-агент пишет
детерминированный JS-workflow (`agent()`, `parallel()`, `pipeline()`,
`phase()`), запускает subagents в изолированных сессиях и возвращает один
синтезированный ответ; промежуточные результаты не засоряют контекст.

Конфиг (декларативный, линкуется в `~/.pi/workflows/`):

| Файл | Что задаёт |
|---|---|
| `src/agent/workflows/settings.json` | `defaultTokenBudget: 400000` (soft-гейт), `defaultAgentTimeoutMs: 600000`, `defaultConcurrency: 6` (max 16), `defaultAgentRetries: 1`, `progressPanelMode: compact`, `defaultEffort: off`, `keywordTriggerEnabled: true` |
| `src/agent/workflows/model-tiers.json` | `small` → `omniroute/auto/best-fast:low`, `medium` → `auto/best-coding:medium`, `big` → `auto/best-reasoning:high` |

Файлы read-only при Home Manager (симлинк в `/nix/store`): меняйте их в
репозитории и делайте `home-manager switch` или `./scripts/deploy.sh`.
`/workflows-trigger`/`/effort` тогда действуют только в текущей сессии
(пакет сам сообщает, что сохранить не смог); `/workflows-models` пишет
`model-tiers.json` — правьте файл в репозитории. Runtime (runs, журналы,
saved workflows) — `~/.pi/workflows/projects/`, в git не коммитится.

Вызов:

- слово `workflow`/`workflows` в промпте (interactive) «взводит» tool —
  модель сама решает, дробить ли задачу; `/workflows run <промпт>` —
  явный путь;
- `/orchestrate <цель>` — шаблон с фазами, бюджетом и контрактами subagent'ов;
- `/parallel` (leader `i p`) — интерактивный composer: `a` добавить задачу,
  `e`/`d` — править/удалить, `t` — tier, `r` — запуск фан-аута через
  `/workflows`; прогресс каждого агента — там же;
- готовые паттерны: `/deep-research`, `/code-review [diff|file|PR]`,
  `/codebase-audit`, `/multi-perspective`, `/adversarial-review`;
- tools `workflow` и `workflow_control` (`list`/`status`/`pause`/`resume`/
  `stop`); навигатор — `/workflows`, режимы — `/ultracode`, `/effort off|high|ultra`.

Переключатели в панели: `alt+shift+w` или `/quick i` → `Workflows (DAG)` —
включает/гасит `workflow` + `workflow_control`. Tools объявлены с
`exposure: deferred` (их описания не занимают system prompt), и пакет сам
активирует их на старте сессии, если в наборе нет активного `tool_search`,
поэтому тумблер и `/trim read|plan` их не гарантированно скрывают. Тумблер
`Subagents` (`alt+shift+a`) матчит tools `@tintinweb/pi-subagents` — этот
пакет не установлен, поэтому пункт пока инертный; делегирование идёт
через `workflow`.

Пример скрипта (проверено: 2 агента parallel, `alpha|beta`, 7 296 токенов):

```js
export const meta = { name: 'smoke', phases: [{ title: 'Run' }] };
phase('Run');
const out = await parallel([
  () => agent('Reply with the single word: alpha'),
  () => agent('Reply with the single word: beta', { tier: 'small' }),
]);
return out.join('|');
```

### «Один ищет — другой делает»

Два агента в одном `pipeline`: первый (дешёвый tier) собирает факты и
возвращает контракт, второй (big tier) реализует по нему. Второй агент не
видит весь транскрипт первого — только его результат, поэтому контекст не
раздувается.

```js
export const meta = { name: 'find-then-build', phases: [{ title: 'Find' }, { title: 'Build' }] };

phase('Find');
const recon = await agent(
  'Read the repo and return a plan: files, risks, acceptance checks. No edits.',
  { tier: 'small' },
);

phase('Build');
const out = await agent(
  `Implement this plan and run the checks.\n\n${recon}`,
  { tier: 'big' },
);
return out;
```

### Прогресс каждого агента

- `/workflows` — интерактивный навигатор: список run'ов, фазы, агенты,
  токены/стоимость, статус (`running`/`done`/`error`).
- `/workflows status` — снимок текущего run'а; `workflow_control` с
  `status`/`pause`/`resume`/`stop` — то же из модели.
- `progressPanelMode: compact` в `workflows/settings.json` держит прогресс
  в отдельной панели; `verbose` разворачивает по агенту.
- Журналы и артефакты — `~/.pi/workflows/projects/` (вне git).
- Leader `i o` вставляет `/orchestrate `, leader `i w` — `/workflows `.

## Доска и карта решений

`docs/board-raw.puml` — исходная доска, сгруппированная по шести веткам.
`docs/board.puml` — mindmap решений: пакеты, свои плагины, trim. `docs/to-be.puml`
— целевая архитектура: Home Manager → Pi core → пакеты → MCP → OmniRoute →
`pi-board`. `docs/board-map.md` сопоставляет каждый пункт с механизмом
(built-in, пакет, правило или кастомный extension).
`docs/implementation-plan.md` — фазы внедрения, ссылки на конкретные пакеты
и trim-слой.

```bash
./docs/render.sh
```

## Установка (NixOS / Home Manager)

```nix
{
  inputs.pi-config.url = "github:qFioofa/pi";

  imports = [ inputs.pi-config.homeManagerModules.default ];
  programs.qfioofa-pi.enable = true;
}
```

`programs.qfioofa-pi.package` можно оставить `null` (по умолчанию) и запускать
Pi отдельно:

```bash
nix run github:earendil-works/pi/stable
```

Модуль также выставляет `home.sessionVariables.PI_SKIP_VERSION_CHECK = "1"`:
версия Pi пинится профилем/flake, поэтому карточка «Update Available» в чате —
шум, а ключа для неё в `settings.json` нет. `PI_OFFLINE=1` не подходит: он же
отключает обновление каталога моделей. Уведомления об обновлениях пакетов не
появляются сами — в `packages` точные версии, а такие Pi не проверяет.

## Деплой без Nix

Если Home Manager не используется, конфиг можно разложить скриптом:

```bash
./scripts/deploy.sh
```

По умолчанию цель — `~/.pi/agent` (или `$PI_CODING_AGENT_DIR`,
`$PI_AGENT_DIR`). Основной механизм — **copy**: каждый путь из `ITEMS`
(файлы и каталоги конфига, включая HM-симлинки) удаляется в цели и
копируется заново из `src/agent`; `workflows/{settings,model-tiers}.json`
так же раскладываются в `~/.pi/workflows/`. Runtime-состояние (`sessions/`,
`auth.json`, `pi-board.json`, `pi-board-modes/`, `pi-model.json`, пакеты,
сохранённые workflows) не входит в список и не трогается.

```bash
./scripts/deploy.sh --target /tmp/pi-agent --dry-run
./scripts/deploy.sh --link          # символические ссылки вместо копий
```

Старый флаг `--force` принимается для совместимости: copy и так заменяет
управляемые пути. HM-ссылки в `/nix/store` заменяются копиями без отдельного
предупреждения.

Скрипт только раскладывает файлы; переменные окружения он не ставит. Без
Home Manager добавьте в профиль `export PI_SKIP_VERSION_CHECK=1`, иначе Pi
снова нарисует в чате карточку «Update Available».

## Проверки

`extensions/` — обычные TypeScript-модули: Pi исполняет их через strip-types
и типы не проверяет, поэтому ошибка в рендер-пути или переименованный хелпер
видна только крашем в TUI. Проверка — `tsc --noEmit` против типов того самого
Pi, который запущен в системе:

```bash
./scripts/typecheck.sh            # строгий tsc, нет выводов — нет ошибок
./scripts/typecheck.sh --watch    # аргументы уходят в tsc
```

Скрипт линкует `@earendil-works/pi-*`, `typebox` и `@types/node` из
`lib/pi/node_modules` инсталляции `pi` в `$PATH` (поэтому типы совпадают с
рантаймом), берёт `tsc` из `PATH`, из `/nix/store` или `nixpkgs#typescript`
и запускает `tsconfig.json` со `strict`, `noUnusedLocals`,
`noUnusedParameters`. Без `pi` в `PATH` — `PI_BIN=/path/to/pi ./scripts/typecheck.sh`.

Типы не ловят логику: то, что важно, проверяется скриптами с инвариантами —
они гоняют модуль против фейковых `pi`/`ctx` и падают с кодом 1:

```bash
node scripts/skill-chip.mts --rows   # чип: перехват /skill:, transform, ширина
node scripts/copy-check.mts          # копирование: кнопки, чистое выделение, overlay-маска
node scripts/sandbox-check.mts       # запись: 93 случая «пройдёт / упрётся в /tmp/pi»
node scripts/float-check.mts         # окно: бинарники, геометрия, argv, кадр, контракт
node scripts/float-check.mts --live --e2e  # + реальный tmux и реальный lazygit в окне
node scripts/cat-preview.mts idle    # кот: кадры, бюджет чернил, --tones = сетка слоёв
node scripts/models-sync.mjs --check # каталог моделей не разъехался с opencode
node scripts/lsp-sync.mjs --check    # каталог LSP-серверов не разъехался с pi-lsp
node scripts/theme-sync.mjs --check  # темы не разъехались с opencode
```

## Первый прогон

В `qFioofa/nixos` input пока указывает на локальный путь
`path:/home/qFioofa/qf/pi`, потому что у репозитория ещё нет первого коммита.
После `git push` замените строку на `github:qFioofa/pi` и выполните
`nix flake lock`.

## Порт из opencode

Источник — `~/qf/opencode` (`src/` → `~/.config/opencode`). Паритет держится на
файлах, а не на памяти:

| opencode | здесь |
|---|---|
| `agents/{architect,reviewer,ui-designer,db-optimizer}.md` | `src/agent/agents/*.md` — реестр `@tintinweb/pi-subagents`: `tools:` вместо `permission: edit: deny`, `model`+`thinking` вместо `temperature`, `max_turns` вместо `steps`, `skills:` для предполёта |
| `commands/{think,ui,gems,db,deploy-check}.md` | `src/agent/prompts/*.md` (`$ARGUMENTS` → `${@:-…}`); `review` не дублируется — встроенный `/code-review` (7 углов + verify) сильнее |
| `skills/{postgres-safety,rails-gem-selection,devops-runbook}` | `src/agent/skills/*` — промпты выше ссылаются на них по имени |
| `permission` (bash `ask`/`deny`) | `extensions/pi-guard`: `deny` на `kamal setup`, `terraform apply*`, `kubectl delete*`; `ask` на `git push*`, `kamal deploy*`, `git reset --hard*`, `docker system prune*`, `rails db:drop*`. `rm -rf` убран из правил — его закрывает песочница, а в build он выполняется сразу. `/guard status\|on\|off\|list`; «Allow for this session» запоминает правило до конца сессии; без UI запрещается (fail-safe) |
| граница записи | `extensions/pi-sandbox` + `_shared/sandbox.ts`: вне build `edit`/`write`/`lsp_fix(write)`/`plantuml` и bash-записи (`>`, `rm`, `mv`, `cp`, `tee`, `mkdir`, `sed -i`, `git`-писатели, форматтеры, `find -delete`, `dd`, `tar -x`) допускаются только внутрь `/tmp/pi`; остальное — block с путём и `cp … /tmp/pi/`. `/sandbox`, инварианты — `node scripts/sandbox-check.mts` |
| `tool_output` (600 строк / 30k) | тот же `pi-guard`, хук `tool_result`: обрезает с пометкой `[pi-guard] output truncated`. `/guard output on\|off`, `/guard limits <lines>` |
| `provider.omniroute.models` (~62) | `models.json` — 55 id, генерируется `scripts/models-sync.mjs` из `opencode.jsonc` + живого `/v1/models` (`context_length`, `max_output_tokens`, `capabilities.reasoning`). 8 `auto/*` сохраняются руками; id, которого шлюз не знает, в файл не попадает |
| `lsp: true` | `@narumitw/pi-lsp` + `pi-lsp.json` — весь встроенный каталог (28 серверов) плюс `ruby-lsp`; `rubocop` исключён (его бинаря нет в PATH, а пользовательский конфиг делает такой промах ошибкой на каждом вызове; ruby-lsp сам берёт RuboCop из бандла проекта) |

`subagents.json` держит три выключателя: `widget: "off"` (виджет пакета
спорил бы со строкой хинтов и rail), `workflowsEnabled: false` — оркестратор
остаётся один, `pi-dynamic-workflows`, и `agentMentions: "direct"`: `@reviewer
…` стартует агента прямо из хука ввода, без офскрин-клона разговора и без
лишнего хода модели (в режиме `"model"`, дефолтном, между `@` и стартом
успевает пройти полный ход, который пишет промпт агента — и любая
неопределённость в этом ходе читается как «подтвердите запуск»). Четвёртый
ключ — `maxTokens: 400000`: потолок контекста субагента для `pi-compact`;
выше него агент останавливается (`ctx.abort`), а не растёт до переполнения
окна.

Нет прямого эквивалента и перенесено решениями: `subagent_depth: 1`
(workflows не вкладываются), `compaction.reserved: 10000` (заменено бюджетом
`pi-compact` 300k), `templates/{rails,svelte,devops}` — это не конфиг агента.

## Модели

`models.json` подключает локальный OmniRoute как OpenAI-compatible endpoint
(`http://localhost:20128/v1`). Каталог не пишется руками:

```bash
node scripts/models-sync.mjs          # opencode.jsonc + /v1/models → models.json
node scripts/models-sync.mjs --check  # файл свежий?
node scripts/models-sync.mjs --offline # без сети: только on-disk значения
```

Комбо-модели — дефолт и тиры:

- `auto/best-coding` — дефолт;
- `auto/best-reasoning`, `auto/best-fast`, `auto/best-free`;
- `auto/deepseek`, `auto/qwen`, `auto/kimi`, `auto/glm`.

Эти восемь не перегенерируются из сети: их окна — то, на что настроены
`pi-compact` и рампа `ctxTone`. Остальные ~47 id — модели, на которые
пиннятся opencode-агенты (`opencode-go/glm-5.2-high` и т.п.).

OmniRoute должен быть запущен, иначе Pi покажет «No models available». Если
OmniRoute не нужен, удалите `models.json` и настройте провайдера через `/login`.

### Выбранная модель запоминается

`settings.json` — симлинк Home Manager и только для чтения, поэтому Pi не
может сохранить в него `defaultModel` (Ctrl+S в `/model` не переживает
перезапуск). Выбор хранит `extensions/pi-model`:

- `model_select` (выбор через `/model` или `Ctrl+P`) пишет
  `~/.pi/agent/pi-model.json` (`{"provider": ..., "id": ...}`);
- на `session_start` с причиной `startup` или `new` модель восстанавливается
  через `pi.setModel()` до первого запроса;
- `resume`, `fork`, `reload` и явный `--model` не переопределяются —
  сессия/CLI важнее;
- если модель пропала из `models.json` или нет кредов — остаётся текущая,
  в панель уходит уведомление;
- `/model-forget` забывает выбор, и следующая сессия стартует с
  `defaultModel`.

Файл — runtime-состояние, в git не попадает.

## Тема

Темы не пишутся руками — они генерируются из конфигов opencode:

```bash
node scripts/theme-sync.mjs            # перегенерировать темы + PlantUML-палитру
node scripts/theme-sync.mjs --check    # проверить, что файлы в репозитории свежие
```

Источник: `~/.config/opencode/themes/*.json` (`defs` + `theme.<роль>.dark`).
Скрипт проверяет результат по контракту Pi-темы: точный набор ключей, все
обязательные роли, разрешимость переменных. Переопределить каталоги:
`--src`, `--out-themes`, `--out-palette`, `--out-palette-ts`, `--theme`,
`--palette-theme`.

| Тема | Чем отличается |
|---|---|
| `yugen-ash` | базовая: crimson-заголовки, sage-код; все панели чата (`userMessageBg`, `customMessageBg`, `tool*Bg`) = `bg`, без заливок |
| `yugen-ash-chroma` | сейчас байт-в-байт равна базовой (заготовка в opencode) |
| `yugen-ash-frost` | холодная: `tide`/`frost` вместо crimson/rust |
| `yugen-ash-glow` | акцентная: `primary`/`amber` в заголовках |
| `yugen-ash-ink` | монохром: заголовки и код в оттенках серого |

Активная тема — поле `theme` в `settings.json` (или `/settings` → Theme).
Роли, у которых в opencode нет пары, выводятся из его же палитры:
`surface` — 33 % от `color700` к `color600`, `customBg`/`searchBg` — 18 %
`violet`/`gold` поверх фона. `userMessageBg`, `customMessageBg`, `toolPendingBg`,
`toolSuccessBg`, `toolErrorBg` и фон верхней шторки — сам `bg` (#151515), без
тонированной заливки; в `pi-board`/`pi-messages`/overlay нет фоновых плашек
(выделение — акцентом и bold), у `mode`-чипа цвет режима только в тексте.

Та же палитра кормит диаграммы: `scripts/theme-sync.mjs` пишет
`docs/panels/palette.puml`, который подключает `docs/panels/theme.puml`.
Поменяли цвет в opencode → перезапустили синк → схемы и TUI совпадают.

Тот же синк пишет `_shared/palette.ts` — единственный источник цвета для
TUI: `railRow`, mode-чип, рамка редактора, `cardLines` и глифы чата берут
`OC` оттуда (а `_shared/opencode.ts` его ре-экспортирует вместе с `oc()`).
До этого rail жил на собственной копии opencode-палитры и расходился с
темой: два акцента (#fab283 и #FFBE89) и два зелёных. Теперь акцент —
`primary`, зелёный — `success`, красный — `error`, жёлтый — `warning`,
`border` — `overlay` (не `colors.border`: на #303030 hairline исчезает).

## Read-only

Home Manager создаёт симлинки на файлы конфигурации, поэтому `~/.pi/agent`
остаётся записываемым для сессий. Сами `AGENTS.md`, `settings.json`, `mcp.json`,
`keybindings.json`, `extensions/`, `prompts/`, `skills/`, `workflows/` и тема
управляются репозиторием. Правьте файлы здесь, а не в `~/.pi/agent`.

Runtime-состояние (`sessions/`, `logs/`, `auth.json`, `pi-board.json`,
`pi-board-modes/`, `pi-model.json`, `~/.pi/workflows/projects/`) не
коммитится; `pi-board.json` хранит только локальные переключатели панели,
`pi-board-modes/<session-id>.json` — режим конкретной сессии, `pi-model.json`
— последнюю выбранную модель, `~/.pi/workflows/projects/` — журналы и runs
оркестратора.
