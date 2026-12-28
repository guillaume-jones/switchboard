# Switchboard folder

The Switchboard app loads this folder on every save, but waits while a session working in it is mid-turn, so nothing you add exists in the running app until your turn ends. Errors from a failed load go to `core_events` and are sent back to you once.

Reinstalling, quitting or restarting the app never interrupts sessions, including your own: each is held by its own `swb-hold` process, and the app picks them up when it reopens.

When you finish:

1. Run `swb check`. It is the same loader the app and the pre-commit hook run; passing it is enough verification, so don't try changes in the app.
2. Commit on `main` without asking, staging only the files you changed. The pre-commit hook formats with oxfmt; never use prettier.
3. Push every changed module that has an `.origin` with `swb module push <module>`. Modules without `.origin` are local-only.

Read the modules before adding anything: extend what is there and copy the shape of a similar file. `swb --help` lists the CLI, `switchboard.d.ts` documents the card API, and `swb check` enforces the SQL and naming rules.

## Names

| Form | Is | Usable from |
| --- | --- | --- |
| `prs.items` | table in `sources/prs/schema.sql` | SQL inside that source only |
| `prs_items` | view `sources/prs/views/items.sql` | any SQL, `useQuery`, rules, `swb query` |
| `github/PRs` | card `modules/github/cards/PRs.tsx` | `<CardSlot>`, tiles, `settings.json` (just `PRs` inside its module) |
| `prs.search` / `prs.dismiss` / `prs.fix-ci` | query / writer / command | cards, rules, key bindings, `swb` |
| `prs.find` | index `sources/prs/indexes/find.json` | `useQuery`, `swb search` |

Source names are global across modules. A source's `files/` holds whatever its commands need and isn't loaded; runtime output goes to `data/` (git-ignored) or a database.

## SQL

- `schema.sql` is additive only; mark unused columns `-- @deprecated reason`. To reshape, add a table and a one-off copy writer, then repoint the views.
- Writers write only their own source; `:payload` is JSON text, unpacked with `json_each(:payload)`.
- Views re-run only after a write to a table they read, so `'now'` in a view goes stale: anything time-based needs a scheduled rule.
- Primary key on every table, provider JSON in `raw`, user state (dismissals, snoozes) in its own table so fetch writers stay plain upserts. Add view columns rather than repurposing them. Cards only display.

## Rules

```json
{ "id": "prs-poll", "when": { "schedule": "*/2 * * * *" }, "run": "prs.fetch", "into": "prs.upsert" }
{ "id": "ci-attention", "when": { "view": "prs_ci_failed" }, "key": "{id}@{head_sha}", "into": "attention.raise", "args": { "ref": "pr:{url}", "reason": "CI failed", "level": 2 } }
```

- `when.view` fires once per new rendered `key`, ever. Other triggers: `schedule`, `files` (glob, also fires on deletion; optional `line_contains`), `system` (`sleep`, `wake`, `lock`, `unlock`, `online`, `offline`, `idle`, `active`).
- With `run`, the `into` writer gets stdout as `:payload`; alone, it gets `args`, which must match its params exactly.
- A view or files rule past `max_per_hour` is disabled until `core.rule_enable {rule}`.

## Commands

- They run with the folder as cwd and `RUN_ID`, `SWITCHBOARD_HOME`, `SOURCE_DIR`, `SWB` and `SWB_ARG_<NAME>` per arg (also on stdin as JSON).
- Never open a database: use `$SWB query` and `$SWB write`. Call other sources with `$SWB run start <source.command>`, never by path; helper files of a required module are under `$SWITCHBOARD_HOME/modules/<module>/sources/<source>/files/`.
- Exit 0 is `success`. Unless the rule has `into`, a last stdout line `{"outcome": "success|failure|open", "summary": "..."}` overrides it.
- `long_running` commands (`source.json`) keep stdin open for `swb run input`; `pty` ones run on a terminal cards attach to, hung up 30 s after the last detaches.

