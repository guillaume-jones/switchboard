# Switchboard folder

The Switchboard app loads this folder on every save. Run `swb check` before you finish: it is the same loader the app and the pre-commit hook run. A passing `swb check` is enough verification: don't try changes in the app, and don't report that you haven't. While a session working in this folder is mid-turn, the app waits to load it until the turn ends, so files can change in any order, but nothing you add (views, writers, commands) exists in the running app until then. A change that fails to load never replaces the running state; its errors go to `core_events` and a turn ending with them is sent back to you once to fix.

Commit your own changes on `main` once `swb check` passes, without asking: stage only the files you changed. Never push. Format with `npx oxfmt <files>`, never prettier.

Read `sources/` and `cards/` before adding anything; extend what is there, and copy the shape of a similar existing file. `swb --help` lists the CLI; `cards/switchboard.d.ts` documents the card API.

## Layout

```
settings.json, keymap.json, rules/*.json
cards/*.tsx              cards, one per file; Root.tsx is the entry point
cards/lib/**             helpers imported by cards; lib/theme.ts holds shared styles
sources/<name>/
  source.json            optional: item_card, long_running, pty, timeouts, queue_expiry
  schema.sql             private tables
  views/*.sql            public, parameterless SELECTs
  queries/*.sql          parameterised SELECTs
  writes/*.sql           mutations of this source's tables
  indexes/*.json         search indexes mirroring a view
  commands/*             executable scripts
  rules/*.json
  files/                 anything else the commands need; not loaded
data/                    git-ignored: <source>.db, runs/<run_id>/{out,err,exit}, snapshots/, indexes/
```

Runtime output goes to `data/` or a database, never `files/`.

| Form | Is | Usable from |
| --- | --- | --- |
| `prs.items` | table in `sources/prs/schema.sql` | SQL inside `sources/prs/` only |
| `prs_items` | view `sources/prs/views/items.sql` | any SQL, `useQuery`, rules, `swb query` |
| `prs.search` / `prs.dismiss` / `prs.fix-ci` | query / writer / command | cards, rules, key bindings, `swb` |
| `prs.find` | index `sources/prs/indexes/find.json` | `useQuery`, `swb search` |

## SQL

- `schema.sql` is additive only: never drop, rename or redefine a column; mark it `-- @deprecated reason` instead.
- Elsewhere, qualify tables (`prs.items`). SQL reads its own source's tables and any view, never another source's tables. No `SELECT *`.
- Views take no parameters; callers filter with column equality (`useQuery("core_runs", { state: "unknown" })`). Query params are all required. Writers write only to their own source; `:payload` is JSON text, unpacked with `json_each(:payload)`.
- Views re-run only after a write to a table they read, so `'now'` in a view goes stale; anything that must change with time needs a scheduled rule.

Conventions: primary key on every table; provider JSON kept in `raw`; user state (dismissals, snoozes) in its own table so fetch writers stay plain upserts; add view columns rather than repurposing them; reshape by adding a table, a one-off copy writer, and repointing views; cards only display.

## Rules

```json
{ "id": "prs-poll", "when": { "schedule": "*/2 * * * *" }, "run": "prs.fetch", "into": "prs.upsert" }
{ "id": "ci-attention", "when": { "view": "prs_ci_failed" }, "key": "{id}@{head_sha}", "into": "attention.raise", "args": { "ref": "prs:{id}", "reason": "CI failed", "level": 2 } }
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

A full-text index over a view's rows, for `swb search`; see `sources/sessions/indexes/chats.json`. `key` must be unique per row. `version`, if set, must change whenever any indexed value does, or documents go stale. Field types: `text` (stemmed words), `path` (unstemmed words), `keyword` (exact, for filters), `date`.

## Cards

- Imports: `react`, `switchboard` and relative paths into `cards/lib/` only. Cards never import each other; render one with `<CardSlot>`.
- Never register listeners, timers or observers at a module's top level: every reload keeps the old instance alive. Use an effect that removes them.
- Render agent or remote text with `renderMarkdown` from `lib/markdown`, never as raw HTML: card HTML can start commands.
- Never mount a view over a growing table (`core_events`, `core_runs`, logs) unless the filter keeps it small; use a query with a limit.
- Always `await confirm(...)`: in the Mac window it returns a promise, which is truthy whatever the answer.
- Card state lives in source tables, per client where devices differ; small values use `useDraft` from `lib/sessions`. `localStorage` holds only disposable caches.
- Add styles to `lib/theme.ts` rather than per card.
- `cards/<Name>Header.tsx`, if it exists, shows in `<Name>`'s tile bar: keep it to a status line and a button or two.
- Show a card on the main board with `swb write ui.tile_add grid=main id=<id> component=<Card> 'props="{}"'`.

## Mobile

The same cards run on a phone. `:root[data-mobile]` targets it in CSS and `useMobile()` in a card. Prefer fluid layouts, check changed layouts at 390 px, and give every action a visible control: there are no key bindings, palette or hover on a phone.

## Key bindings

Card shortcuts are `action`s (from `useActions`) bound in `keymap.json`, never `keydown` handlers. A binding has exactly one of `command`, `write` or `action`. Its `context` is an expression over `card:<Name>`, `region:<name>` and exposed variables; in a text field, only bindings whose context names a region get plain keys. `keymap.context` (cmd-shift-k) shows which binding a key hits.

## Debugging

`swb query core.timeline limit=50`, `core.events kind=error limit=20`, `core_runs id=<run_id>`. Tables: `sqlite3 -readonly data/<source>.db`; never write databases directly. Command output is in `data/runs/<run_id>/`.

## This folder

Prompts, word lists and other values the user edits by hand are rows of `config_entries` (source `config`), edited in the `Settings` card: add the key with its default to `sources/config/views/entries.sql` and a field to `cards/Settings.tsx` instead of hardcoding it or adding a file.
