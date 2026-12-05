use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};
use switchboard_core::{Emitter, Engine, Mode, Origin, load};

struct Events(Mutex<Sender<(String, Value)>>);

impl Emitter for Events {
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.0.lock().unwrap().send((event.into(), payload));
    }
}

fn write(home: &Path, files: &[(&str, &str)]) {
    for (path, text) in files {
        let path = home.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

const CHATS: &str = r#"{
  "view": "chats_docs",
  "key": "{id}",
  "version": "{turns}:{projects}",
  "ref": "chats:{id}",
  "fields": {
    "title": { "type": "text", "boost": 3, "show": "full" },
    "transcript": { "type": "text" },
    "files": { "type": "path" },
    "project": { "type": "keyword" },
    "at": { "type": "date" }
  },
  "recency": { "field": "at", "half_life_days": 7 }
}"#;

const FILES: &[(&str, &str)] = &[
    (
        "modules/shell/sources/chats/schema.sql",
        "CREATE TABLE turns (\n  id TEXT NOT NULL,\n  n INTEGER NOT NULL,\n  text TEXT NOT NULL,\n  at INTEGER NOT NULL,\n  PRIMARY KEY (id, n)\n);\nCREATE TABLE titles (\n  id TEXT PRIMARY KEY,\n  title TEXT NOT NULL\n);\nCREATE TABLE files (\n  id TEXT NOT NULL,\n  path TEXT NOT NULL,\n  PRIMARY KEY (id, path)\n);\nCREATE TABLE links (\n  id TEXT PRIMARY KEY,\n  project TEXT NOT NULL\n);\n",
    ),
    (
        "modules/shell/sources/chats/views/docs.sql",
        "SELECT t.id, (SELECT title FROM chats.titles WHERE id = t.id) AS title, group_concat(t.text, char(10)) AS transcript, (SELECT json_group_array(path) FROM chats.files WHERE id = t.id) AS files, (SELECT project FROM chats.links WHERE id = t.id) AS project, coalesce((SELECT project FROM chats.links WHERE id = t.id), '') AS projects, count(*) AS turns, max(t.at) AS at FROM chats.turns t GROUP BY t.id",
    ),
    (
        "modules/shell/sources/chats/writes/turn.sql",
        "INSERT INTO chats.turns (id, n, text, at) VALUES (:id, :n, :text, :at)",
    ),
    (
        "modules/shell/sources/chats/writes/title.sql",
        "INSERT OR REPLACE INTO chats.titles (id, title) VALUES (:id, :title)",
    ),
    ("modules/shell/sources/chats/writes/file.sql", "INSERT OR IGNORE INTO chats.files (id, path) VALUES (:id, :path)"),
    (
        "modules/shell/sources/chats/writes/link.sql",
        "INSERT OR REPLACE INTO chats.links (id, project) VALUES (:id, :project)",
    ),
    ("modules/shell/sources/chats/writes/forget.sql", "DELETE FROM chats.turns WHERE id = :id"),
    ("modules/shell/sources/chats/indexes/search.json", CHATS),
];

fn open(home: &Path) -> (Engine, Receiver<(String, Value)>) {
    let (tx, rx) = channel();
    (Engine::open(home, Events(Mutex::new(tx))).unwrap(), rx)
}

fn card() -> Origin {
    Origin { trigger: "card".into(), run_id: None }
}

const DAY_MS: i64 = 86_400_000;

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn seed(engine: &Engine) {
    let now = now_ms();
    let w = |name: &str, params: Value| engine.write(name, params, card()).unwrap();
    w("chats.title", json!({"id": "a", "title": "Fix the visit sync"}));
    w(
        "chats.turn",
        json!({"id": "a", "n": 1, "text": "The visits were syncing twice for CLIN-4812", "at": now - 30 * DAY_MS}),
    );
    w("chats.file", json!({"id": "a", "path": "/repo/api.visits/src/sync_worker.py"}));
    w("chats.title", json!({"id": "b", "title": "Release notes"}));
    w("chats.turn", json!({"id": "b", "n": 1, "text": "See api.clinical#4812 before the release", "at": now}));
    w("chats.turn", json!({"id": "c", "n": 1, "text": "Unrelated chat about lunch, mentions AC000000123", "at": now}));
}

/// Searches until `done` holds, for at most 10 s, since indexes sync a second after writes pause.
fn search_until(engine: &Engine, params: Value, done: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let hits = engine.query("chats.search", params.clone()).unwrap_or(Value::Null);
        if done(&hits) || Instant::now() > deadline {
            return hits;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn keys(hits: &Value) -> Vec<&str> {
    hits.as_array().into_iter().flatten().map(|h| h["key"].as_str().unwrap()).collect()
}

#[test]
fn index_definitions_are_checked() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    let loaded = load(dir.path(), Mode::Check).unwrap();
    assert_eq!(loaded.indexes["chats.search"].params(), ["q", "limit", "project"]);

    let bad = [
        (r#"{"view": "chats_docs", "fields": {"title": {"type": "text"}}}"#, "key is required"),
        (
            r#"{"view": "chats_nope", "key": "{id}", "fields": {"title": {"type": "text"}}}"#,
            "view chats_nope does not exist",
        ),
        (r#"{"view": "chats_docs", "key": "{nope}", "fields": {"title": {"type": "text"}}}"#, "{nope} is not a column"),
        (
            r#"{"view": "chats_docs", "key": "{id}", "fields": {"title": {"type": "words"}}}"#,
            "type must be text, keyword, path or date",
        ),
        (
            r#"{"view": "chats_docs", "key": "{id}", "fields": {"title": {"type": "keyword", "boost": 2}}}"#,
            "only they take a boost",
        ),
        (
            r#"{"view": "chats_docs", "key": "{id}", "fields": {"id": {"type": "keyword"}, "title": {"type": "text"}}, "recency": {"field": "title", "half_life_days": 3}}"#,
            "recency.field must name a date field",
        ),
        (
            r#"{"view": "chats_docs", "key": "{id}", "fields": {"nope": {"type": "text"}}}"#,
            "fields.nope is not a column",
        ),
    ];
    for (json, expected) in bad {
        write(dir.path(), &[("modules/shell/sources/chats/indexes/search.json", json)]);
        let errors = load(dir.path(), Mode::Check).unwrap_err();
        assert!(errors.iter().any(|e| e.message.contains(expected)), "{expected}: {errors:?}");
    }
    write(
        dir.path(),
        &[
            ("modules/shell/sources/chats/indexes/search.json", CHATS),
            ("modules/shell/sources/chats/indexes/turn.json", CHATS),
        ],
    );
    let errors = load(dir.path(), Mode::Check).unwrap_err();
    assert!(errors.iter().any(|e| e.message.contains("already a query, writer or command")), "{errors:?}");
}

#[test]
fn searches_match_words_ids_paths_and_filters_and_follow_the_view() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    let (engine, _rx) = open(dir.path());
    seed(&engine);

    let hits = search_until(&engine, json!({"q": "4812"}), |h| keys(h).len() == 2);
    assert_eq!(keys(&hits), ["b", "a"], "both spellings of 4812 match, the recent one first: {hits}");
    assert_eq!(hits[0]["ref"], "chats:b");
    assert_eq!(hits[1]["title"], "Fix the visit sync");
    assert_eq!(hits[1]["transcript"], "The visits were syncing twice for CLIN-**4812**");
    assert!(hits[1].get("project").is_some_and(Value::is_null));

    assert_eq!(keys(&engine.query("chats.search", json!({"q": "CLIN-4812"})).unwrap()), ["a"]);
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "sync visit"})).unwrap()), ["a"], "stemmed");
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "AC000000123"})).unwrap()), ["c"]);
    assert_eq!(
        keys(&engine.query("chats.search", json!({"q": "000000123"})).unwrap()),
        Vec::<&str>::new(),
        "whole ids"
    );
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "visits sync_worker"})).unwrap()), ["a"], "paths");
    assert_eq!(
        keys(&engine.query("chats.search", json!({"q": "release lunch"})).unwrap()),
        Vec::<&str>::new(),
        "all words"
    );
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "release OR lunch"})).unwrap()).len(), 2);
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "4812 -release"})).unwrap()), ["a"], "exclusion");
    assert_eq!(keys(&engine.query("chats.search", json!({"q": "\"twice for clin\""})).unwrap()), ["a"], "phrase");
    let err = format!("{:#}", engine.query("chats.search", json!({"q": "x", "nope": 1})).unwrap_err());
    assert!(err.contains("unknown param :nope"), "{err}");

    assert_eq!(engine.query("chats.search", json!({"project": "7"})).unwrap(), json!([]));
    engine.write("chats.link", json!({"id": "a", "project": "7"}), card()).unwrap();
    let hits = search_until(&engine, json!({"project": "7"}), |h| keys(h) == ["a"]);
    assert_eq!(keys(&hits), ["a"], "a link changes the version, so the chat is indexed again: {hits}");

    engine.write("chats.forget", json!({"id": "c"}), card()).unwrap();
    let hits = search_until(&engine, json!({"q": "AC000000123"}), |h| keys(h).is_empty());
    assert_eq!(keys(&hits), Vec::<&str>::new(), "rows gone from the view are deleted");
}