## Indexes

A full-text index over a view's rows; copy `modules/chat/sources/sessions/indexes/chats.json`. `key` must be unique per row, and `version`, if set, must change whenever an indexed value does.

## Cards

- Cards never import each other: render one with `<CardSlot>`. Imports from another module need it in `requires` (and a `paths` entry in `tsconfig.json` for a new module).
- Never register listeners, timers or observers at a module's top level, since every reload keeps the old instance alive. Use an effect that removes them.
- Render agent or remote text with `renderMarkdown` from `base/lib/markdown`, never as raw HTML: card HTML can start commands.
- Never mount a view over a growing table (`core_events`, `core_runs`, logs) unless the filter keeps it small; use a query with a limit.
- Always `await confirm(...)`: in the Mac window it returns a promise, which is truthy whatever the answer.
- Card state lives in source tables, per client where devices differ; small values use `useDraft` from `base/lib/drafts`. `localStorage` is only for disposable caches.
- Styles go in the module's `styles.css`, shared ones in `modules/base/styles.css`.
- `<Name>Header.tsx` shows in `<Name>`'s tile bar: a status line and a button or two.
- Add a tile with `swb write ui.tile_add grid=main id=<id> component=<module>/<Card> 'props="{}"'`. A module places its default tiles with a rule into `ui.tiles_place` (see `workstreams-tiles`).
- The same cards run on a phone (`:root[data-mobile]`, `useMobile()`). Keep layouts fluid, check them at 390 px, and give every action a visible control: a phone has no key bindings, palette or hover.
- Shortcuts are `useActions` actions bound in the module's `keymap.json`, never `keydown` handlers. A binding has exactly one of `command`, `write` or `action`. `keymap.context` (cmd-shift-k) shows which binding a key hits.

## Refs

A ref is `<type>:<id>` (`session:`, `project:`, `todo:`, `pr:`, `url:`, `rule:`). A module declares its types in `module.json` `ref_types`; copy an existing one.

- A type's `view` exposes `ref, title, status, tone, updated`. `core_ref_details` unions them all, so hosts join it instead of another module's views. A `muted` tone marks a done or archived ref, which pickers skip.
- Hosts branch on `grouped`, `sort` and `inherits`, never on a type name. Behaviour specific to one type belongs in its module, as a tile on an existing grid: `project:<id>`, `project-header` (given `project`), `chat` (given `session`), `new-chat` (given `scope`).
- `core.ref_type_set` changes a type; a module's defaults only fill types not set yet.

## Where things belong

- Change the module that owns what you change. A module names only its own sources, cards and libs, those of its `requires`, and `core`. If two modules need each other, the shared part belongs lower down, or in `shell`.
- Keep modules generic: anything specific to an environment, team or person (URLs, ids, prompts, word lists) is a `settings` field in `module.json` (`{ "key": "<source>.<name>", "label", "section", "kind": "text|multiline", "hint", "default" }`), edited in the Settings card and read with `swb query config_entries key=...`.
- Personal code goes in a local-only module (no `.origin`), never in a shared one.
- Automations tracking an external ref (a ticket) keep to-dos with the `workstreams` writers `add_for`, `set_list`, `reopen`, `set_done`, `ref_moved` and `ref_gone`, and read `workstreams_items` (`made_for`) and `workstreams_links`, instead of adding logic to `projects`.
- Sync modules only with `swb module diff|pull|push`, never by hand, and never put a `.git` inside `modules/`. After a pull with conflicts, resolve the markers and commit, or undo with `git restore --staged --worktree modules/<name>`.

## Debugging

`swb query core.timeline limit=50`, `swb query core.events kind=error limit=20`, `swb query core_runs id=<run_id>`. Run output is in `data/runs/<run_id>/`. Read tables with `sqlite3 -readonly data/<source>.db`; never write databases directly.
