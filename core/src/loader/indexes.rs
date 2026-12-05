//! `indexes/*.json`: search indexes mirroring a view, kept in sync by the engine and searched like a query.

use super::modules::Naming;
use super::{Diagnostics, Select, SourceFiles, template_vars};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldKind {
    /// Words, lowercased, ASCII-folded and stemmed (English); split on anything that is not a letter or digit, so
    /// `4812` matches `CLIN-4812` and `api.clinical#4812`.
    Text,
    /// The whole value, exactly: matched by `field:value` and filters.
    Keyword,
    /// Split like text but neither stemmed nor folded, so `visits` matches `api.visits/src/main.py`.
    Path,
    /// Seconds or milliseconds since the epoch, or ISO 8601 text; for ranges, recency and display.
    Date,
}

impl FieldKind {
    const NAMES: [(&str, FieldKind); 4] = [
        ("text", FieldKind::Text),
        ("keyword", FieldKind::Keyword),
        ("path", FieldKind::Path),
        ("date", FieldKind::Date),
    ];

    pub fn as_str(self) -> &'static str {
        Self::NAMES.iter().find(|(_, k)| *k == self).map_or("", |(n, _)| n)
    }

    /// Searched by words in `q` without naming the field.
    pub fn is_searched(self) -> bool {
        matches!(self, FieldKind::Text | FieldKind::Path)
    }
}

/// What a hit returns of a field.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Show {
    Full,
    /// The passages that matched, with matches in `**bold**`; omitted when nothing in the field matched.
    Snippet,
    /// Nothing, and the value is not stored.
    None,
}

impl Show {
    pub fn as_str(self) -> &'static str {
        match self {
            Show::Full => "full",
            Show::Snippet => "snippet",
            Show::None => "none",
        }
    }
}

#[derive(Clone, Debug)]
pub struct IndexField {
    pub kind: FieldKind,
    pub boost: f32,
    pub show: Show,
}

/// Multiplies scores by `1 + weight × 2^(-age / half_life)`, so a document from today ranks up to `1 + weight` times
/// higher than an old one with the same match.
#[derive(Clone, Debug)]
pub struct Recency {
    pub field: String,
    pub half_life: Duration,
    pub weight: f32,
}

#[derive(Clone, Debug)]
pub struct Index {
    pub source: String,
    pub path: String,
    pub view: String,
    /// `{column}` template naming each row's document.
    pub key: String,
    /// `{column}` template that changes whenever the row's indexed values do; without it, rows are compared whole.
    pub version: Option<String>,
    /// `{column}` template of the ref a hit returns, e.g. `sessions:{id}`.
    pub reference: Option<String>,
    /// By view column.
    pub fields: BTreeMap<String, IndexField>,
    pub recency: Option<Recency>,
    /// The view and its key, its fields' types and the SQL of every view it reads: a change rebuilds the index.
    pub fingerprint: String,
}

impl Index {
    /// The view columns a template or field needs, in order.
    pub fn template_columns(template: &str) -> Vec<&str> {
        let mut out: Vec<&str> = Vec::new();
        for var in template_vars(template) {
            if !out.contains(&var) {
                out.push(var);
            }
        }
        out
    }

    /// Search parameters besides the filters on keyword fields.
    pub const PARAMS: [&str; 2] = ["q", "limit"];

    /// Every parameter a search takes.
    pub fn params(&self) -> Vec<String> {
        let filters = self.fields.iter().filter(|(_, f)| f.kind == FieldKind::Keyword).map(|(name, _)| name.clone());
        Self::PARAMS.iter().map(|p| p.to_string()).chain(filters).collect()
    }
}

const FIELDS: [&str; 6] = ["view", "key", "version", "ref", "fields", "recency"];
const FIELD_FIELDS: [&str; 3] = ["type", "boost", "show"];
const RECENCY_FIELDS: [&str; 3] = ["field", "half_life_days", "weight"];
/// Names a hit or a search already uses.
const RESERVED: [&str; 5] = ["key", "ref", "score", "q", "limit"];

