//! Search indexes: Tantivy mirrors of views in `data/indexes/<name>`, synced on their own thread once writes to their
//! view's tables pause (or have kept coming for `index_max_wait`), and searched by name like a query.

use super::reads::{DirtyTables, to_sql};
use super::{Event, Shared, display_text};
use crate::loader::{FieldKind, Index, Loaded, Settings, Show};
use anyhow::{Context, Result, anyhow, bail};
use rusqlite::Connection;
use rusqlite::types::{Value as SqlValue, ValueRef};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering::SeqCst;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tantivy::collector::TopDocs;
use tantivy::indexer::IndexWriterOptions;
use tantivy::query::{AllQuery, BooleanQuery, Occur, Query, QueryParser, TermQuery};
use tantivy::schema::{
    DateOptions, DateTimePrecision, Field, INDEXED, IndexRecordOption, STORED, STRING, Schema, TextFieldIndexing,
    TextOptions, Value as _,
};
use tantivy::snippet::SnippetGenerator;
use tantivy::tokenizer::{
    AsciiFoldingFilter, Language, LowerCaser, RemoveLongFilter, SimpleTokenizer, Stemmer, TextAnalyzer,
};
use tantivy::{DateTime, DocId, IndexReader, IndexWriter, ReloadPolicy, Score, SegmentReader, TantivyDocument, Term};

/// Writes to an index's view are synced once they pause this long.
const QUIET: Duration = Duration::from_secs(1);
const DEFAULT_LIMIT: u64 = 10;
const MAX_LIMIT: u64 = 100;
const SNIPPET_CHARS: usize = 300;
/// Past this many changed rows, one pass over the whole view is cheaper than reading each row by key.
const ROW_READS: usize = 200;
const TEXT_TOKENIZER: &str = "swb_text";
const PATH_TOKENIZER: &str = "swb_path";
/// Part of every index's fingerprint: bumped when tokenizers or the schema change, so existing indexes rebuild.
const FORMAT: &str = "1";
const FINGERPRINT_FILE: &str = "switchboard-fingerprint";
const KEY: &str = "_key";
const VERSION: &str = "_version";
const REF: &str = "_ref";

pub(crate) enum SyncMessage {
    /// Tables written in a commit.
    Dirty(Vec<String>),
    /// A new load: open, build or drop indexes to match it, then sync them all.
    Load,
    Stop,
}

/// The open indexes, by name. One being built for the first time is missing until it is complete; one being rebuilt
/// keeps serving its previous version.
#[derive(Default)]
pub(crate) struct Indexes {
    open: RwLock<HashMap<String, Arc<OpenIndex>>>,
}

struct OpenIndex {
    /// The definition it was built with, whose boosts and recency may since have changed.
    def: Index,
    index: tantivy::Index,
    reader: IndexReader,
    key: Field,
    version: Field,
    reference: Field,
    fields: BTreeMap<String, Field>,
    /// Key → version of every document, as of the last commit. Only the sync thread uses it.
    versions: Mutex<HashMap<String, String>>,
    duplicates_reported: Mutex<usize>,
}

pub(crate) fn index_table(name: &str) -> String {
    format!("index:{name}")
}

fn index_dir(home: &Path, name: &str) -> PathBuf {
    home.join("data/indexes").join(name)
}

fn fingerprint(def: &Index) -> String {
    format!("{FORMAT}:{}", def.fingerprint)
}

fn register_tokenizers(index: &tantivy::Index) {
    let text = TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(64))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .filter(Stemmer::new(Language::English))
        .build();
    let path = TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(128))
        .filter(LowerCaser)
        .build();
    index.tokenizers().register(TEXT_TOKENIZER, text);
    index.tokenizers().register(PATH_TOKENIZER, path);
}

