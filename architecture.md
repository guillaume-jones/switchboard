# Switchboard: architecture

A personal Tauri + React app for directing attention across Slack, Jira, PRs, monitoring and agents. Agents extend it by writing files to `~/.switchboard`, which the app checks and loads.

| Path             |                                                                                 |
| ---------------- | ------------------------------------------------------------------------------- |
| `core/`          | loader (incl. card compiler), engine, runner, snapshots, embedded `core` source |
| `cli/`           | `swb`                                                                           |
| `app/`           | shell (React + Vite) and the `switchboard` card module                          |
| `app/src-tauri/` | Tauri wrapper; bundles `swb` as a sidecar                                       |
| `template/`      | default folder contents                                                         |
| `.github/`       | manual release: bumps the version, builds the macOS DMG and Linux deb/rpm       |

## Principles

- Sources hold all data and logic. Cards only display.
- A source's tables are private. Its views are its public interface.
- Every write goes through the backend, as a named SQL writer.
- Rules are the only automatic trigger.
- Tables only grow. Schema changes are hidden behind views.
- The backend keeps no state outside `core` tables.
- One loader both checks and enforces. Dependencies between sources are derived from the files; between modules they are declared, and a module names only itself, what it requires and `core`.

## Folder: `~/.switchboard` (git repo, `data/` ignored)

```
settings.json            app-wide defaults and preferences
keymap.json              optional: the user's own bindings, over the modules'
modules/<module>/
  module.json            description, requires, ref_types, settings
  .origin                where the module was copied from, for swb module
  keymap.json            key → command, writer or card action
  styles.css             global styles
  rules/*.json           rules that belong to no single source
  cards/*.tsx            card components
  cards/lib/             their helpers
  sources/<name>/
    source.json          optional: snapshot, timeout and queue overrides
    schema.sql           private tables (no file = no database)
    views/*.sql          parameterless SELECTs: public, joinable, watchable
    queries/*.sql        parameterised SELECTs: callable by name, not joinable
    writes/*.sql         mutations of this source's tables
    indexes/*.json       search indexes mirroring a view
    commands/*           scripts that fetch or act
    rules/*.json         rules that belong to this source
    files/               config and helpers for its commands; committed, not loaded
data/                    <source>.db (WAL), runs/, snapshots/, trash/, spool/, indexes/, swb.sock, engine.lock
AGENTS.md                what agents need to maintain the folder
switchboard.d.ts         card API types, written by the app
```

Every part of a module and of a source is optional; any other entry is a loader error. A source without a schema is a namespace for commands, queries or cross-source views.

## Modules

A module is the unit of sharing: a folder of sources, cards, rules and fragments that can be copied between folders and kept in sync with where it came from.

```json
{
  "description": "Your GitHub pull requests, by status",
  "core": ">=0.3.0",
  "requires": { "base": "", "chat": "", "projects": "<sha>" },
  "ref_types": [
    {
      "type": "pr",
      "renderer": "PRRef",
      "label": "PRs",
      "pattern": "…",
      "view": "github_ref_details",
      "grouped": true,
      "sort": 40,
      "inherits": true
    }
  ],
  "settings": [
    { "key": "github.org", "label": "Organization", "section": "GitHub", "hint": "…", "kind": "text", "default": "" }
  ]
}
```

- **Names:** modules are `[a-z][a-z0-9-]*`, except `core`, `react`, `switchboard` and `lib`. Source names stay global: two modules defining the same source is an error. Cards are `<module>/<Card>` everywhere (`settings.json` `root`, tiles, `CardSlot`, keymap contexts and actions, ref renderers); inside a module, `<CardSlot component="Todo">` means its own card.
- **Requires:** a map of module name to the commit it was last checked against (`""` for none). Modules load in dependency order and a cycle is an error. A missing module is a warning; in `swb check`, a module whose required commit is not an ancestor of the required module's `.origin` sha is a warning. A view, query, writer, command, index, card or lib named in a module's SQL, rules, fragments or (in `swb check`) card string literals must belong to the module itself, `core`, or a module it requires. `core` is the minimum app version, checked against the binary's.
- **Imports:** `./lib/x` within a module's `cards/`, and `<module>/lib/x` for a required module's lib. Each module is its own `tsconfig` path.
- **Fragments:** `keymap.json` contexts and actions are qualified with the module's name (`card:Todo` is `card:projects/Todo`); a key bound in the same context by two modules warns, and the top-level `keymap.json` is read last, so its bindings win. `styles.css` files are concatenated in load order into the config's `styles`, warning when two modules define the same top-level class. `settings` fields are listed in `core_settings` for the template's Settings card.
- **`.origin`:** `{url, path, sha, ref}`, the repo, path and commit the module was copied from. `swb module add` copies a repo's folder in with its `.origin`. `swb module pull` three-way merges (`git merge-tree`, renames included) the upstream changes since `sha` into the module and the modules it requires from the same repo, and commits; on conflicts it leaves the files with markers, which `swb check` refuses, uncommitted. `swb module push` commits the module onto the upstream ref unless the module's folder there changed since `sha`, or publishes it elsewhere with `--to`, pinning `requires` from other repos to their `.origin` shas. `swb module list` and `diff` show local and upstream changes. A module folder holding its own `.git` is an error.

## Refs

A ref is `<type>:<id>`, e.g. `pr:https://github.com/o/r/pull/1`, `session:<uuid>`, `rule:<id>`. A module owns the types in its `ref_types`: the engine seeds `core.ref_types` from them when a type is not there yet, so `core.ref_type_set` edits survive reloads.

- `renderer` is the card `<Ref>` shows the ref with, `label` its plural name, `pattern` a regex turning pasted text into the ref (first group, else the match), `view` a view of `ref, title, status, tone, updated` for its refs (`updated` is when the ref last changed, in Unix ms, so pickers can offer recent ones first; a view that never names it gets NULL), `grouped` collapses several into one labelled chip, `sort` orders types, and `inherits` shows a linked item's refs of that type on what links it.
- `core_ref_details` is the union of every type's `view`, so hosts join it instead of another module's views, and branch on the type's fields rather than its name.

