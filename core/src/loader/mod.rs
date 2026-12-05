//! The loader: one function takes the folder and returns a loaded configuration or diagnostics. The engine calls
//! it on every change; `swb check` and the git pre-commit hook call it directly.

mod authorizer;
mod cards;
mod config;
mod indexes;
mod modules;
mod schema;
mod sql_files;
mod sql_text;

pub use cards::{CardBundle, CardCode};
pub use config::{Action, FileWatch, Rule, Settings, SourceConfig, SystemEvent, Trigger, Watch};
pub use indexes::{FieldKind, Index, IndexField, Recency, Show};
pub(crate) use modules::ref_type_defaults;
pub use modules::{Module, ModuleOrigin, RefType, SettingField, modules};

use config::RuleContext;
use include_dir::{Dir, include_dir};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub(crate) const CORE_SOURCE: &str = "core";
static CORE_FILES: Dir = include_dir!("$CARGO_MANIFEST_DIR/core-source");

/// Commands implemented by the engine itself.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Builtin {
    Snapshot,
    Restore,
    Notify,
}

impl Builtin {
    const fn name(self) -> &'static str {
        match self {
            Builtin::Snapshot => "core.snapshot",
            Builtin::Restore => "core.restore",
            Builtin::Notify => "core.notify",
        }
    }

    pub(crate) fn parse(command: &str) -> Option<Builtin> {
        [Builtin::Snapshot, Builtin::Restore, Builtin::Notify].into_iter().find(|b| b.name() == command)
    }
}

pub const BUILTINS: [&str; 3] = [Builtin::Snapshot.name(), Builtin::Restore.name(), Builtin::Notify.name()];
/// Commands implemented by the shell, which key bindings may target.
pub const SHELL_COMMANDS: [&str; 4] = ["palette.open", "card.focus_next", "card.focus_prev", "keymap.context"];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    /// Only report: the databases are opened read-only.
    Check,
    /// Also apply the schema migrations once the whole folder passes.
    Apply,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Error,
    Warning,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    /// Relative to the folder, possibly with `:line:column`.
    pub path: String,
    pub message: String,
    pub level: Level,
}

impl Diagnostic {
    pub fn is_error(&self) -> bool {
        self.level == Level::Error
    }
}

impl fmt::Display for Diagnostic {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let level = match self.level {
            Level::Error => "error",
            Level::Warning => "warning",
        };
        write!(f, "{}: {level}: {}", self.path, self.message)
    }
}

#[derive(Debug)]
pub struct Loaded {
    /// In dependency order.
    pub modules: Vec<Module>,
    pub sources: BTreeMap<String, Source>,
    /// By view name, `<source>_<file>`.
    pub views: BTreeMap<String, Select>,
    /// By query name, `<source>.<file>`.
    pub queries: BTreeMap<String, Select>,
    pub writers: BTreeMap<String, Writer>,
    /// By index name, `<source>.<file>`.
    pub indexes: BTreeMap<String, Index>,
    /// Command name → executable.
    pub commands: BTreeMap<String, PathBuf>,
    pub cards: BTreeMap<String, CardBundle>,
    /// The code of every card's modules.
    pub card_code: CardCode,
    compilations: cards::Compilations,
    pub rules: BTreeMap<String, Rule>,
    pub keymap: Vec<Value>,
    /// Every module's `styles.css`, in dependency order.
    pub styles: String,
    pub settings: Settings,
    /// The folder's git `HEAD`, recorded with runs, firings and events.
    pub commit: Option<String>,
    pub warnings: Vec<Diagnostic>,
}

impl Loaded {
    /// Whether `source.command` is listed in its source's `long_running` or `pty`.
    pub fn is_long_running(&self, command: &str) -> bool {
        let (source, name) = command.split_once('.').unwrap_or((command, ""));
        self.sources.get(source).is_some_and(|s| s.config.long_running.contains(name) || s.config.pty.contains(name))
    }

    /// Whether `source.command` is listed in its source's `pty`.
    pub fn is_pty(&self, command: &str) -> bool {
        let (source, name) = command.split_once('.').unwrap_or((command, ""));
        self.sources.get(source).is_some_and(|s| s.config.pty.contains(name))
    }
}

#[derive(Debug)]
pub struct Source {
    pub module: String,
    /// `data/<source>.db`, for a source with a `schema.sql`.
    pub db: Option<PathBuf>,
    pub config: SourceConfig,
}