fn schema(def: &Index) -> Schema {
    let mut builder = Schema::builder();
    builder.add_text_field(KEY, (STRING | STORED).set_fast("raw"));
    builder.add_text_field(VERSION, TextOptions::default().set_fast("raw"));
    builder.add_text_field(REF, STORED);
    for (name, field) in &def.fields {
        let stored = field.show != Show::None;
        let words = |tokenizer: &str| {
            let indexing = TextFieldIndexing::default()
                .set_tokenizer(tokenizer)
                .set_index_option(IndexRecordOption::WithFreqsAndPositions);
            let options = TextOptions::default().set_indexing_options(indexing);
            if stored { options.set_stored() } else { options }
        };
        match field.kind {
            FieldKind::Text => _ = builder.add_text_field(name, words(TEXT_TOKENIZER)),
            FieldKind::Path => _ = builder.add_text_field(name, words(PATH_TOKENIZER)),
            FieldKind::Keyword => _ = builder.add_text_field(name, if stored { STRING | STORED } else { STRING }),
            FieldKind::Date => {
                let options = DateOptions::from(INDEXED).set_fast().set_precision(DateTimePrecision::Seconds);
                builder.add_date_field(name, if stored { options.set_stored() } else { options });
            }
        }
    }
    builder.build()
}

impl OpenIndex {
    fn open(dir: &Path, def: &Index) -> Result<OpenIndex> {
        let index = tantivy::Index::open_in_dir(dir)?;
        OpenIndex::wrap(index, def.clone())
    }

    fn create(dir: &Path, def: &Index) -> Result<OpenIndex> {
        fs::create_dir_all(dir)?;
        let index = tantivy::Index::create_in_dir(dir, schema(def))?;
        OpenIndex::wrap(index, def.clone())
    }

    fn wrap(index: tantivy::Index, def: Index) -> Result<OpenIndex> {
        register_tokenizers(&index);
        let reader = index.reader_builder().reload_policy(ReloadPolicy::Manual).try_into()?;
        let schema = index.schema();
        let fields =
            def.fields.keys().map(|name| Ok((name.clone(), schema.get_field(name)?))).collect::<Result<_>>()?;
        let open = OpenIndex {
            key: schema.get_field(KEY)?,
            version: schema.get_field(VERSION)?,
            reference: schema.get_field(REF)?,
            fields,
            index,
            reader,
            def,
            versions: Mutex::default(),
            duplicates_reported: Mutex::new(0),
        };
        *open.versions.lock().unwrap() = open.read_versions()?;
        Ok(open)
    }

    /// The same index, with a definition whose differences do not need a rebuild.
    fn redefined(self: &Arc<Self>, def: &Index) -> OpenIndex {
        OpenIndex {
            def: def.clone(),
            index: self.index.clone(),
            reader: self.reader.clone(),
            key: self.key,
            version: self.version,
            reference: self.reference,
            fields: self.fields.clone(),
            versions: Mutex::new(std::mem::take(&mut self.versions.lock().unwrap())),
            duplicates_reported: Mutex::new(*self.duplicates_reported.lock().unwrap()),
        }
    }

    fn read_versions(&self) -> Result<HashMap<String, String>> {
        let mut versions = HashMap::new();
        let searcher = self.reader.searcher();
        for segment in searcher.segment_readers() {
            let fast = segment.fast_fields();
            let (Some(keys), Some(values)) = (fast.str(KEY)?, fast.str(VERSION)?) else { continue };
            for doc in segment.doc_ids_alive() {
                let (mut key, mut version) = (String::new(), String::new());
                if let Some(ord) = keys.term_ords(doc).next() {
                    keys.ord_to_str(ord, &mut key)?;
                }
                if let Some(ord) = values.term_ords(doc).next() {
                    values.ord_to_str(ord, &mut version)?;
                }
                versions.insert(key, version);
            }
        }
        Ok(versions)
    }

