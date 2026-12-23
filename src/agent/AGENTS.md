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
- Destructive commands (`git push`, `kamal setup`, `terraform apply`,
  `kubectl delete`) require explicit user confirmation — `extensions/pi-guard`
  спрашивает или блокирует их на уровне `tool_call`, поэтому правило не
  зависит от того, прочитал ли его модель. `/guard status` показывает правила,
  `/guard off` снимает на сессию. Без UI такой вызов запрещается. `rm -rf` из
  правил убран: в build он выполняется сразу, а в plan/read/strict путь вне
  `/tmp/pi` отсекает `pi-sandbox`.
- Граница записи — режим, не просьба. `plan`, `read`, `strict` пишут только
  внутрь `/tmp/pi` (переопределяется `PI_SANDBOX`): `edit`/`write`,
  `lsp_fix(write)`, `plantuml` и bash-команды (`>`, `rm`, `mv`, `cp`, `tee`,
  `mkdir`, `sed -i`, `git`-писатели, форматтеры, `find -delete`, `dd`,
  `tar -x`) с целью вне песочницы блокируются с путём и подсказкой
  `cp … /tmp/pi/`. Проект правится только в `build` (`/mode build`), и это
  решение человека. Режим хранится per-session
  (`~/.pi/agent/pi-board-modes/<session-id>.json` и запись сессии): окно
  с `/mode plan` не меняет режим другого, resume/fork и сабагенты
  наследуют свой или родительский. Инварианты —
  `node scripts/sandbox-check.mts`, статус — `/sandbox`.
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

- `ctrl+space` открывает command palette в стиле opencode: поиск по
  названию, `↑↓`/`ctrl+n`/`ctrl+p` — движение, `⏎` — запуск, `esc` —
  закрыть, группы `tools` / `session` / `view`. `/quick` и leader `f c`
  открывают ту же палитру; `space` (пустой редактор) — nVim leader,
  `ctrl+;` — резервный триггер.
- Группы повторяют which-key из nvim: `f` context, `i` agents, `w` web,
  `c` code, `d` diagnostics/MCP, `p` plantuml, `t` trim, `u` UI.
- `tab` (даже когда сообщение уже набрано; открытый autocomplete оставляет
  `tab` себе) и `P` в `/quick` циклит режим:
  `build` → `plan` → `read` → `strict`. `/mode` без аргумента открывает
  интерактивный выбор с графом переходов; `/mode build|plan|read|strict|next`
  переключает явно. `/graph` показывает граф, `/ask Вопрос? | A | B` задаёт
  интерактивный вопрос в стиле opencode: под вариантами — ряд
  `submit · write · cancel`, `write` открывает строку ввода и дописывает
  заметку к выбранному варианту (ответ = `вариант` + `user notes: …`),
  пустой ввод просто возвращает к списку, `w`/`s`/`c` — те же действия.