pub(super) fn check(
    sources: &[SourceFiles],
    views: &BTreeMap<String, Select>,
    taken: &BTreeSet<&str>,
    naming: &Naming,
    diags: &mut Diagnostics,
) -> BTreeMap<String, Index> {
    let mut indexes = BTreeMap::new();
    for SourceFiles { name: source, module, dir, files } in sources {
        for (rel, text) in files.iter().filter(|(rel, _)| rel.starts_with("indexes/")) {
            let path = format!("{dir}/{rel}");
            let stem = rel.strip_prefix("indexes/").and_then(|f| f.strip_suffix(".json")).filter(|s| {
                !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
            });
            let Some(stem) = stem else {
                diags.error(path, "index file names must be lowercase snake_case and end in .json");
                continue;
            };
            let name = format!("{source}.{stem}");
            if taken.contains(name.as_str()) {
                diags
                    .error(&path, format!("{name} is already a query, writer or command: give the index another name"));
                continue;
            }
            let json = diags.parse_json(&path, text);
            if json.is_null() {
                continue;
            }
            let mut problems = Vec::new();
            if let Some(problem) = json.get("view").and_then(Value::as_str).and_then(|v| naming.problem(module, v)) {
                problems.push(problem);
            }
            if let Some(index) = parse(source, &path, &json, views, &mut problems) {
                indexes.insert(name, index);
            }
            for problem in problems {
                diags.error(&path, problem);
            }
        }
    }
    indexes
}

fn parse(
    source: &str,
    path: &str,
    json: &Value,
    views: &BTreeMap<String, Select>,
    problems: &mut Vec<String>,
) -> Option<Index> {
    let Some(object) = json.as_object() else {
        problems.push("an index must be a JSON object".into());
        return None;
    };
    for key in object.keys().filter(|k| !FIELDS.contains(&k.as_str())) {
        problems.push(format!("unknown field {key} (expected {})", FIELDS.join(", ")));
    }
    let text = |key: &str, problems: &mut Vec<String>| match object.get(key) {
        None => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => {
            problems.push(format!("{key} must be a string"));
            None
        }
    };
    let view_name = text("view", problems);
    let key = text("key", problems);
    let version = text("version", problems);
    let reference = text("ref", problems);
    let view = match &view_name {
        None => {
            problems.push("view is required: the view whose rows the index mirrors".into());
            None
        }
        Some(v) => views.get(v).or_else(|| {
            problems.push(format!("view {v} does not exist"));
            None
        }),
    };
    let columns: Vec<&str> = view.map(|v| v.columns.iter().map(String::as_str).collect()).unwrap_or_default();
    let check_template = |field: &str, template: &Option<String>, problems: &mut Vec<String>| {
        let Some(template) = template else { return };
        let vars = Index::template_columns(template);
        if vars.is_empty() && field != "ref" {
            problems.push(format!("{field} must use at least one column, like \"{{id}}\""));
        }
        for var in vars.into_iter().filter(|v| view.is_some() && !columns.contains(v)) {
            problems.push(format!(
                "{field}: {{{var}}} is not a column of {} (columns: {})",
                view_name.as_deref().unwrap_or_default(),
                columns.join(", ")
            ));
        }
    };
    if key.is_none() {
        problems.push("key is required: a {column} template naming each row's document, like \"{id}\"".into());
    }
    check_template("key", &key, problems);
    check_template("version", &version, problems);
    check_template("ref", &reference, problems);

    let mut fields = BTreeMap::new();
    match object.get("fields") {
        Some(Value::Object(entries)) if !entries.is_empty() => {
            for (column, spec) in entries {
                if let Some(field) = parse_field(column, spec, &columns, view.is_some(), problems) {
                    fields.insert(column.clone(), field);
                }
            }
        }
        _ => problems.push("fields is required: an object mapping view columns to {\"type\": \"text\" | \"keyword\" | \"path\" | \"date\"}".into()),
    }
    let recency = object.get("recency").and_then(|r| parse_recency(r, &fields, problems));
    if !problems.is_empty() {
        return None;
    }
    let view = view?;
    let mut fingerprint =
        format!("{}\n{}\n{}\n", view_name.as_deref()?, key.as_deref()?, reference.as_deref().unwrap_or_default());
    for (column, field) in &fields {
        fingerprint += &format!("{column} {} {}\n", field.kind.as_str(), field.show.as_str());
    }
    fingerprint += &view.sql;
    for nested in &view.views {
        fingerprint += &views.get(nested).map(|v| format!("\n{nested}: {}", v.sql)).unwrap_or_default();
    }
    Some(Index {
        source: source.into(),
        path: path.into(),
        view: view_name?,
        key: key?,
        version,
        reference,
        fields,
        recency,
        fingerprint: crate::digest(&fingerprint),
    })
}