    fn writer(&self, settings: &Settings) -> Result<IndexWriter> {
        let threads = settings.index_threads.max(1) as usize;
        let budget = (settings.index_memory as usize * 1_000_000 / threads).max(15_000_000);
        let options = IndexWriterOptions::builder()
            .memory_budget_per_thread(budget)
            .num_worker_threads(threads)
            .num_merge_threads(threads)
            .build();
        Ok(self.index.writer_with_options(options)?)
    }

    fn document(&self, row: &Map<String, Value>, key: &str, version: &str) -> TantivyDocument {
        let mut doc = TantivyDocument::default();
        doc.add_text(self.key, key);
        doc.add_text(self.version, version);
        if let Some(reference) = &self.def.reference {
            doc.add_text(self.reference, render(reference, row));
        }
        for (name, field) in &self.def.fields {
            let handle = self.fields[name];
            let value = &row[name];
            if field.kind == FieldKind::Date {
                if let Some(date) = date(value) {
                    doc.add_date(handle, date);
                }
                continue;
            }
            for text in values(value) {
                doc.add_text(handle, text);
            }
        }
        doc
    }
}

/// A text value's parts: the elements of a JSON array, else the value itself.
fn values(value: &Value) -> Vec<String> {
    match value {
        Value::Null => Vec::new(),
        Value::String(s) if s.starts_with('[') => match serde_json::from_str::<Vec<Value>>(s) {
            Ok(items) => items.iter().filter(|v| !v.is_null()).map(display_text).collect(),
            Err(_) => vec![s.clone()],
        },
        v => vec![display_text(v)],
    }
}

/// Integers below 10^11 are seconds since the epoch, others milliseconds; text is ISO 8601, with or without a time.
fn date(value: &Value) -> Option<DateTime> {
    let from_number = |n: i64| {
        Some(if n.abs() < 100_000_000_000 {
            DateTime::from_timestamp_secs(n)
        } else {
            DateTime::from_timestamp_millis(n)
        })
    };
    match value {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)).and_then(from_number),
        Value::String(s) => {
            if let Ok(n) = s.parse::<i64>() {
                return from_number(n);
            }
            let utc = chrono::DateTime::parse_from_rfc3339(s).map(|d| d.timestamp_millis()).ok().or_else(|| {
                ["%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S%.f"]
                    .iter()
                    .find_map(|f| chrono::NaiveDateTime::parse_from_str(s, f).ok())
                    .or_else(|| chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?.and_hms_opt(0, 0, 0))
                    .map(|d| d.and_utc().timestamp_millis())
            })?;
            Some(DateTime::from_timestamp_millis(utc))
        }
        _ => None,
    }
}

fn render(template: &str, row: &Map<String, Value>) -> String {
    Index::template_columns(template)
        .into_iter()
        .fold(template.to_string(), |out, var| out.replace(&format!("{{{var}}}"), &display_text(&row[var])))
}

fn json_value(value: ValueRef) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => n.into(),
        ValueRef::Real(x) => x.into(),
        ValueRef::Text(t) => String::from_utf8_lossy(t).into(),
        ValueRef::Blob(b) => b.into(),
    }
}

fn select(view: &str, columns: &[&str]) -> String {
    let columns: Vec<String> = columns.iter().map(|c| format!("\"{c}\"")).collect();
    format!("SELECT {} FROM \"{view}\"", columns.join(", "))
}

/// Calls `each` with every row as a JSON object, until it returns an error.
fn each_row(
    conn: &Connection,
    sql: &str,
    binds: &[SqlValue],
    mut each: impl FnMut(Map<String, Value>) -> Result<()>,
) -> Result<()> {
    let mut statement = conn.prepare(sql)?;
    let names: Vec<String> = statement.column_names().map(String::from).collect();
    let mut rows = statement.query(rusqlite::params_from_iter(binds))?;
    while let Some(row) = rows.next()? {
        let mut object = Map::new();
        for (i, name) in names.iter().enumerate() {
            object.insert(name.clone(), json_value(row.get_ref(i)?));
        }
        each(object)?;
    }
    Ok(())
}