- Прямые бинды: `alt+shift+f/u/w/a/q/l/m/p/t/s/g`, `alt+shift+c` (rail).
- Pi запускается в `fullscreen` в три колонки (rail · chat · sidebar) плюс
  появляющаяся справа колонка `agents` (флейвор opencode dev):
  имя проекта живёт в плавающем окне — non-capturing overlay
  (`showOverlay`, anchor `top-center`, `offsetX = (rail − sidebar − agents)/2`,
  ширина по контенту), т.е. ровно по центру chat-колонки, а не терминала:
  когда справа раскрывается колонка agents или скрывается sidebar, чип
  сдвигается вместе с чатом и не съезжает на панель. `⌂ <проект> · <сессия> · ◔ <токены> · ↪ <ветка>[*]
  · ⚙ N · ⠋ 2.4s · Σ 12m30s <glyph>` на фоне терминала (без заливки), в рамке `╭─╮ │ ╰─╯` цветом
  режима (build green / plan cyan / read yellow / strict red): три строки,
  поэтому первые две строки header-карточки он перекрывает — это плата за
  единственное окно с рамкой;
  виден всегда, не скроллится с чатом, не перекрывает rail/sidebar/agents, ввод
  остаётся в редакторе; скрывается на время диалогов (`/mode`, `/quick`,
  `/ask`) и тоньше 60 колонок. Сегменты: контекст только токенами
  (`◔ 92k`, цвет — рампа green → yellow → red из `_shared/ctx.ts`:
  `ctxTone` меряет долю бюджета compact, поэтому на окне 1M ступеньки
  ложатся на ≤50k green, 100k, 150k yellow, 200k, ≥250k red, а на
  маленьком окне сжимаются вместе с ним), git-ветка со `*`
  при незакоммиченных изменениях (обновление раз в 20 с), счётчик активных
  инструментов, таймер хода (сброс на `agent_end`) и часы всей задачи
  `Σ 12m30s` (стартуют по промпту, переживают внутренние ходы и
  инструменты, стоят на `agent_end`, потом тускнеют; `lastTaskMs` живёт
  до `session_tree`/shutdown). Reveal на 4 с после
  `session_start` / `/name` / fork / смены ветки разворачивает детали —
  `◔ 92k/300k ▰▰▱▱▱ 31%` и `▸ N msgs` (знаменатель и процент — бюджет compact,
  не окно модели; метр — та же рампа `ctxMeter`, пять клеток, чтобы чип не рос); на узком терминале сегменты режутся
  справа налево (таймер → `Σ` → `⚙` → ветка), `⌂ проект`, имя сессии, MCP-аларм
  `↪ N!` и глиф состояния не режутся. Сессии — нативный `/resume` (палитра
  `ctrl+space` → `resume session`, Tab — другие каталоги, Ctrl+D —
  удаление). Слева rail 24 колонки — activity (`⠋ working` / `● idle`),
  пункты `▏1 session`, `2 context` … `9 trim` с `вкл/всего`, mode-pill и
  tamagotchi-кот (11×8 клеток = 22×32 braille-точки): калачиком с Zzz
  и закрытыми глазами в `idle`, лежит на спине и лапами пинает клубок,
  который катается по кругу, в `thinking`, лижет миску с едой в `working`,
  сидит довольный с `w` и искорками в `done`, напуган и взъерошен — спина
  дугой с торчащей шерстью, распушённый хвост, блюдца вместо глаз и `!` —
  в `error`; дышит, моргает, шевелит ушами и хвостом; подпись `cat
  curl/yarn/laps/purr/bristle`; `PI_GLYPHS=0` — ASCII-кот.
  Каждая точка несёт слой: `fur` — тон состояния, `ink` — `accent` зрачков,
  `shadow` — `border` эллипса на полу, `prop` — `gold` для `z`/`?`/`!`,
  искорок и еды, `yarn` — `coral` клубка, `thread` — `muted` нитки,
  `bowl` — `violet` миски. Rail красит прогоны одинаковых слоёв отдельными
  span'ами, поэтому глаз — блок 2×2 точки, *владеющий клеткой* (точка-зрачок
  в заливке была бы того же цвета, что шерсть, и читалась дыркой), а тень
  отделяет силуэт от фона.
  Арт — `_shared/cat-art.ts` (чистая геометрия в точках), превью и
  инварианты — `node scripts/cat-preview.mts [state] [--ascii] [--stack]
  [--tones]` (`--tones` — сетка 22×32 точками с буквой слоя, бюджет
  чернил ≤54 клеток).
  Скилл-чип проверяется так же: `node scripts/skill-chip.mts --rows`
  (перехват голого `/skill:name`, transform, ширина чипа).
  Категории переключаются: `[`/`]` двигают курсор, `enter`
  открывает список фич категории (тумблеры), `/categories
  [f|i|w|c|d|p|t|u]` — напрямую. Центр — нативный чат Pi.
  Над чатом — центрированная стартовая карточка: `✦ qFioofa pi ✦`,
  `session` (имя сессии + msgs, обновляется на `session_info_changed`),
  rule, mode-flow `[build] → [plan] → [read] → [strict]`, пункты
  `context` (ctx tokens/300k + % бюджета compact + метр `▰▰▰▱▱▱▱▱` из
  `ctxMeter`, rules/skills/prompts/tools),
  `model`/`project`/`scope`/`keys` друг за другом. Каждая
  строка клиппится по ширине центральной колонки — rail и sidebar
  не перекрываются. Нативный блок Pi core
  `[Context]/[Skills]/[Prompts]/[Extensions]` выключен через
  `quietStartup: "header"`, его данные показывает строка `context`.
  Дублировавшая палитру строка `agents` (`/parallel · /workflows ·
  /orchestrate`) из карточки убрана.
  Справа sidebar 32 колонки с левой линией `│`: activity (с `▸ queued`,
  когда `ctx.hasPendingMessages()`), `session`
  (mode/model/branch/scope/msgs), `usage`
  (ctx/cost/turn/task/cpu/ram/tools/think), `mcp · N` со статус-точками, `last`
  (you/ai). `turn` — токены/стоимость/время текущего хода (input+output из
  usage-записей, сброс на `agent_start`, после `agent_end` остаются от
  последнего хода), поэтому `cost` — сессия, `turn` — один запрос, а `task` —
  вся задача от промпта до `agent_end` (акцентом во время работы).
  Тикер панелей (`SPIN_MS` 160 мс) делает полный `requestRender()` только
  когда в компоновке есть анимация (кот в rail, колонка agents, спиннер
  во время хода); при простое sidebar обновляется раз в секунду
  (`SIDE_TICK_MS`) — иначе Pi перерисовывал всё дерево 6 раз в секунду
  ради cpu/ram (11.5% CPU на простое). Статус MCP живой: `●` зелёный — есть не-hidden
  `mcp__<server>__*` tools, красный — проба упала (`econnrefused`,
  `timeout`, `http 5xx`), жёлтый — `needs-auth` (401/403), приглушённый —
  неизвестно (stdio без подключения). Пробу шлёт `probeMcpServers`
  (`_shared/features.ts`): один HTTP `initialize` на url-сервер при старте
  и раз в 60 с (`MCP_PROBE_MS`), поэтому лежащий `bookworm` виден как
  `● bookworm econnrefused`, а не зелёным. Рамок нет, только
  hairline-правила `session ────`; палитра — `_shared/palette.ts`,
  сгенерированный `scripts/theme-sync.mjs` из opencode-темы (и
  ре-экспортированный `_shared/opencode.ts`): accent `#FFBE89`, режимы
  green/yellow/cyan/red = `success`/`warning`/`seafoam`/`error`,
  `muted #A9A9A9`, `border #505050` (`overlay`, не `colors.border`).
  Руками палитру не правят: меняется opencode-тема → `theme-sync` →
  `--check`. У `mode`-chip цвет режима (build/plan/read/strict) только в
  тексте, выбранные пункты и активная категория — акцентом и bold без
  фоновой плашки, `ctx`/`cpu`/`ram` меняют цвет
  при росте (`ctx` — рампа green → yellow → red по 50k-ступеням, см. выше).
  `ram` — `used/total g %` из `/proc/meminfo` + `pi <rss>`
  (`process.memoryUsage()`), т.е. сколько занимает сам Pi.
