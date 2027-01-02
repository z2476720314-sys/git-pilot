"""Preview or initialize an explicitly new stand-alone project. Never publish."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ASSETS = Path(__file__).resolve().parents[1] / "assets"
FILES = {".gitignore": "gitignore", ".gitattributes": "gitattributes"}
LOCAL = b"git-pilot:local-v2"
MARKERS = {b"<!-- git-pilot:v1 -->", b"<!-- new-project-git:v1 -->"}
SMALL = {"local-only", "single-entry"}
STANDARD = {"github", "shared", "service", "multi-module", "persistent", "integration"}
STRICT = {"parallel", "multi-service", "sensitive", "bulk-write", "external-write",
          "migration", "breaking", "release", "production"}


class Blocked(Exception):
    pass


def guard(ok: bool, reason: str) -> None:
    if not ok:
        raise Blocked(reason)


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    env = dict(os.environ, LC_ALL="C", GIT_OPTIONAL_LOCKS="0",
               GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
    return subprocess.run(["git", "-C", str(root), *args], stdin=subprocess.DEVNULL,
                          capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=20, env=env)


def linked(p: Path) -> bool:
    return p.is_symlink() or bool(getattr(p.lstat(), "st_file_attributes", 0) & 0x400)


def check(root: Path) -> str:
    guard(not any(key in os.environ for key in (
        "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_CONFIG_PARAMETERS", "GIT_TEMPLATE_DIR")), "git_environment_override")
    # Keep transport settings inherited from the agent. Reject repository redirection.
    for key, value in os.environ.items():
        if key.upper().startswith("GIT_CONFIG_KEY_"):
            guard(value.casefold() not in {"core.worktree", "core.bare", "init.templatedir",
                                          "include.path", "extensions.worktreeconfig"}
                  and not value.casefold().startswith("includeif."), "git_config_override")
    guard(root.is_absolute() and ".." not in root.parts, "absolute_path_required")
    guard(root.parent != root and root.parent.is_dir(), "dedicated_parent_required")
    guard(root != Path.home(), "home_directory")
    exists = os.path.lexists(root)
    for parent in root.parents:
        guard(not linked(parent), "linked_parent")
        guard(not os.path.lexists(parent / ".git"), "inside_repo")
        guard(not ((parent / "HEAD").is_file() and (parent / "objects").is_dir()
                   and (parent / "refs").is_dir()), "inside_bare_repo")
    if exists:
        guard(not linked(root) and root.is_dir(), "linked_or_not_directory")
        if any(root.iterdir()):
            meta, rules = root / ".git", root / "AGENTS.md"
            guard(os.path.lexists(meta) and not linked(meta), "existing_project")
            folder = meta / "git-pilot"
            marker = folder / "managed"
            guard(not os.path.lexists(folder) or not linked(folder), "linked_registry")
            if os.path.lexists(marker):
                guard(marker.is_file() and not linked(marker) and marker.stat().st_size < 64
                      and marker.read_bytes().strip() == LOCAL, "invalid_local_marker")
            else:
                guard(rules.is_file() and not linked(rules), "existing_project")
                with rules.open("rb") as stream:
                    guard(stream.readline(128).strip() in MARKERS, "unmanaged_project")
            top = git(root, "rev-parse", "--show-toplevel")
            guard(top.returncode == 0 and Path(top.stdout.strip()).samefile(root),
                  "invalid_git_root")
            guard(all((root / f).is_file() and not linked(root / f) for f in FILES),
                  "incomplete_project_rules")
            return "managed"
    probe = git(root if exists else root.parent, "rev-parse", "--git-dir")
    guard(probe.returncode == 128 and "not a git repository" in probe.stderr.lower(),
          "git_context_not_empty_or_unknown")
    return "eligible"


def workflow(root: Path, state: str, facts: list[str]) -> dict:
    """Report a recommendation, never an authorization or an instruction to push."""
    signals = set(facts)
    if state == "managed":
        remote = git(root, "remote")
        worktrees = git(root, "worktree", "list", "--porcelain", "-z")
        head = git(root, "symbolic-ref", "--quiet", "HEAD")
        if remote.returncode or worktrees.returncode or head.returncode:
            signals.add("check-repository")
        if remote.stdout.strip():
            signals.add("has-remote")
        if head.stdout.strip() != "refs/heads/main":
            signals.add("off-main")
        # Existing paths do not establish simultaneous edits. The shared coordinator
        # separately checks write ownership and the one approved verification checkout.
        if any((root / marker).exists() for marker in
               ("pnpm-workspace.yaml", "go.work", "lerna.json", "nx.json")):
            signals.add("multi-module")
    if signals & STRICT:
        level = "strict"
    elif signals == SMALL:
        level = "light"
    else:
        level = "standard"
    return {"level": level, "signals": sorted(signals)}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="absolute path of the new project")
    parser.add_argument("--apply", action="store_true", help="create only in an eligible directory")
    parser.add_argument("--fact", action="append", default=[], choices=sorted(SMALL | STANDARD | STRICT),
                        help="repeat for observed project and task properties, never a permission")
    args = parser.parse_args()
    root = args.root
    changes = []
    try:
        state = check(root)
        if args.apply and state == "eligible":
            templates = {f: (ASSETS / src).read_bytes() for f, src in FILES.items()}
            templates[".git/info/exclude"] = b"/AGENTS.md\n"
            templates["AGENTS.md"] = b"<!-- " + LOCAL + b" -->\n" + (ASSETS / "AGENTS.md").read_bytes()
            templates[".git/git-pilot/managed"] = LOCAL + b"\n"
            if not root.exists():
                root.mkdir()
                changes.append("directory")
            guard(check(root) == "eligible", "target_changed")
            # Reserve the Git metadata directory exclusively before running git init.
            (root / ".git").mkdir()
            changes.append(".git")
            guard({p.name for p in root.iterdir()} == {".git"}, "concurrent_files")
            guard(git(root, "init", "-q", "--initial-branch=main", "--template=").returncode == 0,
                  "git_init_failed")
            head = git(root, "symbolic-ref", "HEAD")
            guard(head.returncode == 0 and head.stdout.strip() == "refs/heads/main",
                  "unexpected_initial_branch")
            for name in ("info", "git-pilot"):
                folder = root / ".git" / name
                folder.mkdir(exist_ok=True)
                guard(not linked(folder), "linked_registry")
            for dest, data in templates.items():
                with (root / dest).open("xb") as stream:
                    changes.append(dest)
                    stream.write(data)
            guard(git(root, "check-ignore", "--quiet", "--", "AGENTS.md").returncode == 0,
                  "local_rules_not_ignored")
            guard(check(root) == "managed", "verification_failed")
            state = "created"
        print(json.dumps({"status": state, "created": changes,
                          "workflow": workflow(root, state, args.fact),
                          "baseline": list(FILES) if state == "created" else []}))
        return 0
    except (Blocked, OSError, subprocess.SubprocessError) as exc:
        reason = str(exc) if isinstance(exc, Blocked) else type(exc).__name__
        print(json.dumps({"status": "partial" if changes else "blocked",
                          "reason": reason, "created": changes}))
        return 3 if changes else 2


if __name__ == "__main__":
    sys.exit(main())
