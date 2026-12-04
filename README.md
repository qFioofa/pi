# qFioofa Pi config

Персональная конфигурация [Pi](https://pi.dev) — минималистичного agent
harness. Репозиторий — source of truth; Home Manager раскладывает файлы в
`~/.pi/agent`, не трогая runtime-состояние (sessions, auth, logs).

## Структура

```text
src/
└── agent/
    ├── AGENTS.md              # глобальные правила
    ├── settings.json          # тема и настройки
    └── themes/
        └── yugen-ash.json     # тема из палитры opencode yugen-ash
nix/hm-module.nix              # Home Manager module
flake.nix                      # flake output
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

## Тема

`themes/yugen-ash.json` собран из палитры
`qf/opencode/src/themes/yugen-ash.json` (`#FFBE89`, `#7EAB8E`, `#F57A7A`,
`#151515`, `#303030` и т.д.) и маппится на токены Pi-темы.

## Read-only

Home Manager создаёт симлинки на файлы конфигурации, поэтому `~/.pi/agent`
остаётся записываемым для сессий, но сами `AGENTS.md`, `settings.json` и тема
управляются репозиторием. Правьте файлы здесь, а не в `~/.pi/agent`.