- Ввод — как в opencode: `CustomEditor` с рамкой `╭─ <mode> ─…─╮`,
  `│ ❯ текст` и `╰─…─╯`; фон — `oc("bg")` (без заливки), цвет рамки и промпта
  меняются вместе с MODE; история, autocomplete, submit и мышь работают.
- Справа от sidebar — колонка `agents` (30 колонок, `@tintinweb/pi-subagents`
  через `pi.events`): живёт только пока в сессии есть агенты — running /
  queued или завершённые не дольше `AGENT_KEEP_MS` (5 мин), и только на
  ширине ≥ `AGENT_MIN_COLS` (128), поэтому чат не сужается впустую. Строки —
  тип со спиннером, `status · N turns`, `tokens · ctx% ↻compactions`,
  описание; активные сверху, завершённые по свежести, вложенные с отступом.
  События дают статус/turns/токены/стоимость/↻, а ctx% и точные turns берутся
  из живого record (`globalThis[Symbol.for("pi-subagents:manager")]`,
  `getSessionStats`). Каждое `subagents:*` сразу же (без ожидания
  `AGENT_DETAIL_MS`) подтягивает record и перерисовывает колонку, поэтому
  панель не отстаёт от событий; фоновый опрос раз в `AGENT_DETAIL_MS`
  остаётся только для тика. `subagents:usage` — дельта на сообщение:
  токены (`input+output+cacheWrite`, без `cacheRead`) и стоимость
  суммируются, turns инкрементом; lifecycle-события несут кумулятив (max).
  Без пакета регистр/события отсутствуют — колонка просто не появляется.
  `↻N` — компакции, `ctx%` красится как в sidebar (≥70% yellow, ≥85% red).
  Детали — `/agent` / leader `i g`.
