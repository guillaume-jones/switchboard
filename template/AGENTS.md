# Switchboard folder

The Switchboard app loads this folder on every save. Run `swb check` before you finish: it is the same loader the app and the pre-commit hook run. A passing `swb check` is enough verification: don't try changes in the app, and don't report that you haven't. While a session working in this folder is mid-turn, the app waits to load it until the turn ends, so files can change in any order. A change that fails to load never replaces the running state; its errors go to `core_events` and are raised as attention items, and a turn ending with them is sent back to you once to fix.

Commit your own changes on `main` once `swb check` passes, without asking: stage only the files you changed. Never push.

Format with `npx oxfmt <files>` (config in `.oxfmtrc.json`), never prettier.

## Layout

```
settings.json            app-wide settings
keymap.json              key bindings
rules/*.json             rules that belong to no single source
cards/*.tsx              cards, one per file; Root.tsx is the entry point
cards/lib/**             .ts/.tsx/.js helpers imported by cards
cards/switchboard.d.ts     types for the "switchboard" module, written by the app (git-ignored)
sources/<name>/
  source.json            optional overrides
  schema.sql             private tables (no file = no database)
  views/*.sql            public, parameterless SELECTs
  queries/*.sql          parameterised SELECTs
  writes/*.sql           mutations of this source's tables
  indexes/*.json         search indexes mirroring a view
  commands/*             executable scripts
  rules/*.json           rules
  files/                 anything else the commands need; not loaded
data/                    git-ignored: <source>.db, runs/<run_id>/{out,err,exit}, snapshots/, trash/, spool/, indexes/
```

Any other entry in a source folder is an error. Runtime output goes to `data/` or a database, never `files/`.

## Names

| Form | Is | Usable from |
| --- | --- | --- |
| `prs.items` | table in `sources/prs/schema.sql` | SQL inside `sources/prs/` only |
| `prs_items` | view `sources/prs/views/items.sql` | any SQL, `useQuery`, rules, `swb query` |
| `prs.search` / `prs.dismiss` / `prs.fix-ci` | query / writer / command (`commands/fix-ci[.sh]`) | cards, rules, key bindings, `swb` |
| `prs.find` | index `sources/prs/indexes/find.json` | `useQuery`, `swb search`, `swb query` |

Sources match `[a-z][a-z0-9]*` (`core`, `main`, `temp` reserved). SQL files are snake_case. Commands are `[a-z0-9_-]+` plus an optional ignored extension, and must be executable. A ref is `source:id`, e.g. `prs:4812`; `<Item>` renders it with the source's `item_card`.

## SQL (enforced)

- `schema.sql`: only `CREATE TABLE` / `CREATE INDEX`, tables unqualified. Additive only: new tables and columns (each on its own line) are applied on load; drops, renames and column definition changes are refused. Indexes may change. Never drop: mark `-- @deprecated reason` on the column's line or the line above `CREATE TABLE`; views and queries then cannot read it.
- Everywhere else, qualify tables (`prs.items`). SQL may read its own source's tables and any view, never another source's tables. No `SELECT *`, `ATTACH`, `PRAGMA`, DDL, transactions, or table functions other than `json_each`/`json_tree`.
- `views/`: one read-only `SELECT`, no parameters, distinct column names. Callers filter with column equality (`useQuery("core_runs", { state: "unknown" })`).
- `queries/`: one read-only `SELECT` with named parameters, all required.
- `writes/`: one or more statements in one transaction, at least one write, only to this source. Every named param is required except `:run_id` (the calling run, or NULL). `:payload` is JSON text; unpack it with `json_each(:payload)`.
- Views re-run only after a write to a table they read or on a rule's schedule, so `'now'` in a view goes stale; anything that must change with time needs a scheduled rule.

Conventions: primary key on every table; provider JSON kept in `raw` and exposed with `raw ->> '$.field'`; user state (dismissals, snoozes) in its own table so fetch writers stay plain upserts; add view columns rather than repurposing them; reshape by adding a table, a one-off copy writer, and repointing views; extend a source before adding one; cards only display.

## Rules

```json
{ "id": "prs-poll", "when": { "schedule": "*/2 * * * *" }, "run": "prs.fetch", "into": "prs.upsert" }
{ "id": "ci-attention", "when": { "view": "prs_ci_failed" }, "key": "{id}@{head_sha}", "into": "attention.raise", "args": { "ref": "prs:{id}", "reason": "CI failed", "level": 2 } }
```

