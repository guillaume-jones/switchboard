//! Modules: `modules/<name>/`, described by `module.json` and placed by `.origin`, in dependency order, and the naming
//! rule: a module names only its own sources and cards, those of the modules it requires, and core's.

use super::{CORE_SOURCE, Diagnostics, Mode};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(Clone, Debug, Default)]
pub struct Module {
    pub name: String,
    pub description: String,
    /// Minimum app version, like `>=0.3.0`; empty for any.
    pub core: String,
    /// Module name → minimum commit of its upstream, or empty for any.
    pub requires: BTreeMap<String, String>,
    pub ref_types: Vec<RefType>,
    pub settings: Vec<SettingField>,
    /// `None` for a local-only module.
    pub origin: Option<ModuleOrigin>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModuleOrigin {
    pub url: String,
    pub path: String,
    /// The upstream commit the module was last synced with.
    pub sha: String,
    pub r#ref: String,
}

impl ModuleOrigin {
    pub fn parse(text: &str) -> Option<ModuleOrigin> {
        let json: Value = serde_json::from_str(text).ok()?;
        let field = |key: &str| json.get(key).and_then(Value::as_str).map(String::from);
        Some(ModuleOrigin {
            url: field("url")?,
            path: field("path")?,
            sha: field("sha").unwrap_or_default(),
            r#ref: field("ref").unwrap_or_else(|| "main".into()),
        })
    }