- Под редактором — строка хинтов (`space leader · [ ] category ·
  ⏎ send · ⇥ mode · ctrl+space cmds`, в работе `esc stop · ctrl+o
  expand · ctrl+space cmds`). Футер убран.
- Главный экран без предупреждений (`_shared/main-screen.ts`): на
  прототипе `InteractiveMode` (экспортируется пакетом и совпадает с живым
  классом через alias загрузчика) глушатся `showWarning`,
  `renderProjectTrustWarningIfNeeded`, `showNewVersionNotification`,
  `showPackageUpdateNotification`, `addCompactionCostNotice`,
  `maybeShowThinkingDropNotice`, `maybeShowCacheMissNotice`,
  `addCacheMissNotice`, а `showLoadedResources` не рисует диагностику при
  скрытом listing. `showError` остаётся. Наши расширения шлют только
  `info`/`error` (не `warning`), а `settings.json` держит
  `warnings.anthropicExtraUsage: false` и все `notices.*: false` как
  backstop.
- Дисплей в `settings.json`: `fullscreenScrollbar: "always"` (чат — главная
  колонка), `terminal.clearOnShrink: true` (ghost-строки после скрытия
  панелей/оверлеев), `terminal.showTerminalProgress: true` (OSC 9;4 в табе).
  Все диалоги (`/mode`, `/ask`, `/quick`, `/parallel`, `/messages`, категории,
  `selectOverlay`) передают в `ctx.ui.custom` `blocked: { kind: "question",
  message }` — терминал с OSC 7501 показывает «ждёт ответа», а не «работает».
  `scrollbarThumb` в теме — `primary`: после отказа от футера это единственный
  скролл-индикатор.
- Оверлеи `/mode`, `/graph`, `/ask`, `/parallel` и палитра — в акцентной
  рамке, варианты ответов по центру и с подсветкой; в `/ask` и `board_ask`
  под вариантами — ряд `submit · write · cancel` (`w` — написать заметку,
  `s` — отправить выбранное, `c`/esc — отмена).
- `/parallel` (leader `i p`) — composer параллельных агентов: `a`/`e`/`d`
  задачи, `t` tier, `r` запуск фан-аута через `/workflows`; прогресс —
  `/workflows`.
- `/agent` (leader `i g`) — subagents: список живых/недавних агентов
  (`selectOverlay`) и полная карточка выбранного: статус, id, depth,
  parent/workflow, model+thinking, turns, tools, tokens, cost, ctx%,
  `↻N` компакций, время, хвост `result`/`error`. Только чтение; запуск
  и остановка остаются у `Agent`/`/agents` самого пакета.
- `/history` (`extensions/pi-history`) — алиас `/resume`: тот же нативный
  `SessionSelectorComponent` (Tab — другие каталоги, Ctrl+D — удаление,
  rename), после выбора `ctx.switchSession(path)`. Команда, а не
  `input`-трансформ: core-команды (`/resume`) матчатся в submit-хендлере
  редактора раньше `input`-события, поэтому `/history` → `/resume`
  переписыванием до них не доходит.
- `/continue` (алиас `/cont`, leader `i c`) — продолжить прерванный ход
  без нового user-сообщения: сбойные/прерванные ответы (`error`/`aborted`)
  фильтруются в `context`, инструкция продолжения добавляется в
  системный промпт через `before_agent_start`, а `agent_before_settle`
  фиксирует `context_edit` с `replacement: null`. `/clean` делает ту же
  очистку по команде (без нового хода) и перестраивает чат.