| Field | |
| --- | --- |
| `id` | unique across all rules |
| `when.view` | evaluated on load and whenever its result changes; fires once per new rendered `key`, ever |
| `when.schedule` | 5-field local cron. With a view, re-evaluates it; alone, fires once per slot (after sleep, only the latest missed slot; a new rule waits for its next slot) |
| `when.files` | absolute or `~/` glob (`*` stays within one directory, `**` crosses them). Fires once a matching file changed and stayed quiet for 200 ms; gives `{path}`. A missing base directory is skipped until the next reload |
| `when.line_contains` | with `when.files`: fires once per complete line appended to a matching file that contains this text, instead of per change, at most 1 s after the file starts changing even if it never goes quiet; gives `{path}` and `{line}`. Lines present when the rule loads never fire |
| `when.system` | `sleep`, `wake`, `lock`, `unlock`, `online`, `offline`, `idle` or `active`; gives `{event}`. `offline` fires after the network stays unreachable for `offline_debounce`, `online` only after an `offline`. `idle` fires after `idle_after` without input while no app keeps the display awake (video counts as attended, audio does not), `active` on the next input |
| (triggers) | at most one of `schedule`, `files`, `system`. With a view, an occurrence re-evaluates it; alone, the rule fires once per occurrence |
| `key` | required with `when.view`, forbidden without; `{col}` templates over the view's columns, else over the trigger's variables |
| `run` | a command or built-in command |
| `into` | a writer. With `run`: gets stdout as `:payload` if the command succeeds. Alone: called with `args`, which must match its params exactly |
| `args` | `"{col}"` passes the typed value; other strings are interpolated |
| `max_per_hour`, `timeout` | per-rule overrides |
| `log` | `false` skips the rule's `core_firings` rows and write events, for frequent triggers. Only without `when.view`; errors, blocked firings and runs are still recorded |

Limits: past `max_depth` nested rule runs, or past `max_per_hour` runs started in an hour by a rule with `when.view` or `when.files`, the firing is blocked, recorded in `core_firings` and its key consumed; the rate limit also disables the rule until `core.rule_enable {rule}`. At most `max_concurrency` rule runs execute at once, not counting long-running ones; others queue. Runs started by hand are never limited.

## Commands

- Run with the folder as cwd, in their own process group, with the login-shell environment plus `RUN_ID`, `SWITCHBOARD_HOME`, `SOURCE_DIR` (own source folder), `SWB`, and `SWB_ARG_<NAME>` per arg. Args are also on stdin as JSON.
- Never open a database: read with `swb query`, write with `swb write`. `swb write` forwards `RUN_ID`, so writes by the command or anything it launched belong to its run.
- Exit 0 is `success`, else `failure`; `swb run stop $RUN_ID` makes it `stopped`. Unless the rule has `into`, a last stdout line `{"outcome": "success|failure|open", "summary": "..."}` overrides it. `open` runs are finished with `swb run finish $RUN_ID --ok|--fail [summary]` or become `unknown` after `open_run_expiry`.
- Timeout: rule `timeout`, else `source.json` `timeouts.<command>`, else the setting; the process group is killed. Stdout goes to `data/runs/<run_id>/out` (16 MB cap, which is also the `into` payload limit), stderr to `err` (1 MB cap).
- Commands keep running when the app quits; the next start picks their runs back up.
- Long-running (`source.json` `long_running`): no timeout, not counted against `max_concurrency`, stdin stays open after the args line, and each `swb run input $RUN_ID <text>` arrives as one more line. It runs until it exits or `swb run stop`; for a session or a connection kept warm across inputs, it should exit by itself once idle. Report progress with `swb write`, which is spooled while the app is closed.
- Terminal (`source.json` `pty`): like long-running, but on a pseudo-terminal (`TERM=xterm-256color`) instead of stdin and stdout, which cards attach to with `pty` from the desktop or another device. It is hung up (SIGHUP, run `stopped`) once nothing has been attached for 30 s.

## Indexes

An index is a full-text search index (Tantivy, in `data/indexes/`) mirroring a view's rows, for agents to find things with `swb search`. Shape the documents in the view; the index only says which columns are what.

