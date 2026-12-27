"""Reads and parses git diffs, for diffs.refresh and diffs.show."""
import hashlib, json, os, re, subprocess, sys

SWB = os.environ.get("SWB", "swb")
# macOS's /usr/bin/git looks up the real one on every call, which takes longer than some of the calls.
GIT = next(filter(os.path.exists, ("/Library/Developer/CommandLineTools/usr/bin/git",)), "git")
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
MAX_FILE_LINES = 5000
MAX_PATCH = 3_000_000
FORMAT = "2"  # bump when parse() changes, so stored diffs are read again
IMAGE = re.compile(r"\.(png|jpe?g|gif|webp|svg)$", re.I)
DIFF = ["--no-color", "--full-index", "--no-ext-diff", "--no-textconv", "-M", "-U3", "--diff-algorithm=histogram", "--src-prefix=a/", "--dst-prefix=b/"]


def swb(*args, payload=None):
    done = subprocess.run([SWB, *args], input=payload, capture_output=True, text=True)
    if done.returncode:
        sys.exit(done.stderr or f"swb {args[0]} {args[1]} failed")
    return done.stdout


def start(root, *args, index=None, stdin=None):
    """Starts a git call to `finish` later, so that several can run at once."""
    env = {**os.environ, "GIT_OPTIONAL_LOCKS": "0"}
    if index:
        env["GIT_INDEX_FILE"] = index
    # Files over bigFileThreshold count as binary, so a stray data dump can't stall the diff.
    return subprocess.Popen([GIT, "-C", root, "-c", "core.quotepath=off", "-c", "core.bigFileThreshold=1m", *args],
                            stdin=stdin or subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)


def finish(call, input=None, check=True):
    try:
        out, error = call.communicate(input, timeout=30)
    except subprocess.TimeoutExpired:
        call.kill()
        raise
    if check and call.returncode:
        raise RuntimeError(error.decode(errors="replace").strip() or "git failed")
    return out.decode(errors="replace")


def git(root, *args, input=None, index=None, check=True):
    return finish(start(root, *args, index=index, stdin=subprocess.PIPE if input else None), input, check)


def diff_commits(root, shas):
    """Each commit's patch against its first parent, by sha, read in one git process."""
    out = git(root, "show", "--format=%x00%H", "--diff-merges=first-parent", *DIFF, *shas, "--")
    parts = re.split(r"^\0([0-9a-f]{40,64})$", out, flags=re.M)[1:]
    return dict(zip(parts[::2], parts[1::2]))


def parse(patch):
    files, size = [], 0
    for section in re.split(r"^(?=diff --git )", patch, flags=re.M)[1:]:
        at = re.search(r"^@@ ", section, re.M)
        head, hunks = (section[:at.start()], section[at.start():].rstrip("\n")) if at else (section, "")

        def field(pattern):
            match = re.search(pattern, head, re.M)
            return match and match[1].rstrip("\t").strip('"')

        old, new = field(r'^--- "?a/(.*)'), field(r'^\+\+\+ "?b/(.*)')
        renamed = field(r"^rename from (.*)")
        path = field(r"^rename to (.*)") or new or old or field(r'^diff --git .* "?b/(.*)')
        blobs = re.search(r"^index (\w+)\.\.(\w+)", head, re.M)
        image = blobs and IMAGE.search(path) and dict(zip(("before", "after"), (b if b.strip("0") else None for b in blobs.groups())))
        if image:
            hunks = ""
        lines = hunks.split("\n") if hunks else []
        cut = max(0, len(lines) - MAX_FILE_LINES)
        if cut:
            hunks = "\n".join(lines[:MAX_FILE_LINES])
        if size + len(hunks) > MAX_PATCH:
            hunks, cut = "", len(lines)
        size += len(hunks)
        files.append({
            "path": path,
            "old": renamed,
            "status": "added" if "\nnew file mode" in head else "deleted" if "\ndeleted file mode" in head else "renamed" if renamed else "modified",
            "binary": bool(re.search(r"^Binary files ", head, re.M)),
            "adds": sum(line.startswith("+") for line in lines),
            "dels": sum(line.startswith("-") for line in lines),
            "hunks": hunks,
            "cut": cut,
            **({"image": image} if image else {}),
        })
    return files


def stored(root, rev, patch):
    files = json.dumps(parse(patch), ensure_ascii=False)
    return {"root": root, "rev": rev, "hash": f"{FORMAT}:{hashlib.sha1(files.encode()).hexdigest()}", "files": files}