#[test]
fn subscriptions_are_pushed_after_a_sync_and_indexes_survive_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    {
        let (engine, rx) = open(dir.path());
        let deadline = Instant::now() + Duration::from_secs(10);
        let id = loop {
            match engine.subscribe("chats.search", json!({"q": "lunch"})) {
                Ok((id, _)) => break id,
                Err(e) if Instant::now() < deadline => {
                    assert!(format!("{e:#}").contains("still being built"), "{e:#}");
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) => panic!("{e}"),
            }
        };
        seed(&engine);
        let deadline = Instant::now() + Duration::from_secs(10);
        let pushed = loop {
            let (event, payload) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).unwrap();
            if event == "rows" && payload["id"] == id && !payload["rows"].as_array().unwrap().is_empty() {
                break payload["rows"].clone();
            }
        };
        assert_eq!(keys(&pushed), ["c"]);
    }
    let modified =
        |p: &Path| fs::read_dir(p).unwrap().flatten().map(|e| e.metadata().unwrap().modified().unwrap()).max();
    let index_dir = dir.path().join("data/indexes/chats.search");
    let before = modified(&index_dir);
    let (engine, _rx) = open(dir.path());
    let hits = search_until(&engine, json!({"q": "lunch"}), |h| keys(h) == ["c"]);
    assert_eq!(keys(&hits), ["c"]);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(modified(&index_dir), before, "an unchanged view is not indexed again on start");
    drop(engine);

    let indexes: Vec<String> = fs::read_dir(dir.path().join("data/indexes"))
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into())
        .collect();
    assert_eq!(indexes, ["chats.search"]);
    let renamed = CHATS.replace("\"show\": \"full\"", "\"show\": \"snippet\"");
    write(dir.path(), &[("modules/shell/sources/chats/indexes/search.json", &renamed)]);
    let (engine, _rx) = open(dir.path());
    let hits = search_until(&engine, json!({"q": "release"}), |h| keys(h) == ["b"]);
    assert_eq!(hits[0]["title"], "**Release** notes", "a changed field rebuilds the index: {hits}");
}