```json
{
  "view": "chats_docs",
  "key": "{session}",
  "version": "{turns}:{last_at}:{projects}",
  "ref": "sessions:{session}",
  "fields": {
    "title": { "type": "text", "boost": 3, "show": "full" },
    "transcript": { "type": "text" },
    "files": { "type": "path" },
    "project": { "type": "keyword" },
    "last_at": { "type": "date" }
  },
  "recency": { "field": "last_at", "half_life_days": 30, "weight": 1 }
}
```

| Field | |
| --- | --- |
| `view` | any view; one document per row |
| `key` | required `{col}` template naming each row's document; must be unique across rows (duplicates are skipped and reported) |
| `version` | optional `{col}` template that changes whenever any indexed value of the row does. With it, a sync reads only the key and version columns, then the changed rows: use it for large views, built from cheap columns (counts, latest timestamps, `group_concat` of link ids). A version that misses a change leaves the document stale. Without it, every sync reads and hashes every row |
| `ref` | optional `{col}` template returned with each hit, e.g. for `<Item>` |
| `fields` | view columns to index. `type`: `text` (words, lowercased and stemmed; split on anything not a letter or digit, so `4812` matches `CLIN-4812` and `api.clinical#4812`, while `AC000000123` matches only whole), `path` (split like text, not stemmed: `visits` matches `api.visits/src/x.py`), `keyword` (exact whole value, for `field:value` and filters), `date` (integer seconds or milliseconds since the epoch, or ISO 8601 text). A text column holding a JSON array (`json_group_array(path)`) indexes each element. `boost` (text and path): weight of a match in this field. `show`: what a hit returns: `full`, `snippet` (matched passages with matches in `**bold**`, omitted when the field did not match; the default for text) or `none` (not stored) |
| `recency` | multiplies scores by `1 + weight × 2^(-age / half_life_days)` of a date field, so recent documents rank higher |

The engine syncs an index once writes to the tables its view reads pause for 1 s, or `index_max_wait` after the first of them, and on every load. Changing the view's SQL (or a view it reads), the key, the ref, or a field's type or `show` rebuilds the index in the background; the previous one serves searches until then. A new index answers `still being built` until its first build completes.

Searching: `swb search <index> [words ...] [field=value ...] [limit=n]`, or `useQuery(index, { q, limit, field })` (live: re-sent after each sync that changes the index). `q` uses Tantivy's syntax over text and path fields: every word must match unless joined by `OR`; `"exact phrase"`; `field:value` for one field; `-word` excludes. Other params filter keyword fields exactly. An empty `q` lists every document matching the filters, most recent first when the index has `recency`. `limit` is 1 to 100 (default 10). Hits are `{key, ref?, score, <fields shown>}`, best first.

## `source.json` and `settings.json`

