# Switchboard

An app to ingest any local data, serve personalized UI, and trigger any shell command.

The UI & data lives in `~/.switchboard` and can be changed at any time while providing performant hot-reloads & reactivity.

![Switchboard's default board from template](docs/screenshot.png)

## Install

### Download

- **MacOS**: [Switchboard.dmg](https://github.com/guillaume-jones/switchboard/releases/latest/download/Switchboard.dmg)
  - macOS will refuse to open the app at first. Go to System Settings → Privacy & Security and click Open Anyway.
- **Linux**: [Switchboard.deb](https://github.com/guillaume-jones/switchboard/releases/latest/download/Switchboard.deb) or [Switchboard.rpm](https://github.com/guillaume-jones/switchboard/releases/latest/download/Switchboard.rpm)
  - `sudo apt install ./Switchboard.deb` or `sudo dnf install ./Switchboard.rpm`

### Use from your phone

The app can serve a mobile web app over Tailscale, with notifications & offline caching when the desktop disconnects.

1. Install Tailscale on your desktop and phone, logged into the same account. In the admin console, enable MagicDNS and HTTPS certificates.
2. (Linux only) Let the app run `tailscale serve` without root: `sudo tailscale set --operator=$USER`.
3. Add `"remote": 8443` to `~/.switchboard/settings.json`, then restart the app.
4. On the phone, open `https://<desktop>.<tailnet>.ts.net:8443` and add it to the home screen.
5. (Mac only) To keep the app online, enable "Prevent automatic sleeping on power adapter when the display is off" in Battery settings.

### Build from source

Requires Rust & Node 24.

Linux also requires [Tauri's system dependencies](https://v2.tauri.app/start/prerequisites/#linux), plus `tmux`, `zsh`, `dash`, `jq` and `python3` for the template.

```sh
make install
open /Applications/Switchboard.app # MacOS
switchboard & # Linux
```

**Agents:** reinstalling, quitting or restarting Switchboard never kills chats, including the one you are running in. Each is held by its own `swb-hold` process, separate from the app, which picks them up again when it reopens.

## Template

On first start the app creates `~/.switchboard` as a git repo from the default [`template/`](template). Your agents can freely edit it to add data or UI.

To start from another template instead, use `swb init <git url>`.

## Modules

`~/.switchboard` is a set of modules under `modules/`, each adding sources, cards and settings on top of the modules it requires. Modules can be added from, pulled from and pushed to other git repos: see `swb --help`.

The default template has:

- `base`: boards, settings, attention, and the helpers and styles every module requires
- `term`: terminals
- `docs`: file previews
- `chat`: full chat interface (w/ dictation on Mac)
- `whiteboard`: draw and talk over a window to tell a chat what to change (Mac only)
- `projects`: projects & todos
- `github`: GitHub PRs
- `shell`: the sidebar and root card, built on `base`, `chat`, `projects` and `term`

`chat` uses the Claude harness, but this can be swapped out freely. To track every agent session, not just those launched from Switchboard, merge the `hooks` from `modules/chat/sources/sessions/files/claude-hooks.json` into your agent config.

## Develop

```sh
SWITCHBOARD_HOME=/tmp/switchboard-dev make dev
```

`template/` is copied to `SWITCHBOARD_HOME` when the folder doesn't exist.

See [Makefile](Makefile) for other commands, including `check` and `test`.

See [architecture.md](architecture.md) for a full architecture breakdown.
