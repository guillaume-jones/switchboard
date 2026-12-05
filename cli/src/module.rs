use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::{Command, ExitCode, Stdio};
use switchboard_core::{Module, ModuleOrigin, modules, valid_name};

type Result<T> = std::result::Result<T, String>;

/// `None` for arguments that match no subcommand.
pub fn main(home: &Path, args: &[&str]) -> Option<ExitCode> {
    let flag = |name: &str| args.iter().position(|a| *a == name);
    let option = |name: &str| flag(name).and_then(|i| args.get(i + 1)).copied();
    let positional: Vec<&str> = {
        let mut skip = false;
        args.iter()
            .copied()
            .filter(|a| {
                let keep = !skip && !a.starts_with("--");
                skip = ["--as", "--ref", "--to", "--path", "--branch"].contains(a);
                keep
            })
            .collect()
    };
    let result = match positional.as_slice() {
        ["list"] => list(home, flag("--fetch").is_some()),
        ["add", url, path] => add(home, url, path, option("--as"), option("--ref").unwrap_or("main")),
        ["diff", name] => diff(home, name, flag("--upstream").is_some()),
        ["pull", names @ ..] if !names.is_empty() || flag("--all").is_some() => pull(home, names),
        ["push", name] => push(home, name, option("--to"), option("--path"), option("--branch")),
        _ => return None,
    };
    Some(match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("swb: {e}");
            ExitCode::FAILURE
        }
    })
}

fn git_command(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command.current_dir(home).args(args).stdin(Stdio::null());
    command
}

