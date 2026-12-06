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
    ├── models.json            # OmniRoute (OpenAI-compatible, localhost:20128)
    ├── mcp.json               # Context7 (deferred)
    ├── keybindings.json       # nVim-подобные бинды Pi
    ├── extensions/
    │   ├── _shared/features.ts
    │   ├── pi-board/index.ts  # /quick, /board, статус, plantuml
    │   └── pi-trim/index.ts   # /trim profiles
    ├── prompts/               # plan, clarify, orchestrate, output
    ├── skills/plantuml/       # когда рисовать диаграмму
    └── themes/
        └── yugen-ash.json     # тема из палитры opencode yugen-ash
nix/hm-module.nix              # Home Manager module
flake.nix                      # flake output
docs/
├── board.puml                 # mindmap решений
├── board-raw.puml             # исходная доска
├── to-be.puml                 # целевая архитектура
├── board-map.md               # карта решений: пункт → механизм
├── implementation-plan.md     # фазы, ссылки на пакеты, trim-слой
└── render.sh                  # рендер SVG/PNG
```

## Быстрый доступ

`/quick` открывает панель категорий: включение и отключение функций,
подсказки по биндам, текущий trim-профиль. `/quick i` сразу переходит к
категории AI/Agents (любая буква группы).

| Клавиши | Действие |
|---|---|
| `ctrl+space`, `ctrl+;` | открыть `/quick` (аналог nVim `<leader>` / `<C-;>`) |
| `j` / `k`, `↑` / `↓` | перемещение |
| `space` / `enter` | включить или отключить |
| `f i w c d p t u` | перейти к группе which-key |
| `P` | цикл trim: `off` → `strict` → `read` → `plan` |
| `?` | показать полную карту биндов |
| `esc` / `q` | закрыть |

Группы повторяют which-key из `qf/nvim`: `f` Find/Context, `i` AI/Agents,
`w` Workspace/Web, `c` Code, `d` Diagnostics/MCP, `p` PlantUML, `t` Trim,
`u` UI/Status. Прямые бинды: `alt+shift+f/u/w/a/q/l/m/p/t`.

`/trim off|strict|read|plan|status` задаёт allowlist инструментов.
`/board` открывает панель, `/trim-status` показывает профиль.

Состояние панели хранится в `~/.pi/agent/pi-board.json` (writable, не в git).

## Пакеты

`settings.json` объявляет pinned-пакеты; Pi устанавливает их при старте.
Не используйте `pi install`: `settings.json` — read-only симлинк из Home
Manager.

- `@narumitw/pi-statusline` — footer;
- `pi-context-view` — `/context`;
- `@tmustier/pi-usage-extension` — `/usage`;
- `@juicesharp/rpiv-ask-user-question` — typed-вопросы;
- `pi-web-access` — поиск и fetch.

`mcp.json` подключает Context7 с `exposure: deferred`, чтобы tools не
раздували контекст.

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

## Первый прогон

В `qFioofa/nixos` input пока указывает на локальный путь
`path:/home/qFioofa/qf/pi`, потому что у репозитория ещё нет первого коммита.
После `git push` замените строку на `github:qFioofa/pi` и выполните
`nix flake lock`.

## Модели

`models.json` подключает локальный OmniRoute как OpenAI-compatible endpoint
(`http://localhost:20128/v1`) и добавляет комбо-модели:

- `auto/best-coding` — дефолт;
- `auto/best-reasoning`, `auto/best-fast`, `auto/best-free`;
- `auto/deepseek`, `auto/qwen`, `auto/kimi`, `auto/glm`.

OmniRoute должен быть запущен, иначе Pi покажет «No models available». Если
OmniRoute не нужен, удалите `models.json` и настройте провайдера через `/login`.

## Тема

`themes/yugen-ash.json` собран из палитры
`qf/opencode/src/themes/yugen-ash.json` (`#FFBE89`, `#7EAB8E`, `#F57A7A`,
`#151515`, `#303030` и т.д.) и маппится на токены Pi-темы.

## Read-only

Home Manager создаёт симлинки на файлы конфигурации, поэтому `~/.pi/agent`
остаётся записываемым для сессий. Сами `AGENTS.md`, `settings.json`, `mcp.json`,
`keybindings.json`, `extensions/`, `prompts/`, `skills/` и тема управляются
репозиторием. Правьте файлы здесь, а не в `~/.pi/agent`.

Runtime-состояние (`sessions/`, `logs/`, `auth.json`, `pi-board.json`) не
коммитится; `pi-board.json` хранит только локальные переключатели панели.