fn parse_field(
    column: &str,
    spec: &Value,
    columns: &[&str],
    view_known: bool,
    problems: &mut Vec<String>,
) -> Option<IndexField> {
    let before = problems.len();
    if view_known && !columns.contains(&column) {
        problems.push(format!("fields.{column} is not a column of the view (columns: {})", columns.join(", ")));
    }
    if RESERVED.contains(&column)
        || column.starts_with('_')
        || !column.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        problems.push(format!(
            "fields.{column}: field names must be [a-z0-9_]+, not start with _, and not be {}",
            RESERVED.join(", ")
        ));
    }
    let empty = Map::new();
    let spec = spec.as_object().unwrap_or_else(|| {
        problems.push(format!("fields.{column} must be an object like {{\"type\": \"text\"}}"));
        &empty
    });
    for key in spec.keys().filter(|k| !FIELD_FIELDS.contains(&k.as_str())) {
        problems.push(format!("fields.{column}: unknown field {key} (expected {})", FIELD_FIELDS.join(", ")));
    }
    let kind = spec
        .get("type")
        .and_then(Value::as_str)
        .and_then(|t| FieldKind::NAMES.iter().find(|(n, _)| *n == t))
        .map(|(_, k)| *k);
    let Some(kind) = kind else {
        problems.push(format!("fields.{column}.type must be text, keyword, path or date"));
        return None;
    };
    let boost = match spec.get("boost") {
        None => 1.0,
        Some(b) => {
            match b.as_f64().filter(|b| *b > 0.0) {
                Some(b) if kind.is_searched() => b as f32,
                Some(_) => {
                    problems.push(format!("fields.{column}.boost: only text and path fields are searched by words, so only they take a boost"));
                    1.0
                }
                None => {
                    problems.push(format!("fields.{column}.boost must be a positive number"));
                    1.0
                }
            }
        }
    };
    let show = match spec.get("show").map(|s| s.as_str()) {
        None if kind == FieldKind::Text => Show::Snippet,
        None => Show::Full,
        Some(Some("full")) => Show::Full,
        Some(Some("none")) => Show::None,
        Some(Some("snippet")) if kind.is_searched() => Show::Snippet,
        Some(Some("snippet")) => {
            problems.push(format!("fields.{column}.show: only text and path fields have snippets"));
            Show::Full
        }
        Some(_) => {
            problems.push(format!("fields.{column}.show must be full, snippet or none"));
            Show::Full
        }
    };
    (problems.len() == before).then_some(IndexField { kind, boost, show })
}

fn parse_recency(json: &Value, fields: &BTreeMap<String, IndexField>, problems: &mut Vec<String>) -> Option<Recency> {
    let Some(object) = json.as_object() else {
        problems.push("recency must be an object like {\"field\": \"updated_at\", \"half_life_days\": 30}".into());
        return None;
    };
    for key in object.keys().filter(|k| !RECENCY_FIELDS.contains(&k.as_str())) {
        problems.push(format!("recency: unknown field {key} (expected {})", RECENCY_FIELDS.join(", ")));
    }
    let field = object.get("field").and_then(Value::as_str);
    if !field.is_some_and(|f| fields.get(f).is_some_and(|f| f.kind == FieldKind::Date)) {
        problems.push("recency.field must name a date field of the index".into());
    }
    let half_life = object.get("half_life_days").and_then(Value::as_f64).filter(|d| *d > 0.0);
    if half_life.is_none() {
        problems.push("recency.half_life_days must be a positive number".into());
    }
    let weight = match object.get("weight") {
        None => Some(1.0),
        Some(w) => w.as_f64().filter(|w| *w > 0.0),
    };
    if weight.is_none() {
        problems.push("recency.weight must be a positive number".into());
    }
    Some(Recency {
        field: field?.into(),
        half_life: Duration::from_secs_f64(half_life? * 86_400.0),
        weight: weight? as f32,
    })
}