## Inside a source

```mermaid
flowchart LR
  subgraph callers["Callers"]
    CARD["Cards<br/>useQuery · mutate · run"]
    KEYS["Key bindings · palette"]
    CLI["swb write / query<br/>hooks, scripts, agents"]
  end

  subgraph src["sources/prs/"]
    direction TB
    W["writes/upsert.sql<br/>prs.upsert"]
    T[("schema.sql tables<br/>prs.items in data/prs.db")]
    V["views/items.sql<br/>prs_items"]
    Q["queries/search.sql<br/>prs.search"]
    R["rules/*.json"]
    C["commands/fetch<br/>prs.fetch"]
    W -- "writer thread,<br/>one transaction" --> T
    T --> V
    T --> Q
    V -- "result hash changed" --> R
    R -- "run" --> C
    R -- "into + args" --> W
    C -- "stdout as :payload (into)" --> W
  end

  OTHER["Other sources' SQL"] -- "reads views only" --> V
  SCHED["Scheduler (cron, per minute)"] --> R
  CARD -- "mutate" --> W
  KEYS -- "write" --> W
  CLI -- "socket, or spool<br/>when the app is closed" --> W
  CARD & KEYS -- "run" --> C
  V -- "changed rows" --> CARD
  Q --> CARD
  C -- "swb query / swb write<br/>(RUN_ID forwarded)" --> CLI
  T -. "write events, runs,<br/>firings, errors" .-> CORE[("core source")]
```

Only the source's writers write its tables, and everything else reads it through its views and queries. Commands call external systems, and read and write the source with `swb query` and `swb write`.

## Sources

| Form                                      | Meaning                     | Usable from                       |
| ----------------------------------------- | --------------------------- | --------------------------------- |
| `prs.items`                               | private table, in SQL       | only files inside `sources/prs/`  |
| `prs_items`                               | view, in SQL and `useQuery` | anywhere                          |
| `prs.search`, `prs.dismiss`, `prs.fix-ci` | query, writer, command      | cards, rules, key bindings, `swb` |

Source names are `[a-z][a-z0-9]*` (no `_`, since views are `<source>_<file>`), unique across modules.

- **Views** are one parameterless `SELECT`, registered as temp views on the engine's connections (so they exist only inside the app; `swb query` reads them from outside). They read their own source's tables and any views. Their columns are their contract. `now` is evaluated only when the view re-runs, which is after a dependent write or on a rule's schedule.
- **Queries** are parameterised `SELECT`s for what a view plus equality filters cannot express. Not joinable, not watchable by rules.
- **Writers** are one or more statements run in one savepoint, with named params, writing only their own source. Bulk input arrives as JSON in `:payload`; `:run_id` is bound to the calling run.
- **Indexes** are full-text search indexes mirroring a view (below), searched by name like a query.
- **Commands** are scripts that take IDs and look up the rest with `swb query`. They never open a database. A fetching command prints JSON and its rule's `into` writer stores it. They run with the folder as cwd, in their own process group, with the login-shell environment captured once at start, `RUN_ID`, `SWITCHBOARD_HOME`, `SOURCE_DIR`, `SWB` and `SWB_ARG_<NAME>` (args are also JSON on stdin), `swb`'s folder first on `PATH`, a timeout (setting, `source.json` or rule), and stdout and stderr in `data/runs/<run_id>/out` and `err`. Agent launches are ordinary commands: wait on `<agent> -p` and exit with its result, or detach, exit `open`, and finish later. A command listed in `source.json` `long_running` has no timeout, keeps its stdin open after the args line for `swb run input`, and does not count against `max_concurrency`: it runs until it exits or `swb run stop`, so it can hold a connection, such as an agent session, across many inputs. A command listed in `pty` runs the same way but on a pseudo-terminal, which cards attach to with `pty` (below).
- **Portability:** a source travels with its module; copying the module in and passing `swb check` installs it. Its files contain its own name, so it cannot be renamed without editing them. Rules start firing as soon as it loads.

## Indexes

`indexes/<name>.json` names a view, a `key` template, an optional `version` template, an optional `ref` template, typed fields (`text`, `path`, `keyword`, `date`, each with a `boost` and what hits `show`) and an optional `recency` boost. The view shapes the documents; the definition only says which columns are what, so any source can mirror any view.

- **Storage:** Tantivy (pinned), one directory per index in `data/indexes/<source>.<name>`, memory-mapped and read through a manually reloaded reader, so an index costs no CPU and only reclaimable page cache at rest. Indexes are derived state: they are not snapshotted, and whatever they hold is reconciled with their view on every load, so a restore needs nothing extra.
- **Sync:** one thread syncs every index. After a commit, the writer thread sends it the dirty tables; an index whose view reads one is synced once such writes pause for 1 s, or `index_max_wait` after the first, so a stream of writes never leaves it stale for long. A sync reads the key and version columns of every row (or, without `version`, every column, hashing each row), compares them with the key → version map read from the index's fast fields when it opened, reads the changed rows (by key, or in one pass past 200), deletes the keys gone from the view, and commits. A writer exists only during a sync, with `index_memory` and `index_threads`, and waits for its merges, so no indexing threads outlive it. Each commit dirties the pseudo-table `index:<name>`, which re-runs the searches subscribed to it.
- **Rebuilds:** each index stores a fingerprint of its view's SQL (and of the views it reads), key, ref, field types and shown fields, and a format version for the tokenizers. A different fingerprint builds a new index in `<dir>.next`, which replaces the old one once complete; until then the old one serves searches, and a new index answers that it is still being built. An index whose definition is gone is deleted, unless only the core source loaded.
- **Search:** a read whose name is an index takes `q`, `limit` (≤ 100) and equality filters on keyword fields. `q` is parsed leniently with every word required, over text and path fields with their boosts, filters are added as required terms, and scores are multiplied by the recency boost. Hits are `key`, `ref`, `score`, full fields and `**bold**` snippets. Tokenizers: text is split on anything not alphanumeric, lowercased, ASCII-folded and stemmed (English); paths are split and lowercased only; keywords are raw.

