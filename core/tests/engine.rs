use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};
use switchboard_core::{Emitter, Engine, Origin};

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

const FILES: &[(&str, &str)] = &[
    (
        "modules/shell/sources/prs/schema.sql",
        "CREATE TABLE items (\n  id INTEGER PRIMARY KEY,\n  title TEXT,\n  state TEXT\n);\n",
    ),
    ("modules/shell/sources/prs/views/items.sql", "SELECT id, title, state FROM prs.items"),
    (
        "modules/shell/sources/prs/writes/upsert.sql",
        "INSERT INTO prs.items (id, title, state) VALUES (:id, :title, :state)\nON CONFLICT (id) DO UPDATE SET title = excluded.title, state = excluded.state",
    ),
    (
        "modules/shell/sources/prs/queries/search.sql",
        "SELECT id, title FROM prs.items WHERE title LIKE :text ORDER BY id",
    ),
    (
        "modules/shell/sources/board/schema.sql",
        "CREATE TABLE pins (\n  pr INTEGER PRIMARY KEY\n);\nCREATE TABLE notes (\n  id INTEGER PRIMARY KEY,\n  body TEXT\n);\n",
    ),
    (
        "modules/shell/sources/board/views/pinned.sql",
        "WITH p AS (SELECT pr FROM board.pins) SELECT i.id, i.title FROM p JOIN prs_items i ON i.id = p.pr",
    ),
    ("modules/shell/sources/board/views/notes.sql", "SELECT id, body FROM board.notes"),
    ("modules/shell/sources/board/writes/pin.sql", "INSERT OR IGNORE INTO board.pins (pr) VALUES (:pr)"),
    ("modules/shell/sources/board/writes/note.sql", "INSERT INTO board.notes (body) VALUES (:body)"),
    ("modules/shell/sources/feed/views/top.sql", "SELECT id, title FROM board_pinned"),
];

fn open() -> (tempfile::TempDir, Engine, Receiver<(String, Value)>) {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    let (tx, rx) = channel();
    let engine = Engine::open(dir.path(), Events(Mutex::new(tx))).unwrap();
    (dir, engine, rx)
}

fn card() -> Origin {
    Origin { trigger: "card".into(), run_id: None }
}

fn pushes(rx: &Receiver<(String, Value)>, wait: Duration) -> Vec<(String, Value)> {
    let deadline = Instant::now() + wait;
    let mut out = Vec::new();
    while let Ok(e) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        out.push(e);
    }
    out
}

#[test]
fn write_pushes_to_dependent_cross_source_subscription_only() {
    let (_dir, engine, rx) = open();
    let (top, rows) = engine.subscribe("feed_top", json!({})).unwrap();
    assert_eq!(rows, json!([]));
    let (notes, _) = engine.subscribe("board_notes", json!({})).unwrap();
    assert_eq!(engine.write("prs.upsert", json!({"id": 1, "title": "Fix CI", "state": "open"}), card()).unwrap(), 1);
    assert_eq!(engine.write("board.pin", json!({"pr": 1}), card()).unwrap(), 1);
    let got = pushes(&rx, Duration::from_millis(300));
    let rows: Vec<&Value> = got.iter().filter(|(e, _)| e == "rows").map(|(_, p)| p).collect();
    assert!(rows.iter().all(|p| p["id"] == top), "{rows:?}");
    assert_eq!(rows.last().unwrap()["rows"], json!([{"id": 1, "title": "Fix CI"}]));

    engine.write("prs.upsert", json!({"id": 1, "title": "Fix CI", "state": "open"}), card()).unwrap();
    engine.write("prs.upsert", json!({"id": 2, "title": "Other", "state": "open"}), card()).unwrap();
    assert!(pushes(&rx, Duration::from_millis(300)).is_empty(), "unchanged result must not be pushed");

    engine.write("prs.upsert", json!({"id": 1, "title": "Fix CI now", "state": "open"}), card()).unwrap();
    let got = pushes(&rx, Duration::from_millis(300));
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1["rows"], json!([{"id": 1, "title": "Fix CI now"}]));

    engine.write("board.note", json!({"body": "hi"}), card()).unwrap();
    let got = pushes(&rx, Duration::from_millis(300));
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1["id"], notes);
}