- `/lazygit` (`/lg`, leader `w g`) и `/nvim [путь]` (`/vim`, leader `w e`) —
  `pi-float`: настоящий lazygit/nvim почти на весь экран поверх чата.
  pty в Pi нет, поэтому окно — tmux relay: сессия на приватном сокете
  (`tmux -L pi-float -f /dev/null`), панель по размеру окна, раз в 120 мс
  `capture-pane -p -e` → кадр со SGR, `send-keys -H` → байты нажатий;
  кадр парсится один раз на capture, перерисовка только при изменении
  (в простое — ни одного кадра), нажатия копятся 6 мс и уходят вместе с
  capture, эхо через 10 мс — чтобы ввод не ждал периода опроса;
  `ctrl+k`/`ctrl+j` внутри окна не стрелки (`rawKeys` гасит глобальный
  alias в `_shared/keys.ts`), закрывает `ctrl+q`, ресайз делает
  `resize-window`. Fallback'и: `nvim` → `$VISUAL` → `$EDITOR` → `vim` →
  `vi` (в заголовке видно, что запущено), пусто → `notify` с `pkgs.neovim`;
  `lazygit` → `pkgs.lazygit`; нет `tmux` или терминал мал → handoff
  (`tui.stop()`/`tui.start()`, как `ctrl+g` в core); приложение вышло →
  кадр `exited · ctrl+q closes`; сессии от упавшего Pi подчищаются по pid.
  Инструмента нет — окно только для человека, в обход песочницы модели
  недоступно. `PI_FLOAT=0` выключает, `/float` — статус; инварианты —
  `node scripts/float-check.mts --live --e2e`. Кадр панели разбирается один
  раз на capture, перерисовка — только при изменении и через
  `requestViewRender()` (оверлеи Pi композитятся и без `contentChanged`,
  поэтому чат остаётся на кеше; каждая 40-я — полный кадр,
  `PI_FLOAT_FULL_RENDER=1` возвращает старый путь), а не чаще 55 мс
  (`MIN_PAINT_MS`), иначе удержание клавиши в lazygit льёт ~19 КБ на
  нажатие.
- Скиллы не отправляются сами: `pi-skill` перехватывает голый
  `/skill:name` на `input` и держит его чипом `⌁ skill:name × alt+x` над
  редактором (`/skill` — пикер, `/skill off`/`alt+x` — снять, leader
  `i s`), а при отправке превращает в `/skill:name <текст>` — раскрывает
  уже core.
- `PI_BOARD_STATE=idle|thinking|working|done|error` фиксирует activity,
  `PI_GLYPHS=0` отключает глифы (fallback `*`, `|`).
  `PI_SKIP_VERSION_CHECK=1` (его ставит `home.sessionVariables` в
  `nix/hm-module.nix`) убирает карточку «Update Available» из чата: версия
  пинится профилем/flake, а ключа в `settings.json` для этого нет;
  `PI_OFFLINE=1` не годится — он же глушит refresh каталога моделей.
  Уведомления о пакетах молчат сами: в `packages` точные версии, а pi
  пропускает pinned при проверке обновлений.
  `alt+shift+c` или `/chatbar` — rail, `alt+shift+s` или `/sidebar` —
  sidebar, `/menu` или `ctrl+alt+m` — строка хинтов.
- MCP-блок показывает серверы с exposure, статус-точками и `/mcp manage`;
  branch/scope не дублируются в rail. `mcp.json`: context7 (deferred),
  jira и bookworm (HTTP localhost), aas (stdio `node .../aas-mcp.js`).
- `ctrl+k` / `ctrl+j` движут как `↑` / `↓` на всех экранах: глобальный
  input-listener в pi-board переписывает клавишу в стрелочную
  последовательность до того, как её получит сфокусированный компонент
  (`_shared/keys.ts`). Работает в палитре, `/mode`, `/ask`, `/parallel`,
  категориях rail, `/resume`, `/tree`, `/mcp`, селекторе моделей и в самом
  редакторе (там `ctrl+k`/`ctrl+j` больше не удаляют до конца строки и не
  вставляют перевод строки — их забрали стрелки).