/// What a sync changes: documents to add (replacing any with their key), and keys to delete.
#[derive(Default)]
struct Changes {
    added: Vec<(String, String, TantivyDocument)>,
    deleted: Vec<String>,
    duplicates: usize,
}

impl Shared {
    pub(crate) fn indexes_dirty(&self, dirty: &DirtyTables) {
        if !dirty.is_empty() && !self.loaded().indexes.is_empty() {
            let _ = self.index_queue.send(SyncMessage::Dirty(dirty.keys().cloned().collect()));
        }
    }

    /// The sync thread: applies loads, then syncs each index once writes to its view's tables pause for `QUIET`, or
    /// `index_max_wait` after the first of them.
    pub(super) fn index_loop(&self, queue: &Receiver<SyncMessage>) {
        // Index → (first unsynced write, latest unsynced write).
        let mut pending: HashMap<String, (Instant, Instant)> = HashMap::new();
        loop {
            let max_wait = self.loaded().settings.index_max_wait;
            let deadline = pending.values().map(|(first, last)| (*last + QUIET).min(*first + max_wait)).min();
            let message = match deadline {
                None => queue.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some(deadline) => queue.recv_timeout(deadline.saturating_duration_since(Instant::now())),
            };
            match message {
                Ok(SyncMessage::Stop) | Err(RecvTimeoutError::Disconnected) => return,
                Ok(SyncMessage::Load) => {
                    let loaded = self.loaded();
                    self.load_indexes(&loaded);
                    pending.clear();
                    for name in loaded.indexes.keys() {
                        self.sync_logged(&loaded, name);
                    }
                }
                Ok(SyncMessage::Dirty(tables)) => {
                    let loaded = self.loaded();
                    let now = Instant::now();
                    for (name, def) in &loaded.indexes {
                        let tables_read = loaded.views.get(&def.view).map(|v| &v.tables);
                        if tables_read.is_some_and(|read| tables.iter().any(|t| read.contains(t))) {
                            pending.entry(name.clone()).and_modify(|(_, last)| *last = now).or_insert((now, now));
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    let loaded = self.loaded();
                    let now = Instant::now();
                    let due: Vec<String> = pending
                        .iter()
                        .filter(|(_, (first, last))| now >= (*last + QUIET).min(*first + max_wait))
                        .map(|(name, _)| name.clone())
                        .collect();
                    for name in due {
                        pending.remove(&name);
                        self.sync_logged(&loaded, &name);
                    }
                }
            }
            if self.stopping.load(SeqCst) {
                return;
            }
        }
    }

    /// Opens, builds or drops indexes to match the load. An index whose fingerprint changed is rebuilt next to the
    /// old one, which keeps serving searches until the new one is complete.
    fn load_indexes(&self, loaded: &Loaded) {
        let root = self.home.join("data/indexes");
        if self.folder_loaded.load(SeqCst) {
            for (name, path) in crate::sorted_entries(&root) {
                if !loaded.indexes.contains_key(&name) {
                    self.indexes.open.write().unwrap().remove(&name);
                    let _ = fs::remove_dir_all(path);
                }
            }
        }
        for (name, def) in &loaded.indexes {
            let current = self.indexes.open.read().unwrap().get(name).cloned();
            let built = match current {
                Some(open) if open.def.fingerprint == def.fingerprint => Ok(open.redefined(def)),
                Some(_) => self.build(loaded, name, def),
                None => {
                    let dir = index_dir(&self.home, name);
                    let on_disk = fs::read_to_string(dir.join(FINGERPRINT_FILE)).is_ok_and(|f| f == fingerprint(def));
                    match on_disk.then(|| OpenIndex::open(&dir, def)) {
                        Some(Ok(open)) => Ok(open),
                        Some(Err(_)) | None => self.build(loaded, name, def),
                    }
                }
            };
            match built {
                Ok(open) => _ = self.indexes.open.write().unwrap().insert(name.clone(), Arc::new(open)),
                Err(e) => self.record(Event::error("index", name, format!("{e:#}"))),
            }
        }
    }

    /// Builds the index from its view in `<dir>.next`, then moves it into place.
    fn build(&self, loaded: &Loaded, name: &str, def: &Index) -> Result<OpenIndex> {
        let dir = index_dir(&self.home, name);
        let next = self.home.join("data/indexes").join(format!("{name}.next"));
        let _ = fs::remove_dir_all(&next);
        let open = OpenIndex::create(&next, def)?;
        self.sync(loaded, name, &open).inspect_err(|_| _ = fs::remove_dir_all(&next))?;
        drop(open);
        fs::write(next.join(FINGERPRINT_FILE), fingerprint(def))?;
        let _ = fs::remove_dir_all(&dir);
        fs::rename(&next, &dir).with_context(|| format!("cannot move {} into place", next.display()))?;
        OpenIndex::open(&dir, def)
    }

    fn sync_logged(&self, loaded: &Loaded, name: &str) {
        let Some(open) = self.indexes.open.read().unwrap().get(name).cloned() else { return };
        if let Err(e) = self.sync(loaded, name, &open) {
            self.record(Event::error("index", name, format!("{e:#}")));
        }
    }

    /// Brings the index up to date with its view, commits, and refreshes the searches subscribed to it.
    fn sync(&self, loaded: &Loaded, name: &str, open: &OpenIndex) -> Result<()> {
        let changes = self.with_reader(|conn| self.changes(conn, open))??;
        {
            let mut reported = open.duplicates_reported.lock().unwrap();
            if changes.duplicates > 0 && changes.duplicates != *reported {
                let message = format!(
                    "{} rows of {} share a key with an earlier row and were skipped: key {:?} must be unique",
                    changes.duplicates, open.def.view, open.def.key
                );
                self.record(Event::error("index", name, message));
            }
            *reported = changes.duplicates;
        }
        if changes.added.is_empty() && changes.deleted.is_empty() {
            return Ok(());
        }
        let mut writer = open.writer(&loaded.settings)?;
        for key in &changes.deleted {
            writer.delete_term(Term::from_field_text(open.key, key));
        }
        let mut updated = Vec::with_capacity(changes.added.len());
        for (key, version, doc) in changes.added {
            writer.delete_term(Term::from_field_text(open.key, &key));
            writer.add_document(doc)?;
            updated.push((key, version));
        }
        writer.commit()?;
        writer.wait_merging_threads()?;
        open.reader.reload()?;
        {
            let mut versions = open.versions.lock().unwrap();
            for key in &changes.deleted {
                versions.remove(key);
            }
            versions.extend(updated);
        }
        let dirty = DirtyTables::from([(index_table(name), BTreeSet::new())]);
        self.refresh(self.refreshes_after(&dirty, &[]));
        Ok(())
    }

    /// The documents whose rows are new or changed since the last commit, and the keys whose rows are gone.
    fn changes(&self, conn: &Connection, open: &OpenIndex) -> Result<Changes> {
        let def = &open.def;
        let key_columns = Index::template_columns(&def.key);
        let mut row_columns: Vec<&str> = key_columns.clone();
        let extra =
            def.reference.iter().flat_map(|r| Index::template_columns(r)).chain(def.fields.keys().map(String::as_str));
        for column in extra {
            if !row_columns.contains(&column) {
                row_columns.push(column);
            }
        }
        let versions = open.versions.lock().unwrap();
        let mut seen = HashSet::new();
        let mut changes = Changes::default();
        let mut checked = 0usize;
        let mut stop_check = || {
            checked += 1;
            if checked.is_multiple_of(1_000) && self.stopping.load(SeqCst) {
                bail!("the app is stopping");
            }
            Ok(())
        };
        match &def.version {
            None => each_row(conn, &select(&def.view, &row_columns), &[], |row| {
                stop_check()?;
                let key = render(&def.key, &row);
                if !seen.insert(key.clone()) {
                    changes.duplicates += 1;
                    return Ok(());
                }
                let version = crate::digest(&Value::Object(row.clone()).to_string());
                if versions.get(&key) != Some(&version) {
                    let doc = open.document(&row, &key, &version);
                    changes.added.push((key, version, doc));
                }
                Ok(())
            })?,
            Some(version_template) => {
                let mut columns = key_columns.clone();
                columns
                    .extend(Index::template_columns(version_template).into_iter().filter(|c| !key_columns.contains(c)));
                // Key → (version, the key columns' values).
                let mut changed: BTreeMap<String, (String, Vec<SqlValue>)> = BTreeMap::new();
                each_row(conn, &select(&def.view, &columns), &[], |row| {
                    stop_check()?;
                    let key = render(&def.key, &row);
                    if !seen.insert(key.clone()) {
                        changes.duplicates += 1;
                        return Ok(());
                    }
                    let version = render(version_template, &row);
                    if versions.get(&key) != Some(&version) {
                        changed.insert(key, (version, key_columns.iter().map(|c| to_sql(&row[*c])).collect()));
                    }
                    Ok(())
                })?;
                let whole_view = changed.len() > ROW_READS;
                let lookups: Vec<Vec<SqlValue>> = changed.values().map(|(_, binds)| binds.clone()).collect();
                let mut add = |row: Map<String, Value>| -> Result<()> {
                    stop_check()?;
                    let key = render(&def.key, &row);
                    if let Some((version, _)) = changed.remove(&key) {
                        let doc = open.document(&row, &key, &version);
                        changes.added.push((key, version, doc));
                    }
                    Ok(())
                };
                if whole_view {
                    each_row(conn, &select(&def.view, &row_columns), &[], &mut add)?;
                } else {
                    let tests: Vec<String> = key_columns.iter().map(|c| format!("\"{c}\" IS ?")).collect();
                    let sql = format!("{} WHERE {}", select(&def.view, &row_columns), tests.join(" AND "));
                    for binds in lookups {
                        each_row(conn, &sql, &binds, &mut add)?;
                    }
                }
            }
        }
        changes.deleted = versions.keys().filter(|key| !seen.contains(*key)).cloned().collect();
        Ok(changes)
    }

    /// Searches an index: `q` in Tantivy's query syntax over its text and path fields (all words required unless
    /// joined by OR; `"…"` for phrases; `field:value`; `-word` to exclude), and exact filters on keyword fields.
    pub(super) fn search(&self, name: &str, params: &Value) -> Result<Value> {
        let open = self.indexes.open.read().unwrap().get(name).cloned();
        let open = open.ok_or_else(|| anyhow!("{name} is still being built: try again shortly"))?;
        let def = &open.def;
        let q = params.get("q").map(display_text).unwrap_or_default();
        let limit = match params.get("limit") {
            None => DEFAULT_LIMIT,
            Some(limit) => limit
                .as_u64()
                .or_else(|| limit.as_str()?.parse().ok())
                .filter(|n| (1..=MAX_LIMIT).contains(n))
                .ok_or_else(|| anyhow!("{name}: limit must be between 1 and {MAX_LIMIT}"))?,
        };
        let searched: Vec<Field> =
            def.fields.iter().filter(|(_, f)| f.kind.is_searched()).map(|(n, _)| open.fields[n]).collect();
        let mut parser = QueryParser::for_index(&open.index, searched);
        parser.set_conjunction_by_default();
        for (field_name, field) in def.fields.iter().filter(|(_, f)| f.kind.is_searched() && f.boost != 1.0) {
            parser.set_field_boost(open.fields[field_name], field.boost);
        }
        let text: Box<dyn Query> =
            if q.trim().is_empty() { Box::new(AllQuery) } else { parser.parse_query_lenient(&q).0 };
        let mut clauses = vec![(Occur::Must, text)];
        for (param, value) in params.as_object().into_iter().flatten() {
            let param: &str = param;
            if Index::PARAMS.contains(&param) {
                continue;
            }
            let term = Term::from_field_text(open.fields[param], &display_text(value));
            clauses.push((Occur::Must, Box::new(TermQuery::new(term, IndexRecordOption::Basic))));
        }
        let query: Box<dyn Query> =
            if clauses.len() == 1 { clauses.remove(0).1 } else { Box::new(BooleanQuery::new(clauses)) };

        let recency = def.recency.as_ref().map(|r| (r.field.clone(), r.half_life.as_millis() as f64, r.weight));
        let now = crate::now_ms();
        let collector = TopDocs::with_limit(limit as usize).tweak_score(move |segment: &SegmentReader| {
            let dates = recency.as_ref().and_then(|(field, half_life, weight)| {
                Some((segment.fast_fields().date(field).ok()?, *half_life, *weight))
            });
            move |doc: DocId, score: Score| match &dates {
                Some((column, half_life, weight)) => {
                    let age =
                        column.first(doc).map_or(f64::INFINITY, |d| (now - d.into_timestamp_millis()).max(0) as f64);
                    score * (1.0 + weight * (-age / half_life).exp2() as f32)
                }
                None => score,
            }
        });
        let searcher = open.reader.searcher();
        let hits = searcher.search(&*query, &collector)?;
        let mut snippets = Vec::new();
        for field_name in def.fields.iter().filter(|(_, f)| f.show == Show::Snippet).map(|(n, _)| n) {
            let mut generator = SnippetGenerator::create(&searcher, &*query, open.fields[field_name])?;
            generator.set_max_num_chars(SNIPPET_CHARS);
            snippets.push((field_name, generator));
        }
        let mut out = Vec::with_capacity(hits.len());
        for (score, address) in hits {
            let doc: TantivyDocument = searcher.doc(address)?;
            let mut hit = Map::new();
            hit.insert("key".into(), doc.get_first(open.key).and_then(|v| v.as_str()).unwrap_or_default().into());
            if def.reference.is_some() {
                hit.insert(
                    "ref".into(),
                    doc.get_first(open.reference).and_then(|v| v.as_str()).unwrap_or_default().into(),
                );
            }
            hit.insert("score".into(), ((f64::from(score) * 1000.0).round() / 1000.0).into());
            for (field_name, field) in def.fields.iter().filter(|(_, f)| f.show == Show::Full) {
                let values: Vec<Value> = doc
                    .get_all(open.fields[field_name])
                    .filter_map(|v| match field.kind {
                        FieldKind::Date => v.as_datetime().and_then(|d| {
                            chrono::DateTime::from_timestamp_millis(d.into_timestamp_millis())
                                .map(|d| d.to_rfc3339().into())
                        }),
                        _ => v.as_str().map(Value::from),
                    })
                    .collect();
                let value = match values.len() {
                    0 => Value::Null,
                    1 => values.into_iter().next().unwrap_or_default(),
                    _ => Value::Array(values),
                };
                hit.insert(field_name.clone(), value);
            }
            for (field_name, generator) in &snippets {
                let snippet = generator.snippet_from_doc(&doc);
                if snippet.is_empty() || snippet.highlighted().is_empty() {
                    continue;
                }
                let (fragment, mut marked, mut from) = (snippet.fragment(), String::new(), 0);
                for range in snippet.highlighted() {
                    marked.push_str(&fragment[from..range.start]);
                    marked.push_str(&format!("**{}**", &fragment[range.clone()]));
                    from = range.end;
                }
                marked.push_str(&fragment[from..]);
                hit.insert((*field_name).clone(), marked.trim().into());
            }
            out.push(Value::Object(hit));
        }
        Ok(Value::Array(out))
    }
}