#[test]
fn filters_queries_shared_subscriptions_and_param_errors() {
    let (_dir, engine, rx) = open();
    for (id, state) in [(1, "open"), (2, "closed"), (3, "open")] {
        engine.write("prs.upsert", json!({"id": id, "title": format!("pr {id}"), "state": state}), card()).unwrap();
    }
    assert_eq!(
        engine.query("prs_items", json!({"state": "open", "id": 3})).unwrap(),
        json!([{"id": 3, "title": "pr 3", "state": "open"}])
    );
    assert_eq!(engine.query("prs.search", json!({"text": "pr 2"})).unwrap(), json!([{"id": 2, "title": "pr 2"}]));
    assert!(
        engine
            .query("prs_items", json!({"nope": 1}))
            .unwrap_err()
            .to_string()
            .contains("unknown param :nope (expects :id, :title, :state)")
    );
    assert!(engine.query("prs.search", json!({})).unwrap_err().to_string().contains("missing param :text"));
    assert!(
        engine.write("prs.upsert", json!({"id": 9}), card()).unwrap_err().to_string().contains("missing param :title")
    );
    assert!(engine.query("prs.upsert", json!({})).unwrap_err().to_string().contains("it is a writer"));

    let (a, _) = engine.subscribe("prs_items", json!({"state": "open"})).unwrap();
    let (b, rows) = engine.subscribe("prs_items", json!({"state": "open"})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    engine.unsubscribe(a);
    engine.write("prs.upsert", json!({"id": 2, "title": "pr 2", "state": "open"}), card()).unwrap();
    let got = pushes(&rx, Duration::from_millis(300));
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].1["id"], b);
    assert_eq!(got[0].1["rows"].as_array().unwrap().len(), 3);
}

#[test]
fn writes_and_errors_are_logged_to_events() {
    let (_dir, engine, _rx) = open();
    let run = Origin { trigger: "swb".into(), run_id: Some("r1".into()) };
    engine.write("prs.upsert", json!({"id": 1, "title": "x", "state": "open"}), run).unwrap();
    assert!(engine.write("prs.nope", json!({}), card()).is_err());
    assert!(engine.query("prs_nope", json!({})).is_err());
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut errors = loop {
        let errors = engine.query("core_events", json!({"kind": "error"})).unwrap().as_array().unwrap().clone();
        if !errors.is_empty() || Instant::now() > deadline {
            break errors;
        }
    };
    errors.sort_by_key(|e| e["id"].as_i64());
    let summary: Vec<(&str, &str)> =
        errors.iter().map(|e| (e["name"].as_str().unwrap(), e["trigger"].as_str().unwrap())).collect();
    assert_eq!(summary, [("prs.nope", "card")]);
    let writes = engine.query("core_events", json!({"kind": "write"})).unwrap();
    assert_eq!(
        (writes[0]["name"].as_str(), writes[0]["trigger"].as_str(), writes[0]["run_id"].as_str()),
        (Some("prs.upsert"), Some("swb"), Some("r1"))
    );
}