- Vim scroll чата: `ctrl+e/y` — строка, `ctrl+d/u` — полстраницы,
  `ctrl+f/b` — страница, `gg`/`G` — верх/низ (когда редактор пуст).
- Панели встроены в нативный layout Pi через `HStack` (`setLayoutRoot`);
  overlay только у плавающего окна проекта (`⌂ проект · сессия`, anchor
  `top-center`, `nonCapturing`). Чат не перекрывается. Rail в этой сборке
  выключен (`RAIL_ENABLED`, только `PI_RAIL=1` включает снова): колонка не
  раскладывается, `[`/`]` молчат, `/chatbar` отвечает отказом — но сам код
  панели (`railRender`, `navRows`, оверлей категорий) на месте. Когда включён,
  rail скрывается меньше 120 колонок (или высоты 30), sidebar — меньше 100
  (высоты 28). Единственная точка правды — `railFits(width, height)`.
- `/trim off|strict|read|plan|status` — allowlist инструментов; `plan` не
  урезает набор (он равен build, иначе нечем планировать), `read` — чтение
  плюс правки в песочнице, `strict` — core + включённые фичи; писать в
  проект умеет только `build`.
- `/sandbox [status]` — корень песочницы, режим, что именно гардит
  `extensions/pi-sandbox` (`_shared/sandbox.ts`).
- `/guard status|on|off|output on|off|list|limits <N>` — permission-гейт bash и
  потолок tool-output (600 строк / 30k байт); состояние — `pi-guard.json`.
- Промпты `/think /ui /gems /db /deploy-check` — порт opencode-команд
  (`prompts/`), скиллы-зависимости — `skills/{postgres-safety,rails-gem-selection,
  devops-runbook}`.
- Реестр субагентов (`~/.pi/agent/agents/*.md`, `@tintinweb/pi-subagents`):
  `architect`, `reviewer`, `ui-designer`, `db-optimizer`; вызов — `Agent`-тул
  или `@reviewer ...`, в workflows — `agentType`. `agentMentions: "direct"`:
  mention стартует агента прямо из хука ввода, без офскрин-клона и без
  полного хода модели на написание промпта; запуск субагента — действие, а не
  вопрос, спрашивать разрешение перед фан-аутом или по `@handle` нельзя. Только чтение
  (`tools:` без edit/write), кроме reviewer/db-optimizer (bash нужен для
  `git diff`/`psql`).
- Контекст и стоимость: `/context`, `/usage`; статус — в `usage`-секции
  sidebar, футера больше нет. Бюджет контекста — `_shared/ctx.ts`:
  `CTX_COMPACT_AT = 300k`, `compactAt(window)` = `min(300k, 60% окна)`,
  и от него же считают цвет и процент `ctxTone`/`ctxShare`. Токены читаются
  через `contextUsage(ctx)`, а не сырой `getContextUsage()`: после сжатия Pi
  до следующего ответа модели отдаёт `tokens: null` (последний usage описывает
  уже докомпакционный контекст), и борд показывал `n/a` целый ход — теперь на
  это окно берётся оценка по проекции (`estimateTokens` по сообщениям, как в
  ядре), так что чип, sidebar и header видят токены сразу после compact.
  Сжимает `extensions/pi-compact`: на `turn_end` он НЕ зовёт `ctx.compact()` —
  это ручная точка входа, она начинается с `abort()` и не продолжают
  прерванный турн, поэтому сжатие из `turn_end` останавливало работу агента
  посреди задачи. Внутри прогона порог держит ядро (сжатие в
  `prepareNextTurn`/`prepareRequest`, без abort), а `pi-compact` добирает
  бюджет на `agent_settled`, когда сессия уже idle (`blockedAt` — повтор
  после ошибки только с +10k); выключатель — тумблер `auto-compact 300k` в
  категории `context` (`compact` в `pi-board.json`): он же отменяет пороговое
  сжатие ядра через `session_before_compact` (`reason: "threshold"`) и глушит
  статус `Auto-compaction cancelled` в `_shared/main-screen.ts`, а `/compact`
  и overflow-recovery остаются. `settings.json` держит `modelOverrides`
  на каждый `omniroute/auto/*` как статичный backstop (`reserveTokens` =
  `contextWindow - 300000`), а обычный `reserveTokens` не задан —
  незнакомая модель с маленьким окном не будет сжиматься каждый ход.
  `keepRecentTokens: 20000`. В дочерних сессиях (`@tintinweb/pi-subagents`
  наследует extensions) тот же `pi-compact` компактит на том же бюджете и,
  кроме того, обрывает агента, когда контекст выше `maxTokens` из
  `subagents.json` (по умолчанию 400k, не больше 90% окна модели): у main
  есть человек, у сабагента — потолок (тумблером auto-compact он не
  выключается). Порог читается на каждом `turn_end`
  из того же файла, что пишет `/agents → Settings` (незнакомый ключ он
  сохраняет), поэтому `maxTokens` живёт рядом с `widget`/`agentMentions`.
  Инварианты — `node scripts/compact-check.mts`.