/// A view or a query.
#[derive(Debug)]
pub struct Select {
    pub source: String,
    pub path: String,
    pub sql: String,
    pub columns: Vec<String>,
    /// Columns without a declared type, whose values keep the storage class of the expression.
    pub untyped_columns: BTreeSet<String>,
    /// Parameter names, without the `:`.
    pub params: Vec<String>,
    /// `source.table` of every table read through any depth of views: a write to one invalidates the result.
    pub tables: BTreeSet<String>,
    /// The views it reads.
    pub views: BTreeSet<String>,
    /// Reads the current time, directly or through a view, so its result can change without a write.
    pub time_dependent: bool,
}

#[derive(Debug)]
pub struct Writer {
    pub source: String,
    pub path: String,
    pub statements: Vec<Statement>,
    /// Every statement's parameters, without the `:`, in order of first appearance.
    pub params: Vec<String>,
    /// `source.table` of every table written.
    pub tables: BTreeSet<String>,
}

impl Writer {
    pub fn takes_payload(&self) -> bool {
        self.params.iter().any(|p| p == "payload")
    }
}

#[derive(Debug)]
pub struct Statement {
    pub sql: String,
    /// Parameter names, without the `:`, in binding order.
    pub params: Vec<String>,
}

/// The variables of a `{column}` template.
pub(crate) fn template_vars(template: &str) -> impl Iterator<Item = &str> {
    template.split('{').skip(1).filter_map(|part| part.split_once('}').map(|(var, _)| var))
}

#[derive(Default)]
struct Diagnostics(Vec<Diagnostic>);

impl Diagnostics {
    fn error(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.0.push(Diagnostic { path: path.into(), message: message.into(), level: Level::Error });
    }

    fn warn(&mut self, path: impl Into<String>, message: impl Into<String>) {
        self.0.push(Diagnostic { path: path.into(), message: message.into(), level: Level::Warning });
    }

    fn has_errors(&self) -> bool {
        self.0.iter().any(Diagnostic::is_error)
    }

    /// `Null` when the text is invalid, which is reported.
    fn parse_json(&mut self, path: &str, text: &str) -> Value {
        serde_json::from_str(text).unwrap_or_else(|e| {
            self.error(path, format!("invalid JSON: {e}"));
            Value::Null
        })
    }
}

