# Switchboard folder

The Switchboard app loads this folder on every save. Run `swb check` before you finish: it is the same loader the app and the pre-commit hook run. A passing `swb check` is enough verification: don't try changes in the app, and don't report that you haven't. While a session working in this folder is mid-turn, the app waits to load it until the turn ends, so files can change in any order, but nothing you add (views, writers, commands) exists in the running app until then. A change that fails to load never replaces the running state; its errors go to `core_events` and a turn ending with them is sent back to you once to fix.

Commit your own changes on `main` once `swb check` passes, without asking: stage only the files you changed. Never push. Format with `npx oxfmt <files>`, never prettier.

Read the modules before adding anything; extend what is there, and copy the shape of a similar existing file. `swb --help` lists the CLI; `switchboard.d.ts` documents the card API.

## Layout

```
settings.json            root is a qualified card name, e.g. "shell/Root"
keymap.json              optional overrides, applied after the modules' bindings
modules/<module>/
  module.json            description, requires, ref_types, settings
  .origin                where the module comes from (swb module); absent for a local-only module
  sources/<name>/
    source.json          optional: long_running, pty, timeouts, queue_expiry
    schema.sql           private tables
    views/*.sql          public, parameterless SELECTs
    queries/*.sql        parameterised SELECTs
    writes/*.sql         mutations of this source's tables
    indexes/*.json       search indexes mirroring a view
    commands/*           executable scripts
    rules/*.json
    files/               anything else the commands need; not loaded
  cards/*.tsx            cards, one per file
  cards/lib/**           helpers imported by cards
  rules/*.json           rules that belong to no single source
  keymap.json            the module's key bindings
  styles.css             the module's styles; base holds the shared ones
data/                    git-ignored: <source>.db, runs/<run_id>/{out,err,exit}, snapshots/, indexes/
```

Runtime output goes to `data/` or a database, never `files/`.

| Form | Is | Usable from |
| --- | --- | --- |
| `prs.items` | table in `modules/<module>/sources/prs/schema.sql` | SQL inside that source only |
| `prs_items` | view `sources/prs/views/items.sql` | any SQL, `useQuery`, rules, `swb query` |
| `github/PRs` | card `modules/github/cards/PRs.tsx` | `<CardSlot>`, tiles, `settings.json` |
| `prs.search` / `prs.dismiss` / `prs.fix-ci` | query / writer / command | cards, rules, key bindings, `swb` |
| `prs.find` | index `sources/prs/indexes/find.json` | `useQuery`, `swb search` |

Source names are global: two modules cannot both have a `prs` source.

## SQL

- `schema.sql` is additive only: never drop, rename or redefine a column; mark it `-- @deprecated reason` instead.
- Elsewhere, qualify tables (`prs.items`). SQL reads its own source's tables and any view, never another source's tables. No `SELECT *`.
- Views take no parameters; callers filter with column equality (`useQuery("core_runs", { state: "unknown" })`). Query params are all required. Writers write only to their own source; `:payload` is JSON text, unpacked with `json_each(:payload)`.
- Views re-run only after a write to a table they read, so `'now'` in a view goes stale; anything that must change with time needs a scheduled rule.

Conventions: primary key on every table; provider JSON kept in `raw`; user state (dismissals, snoozes) in its own table so fetch writers stay plain upserts; add view columns rather than repurposing them; reshape by adding a table, a one-off copy writer, and repointing views; cards only display.

## Rules

```json
{ "id": "prs-poll", "when": { "schedule": "*/2 * * * *" }, "run": "prs.fetch", "into": "prs.upsert" }
{ "id": "ci-attention", "when": { "view": "prs_ci_failed" }, "key": "{id}@{head_sha}", "into": "attention.raise", "args": { "ref": "pr:{url}", "reason": "CI failed", "level": 2 } }
```

- `when.view` fires once per new rendered `key`, ever, and needs `key`. Other triggers: `schedule` (cron), `files` (glob, with optional `line_contains`), `system` (`sleep`, `wake`, `lock`, `unlock`, `online`, `offline`, `idle`, `active`).
- `run` a command and/or `into` a writer: with `run`, the writer gets stdout as `:payload`; alone, it gets `args`, which must match its params exactly.
- A view or files rule past `max_per_hour` runs is disabled until `core.rule_enable {rule}`.

## Commands

- Run with the folder as cwd and `RUN_ID`, `SWITCHBOARD_HOME`, `SOURCE_DIR`, `SWB` and `SWB_ARG_<NAME>` per arg (also on stdin as JSON).
- Never open a database: read with `swb query`, write with `swb write`.
- Exit 0 is `success`. Unless the rule has `into`, a last stdout line `{"outcome": "success|failure|open", "summary": "..."}` overrides it.
- `long_running` commands keep stdin open for `swb run input`; `pty` ones run on a terminal cards attach to, and are hung up 30 s after the last detaches.

## Indexes

A full-text index over a view's rows, for `swb search`; see `modules/chat/sources/sessions/indexes/chats.json`. `key` must be unique per row. `version`, if set, must change whenever any indexed value does, or documents go stale. Field types: `text` (stemmed words), `path` (unstemmed words), `keyword` (exact, for filters), `date`.

## Cards