- Выделение в чате изолировано (`extensions/pi-copy`, `_shared/selection.ts`):
  выделение стартует только в основном scroll view чата, не-capturing overlay
  (чип проекта) не делает драг выделением всего экрана, прямоугольники
  overlay-элементов маскируются в подсветке; копирование выделением убирает
  служебные кнопки `⧉`. Кнопка `⧉` после inline-кода, в шапке код-блока и
  после тега сообщения копирует чистый источник и авто-выделяет элемент;
  `alt+y` / `/copy-el` / leader `y c` открывают список элементов.
  Инварианты — `node scripts/copy-check.mts`.
- Чат размечен по ролям и статусу (`extensions/pi-chat`): у каждого блока
  одна строка-тег, а всё, что не ответ, уезжает в приглушённую полосу
  (`mdQuote` + спина `│`). `▌ you · 03 · 14:22` инлайн-кодом (sage) в панели
  промпта — номер турна и время; `⋮ work · 12 lines · 3 tools · read, bash` —
  сообщение, которое вызвало тулы (прогресс-бормотание), тело цитатой;
  `✦ answer · done · 12 lines · ≈40s` — финальный ответ карточкой:
hairline, тег, hairline, тело полным контрастом и закрывающая строка
`` `✓ turn 03 · 41s` `` (турн + время хода из `turn_start`/`turn_end`), чтобы
конец ответа не путался со следующим tool-рядом; пока стрим — без рамки
(`**✦ answer · working**`), иначе карточка прыгает, когда стрим доносит
tool-calls и блок становится работой; `◌ thinking · 24 lines` — раскрытый think-блок, тело
  цитатой, у скрытого `◌ thinking…` (`setHiddenThinkingLabel`).
  `work`/`answer` решает классификатор: ассистентское сообщение с tool-call
  частями — работа, без них — ответ; ключ — первые 64 символа текста
  (`message_update`/`message_end`) плюс id записи на resume через `getBranch()`.
  Турн считают только промпты (`turnFor`), ответ его наследует (`answerTurn`),
  поэтому карточка первого ответа говорит `turn 01`, а не `02`.
  Код-фенсы из цитаты выносятся (`dimBody`), чтобы курсив темы не попадал на
  код. Code block рисуется hairline-рамкой вместо литеральных
  ```` ``` ````: `_shared/markdown.ts` патчит `Markdown.prototype.render`
  (`── ts ─────`, ширина = width − 2·paddingX, цвет `mdCodeBlockBorder`,
  экранирование и фон панели сохраняются), а `demoteHeadings` превращает h3–h6
  в h2, потому что Pi печатает `### ` только для них; вызывается из
  трансформера, фенсы и `> ` не трогает. Tool-строки без своего рендерера (MCP, web, agents, plantuml,
  board_ask) получают глиф семейства (`⇄` mcp, `↪` web, `☰` agents,
  `✦` plantuml, `?` ask, `◈` inspect, `✎` edit, `❯` shell) + короткое имя
  (`mcp · jira/search`) + аргументы + футер `✓ 320ms · 3 lines` /
  `✕ failed · 90ms` / `⠹ running`; у ошибки первая строка причины красным
  вместо превью. Выключатели: `PI_CHAT=0`, `PI_CHAT_CHAT_DIM=0`,
  `PI_CHAT_CHAT_TOOLS=0`, `PI_CHAT_CHAT_FENCES=0` и `enabled.chat` /
  `enabled["chat-dim"]` / `enabled["chat-tools"]` / `enabled["chat-fences"]`
  в `pi-board.json`.
  Встроенные bash/read/edit/grep сохраняют своё тело (`$ cmd`, пути, диффы,
  подсветка, `Took 4.2s`), но шапку получает `pi-chat`:
  `❯ bash · ✓ 320ms · bun test`, `◈ read · ✓ 40ms · path:540-559`,
  `✎ edit · ⠋ running · path` — глиф семейства, состояние, аргумент;
  нативный `renderCall` всё равно вызывается, потому что он заводит
  `context.state.startedAt` для таймера в нативном `renderResult`.
  Summary-блоки получают `▣ compaction` / `▣ branch` по событиям
  `session_compact` / `session_tree`, custom-блок `◆ custom`, а раскрытый
  скилл — `⌁ skill · name`, если `pi-skill` прислал `pi.events.emit("chat:skill")`
  (иначе тело скилла и произвольный custom-блок неразличимы).
  Имя сессии ставит `pi-name`: на `input` первого промпта зовёт
  `modelRegistry.complete(omniroute/auto/best-fast)` («2–5 слов, без кавычек»),
  таймаут 8s, fallback — эвристика из первой строки; уже названную сессию,
  сессию с историей, `/name`, RPC и команды не трогает. Выключатели:
  `PI_NAME=0`, `enabled.name`, модель — `PI_NAME_MODEL`.
  Проверка рендера без TTY — `node scripts/chat-preview.mts [--ansi] [--width N]`:
  гоняет настоящий трансформер и настоящий `Markdown` из pi-tui и падает,
  если патч фенсов перестал совпадать. Активная тема — `yugen-ash`:
  `userMessageBg`, `customMessageBg` и `toolPendingBg`/`toolSuccessBg`/`toolErrorBg`
  = `bg` (#151515): все панели чата (промпт, custom-блоки, tool-боксы),
  ввод и плавающая верхняя шторка (`oc("bg")`) идут на цвет заднего фона без
  заливки; overlay/`pi-messages` выделяют акцентом и bold без фоновой плашки,
  тёплый вариант `-paper` удалён. Все
  `themes/*.json`, включая базу, —
  обычные файлы из `theme-sync` (HM-симлинк в nix store убран), так что
  `node scripts/theme-sync.mjs --check` говорит `all in sync`; вернуть
  HM-управление можно, вернув `themes` в `nix/hm-module.nix`.

## Agent loop

- Plan → Act → Verify. Для нетривиальной задачи сначала `/plan` или явный
  план в ответе.
- Спрашивать только при material ambiguity: 2–4 варианта, один
  `(Recommended)`, у каждого — критерий отличия.
- Сначала As-Is, потом To-Be, потом риски, потом изменения.
- 20/80: сначала самый дешёвый шаг, который снимает неопределённость.
- Атомарно: один шаг — один проверяемый результат.
- Мультиагентство: задача делится на 2+ независимых шага или это аудит/
  ревью по многим файлам — workflow (`/orchestrate` или слово `workflow`
  в промпте): фазы, бюджет, checkpoint перед разрушительным шагом, каждому
  subagent — контракт (вход, выход, tools, лимиты). Для одной правки — нет.
  «Один ищет — другой делает»: `pipeline`/`phase` — дешёвый агент собирает
  план, `big` реализует; фан-аут независимых задач — `/parallel` или
  `parallel([...])`; прогресс — `/workflows` (или `/workflows status`,
  `workflow_control status`), журналы — `~/.pi/workflows/projects/`.
- Grounding: внешний факт — ссылка на источник; внутренний — `file:line`.
- Таблицы для сравнений, PlantUML для структуры (tool `plantuml`).
- Не зацикливаться: budget/timeout/max rounds; останавливаться, если
  прогресса нет.