    pub fn to_json(&self) -> String {
        let json = serde_json::json!({ "url": self.url, "path": self.path, "sha": self.sha, "ref": self.r#ref });
        format!("{json}\n")
    }
}

#[derive(Clone, Debug)]
pub struct RefType {
    pub r#type: String,
    /// A qualified card name.
    pub renderer: String,
    pub label: String,
    pub pattern: Option<String>,
    pub view: Option<String>,
    pub grouped: bool,
    pub sort: i64,
    pub inherits: bool,
}

#[derive(Clone, Debug)]
pub struct SettingField {
    pub key: String,
    pub label: String,
    pub section: String,
    pub hint: String,
    /// `text` (one line) or `multiline`.
    pub kind: String,
    pub default: String,
}

const MODULE_FIELDS: [&str; 5] = ["description", "core", "requires", "ref_types", "settings"];
const REF_TYPE_FIELDS: [&str; 8] = ["type", "renderer", "label", "pattern", "view", "grouped", "sort", "inherits"];
const SETTING_FIELDS: [&str; 6] = ["key", "label", "section", "hint", "kind", "default"];
const MODULE_ENTRIES: [&str; 7] =
    ["module.json", "sources", "cards", "rules", "keymap.json", "styles.css", "README.md"];
const RESERVED: [&str; 4] = [CORE_SOURCE, "react", "switchboard", "lib"];

pub(crate) fn valid_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The modules of the folder, in dependency order, without checking them.
pub fn modules(home: &Path) -> Vec<Module> {
    read(home, Mode::Check, &mut Diagnostics::default())
}

/// Every module, in dependency order (a module after those it requires, otherwise by name).
pub(super) fn read(home: &Path, mode: Mode, diags: &mut Diagnostics) -> Vec<Module> {
    for legacy in ["sources", "cards", "rules"] {
        if home.join(legacy).exists() {
            diags.error(legacy, format!("{legacy}/ belongs in a module now: move it to modules/<name>/{legacy}/"));
        }
    }
    let root = home.join("modules");
    let mut modules = Vec::new();
    for git in
        [root.join(".git")].into_iter().chain(crate::sorted_entries(&root).into_iter().map(|(_, p)| p.join(".git")))
    {
        if git.exists() {
            diags.error(
                git.strip_prefix(home).unwrap_or(&git).to_string_lossy(),
                "modules have no repository of their own: remove it, and sync with swb module pull and push",
            );
        }
    }
    for (name, path) in crate::sorted_entries(&root) {
        let dir = format!("modules/{name}");
        if !path.is_dir() {
            diags.error(dir, "only module folders belong in modules/");
            continue;
        }
        if !valid_name(&name) || RESERVED.contains(&name.as_str()) {
            diags.error(dir, format!("module names must match [a-z][a-z0-9-]* and not be {}", RESERVED.join(", ")));
            continue;
        }
        for (entry, _) in
            crate::sorted_entries(&path).into_iter().filter(|(e, _)| !MODULE_ENTRIES.contains(&e.as_str()))
        {
            diags.error(
                format!("{dir}/{entry}"),
                format!("unknown entry: a module may contain only {}", MODULE_ENTRIES.join(", ")),
            );
        }
        let manifest = format!("{dir}/module.json");
        let json =
            fs::read_to_string(path.join("module.json")).map_or(Value::Null, |t| diags.parse_json(&manifest, &t));
        let origin = fs::read_to_string(path.join(".origin")).ok().map(|text| {
            ModuleOrigin::parse(&text).unwrap_or_else(|| {
                diags.error(format!("{dir}/.origin"), "must be {\"url\", \"path\", \"sha\", \"ref\"}");
                ModuleOrigin { url: String::new(), path: String::new(), sha: String::new(), r#ref: String::new() }
            })
        });
        let mut module = parse(&name, &manifest, &json, diags);
        module.origin = origin;
        modules.push(module);
    }
    let modules = ordered(modules, diags);
    check_requires(home, &modules, mode, diags);
    let mut keys = BTreeMap::new();
    let mut types = BTreeMap::new();
    for module in &modules {
        for field in &module.settings {
            if let Some(other) = keys.insert(field.key.clone(), &module.name) {
                diags.error(
                    format!("modules/{}/module.json", module.name),
                    format!("setting {} is already declared by module {other}", field.key),
                );
            }
        }
        for ref_type in &module.ref_types {
            if let Some(other) = types.insert(ref_type.r#type.clone(), &module.name) {
                diags.warn(
                    format!("modules/{}/module.json", module.name),
                    format!("ref type {} is also declared by module {other}, whose default is used", ref_type.r#type),
                );
            }
        }
    }
    modules
}

/// The line of a leftover merge conflict marker in `text`, counting from 1.
pub(super) fn conflict_line(text: &str) -> Option<usize> {
    text.lines().position(|l| l.starts_with("<<<<<<< ") || l.starts_with(">>>>>>> ")).map(|i| i + 1)
}

fn parse(name: &str, path: &str, json: &Value, diags: &mut Diagnostics) -> Module {
    let mut module = Module { name: name.into(), ..Module::default() };
    let empty = Map::new();
    let fields = match json {
        Value::Object(fields) => fields,
        Value::Null => &empty,
        _ => {
            diags.error(path, "must be a JSON object");
            &empty
        }
    };
    for key in fields.keys().filter(|k| !MODULE_FIELDS.contains(&k.as_str())) {
        diags.error(path, format!("unknown field {key} (expected {})", MODULE_FIELDS.join(", ")));
    }
    let text = |value: Option<&Value>, key: &str, diags: &mut Diagnostics| match value {
        None => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => {
            diags.error(path, format!("{key} must be a string"));
            String::new()
        }
    };
    module.description = text(fields.get("description"), "description", diags);
    module.core = text(fields.get("core"), "core", diags);
    if !module.core.is_empty() {
        match module.core.strip_prefix(">=").and_then(version) {
            None => diags.error(path, "core must be a minimum app version, like \">=0.3.0\""),
            Some(needed) if needed > version(env!("CARGO_PKG_VERSION")).unwrap_or_default() => diags.error(
                path,
                format!("needs Switchboard {} but this is {}: update the app", module.core, env!("CARGO_PKG_VERSION")),
            ),
            Some(_) => {}
        }
    }
    match fields.get("requires") {
        None => {}
        Some(Value::Object(requires)) => {
            for (dep, sha) in requires {
                match sha.as_str() {
                    Some(sha) => _ = module.requires.insert(dep.clone(), sha.into()),
                    None => diags.error(path, format!("requires.{dep} must be \"\" or a minimum commit sha")),
                }
            }
        }
        Some(_) => diags.error(path, "requires must map module names to \"\" or a minimum commit sha"),
    }
    let entries = |key: &str, allowed: &[&str], diags: &mut Diagnostics| -> Vec<Map<String, Value>> {
        let Some(value) = fields.get(key) else { return Vec::new() };
        let Some(items) = value.as_array().filter(|a| a.iter().all(Value::is_object)) else {
            diags.error(path, format!("{key} must be an array of objects"));
            return Vec::new();
        };
        let items: Vec<_> = items.iter().filter_map(Value::as_object).cloned().collect();
        for item in &items {
            for k in item.keys().filter(|k| !allowed.contains(&k.as_str())) {
                diags.error(path, format!("unknown field {key}[].{k} (expected {})", allowed.join(", ")));
            }
        }
        items
    };
    for item in entries("ref_types", &REF_TYPE_FIELDS, diags) {
        let string = |k: &str| item.get(k).and_then(Value::as_str).map(String::from);
        let (Some(r#type), Some(renderer)) = (string("type"), string("renderer")) else {
            diags.error(path, "ref_types[] need a type and a renderer (a card of this module)");
            continue;
        };
        if !r#type.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || r#type.is_empty() {
            diags.error(path, format!("ref type {} must be a lowercase singular name, like pr or session", r#type));
        }
        module.ref_types.push(RefType {
            label: string("label").unwrap_or_else(|| r#type.clone()),
            renderer: format!("{name}/{renderer}"),
            pattern: string("pattern"),
            view: string("view"),
            grouped: item.get("grouped").and_then(Value::as_bool).unwrap_or(false),
            sort: item.get("sort").and_then(Value::as_i64).unwrap_or(0),
            inherits: item.get("inherits").and_then(Value::as_bool).unwrap_or(false),
            r#type,
        });
    }
    for item in entries("settings", &SETTING_FIELDS, diags) {
        let string = |k: &str| item.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let field = SettingField {
            key: string("key"),
            label: string("label"),
            section: string("section"),
            hint: string("hint"),
            kind: item.get("kind").and_then(Value::as_str).unwrap_or("text").into(),
            default: string("default"),
        };
        if field.key.is_empty() || field.label.is_empty() || field.section.is_empty() {
            diags.error(path, "settings[] need a key, a label and a section");
        }
        if !["text", "multiline"].contains(&field.kind.as_str()) {
            diags.error(path, format!("setting {}: kind must be text or multiline", field.key));
        }
        module.settings.push(field);
    }
    module
}

fn version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text.trim().splitn(3, '.').map(|p| p.parse::<u64>().ok());
    Some((parts.next()??, parts.next().flatten().unwrap_or(0), parts.next().flatten().unwrap_or(0)))
}

/// Each module after the modules it requires, otherwise by name. A cycle is an error.
fn ordered(mut pending: Vec<Module>, diags: &mut Diagnostics) -> Vec<Module> {
    let present: BTreeSet<String> = pending.iter().map(|m| m.name.clone()).collect();
    let mut placed: Vec<Module> = Vec::new();
    while !pending.is_empty() {
        let done: BTreeSet<&str> = placed.iter().map(|m| m.name.as_str()).collect();
        let ready = pending
            .iter()
            .position(|m| m.requires.keys().all(|r| done.contains(r.as_str()) || !present.contains(r) || *r == m.name));
        let next = ready.unwrap_or_else(|| {
            let cycle: Vec<&str> = pending.iter().map(|m| m.name.as_str()).collect();
            diags.error("modules", format!("requires form a cycle between {}", cycle.join(", ")));
            0
        });
        placed.push(pending.remove(next));
    }
    placed
}

/// A missing required module is a warning; when checking, so is one older than the commit required.
fn check_requires(home: &Path, modules: &[Module], mode: Mode, diags: &mut Diagnostics) {
    let by_name: BTreeMap<&str, &Module> = modules.iter().map(|m| (m.name.as_str(), m)).collect();
    for module in modules {
        let path = format!("modules/{}/module.json", module.name);
        for (dep, minimum) in &module.requires {
            let Some(found) = by_name.get(dep.as_str()) else {
                diags
                    .warn(&path, format!("requires module {dep}, which is not installed: swb module add <url> <path>"));
                continue;
            };
            let Some(origin) = found.origin.as_ref().filter(|o| !o.sha.is_empty()) else { continue };
            if minimum.is_empty() || mode != Mode::Check || origin.sha.starts_with(minimum.as_str()) {
                continue;
            }
            let ancestor = Command::new("git")
                .current_dir(home)
                .args(["merge-base", "--is-ancestor", minimum, &origin.sha])
                .output()
                .ok()
                .and_then(|o| o.status.code());
            if ancestor == Some(1) {
                diags.warn(
                    &path,
                    format!("requires {dep} at {minimum} or later, but it is at {}: swb module pull {dep}", origin.sha),
                );
            }
        }
    }
}

/// Who may name what: each module, its own and required modules (and core); each source, its module.
#[derive(Default)]
pub(super) struct Naming {
    allowed: BTreeMap<String, BTreeSet<String>>,
    sources: BTreeMap<String, String>,
}

impl Naming {
    pub(super) fn new(modules: &[Module]) -> Naming {
        let allowed = modules
            .iter()
            .map(|m| {
                let names = m.requires.keys().cloned().chain([m.name.clone(), CORE_SOURCE.into()]).collect();
                (m.name.clone(), names)
            })
            .collect();
        Naming { allowed, sources: BTreeMap::from([(CORE_SOURCE.into(), CORE_SOURCE.into())]) }
    }

    pub(super) fn add_source(&mut self, source: &str, module: &str) {
        self.sources.insert(source.into(), module.into());
    }

    pub(super) fn module_of_source(&self, source: &str) -> Option<&str> {
        self.sources.get(source).map(String::as_str)
    }

    /// The module that owns `name`: a card `<module>/<Card>`, a view `<source>_<file>`, or `<source>.<name>`.
    fn owner<'a>(&'a self, name: &'a str) -> Option<&'a str> {
        if let Some((module, _)) = name.split_once('/') {
            return Some(module);
        }
        let source = name.split(['_', '.']).next()?;
        self.module_of_source(source)
    }

    /// Why `module` may not name `name`, if it may not. Core names anything; unknown names are left to other checks.
    pub(super) fn problem(&self, module: &str, name: &str) -> Option<String> {
        let owner = self.owner(name)?;
        let allowed = self.allowed.get(module)?;
        (!allowed.contains(owner)).then(|| {
            format!("names {name} of module {owner}: add \"{owner}\": \"\" to requires in modules/{module}/module.json")
        })
    }

    pub(super) fn may_import(&self, module: &str, other: &str) -> bool {
        self.allowed.get(module).is_some_and(|a| a.contains(other))
    }
}

/// Quotes text as an SQL string literal.
fn sql(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// `core_ref_details`: the union of every ref type's details view.
pub(super) fn ref_details_view(
    modules: &[Module],
    view_exists: impl Fn(&str) -> bool,
    diags: &mut Diagnostics,
) -> String {
    let mut selects = Vec::new();
    for module in modules {
        for view in module.ref_types.iter().filter_map(|t| t.view.as_deref()) {
            if view_exists(view) {
                selects.push(format!("SELECT ref, title, status, tone FROM \"{view}\""));
            } else {
                diags.error(format!("modules/{}/module.json", module.name), format!("ref_types: no view named {view}"));
            }
        }
    }
    if selects.is_empty() {
        return "SELECT NULL AS ref, NULL AS title, NULL AS status, NULL AS tone WHERE 0".into();
    }
    selects.join("\nUNION ALL\n")
}

/// `core_settings`: every module's settings fields, in module order.
pub(super) fn settings_view(modules: &[Module]) -> String {
    let rows: Vec<String> = modules
        .iter()
        .flat_map(|m| m.settings.iter().map(move |f| (m, f)))
        .enumerate()
        .map(|(i, (m, f))| {
            let texts = [&m.name, &f.key, &f.label, &f.section, &f.hint, &f.kind, &f.default].map(|t| sql(t));
            format!("({}, {i})", texts.join(", "))
        })
        .collect();
    let columns = ["module", "key", "label", "section", "hint", "kind", "default_value", "position"];
    if rows.is_empty() {
        let nulls: Vec<String> = columns.iter().map(|c| format!("NULL AS {c}")).collect();
        return format!("SELECT {} WHERE 0", nulls.join(", "));
    }
    let named: Vec<String> = columns.iter().enumerate().map(|(i, c)| format!("column{} AS {c}", i + 1)).collect();
    format!("SELECT {} FROM (VALUES\n{}\n)", named.join(", "), rows.join(",\n"))
}

/// The ref types' defaults, for `core.ref_types_seed`.
pub(crate) fn ref_type_defaults(modules: &[Module]) -> Value {
    let rows: Vec<Value> = modules
        .iter()
        .flat_map(|m| {
            m.ref_types.iter().map(|t| {
                serde_json::json!({
                    "type": t.r#type, "module": m.name, "renderer": t.renderer, "label": t.label, "pattern": t.pattern,
                    "view": t.view, "grouped": t.grouped, "sort": t.sort, "inherits": t.inherits,
                })
            })
        })
        .collect();
    Value::Array(rows)
}

/// Qualifies the short card names of a module's key binding: `card:Name` in its context, and `Name.action`.
pub(super) fn qualify_binding(module: &str, binding: &mut Value) {
    if let Some(Value::String(context)) = binding.get_mut("context") {
        let mut out = String::new();
        let mut rest = context.as_str();
        while let Some(at) = rest.find("card:") {
            let at_token_start = at == 0 || rest[..at].ends_with([' ', '&', '|', '!', '>', '(']);
            let name_start = at + "card:".len();
            let name_len =
                rest[name_start..].find([' ', '&', '|', '!', '>', '(', ')']).unwrap_or(rest.len() - name_start);
            let name = &rest[name_start..name_start + name_len];
            out.push_str(&rest[..name_start]);
            if at_token_start && !name.contains('/') && !name.is_empty() {
                out.push_str(module);
                out.push('/');
            }
            out.push_str(name);
            rest = &rest[name_start + name_len..];
        }
        out.push_str(rest);
        *context = out;
    }
    if let Some(Value::String(action)) = binding.get_mut("action")
        && let Some((card, _)) = action.split_once('.')
        && card.starts_with(|c: char| c.is_ascii_uppercase())
    {
        *action = format!("{module}/{action}");
    }
}

/// The class selectors a stylesheet defines at its top level, such as `.badge` (not `.badge .x` or `.a, .b`).
pub(super) fn top_level_classes(css: &str) -> BTreeSet<String> {
    let mut classes = BTreeSet::new();
    let (mut depth, mut selector, mut chars) = (0, String::new(), css.chars().peekable());
    while let Some(c) = chars.next() {
        match c {
            '/' if chars.peek() == Some(&'*') => {
                let mut previous = ' ';
                for c in chars.by_ref() {
                    if previous == '*' && c == '/' {
                        break;
                    }
                    previous = c;
                }
            }
            '{' => {
                let s = selector.trim();
                if depth == 0
                    && s.starts_with('.')
                    && s[1..].chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_')
                {
                    classes.insert(s.to_string());
                }
                depth += 1;
                selector.clear();
            }
            '}' => {
                depth -= 1;
                selector.clear();
            }
            ';' => selector.clear(),
            c => selector.push(c),
        }
    }
    classes
}