/// A source's files by path relative to its folder; of `files/`, only the top level, to find views its scripts query.
struct SourceFiles {
    name: String,
    module: String,
    /// Shown in diagnostics.
    dir: String,
    files: BTreeMap<String, String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scope {
    Folder,
    /// Only the embedded core source, for an app whose folder fails to load at startup.
    CoreOnly,
}

pub fn load(home: &Path, mode: Mode) -> Result<Loaded, Vec<Diagnostic>> {
    load_scoped(home, mode, Scope::Folder, &cards::Compilations::new())
}

/// Like [`load`], reusing the card modules `previous` compiled whose text and imports are unchanged.
pub fn reload(home: &Path, mode: Mode, previous: &Loaded) -> Result<Loaded, Vec<Diagnostic>> {
    load_scoped(home, mode, Scope::Folder, &previous.compilations)
}

pub(crate) fn load_core_only(home: &Path, mode: Mode) -> Result<Loaded, Vec<Diagnostic>> {
    load_scoped(home, mode, Scope::CoreOnly, &cards::Compilations::new())
}

fn load_scoped(
    home: &Path,
    mode: Mode,
    scope: Scope,
    previous: &cards::Compilations,
) -> Result<Loaded, Vec<Diagnostic>> {
    let mut diags = Diagnostics::default();
    let data = home.join("data");
    let folder_file = |rel: &str| match scope {
        Scope::Folder => fs::read_to_string(home.join(rel)).ok(),
        Scope::CoreOnly => None,
    };

    let modules = match scope {
        Scope::Folder => modules::read(home, mode, &mut diags),
        Scope::CoreOnly => Vec::new(),
    };
    let mut naming = modules::Naming::new(&modules);
    let mut source_files = read_sources(home, &modules, &mut diags);
    for source in &source_files {
        naming.add_source(&source.name, &source.module);
    }
    let view_files: BTreeSet<String> = source_files
        .iter()
        .flat_map(|s| {
            s.files
                .keys()
                .filter_map(|rel| Some(format!("{}_{}", s.name, rel.strip_prefix("views/")?.strip_suffix(".sql")?)))
        })
        .collect();
    let ref_details = modules::ref_details_view(&modules, |v| view_files.contains(v), &mut diags);
    source_files[0].files.insert("views/ref_details.sql".into(), ref_details);
    source_files[0].files.insert("views/settings.sql".into(), modules::settings_view(&modules));
    let commands = collect_commands(home, &source_files, &mut diags);
    let schemas = schema::check(&source_files, &data, &mut diags);
    let sql_files::Checked { views, queries, writers, nested_views } =
        sql_files::check(&source_files, &schemas, &naming, &mut diags);

    let taken: BTreeSet<&str> =
        queries.keys().chain(writers.keys()).chain(commands.keys()).map(String::as_str).collect();
    let indexes = indexes::check(&source_files, &views, &taken, &naming, &mut diags);

    let settings_text = folder_file("settings.json");
    let settings_json = settings_text.as_deref().map_or(Value::Null, |t| diags.parse_json("settings.json", t));
    let settings = Settings::parse(&settings_json, &mut diags);
    if !settings.badge.is_empty() && !views.contains_key(&settings.badge) {
        diags.error("settings.json", format!("badge: no view named {}", settings.badge));
    }
    if !settings.editing.is_empty() && !views.contains_key(&settings.editing) {
        diags.error("settings.json", format!("editing: no view named {}", settings.editing));
    }

    let card_modules = match scope {
        Scope::Folder => cards::read(home, &modules),
        Scope::CoreOnly => BTreeMap::new(),
    };
    let (cards, card_code, compilations) = cards::bundle(&card_modules, previous, &naming, mode, &mut diags);
    if mode == Mode::Check {
        let names: BTreeSet<&str> = (views.keys().chain(queries.keys()).chain(writers.keys()))
            .chain(commands.keys().chain(indexes.keys()).chain(cards.keys()))
            .map(String::as_str)
            .collect();
        for (rel, text) in card_modules.iter().filter(|(rel, _)| !rel.ends_with(".js")) {
            let module = rel.split('/').next().unwrap_or_default();
            for (offset, literal) in sql_text::string_literals(text).filter(|(_, l)| names.contains(l)) {
                if let Some(problem) = naming.problem(module, literal) {
                    diags.error(sql_text::location(&cards::path(rel), text, offset), problem);
                }
            }
        }
        let source_texts =
            source_files.iter().flat_map(|s| s.files.iter().map(move |(rel, t)| (format!("{}/{rel}", s.dir), t)));
        let card_texts = card_modules.iter().map(|(rel, text)| (cards::path(rel), text));
        for (path, text) in source_texts.chain(card_texts) {
            if let Some(line) = modules::conflict_line(text) {
                diags.error(format!("{path}:{line}"), "unresolved merge conflict: resolve it, then commit");
            }
        }
    }

    let mut sources = BTreeMap::new();
    for SourceFiles { name, module, dir, files } in &source_files {
        let json = files.get("source.json").map_or(Value::Null, |t| diags.parse_json(&format!("{dir}/source.json"), t));
        let config = SourceConfig::parse(name, dir, &json, &commands, &mut diags);
        sources
            .insert(name.clone(), Source { module: module.clone(), db: schemas.databases.get(name).cloned(), config });
    }

    let module_rules: Vec<(String, String)> = modules
        .iter()
        .flat_map(|m| crate::sorted_entries(&home.join("modules").join(&m.name).join("rules")))
        .filter(|(file, _)| file.ends_with(".json"))
        .map(|(_, path)| (path.strip_prefix(home).unwrap_or(&path).to_string_lossy().into_owned(), read_lossy(&path)))
        .collect();
    let source_rules = source_files.iter().flat_map(|s| {
        s.files
            .iter()
            .filter(|(rel, _)| rel.starts_with("rules/") && rel.ends_with(".json"))
            .map(|(rel, text)| (format!("{}/{rel}", s.dir), text.as_str()))
    });
    let rule_context = RuleContext { views: &views, writers: &writers, commands: &commands, naming: &naming };
    let mut rule_ids = BTreeSet::new();
    let mut rules = BTreeMap::new();
    for (path, text) in source_rules.chain(module_rules.iter().map(|(p, t)| (p.clone(), t.as_str()))) {
        let json = diags.parse_json(&path, text);
        if let Some(rule) = config::parse_rule(&path, &json, &rule_context, &mut rule_ids, &mut diags) {
            rules.insert(rule.id.clone(), rule);
        }
    }

    let fragments: Vec<(String, Option<&str>, String)> = modules
        .iter()
        .filter_map(|m| {
            let path = format!("modules/{}/keymap.json", m.name);
            Some((read_text(home, &path)?, Some(m.name.as_str()), path))
        })
        .chain(folder_file("keymap.json").map(|t| (t, None, "keymap.json".into())))
        .collect();
    let mut keymap = Vec::new();
    let mut bound: BTreeMap<(String, String), &str> = BTreeMap::new();
    for (text, module, path) in &fragments {
        let json = diags.parse_json(path, text);
        let bindings = config::parse_keymap(json, path, *module, &rule_context, &mut diags);
        for binding in module.iter().flat_map(|module| bindings.iter().map(move |b| (module, b))) {
            let key = |k: &str| binding.1.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
            if let Some(other) = bound.insert((key("key"), key("context")), binding.0).filter(|o| o != binding.0) {
                diags.warn(
                    path,
                    format!("{} in context \"{}\" is also bound by module {other}", key("key"), key("context")),
                );
            }
        }
        keymap.extend(bindings);
    }

    let mut styles = String::new();
    let mut classes: BTreeMap<String, &str> = BTreeMap::new();
    for module in &modules {
        let path = format!("modules/{}/styles.css", module.name);
        let Some(css) = read_text(home, &path) else { continue };
        for class in modules::top_level_classes(&css) {
            if let Some(other) = classes.insert(class.clone(), &module.name) {
                diags.warn(&path, format!("{class} is also defined by module {other}"));
            }
        }
        styles += &css;
        styles.push('\n');
    }

    let manifests: Vec<String> =
        modules.iter().filter_map(|m| read_text(home, &format!("modules/{}/module.json", m.name))).collect();
    let mentioning_texts: Vec<&str> = source_files
        .iter()
        .flat_map(|s| s.files.iter())
        .filter(|(rel, _)| {
            rel.starts_with("commands/")
                || rel.starts_with("files/")
                || (rel.starts_with("rules/") && rel.ends_with(".json"))
                || rel.starts_with("indexes/")
                || *rel == "source.json"
        })
        .map(|(_, text)| text.as_str())
        .chain(settings_text.as_deref())
        .chain(card_modules.values().map(String::as_str))
        .chain(module_rules.iter().map(|(_, text)| text.as_str()))
        .chain(fragments.iter().map(|(text, ..)| text.as_str()))
        .chain(manifests.iter().map(String::as_str))
        .collect();
    let mut mentioned = HashSet::new();
    mentioning_texts.iter().for_each(|text| sql_text::add_words(text, &mut mentioned));
    let unnested = views.iter().filter(|(name, _)| !nested_views.contains(*name));
    for (name, select) in unnested.chain(&queries) {
        if select.source != CORE_SOURCE && !mentioned.contains(name.as_str()) {
            diags.warn(&select.path, format!("{name} is not used by any view, card, command, rule or key binding"));
        }
    }
    if scope == Scope::Folder && !cards.contains_key(&settings.root) {
        diags.warn(
            "settings.json",
            format!(
                "the root card {} does not exist, so the app shows nothing",
                cards::path(&format!("{}.tsx", settings.root))
            ),
        );
    }

    if diags.has_errors() {
        return Err(diags.0);
    }
    if mode == Mode::Apply {
        schema::apply(&schemas.migrations, home, &data, &mut diags);
        if diags.has_errors() {
            return Err(diags.0);
        }
    }
    Ok(Loaded {
        modules,
        sources,
        views,
        queries,
        writers,
        indexes,
        commands,
        cards,
        card_code,
        compilations,
        rules,
        keymap,
        styles,
        settings,
        commit: git_commit(home),
        warnings: diags.0,
    })
}

const SOURCE_ENTRIES: [&str; 9] =
    ["source.json", "schema.sql", "views", "queries", "writes", "indexes", "commands", "rules", "files"];

fn read_text(home: &Path, rel: &str) -> Option<String> {
    fs::read_to_string(home.join(rel)).ok()
}

fn read_sources(home: &Path, modules: &[Module], diags: &mut Diagnostics) -> Vec<SourceFiles> {
    let core_files = CORE_FILES
        .files()
        .chain(CORE_FILES.dirs().flat_map(|d| d.files()))
        .map(|f| (f.path().to_string_lossy().into_owned(), f.contents_utf8().unwrap_or_default().to_string()))
        .collect();
    let mut sources = vec![SourceFiles {
        name: CORE_SOURCE.into(),
        module: CORE_SOURCE.into(),
        dir: "(embedded core)".into(),
        files: core_files,
    }];
    let mut owners: BTreeMap<String, String> = BTreeMap::new();
    for module in modules {
        let sources_dir = home.join("modules").join(&module.name).join("sources");
        for (name, path) in crate::sorted_entries(&sources_dir).into_iter().filter(|(_, p)| p.is_dir()) {
            let dir = format!("modules/{}/sources/{name}", module.name);
            if [CORE_SOURCE, "main", "temp"].contains(&name.as_str()) {
                diags.error(dir, format!("source name {name} is reserved"));
                continue;
            }
            if !name.starts_with(|c: char| c.is_ascii_lowercase())
                || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            {
                diags.error(dir, "source names must match [a-z][a-z0-9]*: views are named <source>_<file>, so a source name cannot contain '_'");
                continue;
            }
            if let Some(other) = owners.insert(name.clone(), module.name.clone()) {
                diags.error(dir, format!("module {other} also defines source {name}: source names are global"));
                continue;
            }
            for (entry, _) in
                crate::sorted_entries(&path).into_iter().filter(|(e, _)| !SOURCE_ENTRIES.contains(&e.as_str()))
            {
                diags.error(format!("{dir}/{entry}"), "unknown entry: a source folder may contain only source.json, schema.sql, views/, queries/, writes/, indexes/, commands/, rules/ and files/ (for anything else its commands need)");
            }
            let mut files = BTreeMap::new();
            for rel in ["schema.sql", "source.json"] {
                let file = path.join(rel);
                if file.is_file() {
                    files.insert(rel.to_string(), read_lossy(&file));
                }
            }
            for sub in ["views", "queries", "writes", "indexes", "rules", "commands", "files"] {
                for (file, file_path) in crate::sorted_entries(&path.join(sub)).into_iter().filter(|(_, p)| p.is_file())
                {
                    files.insert(format!("{sub}/{file}"), read_lossy(&file_path));
                }
            }
            sources.push(SourceFiles { name, module: module.name.clone(), dir, files });
        }
    }
    sources
}

fn collect_commands(home: &Path, sources: &[SourceFiles], diags: &mut Diagnostics) -> BTreeMap<String, PathBuf> {
    let mut commands = BTreeMap::new();
    for SourceFiles { name, dir, files, .. } in sources {
        for file in files.keys().filter_map(|rel| rel.strip_prefix("commands/")) {
            let path = format!("{dir}/commands/{file}");
            let stem = file.split('.').next().unwrap_or(file);
            let valid_char = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_';
            if stem.is_empty() || !stem.chars().all(valid_char) {
                diags.error(&path, "command file names must be lowercase, like fix-ci or fix-ci.sh");
            }
            let executable = home.join(&path);
            if fs::metadata(&executable).is_ok_and(|m| m.permissions().mode() & 0o111 == 0) {
                diags.error(&path, format!("command is not executable: chmod +x {path}"));
            }
            let command = format!("{name}.{stem}");
            if commands.insert(command.clone(), executable).is_some() {
                diags.error(&path, format!("another file in {dir}/commands/ also defines the command {command}"));
            }
        }
    }
    commands
}

/// The file's text, with invalid UTF-8 replaced; empty when it cannot be read.
fn read_lossy(path: &Path) -> String {
    String::from_utf8_lossy(&fs::read(path).unwrap_or_default()).into_owned()
}

fn git_commit(home: &Path) -> Option<String> {
    let git = home.join(".git");
    let head = fs::read_to_string(git.join("HEAD")).ok()?;
    let Some(branch) = head.trim().strip_prefix("ref: ") else {
        return Some(head.trim().into());
    };
    fs::read_to_string(git.join(branch)).ok().map(|s| s.trim().to_string()).or_else(|| {
        fs::read_to_string(git.join("packed-refs"))
            .ok()?
            .lines()
            .find_map(|line| line.strip_suffix(branch)?.strip_suffix(' ').map(String::from))
    })
}