fn run(mut command: Command) -> Result<String> {
    let out = command.output().map_err(|e| format!("git: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn git(home: &Path, args: &[&str]) -> Result<String> {
    run(git_command(home, args))
}

/// `git` with a temporary index, removed afterwards.
fn with_index<T>(home: &Path, work: impl FnOnce(&dyn Fn(&[&str]) -> Result<String>) -> Result<T>) -> Result<T> {
    let index = std::env::temp_dir().join(format!("swb-module-{}.index", std::process::id()));
    let _ = fs::remove_file(&index);
    let result = work(&|args| {
        let mut command = git_command(home, args);
        command.env("GIT_INDEX_FILE", &index);
        run(command)
    });
    let _ = fs::remove_file(&index);
    result
}

/// The module's files, without `.origin`, as a tree in the folder's repository.
fn local_tree(home: &Path, name: &str) -> Result<String> {
    let dir = format!("modules/{name}");
    with_index(home, |git| {
        git(&["add", "-A", "--", &dir, &format!(":(exclude){dir}/.origin")])?;
        git(&["write-tree", &format!("--prefix={dir}/")])
    })
}

fn identity(home: &Path) -> Vec<&'static str> {
    match git(home, &["config", "user.email"]) {
        Ok(email) if !email.is_empty() => Vec::new(),
        _ => vec!["-c", "user.name=Switchboard", "-c", "user.email=switchboard@localhost"],
    }
}

fn commit(home: &Path, message: &str, names: &[String]) -> Result<()> {
    let dirs: Vec<String> = names.iter().map(|n| format!("modules/{n}")).collect();
    let dirs: Vec<&str> = dirs.iter().map(String::as_str).collect();
    git(home, &[&["add", "-A", "--"], dirs.as_slice()].concat())?;
    git(home, &[identity(home).as_slice(), &["commit", "-q", "-m", message, "--"], dirs.as_slice()].concat())?;
    Ok(())
}

fn refuse_changes(home: &Path, name: &str) -> Result<()> {
    if !git(home, &["status", "--porcelain", "--", &format!("modules/{name}")])?.is_empty() {
        return Err(format!("modules/{name} has uncommitted changes: commit or discard them first"));
    }
    Ok(())
}

fn fetch(home: &Path, url: &str, r#ref: &str) -> Result<String> {
    git(home, &["fetch", "-q", url, r#ref]).map_err(|e| format!("cannot fetch {ref} from {url}: {e}", ref = r#ref))?;
    git(home, &["rev-parse", "FETCH_HEAD"])
}

fn short(sha: &str) -> &str {
    &sha[..sha.len().min(7)]
}

fn origin_of(home: &Path, name: &str) -> Result<ModuleOrigin> {
    let text = fs::read_to_string(home.join(format!("modules/{name}/.origin"))).map_err(|_| {
        format!("modules/{name} has no .origin: it is local-only (publish it with swb module push {name} --to <url>)")
    })?;
    ModuleOrigin::parse(&text).ok_or_else(|| format!("modules/{name}/.origin is invalid"))
}

fn write_origin(home: &Path, name: &str, origin: &ModuleOrigin) -> Result<()> {
    fs::write(home.join(format!("modules/{name}/.origin")), origin.to_json()).map_err(|e| e.to_string())
}

fn version(text: &str) -> (u64, u64, u64) {
    let mut parts = text.trim().splitn(3, '.').map(|p| p.parse().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

/// The upstream module.json at `<sha>:<path>`; refuses one needing a newer app.
fn upstream_manifest(home: &Path, sha: &str, path: &str) -> Result<Value> {
    git(home, &["rev-parse", "--verify", "-q", &format!("{sha}:{path}")])
        .map_err(|_| format!("there is no folder {path} at {}", short(sha)))?;
    let manifest = git(home, &["show", &format!("{sha}:{path}/module.json")]).unwrap_or_default();
    let manifest: Value = serde_json::from_str(&manifest).unwrap_or(Value::Null);
    if let Some(needed) = manifest["core"].as_str().and_then(|c| c.strip_prefix(">="))
        && version(needed) > version(env!("CARGO_PKG_VERSION"))
    {
        return Err(format!("{path} needs Switchboard {needed} or later; this is {}", env!("CARGO_PKG_VERSION")));
    }
    Ok(manifest)
}

/// Missing required modules, and those older than the commit required.
fn warnings(home: &Path, module: &Module, all: &BTreeMap<String, Module>) -> Vec<String> {
    let mut warnings = Vec::new();
    for (dep, minimum) in &module.requires {
        let Some(found) = all.get(dep) else {
            warnings.push(format!("requires module {dep}, which is not installed"));
            continue;
        };
        let Some(sha) = found.origin.as_ref().map(|o| o.sha.as_str()).filter(|s| !s.is_empty()) else { continue };
        let outdated = !minimum.is_empty()
            && !sha.starts_with(minimum.as_str())
            && git_command(home, &["merge-base", "--is-ancestor", minimum, sha])
                .output()
                .is_ok_and(|o| o.status.code() == Some(1));
        if outdated {
            warnings.push(format!("requires {dep} at {minimum} or later, but it is at {}", short(sha)));
        }
    }
    warnings
}

fn installed(home: &Path) -> BTreeMap<String, Module> {
    modules(home).into_iter().map(|m| (m.name.clone(), m)).collect()
}

fn warn_dependencies(home: &Path, names: &[String]) {
    let all = installed(home);
    for name in names {
        for warning in all.get(name).map(|m| warnings(home, m, &all)).unwrap_or_default() {
            eprintln!("swb: warning: {name} {warning}");
        }
    }
}

fn list(home: &Path, fetch_upstream: bool) -> Result<()> {
    let all = installed(home);
    let mut fetched: BTreeMap<(String, String), Option<String>> = BTreeMap::new();
    let mut out = Vec::new();
    for module in all.values() {
        let name = &module.name;
        let mut entry = json!({ "name": name, "description": module.description, "origin": null, "changed": null });
        if let Some(origin) = &module.origin {
            entry["origin"] = json!({ "url": origin.url, "path": origin.path, "sha": origin.sha, "ref": origin.r#ref });
            let synced = format!("{}:{}", origin.sha, origin.path);
            let base = git(home, &["rev-parse", "--verify", "-q", &synced]).map(|_| synced).or_else(|_| {
                let commit = git(home, &["log", "-1", "--format=%H", "--", &format!("modules/{name}/.origin")])?;
                if commit.is_empty() {
                    return Err(commit);
                }
                Ok(format!("{commit}:modules/{name}"))
            });
            if let Ok(base) = base {
                let local = local_tree(home, name)?;
                let diff = git_command(home, &["diff", "--quiet", &base, &local, "--", ":(exclude).origin"]).status();
                entry["changed"] = diff.is_ok_and(|s| s.code() == Some(1)).into();
            }
            if fetch_upstream {
                let head = fetched
                    .entry((origin.url.clone(), origin.r#ref.clone()))
                    .or_insert_with(|| fetch(home, &origin.url, &origin.r#ref).ok())
                    .clone();
                let behind = head.and_then(|head| {
                    let range = format!("{}..{head}", origin.sha);
                    git(home, &["rev-list", "--count", &range, "--", &origin.path]).ok()?.parse::<u64>().ok()
                });
                entry["behind"] = behind.into();
            }
        }
        entry["warnings"] = warnings(home, module, &all).into();
        out.push(entry);
    }
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    Ok(())
}

fn add(home: &Path, url: &str, path: &str, name: Option<&str>, r#ref: &str) -> Result<()> {
    let path = path.trim_matches('/');
    let name = name.unwrap_or_else(|| path.rsplit('/').next().unwrap_or(path));
    if !valid_name(name) {
        return Err(format!("{name} is not a valid module name: use lowercase letters, digits and -"));
    }
    let dir = format!("modules/{name}");
    if home.join(&dir).exists() {
        return Err(format!("{dir} already exists"));
    }
    let sha = fetch(home, url, r#ref)?;
    upstream_manifest(home, &sha, path)?;
    git(home, &["read-tree", &format!("--prefix={dir}/"), "-u", &format!("{sha}:{path}")])?;
    let origin = ModuleOrigin { url: url.into(), path: path.into(), sha: sha.clone(), r#ref: r#ref.into() };
    write_origin(home, name, &origin)?;
    commit(home, &format!("Add {name} from {url}@{}", short(&sha)), &[name.into()])?;
    warn_dependencies(home, &[name.into()]);
    println!("added {dir} from {url}@{}", short(&sha));
    Ok(())
}

fn diff(home: &Path, name: &str, upstream: bool) -> Result<()> {
    let origin = origin_of(home, name)?;
    let base = format!("{}:{}", origin.sha, origin.path);
    let to = if upstream {
        format!("{}:{}", fetch(home, &origin.url, &origin.r#ref)?, origin.path)
    } else {
        local_tree(home, name)?
    };
    let status = git_command(home, &["diff", &base, &to]).status().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!(
            "cannot diff against {base}: is its commit fetched? (swb module diff {name} --upstream fetches it)"
        ));
    }
    Ok(())
}

/// The tree merging the committed module with its upstream at `head`, and the conflicted paths.
fn merge(home: &Path, name: &str, origin: &ModuleOrigin, head: &str) -> Result<(String, BTreeSet<String>)> {
    let out = git_command(
        home,
        &[
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-X",
            "ignore-space-change",
            &format!("--merge-base={}:{}", origin.sha, origin.path),
            &format!("HEAD:modules/{name}"),
            &format!("{head}:{}", origin.path),
        ],
    )
    .output()
    .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines();
    match (out.status.code(), lines.next()) {
        (Some(0 | 1), Some(tree)) => Ok((tree.into(), lines.map(|p| format!("modules/{name}/{p}")).collect())),
        _ => Err(format!("cannot merge {name}: {}", String::from_utf8_lossy(&out.stderr).trim())),
    }
}

fn pull(home: &Path, names: &[&str]) -> Result<()> {
    let all = installed(home);
    let mut pending: Vec<(String, Option<String>)> = if names.is_empty() {
        all.values().filter(|m| m.origin.is_some()).map(|m| (m.name.clone(), None)).collect()
    } else {
        names.iter().map(|n| (n.to_string(), None)).collect()
    };
    let mut heads: BTreeMap<(String, String), String> = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut merges = BTreeMap::new();
    while let Some((name, required_at)) = pending.pop() {
        if !seen.insert(name.clone()) {
            continue;
        }
        if !all.contains_key(&name) {
            return Err(format!("no module named {name}"));
        }
        let mut origin = origin_of(home, &name)?;
        refuse_changes(home, &name)?;
        let key = (origin.url.clone(), origin.r#ref.clone());
        let head = match required_at.or_else(|| heads.get(&key).cloned()) {
            Some(head) => head,
            None => heads.entry(key).or_insert(fetch(home, &origin.url, &origin.r#ref)?).clone(),
        };
        let manifest = upstream_manifest(home, &head, &origin.path)?;
        for dep in manifest["requires"].as_object().into_iter().flat_map(|r| r.keys()) {
            if all.get(dep).and_then(|d| d.origin.as_ref()).is_some_and(|o| o.url == origin.url) {
                pending.push((dep.clone(), Some(head.clone())));
            }
        }
        if origin.sha != head {
            let merged = merge(home, &name, &origin, &head)?;
            origin.sha = head;
            merges.insert(name, (origin, merged));
        }
    }
    if merges.is_empty() {
        println!("already up to date");
        return Ok(());
    }
    let mut conflicts = Vec::new();
    for (name, (origin, (tree, conflicted))) in &merges {
        let dir = format!("modules/{name}");
        git(home, &["rm", "-r", "-q", &dir])?;
        git(home, &["read-tree", &format!("--prefix={dir}/"), "-u", tree])?;
        write_origin(home, name, origin)?;
        git(home, &["add", "--", &format!("{dir}/.origin")])?;
        conflicts.extend(conflicted);
    }
    let names: Vec<String> = merges.keys().cloned().collect();
    if !conflicts.is_empty() {
        for path in conflicts {
            println!("conflict: {path}");
        }
        let dirs: Vec<String> = names.iter().map(|n| format!("modules/{n}")).collect();
        return Err(format!(
            "conflicts: resolve the markers and commit, or undo with git restore --staged --worktree {}",
            dirs.join(" ")
        ));
    }
    let mut groups: BTreeMap<(&str, &str), Vec<&str>> = BTreeMap::new();
    for (name, (origin, _)) in &merges {
        groups.entry((&origin.url, &origin.sha)).or_default().push(name);
    }
    let message: Vec<String> = groups
        .iter()
        .map(|((url, sha), names)| format!("Pull {} from {url}@{}", names.join(", "), short(sha)))
        .collect();
    commit(home, &message.join("; "), &names)?;
    warn_dependencies(home, &names);
    println!("{}", message.join("\n"));
    Ok(())
}

fn push(home: &Path, name: &str, to: Option<&str>, path: Option<&str>, branch: Option<&str>) -> Result<()> {
    let all = installed(home);
    let module = all.get(name).ok_or_else(|| format!("no module named {name}"))?;
    refuse_changes(home, name)?;
    let current = module.origin.as_ref();
    let origin = match (to, current) {
        (Some(url), _) => ModuleOrigin {
            url: url.into(),
            path: path.unwrap_or(name).trim_matches('/').into(),
            sha: String::new(),
            r#ref: branch.unwrap_or("main").into(),
        },
        (None, Some(origin)) => origin.clone(),
        (None, None) => return Err(format!("{name} is local-only: publish it with swb module push {name} --to <url>")),
    };
    let target = branch.unwrap_or(&origin.r#ref);
    let head = fetch(home, &origin.url, &origin.r#ref).ok();
    let parent = if target == origin.r#ref {
        head.clone()
    } else {
        fetch(home, &origin.url, target).ok().or_else(|| head.clone())
    };
    let exists = head
        .as_ref()
        .is_some_and(|h| git(home, &["rev-parse", "--verify", "-q", &format!("{h}:{}", origin.path)]).is_ok());
    if exists && !current.is_some_and(|c| c.url == origin.url && c.path == origin.path) {
        return Err(format!("{} already has {}: add it with swb module add instead", origin.url, origin.path));
    }
    let subtree = |sha: &str| git(home, &["rev-parse", &format!("{sha}:{}", origin.path)]).ok();
    if exists && current.is_some_and(|c| head.as_deref().is_some_and(|h| c.sha != h && subtree(&c.sha) != subtree(h))) {
        return Err(format!(
            "{} has changed since {name} was last synced: pull first (swb module pull {name})",
            origin.url
        ));
    }
    let manifest_path = format!("modules/{name}/module.json");
    let mut manifest: Value = fs::read_to_string(home.join(&manifest_path))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let mut filled = false;
    for (dep, minimum) in manifest.get_mut("requires").and_then(Value::as_object_mut).into_iter().flatten() {
        let elsewhere =
            all.get(dep).and_then(|d| d.origin.as_ref()).filter(|o| o.url != origin.url && !o.sha.is_empty());
        if let Some(dep_origin) = elsewhere.filter(|o| minimum.as_str() != Some(&o.sha)) {
            *minimum = dep_origin.sha.clone().into();
            filled = true;
        }
    }
    if filled {
        let text = format!("{}\n", serde_json::to_string_pretty(&manifest).unwrap());
        fs::write(home.join(&manifest_path), text).map_err(|e| e.to_string())?;
    }
    let pushed = upload(home, name, &origin.path, parent.as_deref(), &origin.url, target);
    let synced = target == origin.r#ref;
    if filled && !(synced && matches!(pushed, Ok(Some(_)))) {
        let _ = git(home, &["checkout", "--", &manifest_path]);
    }
    let Some(pushed) = pushed? else {
        println!("{name} has nothing to push");
        return Ok(());
    };
    if synced {
        write_origin(home, name, &ModuleOrigin { sha: pushed.clone(), ..origin.clone() })?;
        commit(home, &format!("Push {name} to {}@{}", origin.url, short(&pushed)), &[name.into()])?;
    }
    println!("pushed {name} to {} {target}@{}", origin.url, short(&pushed));
    Ok(())
}

/// Commits the module as `path` of `parent` and pushes it to `branch`; `None` when that would change nothing.
fn upload(
    home: &Path,
    name: &str,
    path: &str,
    parent: Option<&str>,
    url: &str,
    branch: &str,
) -> Result<Option<String>> {
    let tree = local_tree(home, name)?;
    let pushed_tree = with_index(home, |git| {
        if let Some(parent) = parent {
            git(&["read-tree", parent])?;
            git(&["rm", "-r", "--cached", "-q", "--ignore-unmatch", path])?;
        }
        git(&["read-tree", &format!("--prefix={path}/"), &tree])?;
        git(&["write-tree"])
    })?;
    if parent.is_some_and(|p| git(home, &["rev-parse", &format!("{p}^{{tree}}")]).as_ref() == Ok(&pushed_tree)) {
        return Ok(None);
    }
    let parents: Vec<&str> = parent.iter().flat_map(|p| ["-p", p]).collect();
    let message = format!("Update {name}");
    let commit_tree = [identity(home).as_slice(), &["commit-tree", &pushed_tree], &parents, &["-m", &message]].concat();
    let pushed = git(home, &commit_tree)?;
    git(home, &["push", "-q", url, &format!("{pushed}:refs/heads/{branch}")])?;
    Ok(Some(pushed))
}