#[test]
fn editing_a_lib_file_reloads_every_card_that_imports_it() {
    let (dir, engine, rx) = open();
    write(
        dir.path(),
        &[
            ("modules/shell/cards/A.tsx", "import { n } from \"./lib/n\"\nexport default () => n\n"),
            ("modules/shell/cards/B.tsx", "import { m } from \"./lib/m\"\nexport default () => m\n"),
            ("modules/shell/cards/C.tsx", "export default () => 0\n"),
            ("modules/shell/cards/lib/m.ts", "export { n as m } from \"./n\"\n"),
            ("modules/shell/cards/lib/n.ts", "export const n = 1\n"),
        ],
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline && !engine.config()["cards"].as_array().unwrap().contains(&json!("shell/C")) {
        std::thread::sleep(Duration::from_millis(20));
    }
    pushes(&rx, Duration::from_millis(300));
    write(dir.path(), &[("modules/shell/cards/lib/n.ts", "export const n = 2\n")]);
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut cards = Vec::new();
    while Instant::now() < deadline && cards.len() < 2 {
        cards.extend(pushes(&rx, Duration::from_millis(300)).into_iter().filter(|(e, _)| e == "card").map(|(_, p)| p));
    }
    assert_eq!(cards, [json!({"name": "shell/A"}), json!({"name": "shell/B"})]);
    for card in ["shell/A", "shell/B"] {
        assert!(engine.card(card).unwrap()["shell/lib/n.ts"].as_str().unwrap().contains('2'), "{card} is stale");
    }
}

#[test]
fn broken_edit_keeps_last_good_state_and_fix_reloads() {
    let (dir, engine, rx) = open();
    engine.write("prs.upsert", json!({"id": 1, "title": "x", "state": "open"}), card()).unwrap();
    let (id, _) = engine.subscribe("prs_items", json!({})).unwrap();
    write(dir.path(), &[("modules/shell/sources/prs/views/items.sql", "SELECT id, title, state, nope FROM prs.items")]);
    let deadline = Instant::now() + Duration::from_secs(5);
    let errors = loop {
        let errors = engine.config()["errors"].clone();
        if !errors.as_array().unwrap().is_empty() || Instant::now() > deadline {
            break errors;
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let error = errors
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["path"].as_str().unwrap().starts_with("modules/shell/sources/prs/views/items.sql:"))
        .expect("error for the edited file");
    assert!(error["message"].as_str().unwrap().contains("no such column: nope"), "{errors}");
    assert_eq!(engine.query("prs_items", json!({})).unwrap(), json!([{"id": 1, "title": "x", "state": "open"}]));
    engine.write("prs.upsert", json!({"id": 2, "title": "y", "state": "open"}), card()).unwrap();

    write(
        dir.path(),
        &[
            (
                "modules/shell/sources/prs/schema.sql",
                "CREATE TABLE items (\n  id INTEGER PRIMARY KEY,\n  title TEXT,\n  state TEXT,\n  url TEXT\n);\n",
            ),
            ("modules/shell/sources/prs/views/items.sql", "SELECT id, title, state, url FROM prs.items"),
        ],
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut seen = Vec::new();
    let with_url = |(e, p): &&(String, Value)| e == "rows" && p["id"] == id && p["rows"][0].get("url").is_some();
    while Instant::now() < deadline && !seen.iter().any(|x| with_url(&x)) {
        seen.extend(pushes(&rx, Duration::from_millis(50)));
    }
    let rows = seen.iter().find(with_url).expect("rows pushed after reload");
    assert_eq!(rows.1["rows"][1], json!({"id": 2, "title": "y", "state": "open", "url": null}));
    assert!(seen.iter().any(|(e, _)| e == "config"));
}

#[test]
fn edits_wait_for_agent_turns_in_the_folder_to_end() {
    let (dir, engine, _rx) = open();
    let home = dir.path().to_str().unwrap();
    write(
        dir.path(),
        &[
            ("modules/shell/sources/agents/schema.sql", "CREATE TABLE turns (\n  cwd TEXT\n);\n"),
            ("modules/shell/sources/agents/views/editing.sql", "SELECT cwd FROM agents.turns"),
            ("modules/shell/sources/agents/writes/start.sql", "INSERT INTO agents.turns (cwd) VALUES (:cwd)"),
            ("modules/shell/sources/agents/writes/stop.sql", "DELETE FROM agents.turns"),
            ("settings.json", r#"{"editing": "agents_editing"}"#),
        ],
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while engine.write("agents.start", json!({"cwd": "/elsewhere"}), card()).is_err() {
        assert!(Instant::now() < deadline, "agents source not loaded");
        std::thread::sleep(Duration::from_millis(20));
    }
    engine.write("prs.upsert", json!({"id": 1, "title": "x", "state": "open"}), card()).unwrap();
    engine.write("agents.start", json!({"cwd": format!("{home}/modules")}), card()).unwrap();

    write(dir.path(), &[("modules/shell/sources/prs/views/items.sql", "SELECT id, title FROM prs.items")]);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(engine.query("prs_items", json!({})).unwrap(), json!([{"id": 1, "title": "x", "state": "open"}]));

    engine.write("agents.stop", json!({}), card()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while engine.query("prs_items", json!({})).unwrap() != json!([{"id": 1, "title": "x"}]) {
        assert!(Instant::now() < deadline, "the edit was not applied once the turn ended");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_slow_read_of_core_events_is_reported_once_per_slow_streak() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    let work =
        "(WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < 800000) SELECT count(*) FROM k)";
    write(
        dir.path(),
        &[(
            "modules/shell/sources/prs/views/slow.sql",
            &format!("SELECT count(*) AS n, {work} AS work FROM core_events"),
        )],
    );
    let (tx, _rx) = channel();
    let engine = Engine::open(dir.path(), Events(Mutex::new(tx))).unwrap();
    let started = Instant::now();
    engine.subscribe("prs_slow", json!({})).unwrap();
    assert!(started.elapsed() > Duration::from_millis(100), "the view must be slow for this test");
    for k in 0..3 {
        engine.write("prs.upsert", json!({"id": k, "title": "x", "state": "open"}), card()).unwrap();
    }
    std::thread::sleep(Duration::from_secs(1));
    let reported = engine.query("core_events", json!({"kind": "slow_read", "name": "prs_slow"})).unwrap();
    assert_eq!(reported.as_array().unwrap().len(), 1, "{reported}");
}

#[test]
fn writes_do_not_wait_for_slow_reads_and_pushes_end_on_the_latest_result() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    let work =
        "(WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < 800000) SELECT count(*) FROM k)";
    write(
        dir.path(),
        &[(
            "modules/shell/sources/prs/views/slow.sql",
            &format!("SELECT count(*) AS n, {work} AS work FROM prs.items"),
        )],
    );
    let (tx, rx) = channel();
    let engine = Engine::open(dir.path(), Events(Mutex::new(tx))).unwrap();
    let started = Instant::now();
    let (id, _) = engine.subscribe("prs_slow", json!({})).unwrap();
    let read = started.elapsed();
    assert!(read > Duration::from_millis(100), "the view must be slow for this test");
    let slowest = (1..=10)
        .map(|k| {
            let started = Instant::now();
            engine.write("prs.upsert", json!({"id": k, "title": "x", "state": "open"}), card()).unwrap();
            started.elapsed()
        })
        .max()
        .unwrap();
    assert!(slowest < read / 4, "a write waited {slowest:?} behind a {read:?} read");
    let last = pushes(&rx, read * 6).into_iter().rfind(|(event, p)| event == "rows" && p["id"] == id).expect("pushed");
    assert_eq!(last.1["rows"][0]["n"], 10);
}