`source.json`: `item_card` (card for this source's refs, gets `ref` and `size`), `snapshot_interval`, `snapshot_retention` (seconds), `timeouts` (`{ "<command>": seconds }`), `queue_expiry` (`{ "<command>": seconds }`: how long a run queued offline on another device may wait; `0` refuses to queue it, for commands that only make sense right away), `long_running` (`["<command>"]`), `pty` (`["<command>"]`).

`settings.json` (numbers are positive integers, seconds unless noted):

| Key | Default | |
| --- | --- | --- |
| `root` | `"Root"` | root card |
| `terminal` | `"Terminal"` | app `sessions.launch` and `sessions.open` open (e.g. `"Ghostty"`); on Linux a command taking `-e` (e.g. `"ghostty"`), and `"Terminal"` picks the first installed of `x-terminal-emulator`, `gnome-terminal`, `konsole` and `xterm` |
| `hotkey` | `"cmd-shift-space"` | global bring-forward key; `""` disables |
| `badge` | `""` | view whose row count shows on the dock icon (the tray on Linux) |
| `editing` | `""` | view of agent turns in progress (`cwd`); the folder reloads only while none is inside it |
| `max_per_hour` / `max_depth` / `max_concurrency` | `20` / `5` / `4` | rule limits |
| `timeout` | `600` | command timeout |
| `open_run_expiry` | `86400` | |
| `offline_debounce` | `3` | how long the network must stay unreachable before `when.system: offline` fires |
| `snapshot_interval` / `snapshot_retention` | `3600` / `172800` | |
| `retention` | `2592000` | events and finished runs |
| `depth_cap` | `20` | card nesting |
| `remote` | none | HTTPS port that `tailscale serve` exposes the board on to your other devices; none keeps it local |
| `queue_run_expiry` | `3600` | how long a run queued offline on another device may wait before it is dropped; writes never expire |
| `reconnect_timeout` | `10` | how long another device shows as reconnecting after losing the desktop, before it shows as offline |
| `connect_timeout` | `3` | how long another device waits for a connection to the desktop before opening another alongside it |
| `push` | `"idle"` | when `core.notify` is also pushed to other devices' installed apps: `"off"`, `"locked"` (screen locked), `"idle"` (locked or idle) or `"always"` |
| `sound` | `""` | file name of the sound `core.notify` plays, from `~/Library/Sounds` or `/System/Library/Sounds` (e.g. `"Glass.aiff"`); `""` is the system default |
| `idle_after` | `120` | no input for this long, with nothing keeping the display awake, is `idle` |
| `index_memory` | `50` | MB the index writer may buffer before flushing, shared by its threads |
| `index_threads` | `1` | threads indexing and merging may use |
| `index_max_wait` | `30` | longest an index lags behind writes that keep coming |

## Cards

`cards/<Name>.tsx` default-exports a React component. Imports allowed: `react`, `react/jsx-runtime`, `switchboard`, and relative paths into `cards/lib/` (tried as written, then `.ts`, `.tsx`, `.js`; no `index`). Cards never import each other; no npm packages, dynamic `import()` or `import.meta`. A dependency-free single-file ESM build of a library can be vendored into `cards/lib/` with its `.d.ts`, like `lib/marked.js`. Each card gets its own instance of its helpers, re-run on every reload, so a module never registers global listeners, timers or observers at its top level: one that does keeps every old instance alive. Register them in an effect that removes them. Render agent or remote text with `renderMarkdown` from `lib/markdown`, never as raw HTML: card HTML runs in the webview, which can start commands.

```ts
import { useQuery, mutate, run, pty, useExpose, useActions, Region, useCards, useConnection, CardSlot, Item, type CardProps } from "switchboard"

useQuery("prs_items", { id })        // live rows; undefined until loaded; throws on error
useQuery("prs.search", { text })     // query
mutate("prs.dismiss", { ref })       // resolves to changed row count
run("prs.fix-ci", { pr })            // resolves to run id
pty(runId, { data, close, open })   // attach to a `pty` run: { write, resize, close }
useExpose({ selected: "prs:4812" })  // context variables for key bindings
useActions({ send })                // card actions for key bindings and the palette
<Region name="composer" actions={{ send }}>…</Region>  // region:composer while focused
useCards()                           // names of every card, e.g. for a picker
useConnection()                      // { state: "online" | "reconnecting" | "offline", asOf } on another device
<CardSlot component="PRList" props={{}} size="compact" id="prs" />
<Item ref="prs:4812" size="compact" />
```

On another device without a connection to the desktop, `useQuery` returns the last rows it saw, `mutate` queues the write and resolves to `0`, and `run` queues the run and resolves to its id.

A subscription re-runs after every write to a table it reads and sends its whole result when it changes, so never mount a view over a growing table (`core_events`, `core_runs`, `core_firings`, your own logs) unless the filter keeps the result small (`kind: "error"`, one `run_id`). A filter that still matches a growing set, like `kind: "write"`, is as slow as none: use a query with a limit.

A grid tile shows `cards/<Name>Header.tsx`, if it exists, in the tile bar of `<Name>`, with the same props: keep it to a status line and a button or two.

Always `await confirm(...)`: in the Mac window it returns a promise, which is truthy whatever the answer.

Cards receive `size` and `slot` (the slot `id`). Card state lives in source tables, per client where devices differ (`sessions.preview_state`); small values use `useDraft` from `lib/sessions`. `localStorage` holds only disposable caches, like a run id to reattach to. Navigation and layout live in the `ui` source, with the current board per client (`desktop` or `mobile`, passed down from `Root`). Shared styles live in `cards/lib/theme.ts`: `THEME` (the variables `--bg --panel --raised --fg --muted --border --accent --on-accent --info --bad --good --shadow --radius`, element defaults, button variants `.primary`, `.ghost`, `.icon`, `.danger`, `aria-pressed`/`aria-current` for selected buttons, and classes `.chip`, `.badge[data-tone=accent|info|good|bad]`, `.heading`, `.empty`, `.tile`, `.tile-bar`), which `Root.tsx` injects once. Add shared styles there rather than per card; touch screens get larger controls from it.

## Mobile

The same cards run on a phone, served by the desktop (see `remote`). `Root` sets `data-mobile` on `<html>` for phone-sized touch screens (`MOBILE_QUERY` in `lib/theme.ts`; `useMobile()` reads it in a card), and boards render as one long list (`Grid` with `layout: "list"`).

- Prefer fluid layouts (`flex-wrap`, `grid-template-columns: repeat(auto-fill, minmax(...))`) over fixed widths. A card in a narrow desktop tile has the same constraints as a phone.
- Target phones in CSS with `:root[data-mobile] ...`; inline styles cannot hold media queries.
- Every action needs a visible control: key bindings, the palette and ⌘↩ do not exist on a phone, and neither does hover.
- Check a card at phone width (390 px) when you change its layout.

## Key bindings

```json
{ "key": "f", "context": "card:PRList && selected", "command": "prs.fix-ci", "args": { "pr": "{selected}" } }
{ "key": "ctrl-tab", "context": "card:Boards", "write": "ui.next_board", "args": { "client": "{client}" } }
```

`key` is a key with optional `ctrl-`/`alt-`/`shift-`/`cmd-` modifiers, or the mouse buttons `mouse-back` and `mouse-forward`. Exactly one of `command` (source, built-in, or shell: `palette.open`, `card.focus_next`, `card.focus_prev`, `keymap.context`), `write`, or `action` (a card's `useActions` handler, the nearest card's or `Card.name`, called with `args` and the event); `null` unbinds. Context: `card:<Name>`, `region:<name>` (a `<Region name actions>` of a card, in the stack while focus is inside it), variable names, `&&`, `||`, `!`, `>` (descendant), parentheses. Reserved variables: `size` and `focused` (the innermost card). Innermost match wins. `{var}` is the nearest card's, `{Card.var}` explicit; a missing variable or unregistered action disables the binding. In a text field, keys without cmd, ctrl or alt reach only bindings whose context names a region. Card shortcuts are actions bound in `keymap.json`, never `keydown` handlers; keys internal to one widget (arrows in a list, Escape to cancel an edit) stay in the card. `keymap.context` (cmd-shift-k) shows the stack and which binding a key hits.

## Built-ins

- Commands: `core.snapshot {source?}`, `core.restore {source, snapshot?}` (snapshots current data first), `core.notify {title, body}` (a desktop notification, skipped while the Switchboard window has focus, also pushed to other devices per the `push` setting).
- Writers: `core.rule_enable {rule}`, `core.run_finish {id, state, summary}`.
- Views: `core_runs`, `core_firings`, `core_rules`, `core_items` (rules as `core:<rule>`), `core_events` (`kind`: `write`, `error`, `slow_read`). Core views expose every row and never filter; filter on top in your own views or with equality filters.
- Queries: `core.timeline {limit}` (runs, firings and events, newest first), `core.events {kind, limit}` (newest events of a kind), `core.runs {limit}` (newest runs).

## Debugging

- `swb query core.timeline limit=50`, `core.events kind=error limit=20`, `core_events run_id=<run_id>`, `core_runs id=<run_id>`, `core_firings rule=<rule>`. Views exist only inside the running app.
- Tables: `sqlite3 -readonly data/<source>.db`. Never write databases directly.
- Command output: `data/runs/<run_id>/out` and `err`; `exit` once it ended. Spool replay errors have `trigger = 'spool'`, card runtime errors `trigger = 'card_runtime'`.

```
swb check
swb write <source.writer> [name=value ...] [< payload]   values parsing as JSON are JSON; spooled if the app is closed
swb query <view | source.query> [name=value ...]
swb search <source.index> [words ...] [field=value ...]  best hits first; "phrase", field:value, a OR b, -word
swb run start <source.command> [name=value ...]          starts a command by hand, prints its run id
swb run finish <run_id> --ok|--fail [summary]
swb run input <run_id> [text]                             one line, or stdin, to a long-running run
swb run stop <run_id>
```

## Existing sources and cards

Read `sources/` and `cards/` before adding anything; extend what is there. To show a card on the main board: `swb write ui.tile_add grid=main id=<id> component=<Card> 'props="{}"'`. The default layout is the `ui_defaults` view; `ui.reset {grid}` replaces a grid's tiles with it.

`sources/github/files/fix_failing.json` is an example rule that is off: it starts an agent that fixes and pushes to the user's PRs with failing CI or merge conflicts, spending their Claude usage. Only when the user asks for it, copy it to `sources/github/rules/` to turn it on.