## Rules

```json
{ "id": "fix-failing-ci", "when": { "view": "prs_ci_failed" }, "key": "{id}@{head_sha}", "run": "prs.fix-ci", "args": { "pr": "{id}" } }
{ "id": "prs-poll", "when": { "schedule": "*/2 * * * *" }, "run": "prs.fetch", "into": "prs.upsert" }
```

- `when.view` is evaluated on load and whenever its result hash changes after a write. It fires once per new rendered key; seen keys live in `core.firings`.
- `when.schedule` is a local cron checked every minute. With a view, it re-evaluates the view; alone, it fires once per slot keyed `slot:<time>`. After sleep, only the most recent missed slot fires; a new rule starts at its next slot.
- `when.files` is a glob watched outside the folder. A matching file that changes or is deleted fires once it has been quiet for 200 ms, keyed `file:<path>@<time>`; with `when.line_contains`, once per appended complete line containing the text, keyed `file:<path>@<offset>`, at most 1 s after the file starts changing when only `line_contains` rules watch it, so a file written continuously still fires. Offsets start at each file's length when the rules load, so existing content never fires; a reload keeps them, and reads from its start a file an unchanged line rule did not see appear. A reload starts the new watcher before stopping the old one, and after a reload or an OS rescan (dropped events), every watched file longer than its offset is read, so lines whose change event was lost still fire.
- `when.system` fires on `sleep`, `wake`, `lock`, `unlock`, `online`, `offline`, `idle` and `active`, keyed `system:<event>@<time>`. `idle` means no keyboard or pointer input for `idle_after` and no app holding the display awake (video does, audio only does not); the wrapper polls it every 15 s. On Linux, sleep, wake and lock come from logind, `online`/`offline` from NetworkManager, and `idle` from Mutter on GNOME (with GNOME's idle inhibitors), or logind's idle hint elsewhere. The app observes them and calls `Engine::system_event`; core debounces `offline` by `offline_debounce` and drops the `online` that ends a brief drop. A rule takes at most one of `schedule`, `files` and `system`, and like a schedule, each occurrence re-evaluates its view or fires it once.
- `run` starts a command; `into` names a writer that receives the command's stdout as `:payload`. A rule with only `into` calls the writer with `args`: with a view this still records a run (so depth applies), while a writer rule without a view records only its firing, writes with origin `rule:<id>` and no run, and starts a new lineage.
- Schedules are the only time mechanism. The loader warns when a rule watches a `now`-dependent view without a schedule.

Limits, all computed from `core` tables:

- **Depth:** a firing caused by writes from runs takes the deepest of those runs as parent. Past `max_depth` (5) it is blocked. `RUN_ID` reaches everything a command starts, and `swb write` forwards it.
- **Rate:** a rule with `when.view` or `when.files` that has started `max_per_hour` runs in the last hour (counted in `core.runs`) is blocked and disabled until `core.rule_enable`. Schedule and system rules are bounded by their cron and the machine.
- **Concurrency:** at most `max_concurrency` rule runs are `running` (`core.notify` exempt); the rest stay `queued`.
- A blocked firing records its reason and consumes its key; retrying is manual. Runs started by hand are never limited.

## Engine

```mermaid
flowchart LR
  IN["socket · Tauri IPC · runner<br/>scheduler tick · file watcher"] -- "messages" --> WT
  WT["Writer thread<br/>drain queue → BEGIN → writer per SAVEPOINT<br/>→ start queued runs → events → COMMIT"]
  WT -- "dirty tables + run ids" --> RD["Refresh thread: re-run active reads<br/>≤ 4 read-only connections"]
  RD -- "hash changed" --> OUT["rows → cards<br/>rows → rule evaluation (back to writer thread)"]
  WT -- "spawn" --> RUN["Runner"]
  RUN -- "into write, run exit" --> WT
```

- **Write path:** one writer connection with every source DB attached and every view as a temp view. Each loop iteration drains all pending messages into one transaction (group commit), then starts queued runs, writes buffered events, commits and replies.
- **Invalidation:** when the loader prepares a view or query, SQLite's authorizer reports every base table it reads, through any depth of views; writers report the tables they write. After a commit, every active read (subscribed by a card or watched by a rule) whose tables intersect the dirty set is queued for the refresh thread, which re-runs it so the writer never waits on a read. Queued refreshes run in order, and each read runs once for everything queued while the previous pass ran, so a slow read updates less often instead of slowing writes. Only a changed result hash is pushed to cards or evaluated by rules. Granularity is per table, and a whole result is re-sent when it changes.
- **Runner:** every command runs under `swb-hold`, a small std-only binary started in its own process group, which starts the command in another, copies its stdout to `data/runs/<run_id>/out` (16 MB cap) and stderr to `err` (1 MB cap), kills its group on timeout, stops it on SIGTERM (`swb run stop`: SIGTERM to the group, SIGKILL 5 s later), and writes `exit` (code, signal, reason) last. For a long-running command, stdin is the FIFO `in`, which `swb run input` writes one line at a time. For a `pty` command, the holder starts it in its own session on a pseudo-terminal (`TERM=xterm-256color`) and serves that on a Unix socket in `XDG_RUNTIME_DIR` or `TMPDIR`, created for this user only, whose path it writes to `pty` in the run folder: each client gets the last 256 KB of output, then the live output, and sends input and resize frames; once the terminal has had no client for 30 s, the holder hangs it up (SIGHUP, run `stopped`). `Engine::pty` connects to it, waiting up to 5 s for a run that has not started. The holder keeps the run folder `flock`ed while it lives and does not depend on the engine: quitting the app leaves runs running, and the next engine adopts each `running` run by waiting on that lock, then records the exit, `into` payload and outcome line as if it had never stopped. The tick marks `running` runs with neither a holder nor a process as `unknown`, and expired `open` runs too, and trims events, runs and run folders past `retention`.
- **Reload:** file changes (debounced 100 ms; `data/`, `.git` and `switchboard.d.ts` ignored) re-run the loader. Only a clean load is swapped in: connections are rebuilt, subscriptions re-resolved, rules re-synced, and changed cards pushed for hot reload; the app swaps a card in once its new version has loaded, so it neither blanks nor drops its subscriptions. Otherwise the last good state keeps running, and errors not already reported go to `core_events`. While a row of the `editing` view (the template's `sessions_editing`: Claude sessions mid-turn) has a `cwd` inside the folder, reloads wait, and the first batch after it empties runs the one reload, so an agent's half-made edit never runs, whatever order it writes files in; `core.restore` reloads regardless. A Stop in the folder that fails `swb check` is blocked once with the errors (`files/stop`, from the Stop hook or `sessions.serve`), so the agent fixes them before finishing. A card module that fails to compile does not fail the load (only `swb check`): it is shipped as a module throwing its errors, so only cards in use surface them. A card that throws shows its error and reports it to `core_events` as `card_runtime`. A writer or view named by hand with `swb` that does not exist is only reported to the caller. If the folder fails at startup, the app runs the `core` source alone.
- **Socket:** `data/swb.sock` serves `swb`. On start, `data/spool/` is replayed in order before accepting connections.
- **Wrapper (Tauri):** one IPC command, `call`, for the shell (shared with other devices, below), and `pty_open` (output over a channel), `pty_input`, `pty_resize` and `pty_close` for terminals, `core.notify` as desktop notifications with the `sound` setting, skipped while the window has focus (clicking brings the window forward and, on macOS, calls the writer named by the optional `click` arg with the `ref` arg), the row count of the `badge` view as the dock badge on macOS or in the tray on Linux (whose menu shows or quits the app), the global `hotkey` (X11 only on Linux), and closing the window hides it. On macOS its cards can record from the microphone (`getUserMedia`; `Info.plist` and `Entitlements.plist`), once macOS has been given permission. On macOS it offers once to link `swb` into `/usr/local/bin`, which takes an admin password; declining is remembered. One instance per folder, enforced by `data/engine.lock`; on Linux, launching the app again for the same folder shows the running window instead.

## Storage

- One SQLite file per source, attached under the source's name (attach limit raised to 125 at build time). Only the engine writes.
- **`schema.sql` is additive-only:** `CREATE TABLE` and `CREATE INDEX` only. New tables and columns are applied automatically; drops, renames and column definition changes are refused; indexes may change freely. Changes to table-level constraints are not detected.
- **Reshaping** is a new table, a one-off copy writer, and views switched to it. A new source is for redesigning the public interface.
- **`@deprecated`** on a column's line or above a `CREATE TABLE` makes the loader refuse views and queries that read it.
- **Orphans:** a DB whose source folder is gone moves to `data/trash/`, deleted after 30 days.
- **Snapshots:** every minute, a database changed since its latest snapshot and older than `snapshot_interval` is copied with `VACUUM INTO`; snapshots past `snapshot_retention` (2 days) are deleted, except the latest, which is only deleted once a newer one is written. `core.restore` snapshots the current data, restores via the backup API and reloads.
- **Conventions:** provider JSON in a `raw` column; user state in its own table joined in the view; a primary key on every table.

## Core source

Embedded in the binary, written only by the engine, and the only source whose schema may drop tables.

- **`runs`:** id (a UUID, chosen by the engine or by a device that queued the run offline; order is `created_at`), command, args, state, parent, depth, rule, pid, summary, commit, timestamps.
  ```
  queued → running → success | failure | open | stopped
  queued → stopped              (swb run stop)
  open → success | failure      (swb run finish, core.run_finish, or a rule)
  running → unknown             (process gone)
  open → unknown                (open_run_expiry)
  ```
  Exit code sets the state; a last stdout line `{outcome, summary}` refines it (except for `into` runs).
- **`firings`:** rule, key (unique together), run, time, blocked reason, commit. Kept long-term except trigger occurrence keys (`slot:`, `file:`, `system:`), trimmed after 7 days. A rule without a view can set `log: false` to record neither firings (other than blocked ones) nor write events; a view rule cannot, since its firings are what remember the keys it fired.
- **`rules`:** enabled, disabled reason, last evaluated.
- **`events`:** writes that changed rows (with trigger and run), errors of every kind (`loader`, `sql`, `card_runtime`, `spool`, `runner`, …), and reads slower than 100 ms (once per active read until it runs fast again). The engine's own bookkeeping writes produce no events.
- **`ref_types`:** the ref types, seeded from modules' `ref_types` and changed with `core.ref_type_set`.
- **Views:** `core_runs`, `core_firings`, `core_rules`, `core_items` (rules as `rule:<rule>` refs), `core_events` and `core_ref_types` expose every row and never filter; consumers filter on top. Indexes cover the common filters (`kind`, `run_id`, `name`, `state`, `rule`, blocked firings). Mounting a view over a growing table re-sends the whole result after every write unless its filter keeps the result small; for recent history, cards use a query with a limit.
- **Queries** `core.timeline {limit}` (runs, firings and events, newest first) `core.events {kind, limit}` (newest events of a kind) and `core.runs {limit}` (newest runs).
- **Composed views** built by the loader from the modules: `core_ref_details` (the union of every ref type's `view`) and `core_settings` (every module's `settings` fields, with their module, label, section, hint, kind, default and position).
- **Writers** `core.rule_enable`, `core.run_finish` and `core.ref_type_set`; **commands** `core.snapshot`, `core.restore`, `core.notify`.

`attention` and the Health card are template sources and cards over these views and queries.

## Loader and `swb check`

One function takes the folder and returns a loaded configuration or diagnostics. The engine calls it on change, `swb check` and the git pre-commit hook call it directly.

- Each `schema.sql` runs in an in-memory scratch database under the authorizer; the real DB is opened read-only for the additive diff, and the plan is applied only after the whole folder passes.
- Every SQL file is prepared on a connection with the scratch DBs attached. A second pass replaces each view with an empty table of the same columns, so each reported table access belongs to the statement itself. This pass detects reads of other sources' tables, writes outside the source and reads of deprecated columns.
- It also checks: `module.json` fields, requires (cycles, missing modules, outdated commits), that each module names only what it may (above), duplicate sources, settings keys and ref types, conflict markers, read-only views and queries, no parameters in views, no `SELECT *`, no `ATTACH`/`PRAGMA`/DDL/transactions/introspection table functions; rule references and that template variables are view columns; key binding targets; `source.json` and `settings.json` fields.
- Cards and `cards/lib/` are compiled in-process with oxc (TypeScript, JSX) into whitespace-minified modules held in memory, with imports restricted to `react`, `react/jsx-runtime`, `switchboard`, the module's own `cards/lib/` and required modules' `<module>/lib/`. A `.ts` or `.tsx` module using a value it never declares fails `swb check`, unless the name is an ES2023 or DOM global (`core/src/loader/globals.txt`, from `make globals`), minus window properties easily mistaken for a missing prop or variable (`name`, `open`, `innerHeight`…), which need `window.`; on reload it only warns and the module still ships. Each card is the hashes of the modules it imports, directly or not, and each module's code is held once by its hash. On reload, a module is recompiled only when its text, or what its imports resolve to, changed since the previous load.
- Warnings: unused views and queries, a missing root card, `now` views watched without a schedule.

## `swb` CLI

Talks to the app over `data/swb.sock`.

- `swb write <source.writer> [name=value ...] [< payload]`: spooled to `data/spool/` if the app is closed; at-least-once.
- `swb query <view | source.query | source.index> [name=value ...]`
- `swb search <source.index> [words ...] [field=value ...]`: the words are `q`.
- `swb run start <source.command> [name=value ...]`: prints the run id; started from a command, the run is its child.
- `swb run finish <run_id> --ok|--fail [summary]`
- `swb run input <run_id> [text]`: one line, or stdin, to a long-running run.
- `swb run stop <run_id>`
- `swb check`
- `swb module list|add|diff|pull|push`: modules and their upstreams (above).
- `swb init [<git url> [--copy | -c]] [--force | -f]`: replaces the folder with a clone of the URL that keeps it as `origin` (to pull the template's updates; it ignores `data/` and `switchboard.d.ts` through `.git/info/exclude`), a new repository with the URL's files given `--copy`, or the built-in template without a URL, which is also how the app creates a missing folder. The built-in template's modules get an `.origin` pointing at `template/modules/<name>` in Switchboard's repo, at the commit the binary was built from. The new folder is built next to the old one and swapped in once complete. Without `--force`, only a missing folder or one still at its first commit with no changes; never while the app holds `data/engine.lock`.

## Front end

The shell renders one root card. All layout is cards rendering cards.

- **Shell owns:** `<CardSlot>`, the palette (cmd-shift-p: shell commands, commands and writers), keymap and context stack, focus, and an error boundary whose root instance offers "revert last commit".
- **`<CardSlot component props size id>`** is the only way cards compose. Each slot has its own error boundary and context frame. Nesting is capped at `depth_cap`.
- **`<Ref ref context label size>`** renders a ref with its type's `renderer` card, given `{ref, context, label}`, or as text.
- **Styles:** the modules' `styles.css`, concatenated, in one `<style>` element.
- **Card API** (`switchboard` module, provided at runtime like React): `useQuery` on a view (with equality filters), a query or an index, `mutate`, `run`, `useExpose`, `useActions`, `Region`, `useCards` (qualified card names from the config), `useConnection` (`online`, `reconnecting` or `offline` with the last contact's time; always `online` on the desktop). Identical subscriptions are shared. The app writes `switchboard.d.ts` on start.
- Cards are fetched over IPC as compiled module bundles and evaluated in the webview (with `//# sourceURL=modules/<module>/cards/<file>` for stack traces); each card gets its own instance of the helpers it imports. The config is published once the root card has loaded; the other cards then load in the background.
- **State:** navigation and layout are data in the template's `ui` source; other per-slot state is in local storage keyed by the slot id.
- **Undo:** `git revert` for the folder, `core.restore` for data.

## Other devices

With `remote` set when the app starts, the wrapper runs `tailscale up` if Tailscale is logged in but stopped, serves the shell on a local port and runs `tailscale serve --bg --https=<remote>` to it, so the board opens at `https://<device>.<tailnet>.ts.net:<remote>` on your other devices (installed on a phone as a home-screen web app). If Tailscale is not ready, it retries every 60 s. Everything still executes on the desktop.

- **Server** (`app/src-tauri/src/remote.rs`): `GET /*` serves the built shell, `POST /api/<command>` runs the same `call` as IPC with trigger `remote`, `GET /api/pty/<run_id>` is a websocket to a `pty` run's terminal (binary output; JSON text `{"input"}` or `{"resize": [cols, rows]}`), and `GET /api/events` is a server-sent event stream per client carrying `hello` (its client id), `rows` (only for that client's subscriptions, with their digest), `config`, `card`, and a `ping` every 10 s while idle. A client's subscriptions end with its stream. `POST /api/resync` takes the digests of the device's cached config and cards and the subscriptions to open (each with its cached rows' digest), and the hashes of the card code it holds, and returns the config and cards whose digest differs, the code of every card's modules it does not hold, and every subscription's id and digest, with its rows unless they match. It also closes the device's previous client. `POST /api/log` appends a device's reconnect timings to `data/remote.log`. The shell and `/api/<command>` replies are brotli-compressed; the event stream and terminals are not.
- **Access:** a request must carry the `Tailscale-User-Login` of the desktop's own user (set by `tailscale serve`, which strips it from incoming requests), the `ts.net` host, and for `/api/` no cross-site `Origin` or `Sec-Fetch-Site`. The port listens on `127.0.0.1` only. No token: Tailscale is the pairing.
- **Cache:** the config, cards and rows are kept in IndexedDB with their digests, rows keyed like subscriptions (`name + JSON(params)`), and cards' code once by hash, read into memory once however many cards share it. Every read answers from the cache at once, with an "as of" time. Writes to it are batched once a second and when the app is hidden, so rows pushed often are written at most once a second. The transaction that stores a resync's cards and code also drops the cards no longer in the config and the code no cached card uses, so a cached card never lacks its code. Reads with nothing cached wait for the first resync; a subscription never seen before stays loading until then.
- **Stream:** read with `fetch` rather than `EventSource`, so the app alone decides when to retry. While visible without a live stream, one is opened at once, then another alongside every `connect_timeout` until one says hello (or 1 s after one is refused outright, as while the VPN is down): attempts are never cut short, since a slow connection may still succeed, while one made before the network was up can hang for good, so past three the oldest gives way. The first hello wins and the other attempts are aborted. A stream is replaced when a request fails, when it ends, when it has been silent for 15 s (missed pings), and alongside the live one when the app returns to the foreground after `connect_timeout`, comes back online, or finds its timers were suspended. Cards read the state through `useConnection`: `reconnecting` until a stream has caught up, `offline` after `reconnect_timeout` without one (counted from the loss, or from returning to the foreground) or when the device reports no network. A service worker keeps the shell itself: fetched from the desktop when it answers within 3 s, else from the cache.
- **Outbox:** `mutate` and `run` made offline are queued in IndexedDB and sent in order when the stream reconnects or the app returns to the foreground. Writes never expire and are at-least-once, like the spool. Runs carry an id chosen on the device, so sending one twice starts it once, and are dropped after `queue_run_expiry` (or `source.json` `queue_expiry`; `0` refuses to queue). Failed and expired items are recorded on the desktop as errors, then removed from the device.
- **Resync:** a new stream is a new client. Once it says hello, the outbox is sent and one resync opens every subscription again and fetches what changed. Subscriptions opened later, and `config` and `card` events, are batched into the next resync. Everything a resync changed is applied in one render once its new cards have loaded: unchanged cards keep their state, and rows pushed meanwhile wait for it. Subscription ids given to cards stay the same across streams.
- **Push:** an installed app asks once, in a toast, to enable notifications, and sends its `PushManager` subscription to the desktop, which keeps it and its VAPID key pair in `data/push.json` (wrapper state that no card or rule reads). `core.notify` always shows the desktop notification, and is also pushed (`web-push-native`) when `push` allows: `always`, `locked` (screen locked), `idle` (locked or idle as above, checked when the notification fires), or `off`. Tapping it opens the app. A subscription the push service reports gone is dropped.

## Keymap

- The context stack is the chain of focused card frames, e.g. `card:shell/Root > card:shell/Boards > card:base/Grid > card:github/PRs`. Each module's `keymap.json` is qualified with its name (above). A `Region` of a card joins the stack as `region:<name>` while focus is inside it. `size` and `focused` (the innermost card) are reserved variables; others come from `useExpose`, and actions from `useActions` or a region's `actions`.
- Bindings target a command, a writer or a card action (resolved like a variable, from the matched frame outwards), with predicates `&&`, `||`, `!`, `>` and parentheses. The innermost match wins, `null` unbinds, a missing variable disables the binding (greyed in the palette), and variables are read at keypress.
- In a text field, keys without cmd, ctrl or alt reach only bindings whose context names a region, so typing never fires a binding by accident.
- `keymap.context` shows the active stack and which binding a key hits.

## Default template

When the folder is missing, the app creates it as `swb init` does without a URL: `template/` with a `.gitignore` for `data/`, `git init`, the pre-commit hook, `core.hooksPath` set to `.githooks` (whose `pre-commit` formats staged files with oxfmt when `npx` is available, then runs the app's hook) and a first commit, built next to the folder and moved in once complete. Remote access is off. The template is a set of modules: ordinary files that can be edited or replaced, and pulled from upstream with `swb module pull`.

| Module     | Requires                   | Sources                       | Cards                                                                                   | Ref types         |
| ---------- | -------------------------- | ----------------------------- | --------------------------------------------------------------------------------------- | ----------------- |
| `base`     |                            | `ui`, `config`, `attention`   | `Grid`, `Settings`, `UrlRef`; shared libs and styles                                    | `url`             |
| `term`     | base                       | `term`                        | `Terminal`                                                                              |                   |
| `docs`     | base                       | `docs`                        | doc and Mermaid libs                                                                    |                   |
| `chat`     | base, docs, term           | `sessions`, `claude`, `voice` | `Transcript`, `SessionRef`                                                              | `session`         |
| `projects` | base, chat, docs           | `workstreams`                 | `Todo`, `Project`, `ProjectLinks`, `ProjectFiles`, `ProjectDoc`, `ItemRef`, `ChatLinks` | `project`, `todo` |
| `github`   | base, chat, projects       | `github`                      | `PRs`, `PRRef`                                                                          | `pr`              |
| `shell`    | base, chat, projects, term | `shell`                       | `Root`, `Boards`, `Health`                                                              |                   |

`base` names no other module, so the generic pieces stay generic: a module adds to them through data, like ref types, settings fields and default tiles, rather than `base` knowing about it. `shell` is the one place that ties modules together.

- **`sessions`:** every Claude Code session whose settings include `modules/chat/sources/sessions/files/claude-hooks.json` reports to `sessions.items` through `files/hook`, except those Switchboard holds, whose `sessions.serve` reports the same events from Claude's output, and only those that change their status: status (`working`, `needs_permission`, `needs_input`, `ready`, `errored`, `ended`), the host app (`__CFBundleIdentifier`, else `TERM_PROGRAM`), the entrypoint, and the last prompt and assistant message. `sessions.agents` mirrors `claude agents --json --all` (background sessions and interactive ones still open), refreshed by `sessions.sync` every minute, which only settles liveness, kinds and names: `sessions_items` merges both, preferring the hooks' status while a session is live. No hook fires on an interrupt, so the `sessions-interrupted` rule watches transcripts (`when.files` with `line_contains`) for Claude's interrupt marker and sets the session back to `ready`. The `PermissionRequest` hook (`files/decide`) records the pending decision and waits on the FIFO `data/decisions/<session>`, into which `sessions.answer` (rule `sessions-answer` on `sessions_answered`) writes the answer given with `sessions.decide`; an answer given in the session's own UI first wins, and the hook, checking every 5 s, then exits without one. A held session asks `sessions.serve` instead (`--permission-prompt-tool stdio`), which records the decision the same way and holds that FIFO itself, so it is answered the same way. Pending decisions raise attention items (`sessions-pending`, level 2, titled by folder) that `sessions-resolved` clears once answered. Switchboard holds its own sessions with `sessions.serve`, a long-running command (`source.json` `long_running`) running `claude -p` with stream-json input and output: each `swb run input` line is a message, or an interrupt, so sending to a held session takes a write to a FIFO instead of starting Claude, a message sent while Claude works is folded into that turn, and stopping a turn keeps the process. It exits after 15 minutes idle, and a session is resumed the same way on its next message. `sessions_served` lists the held sessions from `core_runs`; `sessions_items` shows them as `background` sessions with host `switchboard`. `sessions.start {prompt, cwd?, model?, attachments?, disallowed?}` starts one (`opus` unless `model` says otherwise) and succeeds once Claude reports its id. `sessions.send {session, text, attachments?, interject?}` writes to a held session, pokes a session another app runs, and otherwise resumes the session under `sessions.serve`, after stopping its `claude --bg` process if it still has one. `sessions.poke {session, text, attachments?, interject?}` writes the message to the session's messaging socket directly (Claude shows it as coming from another session, on the user's behalf). `sessions.stop {session}` interrupts a held session's turn, or `claude stop`s a background one. Attachments are staged with `sessions.attach`, saved by `files/attach` under `data/attachments/`, deleted after 30 days by `sessions.prune-attachments`. `sessions.preview` stages a local image for cards. `sessions.open {session}` stops holding a held session and resumes it in a new terminal, attaches background sessions in one, shows Zed sessions in Zed's agent panel (Zed cannot open a given thread), and otherwise resumes them with `sessions.launch {prompt?, cwd?, session?, attach?}` in the terminal from settings. `sessions.transcript {session}` loads a transcript on demand into `sessions.messages` (one row per user or assistant message, tool calls and results cut to 600 characters, images shown as `[image]`, thinking dropped); the `sessions-transcripts` rule (`line_contains` on every transcript line, `log: false`) then adds lines appended to transcripts opened once (`sessions_transcripts`). Subagents' transcripts and metadata are tracked the same way (`sessions-subagent-lines`, `sessions-subagent-meta`). A watched session (`sessions.watch`; chats started from Switchboard are from the start) raises `core.notify` after every turn (`sessions-finished`), and `sessions.expire` drops decisions nothing waits for any more. Cards read the latest messages through the `sessions.transcript {session, limit}` query. Every chat is also searchable through the `sessions.chats` index over `sessions_search_chats`: `search_add` keeps each prompt and reply's text (`search_texts`) and the files Write and Edit calls touched (`search_files`) from every transcript line, `sessions.search-bash` adds the files Bash calls wrote, moved, deleted or formatted once a minute while any are pending, and `sessions.search-backfill` feeds existing transcripts through the same writer. Other modules add what a chat is linked to (titles of to-dos and projects, say) through `sessions.linked_set {session, refs, titles}`, which the index carries as `item_titles` and, as the id part of each ref, the `items` filter. Setting `sessions.backends` adds backends, one per line (`<name> <label> <command> [<model it can't run>...]`): a command run in place of `claude`, chosen per chat in the new chat box and kept with the session (`backend`), which `sessions.launch` exports as `SWB_BACKEND` for the hook to record.
- **`attention`:** items with one open per ref and an optional title; `raise`, `clear`, `snooze`, `wake`. Rules wake due snoozes every minute, `core.notify` for items of level ≥ 2 when raised and each time they wake from a snooze (up to 60 per hour), and raise blocked firings.
- **`ui`:** boards, grid tiles, the current board per client (`desktop`, `mobile`) and its back/forward history (`ui.back`, `ui.forward`). `ui.show {client, id, title, component, props}` opens a board, creating it if needed. Modules place their default tiles by rule into `ui.tiles_place {grid, tiles}`, which records them in `ui_defaults` and adds each to the grid once; `ui.reset` restores them. Message drafts are `ui.drafts`, per client. `ui.open` opens links for the desktop webview, `ui.reveal` opens a local file or folder in its default app, refusing apps and executables, and `ui.restart` reopens the app.
- **`config`:** values the user edits in the Settings card, over `core_settings`, set with `config.set`.
- **`workstreams`:** to-dos in lists (`default`, shown as Now, `later` and `blocked`, both of which `workstreams-due-later` moves back to Now once due, and `projects`, whose items are projects with an optional `folder` new chats start in and an optional `notes_file`), and links tying an item to any ref: chats, projects, PRs or URLs. Its default tiles place `Todo` on `main`, `ChatLinks` in every chat's header (grid `chat`), `SuggestItem` in the new chat box (grid `new-chat`: when the new chat's links or message name a ref a to-do links, it adds that to-do to the chat's links, unquoted), and `Todo`, `ProjectFiles` and `ProjectLinks` on each project's grid (`project:<id>`). `workstreams-chat-contexts` links a chat started from a project or to-do to it, and `workstreams-chat-linked` mirrors each chat's to-dos and projects into `sessions.linked_set`, so the chats index finds a chat by their titles. Automations that track an external ref (a ticket, say) keep to-dos with generic writers: `workstreams.add_for {list, title, ref, label}` adds a to-do on top of `list` made for `ref` (`made_for`) and linked to it, unless an item already links `ref`; `set_list {id, list}` moves one to the top of another list; `reopen {id, list}` reopens a done one there; `set_done {id, done}`; `ref_moved {ref, to}` follows a renamed ref; `ref_gone {ref}` deletes the open to-dos made for a deleted ref that hold no notes, chats or other ref of its type, and its links. A to-do made or reopened this way is marked new (`is_new`) until opened (`workstreams.seen`), moved or done. Linking a ref to an open item absorbs the open to-do made for it: its notes, due date and links move over, and it is kept done in list `merged`. Settings: `workstreams.default_cwd` (where a to-do's new chat starts outside a project with a folder) and `workstreams.sidebar_lists` (lists whose open items' chats get a sidebar section, read by `Boards` through `workstreams_list_chats`).
- **`github`:** your PRs, fetched with `gh` by `github.scan` every 5 minutes. `github_prs` gives each a status: `needs_action` (failing CI, conflicts, changes requested or new comments), `ready` (otherwise approved, auto-merging or queued), `awaiting_review`, `draft`, `merged` or `closed`. A PR's checkout is found among the folders of chats and projects. `github.open-repos` switches each repo's primary checkout to the project's latest open PR, and the project's folder to its default branch, and opens them in Zed. Settings `github.clone_roots` (more folders to find clones in), `github.worktrees_dir` (where `github.checkout {repo, number, branch?, draft?}` makes worktrees, and `github.prune-worktrees` removes those of merged or closed PRs every hour) and `github.ignored_checks` (globs of checks whose failure doesn't count). `github.merge {url}` squash-merges, `github.update-branch {repo, number, head_sha}` merges the base branch in. A PR is `agent_active` while a recent Claude transcript mentions it. Other modules record where a PR was posted for review with `github.posts_upsert` (`[{url, ref, label, posted_at}]`), shown on the PR with how long it has waited. Its default tiles add `PRs` to `main` and to each project's grid, and `OpenRepos` to every project's header (grid `project-header`). `files/fix_failing.json` (fix failing CI and conflicts, skipping PRs an agent is on) and `files/update_behind.json` (update approved PRs that are behind) are example rules, off until copied into a module's `rules/`.
- **`docs`:** Markdown, HTML and .txt files for previews: `docs.watch`, a `pty` command, restages one while a card shows it, and `docs.save` saves edits to .txt files.
- **`claude`:** weekly usage, read from `claude -p /usage` every hour.
- **`voice`:** local dictation on Macs with Apple silicon: `voice.listen` transcribes, sandboxed without network, with what `voice.install` downloads once the user accepts.
- **`term`:** tmux sessions (`term.open`, `term.close`, synced by `term.list` every minute and by tmux hooks), shown by attaching to them with `term.attach`, a `pty` command. `term.release` ends a chat's idle terminal when the chat is archived.
- **Cards:** `shell/Root` (shows a connection bar while not online, and on a phone-sized touch screen sets `data-mobile` on `<html>` and shows boards for the `mobile` client), `shell/Boards` (a sidebar of dashboards, projects, chats (recent, then archived; those of open items in the lists of `workstreams.sidebar_lists` in a section per list) and terminals, filtered by a search box, each section with a new-item button, and `Health` at its foot, next to the current board; on `mobile` a drawer opened by a swipe from the left edge, and boards get `layout: "list"`), `base/Grid` (24-column grid of tiles: drag, resize from the corner grip, add from a filtered card picker (`useCards`), a `<Name>Header` card in a tile's bar when one exists, and a Restore default cards button while the grid lacks any card from `ui_defaults`, which calls `ui.reset`; with `layout: "list"`, its tiles stacked in reading order, with add and remove but no moving), `shell/Health` (weekly usage, and open attention items, disabled rules, runs in an unknown state and recent errors in a modal; Clear all hides errors up to the newest one through `attention.clear_errors`), `chat/Transcript` (a session's messages as markdown with tool calls paired with their results, its pending decision, the tiles of grid `chat` in its header, and a message box with attachments, slash-command completion, dictation, model choice and queued follow-ups, beside preview tabs of files and the chat's terminal, which replace it on phones; without a session, a new chat that starts one with `sessions.start`, shows the tiles of grid `new-chat` (given its drafts' prefix, `scope`), and records the refs it was started from with `sessions.context_add`, quoting in its first message those with text), `projects/Todo` (to-dos in Now, Later and Blocked sections, dragged to reorder or move between them, with due dates, notes, links and a new chat per to-do), `github/PRs` (your open PRs by status, and those recently merged), `projects/Project` (a project's header, with the tiles of grid `project-header`, and its own grid, `project:<id>`), `projects/ProjectLinks` (the project's links by type), `projects/ProjectFiles` (the project's scratch folder) and `projects/ProjectDoc` (one of its documents, pinned to the board), `term/Terminal` (a tmux session through xterm.js, vendored in `term`'s lib, on a `term.attach` run it reuses across remounts). Markdown uses `marked`, vendored in `base`'s lib behind `base/lib/markdown`, which shows raw HTML as text, local images as chips and keeps only http(s) and mailto links, since card HTML runs in the webview that can start commands. HTML previews run in an iframe sandboxed to an opaque origin: their scripts can use the network but not reach the app. Icons are GitHub's octicons, vendored in `base`'s lib. Shared styles are `base`'s `styles.css`. `badge` is `attention_open`. No seed data.

## Deferred

- Generated TypeScript types for views and queries; typechecking cards in the loader.
- Dropping deprecated, unreferenced columns and tables.
- `swb import <path | git url>` registering rules as disabled.
- Vector search alongside indexes, with embeddings computed outside the app.
- npm packages in cards.