- Imports: `react`, `switchboard`, `./lib/…` of the card's own module, and `<module>/lib/…` of a module it requires (add a `paths` entry for a new module to `tsconfig.json`). Cards never import each other; render one with `<CardSlot>`.
- Outside its module a card is `<module>/<Card>` (tiles, `settings.json`, other modules' `CardSlot`s); inside it, `<Card>` is enough.
- Never register listeners, timers or observers at a module's top level: every reload keeps the old instance alive. Use an effect that removes them.
- Render agent or remote text with `renderMarkdown` from `lib/markdown`, never as raw HTML: card HTML can start commands.
- Never mount a view over a growing table (`core_events`, `core_runs`, logs) unless the filter keeps it small; use a query with a limit.
- Always `await confirm(...)`: in the Mac window it returns a promise, which is truthy whatever the answer.
- Card state lives in source tables, per client where devices differ; small values use `useDraft` from `lib/sessions`. `localStorage` holds only disposable caches.
- Add styles to the module's `styles.css` rather than per card; shared ones go in `modules/base/styles.css`.
- `<Name>Header.tsx` next to a card shows in `<Name>`'s tile bar: keep it to a status line and a button or two.
- Show a card on the main board with `swb write ui.tile_add grid=main id=<id> component=<module>/<Card> 'props="{}"'`. A module adds its own default tiles to a grid with a rule into `ui.tiles_place` (see `workstreams-tiles`).

## Mobile

The same cards run on a phone. `:root[data-mobile]` targets it in CSS and `useMobile()` in a card. Prefer fluid layouts, check changed layouts at 390 px, and give every action a visible control: there are no key bindings, palette or hover on a phone.

## Key bindings

Card shortcuts are `action`s (from `useActions`) bound in the module's `keymap.json`, never `keydown` handlers; there `card:<Name>` means the module's own card. A binding has exactly one of `command`, `write` or `action`. Its `context` is an expression over `card:<Name>`, `region:<name>` and exposed variables; in a text field, only bindings whose context names a region get plain keys. `keymap.context` (cmd-shift-k) shows which binding a key hits.

## Debugging

`swb query core.timeline limit=50`, `core.events kind=error limit=20`, `core_runs id=<run_id>`. Tables: `sqlite3 -readonly data/<source>.db`; never write databases directly. Command output is in `data/runs/<run_id>/`.

## Refs

A ref is `<type>:<id>`: `session:<id>`, `project:<id>`, `todo:<id>`, `pr:<url>`, `url:<url>`, `rule:<id>`. A module declares the types it owns in `module.json` `ref_types`:

```json
{ "type": "pr", "renderer": "PRRef", "label": "PRs", "pattern": "^https://github\\.com/[^/]+/[^/]+/pull/\\d+", "view": "github_ref_details", "grouped": true, "sort": 40, "inherits": true }
```

- `<Ref ref context label>` renders it with the type's `renderer` (a card of the module, given `{ ref, context, label }`), else as text. Contexts: `chip`, `menu`, `row`.
- `view` exposes `ref, title, status, tone, updated` for the type's refs (`updated`: when it last changed, in Unix ms, or NULL); `core_ref_details` is all of them, so hosts join it instead of another module's views. A `muted` tone marks a done or archived ref, which pickers skip.
- `pattern` turns pasted text into the ref (its first group, else the match, is the id); pickers try types by `sort` and fall back to `url:`.
- Hosts branch on `grouped` (several refs collapse into one labelled chip or section), `sort` and `inherits` (a chat linked to a to-do also shows the to-do's refs of that type), never on a type name. What only one type does belongs in that type's module, as a tile on an existing grid: `project:<id>`, `project-header` for every project's header (given `project`), `chat` for every chat's header (given `session`), or `new-chat` for the new chat box (given `scope`, its drafts' prefix).
- `core_ref_types` holds the types; `core.ref_type_set` changes one. A module's defaults only fill types not there yet.

## Where things belong

- Put a change in the module that owns what it changes: the module whose source, card or type it touches. A module names only its own sources, cards and libs, those of the modules in its `requires`, and `core`; `swb check` enforces this for SQL, rules, key bindings, imports and the names in cards. If two modules need each other, the shared part belongs lower down, or in `shell`, which ties the others together.
- Keep modules generic: anything specific to one environment, team or person (URLs, ids, prompts, word lists) is a `settings` field of the module and a value set in the Settings card or with `swb write config.set key=<source>.<name> value=...`, never hardcoded.
- An automation that tracks an external ref (a ticket) keeps to-dos with the `workstreams` writers made for it (`add_for`, `set_list`, `reopen`, `set_done`, `ref_moved`, `ref_gone`) and reads `workstreams_items` (`made_for`) and `workstreams_links`, never by adding its own logic to `projects`.
- Personal code goes in a local-only module (a folder in `modules/` without `.origin`), never in a shared module.
- Commands call other sources with `$SWB run start <source.command>` and `$SWB write`, never by path into another source's folder. A command may use helper files of a module it requires through `$SWITCHBOARD_HOME/modules/<module>/sources/<source>/files/`.
- Modules have no git remote of their own: use `swb module diff|pull|push`, never sync module files by hand, never put a .git inside modules/. After a pull with conflicts, resolve the markers and commit, or undo it with `git restore --staged --worktree modules/<name>`.

## This folder

Prompts, word lists and other values the user edits by hand are rows of `config_entries` (source `config`), edited in the `Settings` card: declare the field in the module's `module.json`, e.g. `{ "key": "sessions.title_prompt", "label": "Title writer", "section": "Chats", "kind": "multiline", "hint": "...", "default": "..." }` (`kind` is `text` or `multiline`), and read it with `swb query config_entries key=...` instead of hardcoding it or adding a file.
