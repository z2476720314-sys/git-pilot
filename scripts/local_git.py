"""Local Git operations for projects initialized by Git Pilot. No remote writes."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile

from init_project import Blocked, check, git, guard
import coordination as desk


def read(root, *args):
    r = git(root, *args)
    guard(r.returncode == 0, "git_" + args[0] + "_failed")
    return r.stdout.rstrip("\n")


def current(root):
    branch = read(root, "symbolic-ref", "--quiet", "HEAD")
    guard(branch.startswith("refs/heads/"), "not_local_branch")
    r = git(root, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
    if r.returncode:
        guard(git(root, "show-ref", "--verify", "--quiet", branch).returncode == 1,
              "unreadable_head")
        return branch[11:], "unborn"
    return branch[11:], r.stdout.strip()


def staged(root):
    return set(read(root, "diff", "--cached", "--no-renames", "--name-only", "-z").split("\0")) - {""}


def inspect(root):
    branch, head = current(root)
    changes = read(root, "status", "--porcelain=v1", "-z", "--no-renames")
    return {"branch": branch, "head": head, "staged": len(staged(root)),
            "changes": changes.count("\0"), "has_remote": bool(read(root, "remote"))}


def ready(root):
    meta = Path(read(root, "rev-parse", "--absolute-git-dir"))
    for name in ("index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD",
                 "rebase-apply", "rebase-merge", "sequencer", "BISECT_LOG"):
        guard(not (meta / name).exists(), "operation_in_progress")
    guard(not read(root, "ls-files", "-u"), "unmerged")
    return meta


def begin(root, args):
    desk.task_name(args.branch)
    read(root, "check-ref-format", "--branch", args.branch)
    ref = "refs/heads/main" if args.source == "main" else "refs/remotes/origin/main"
    guard(read(root, "rev-parse", "--verify", ref + "^{commit}") == args.base,
          "base_changed")
    branch, before = current(root)
    if branch == args.branch:
        return "resumed"
    guard(branch == "main", "stay_on_current_task")
    guard(git(root, "show-ref", "--verify", "--quiet",
              "refs/heads/" + args.branch).returncode == 1, "review_existing_branch")
    guard(not read(root, "status", "--porcelain"), "preserve_edits_before_switch")
    guard(git(root, "merge-base", "--is-ancestor", "HEAD", args.base).returncode == 0,
          "review_local_main")
    desk.protect_local_rules(root, before, args.base)
    args.started = True
    read(root, "switch", "--no-overwrite-ignore", "--no-track", "-c", args.branch, args.base)
    guard(current(root) == (args.branch, args.base), "check_branch_result")
    return "started"


def allowed(path):
    p = Path(path.lower())
    name = p.name
    if any(part in {".git", ".codex_backup", ".ssh", "node_modules", ".venv", "__pycache__",
                    "logs", "browser-profile", "secrets", "backups"} for part in p.parts):
        return False
    if name == ".env" or name.startswith(".env."):
        return name in {".env.example", ".env.sample", ".env.template"}
    return name not in {"credentials.json", "id_rsa", "id_ed25519", "secrets.json", "cookies.json"} \
        and not name.endswith((".pfx", ".key", ".pem", ".p12", ".db", ".sqlite", ".sqlite3",
                               ".log", ".bak"))


def identity(root):
    opts = []
    name = git(root, "config", "--get", "user.name")
    email = git(root, "config", "--get", "user.email")
    guard(email.returncode == 0 and email.stdout.strip(), "identity_required")
    if not name.stdout.strip():
        match = re.fullmatch(r"(?:[0-9]+\+)?([a-zA-Z0-9-]+)@users\.noreply\.github\.com",
                             email.stdout.strip(), re.I)
        guard(name.returncode in (0, 1) and match, "identity_required")
        opts.extend(["-c", "user.name=" + match[1]])
    return opts


def scan(root, mode, ref, files):
    scanner = Path(__file__).resolve().with_name("privacy.mts")
    result = subprocess.run(["node", str(scanner), str(root), mode, ref, *files],
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=90)
    code = result.stdout.decode("ascii", "replace").strip()
    guard(result.returncode == 0 and code == "checked",
          code if re.fullmatch(r"[a-z_]{1,60}", code) else "privacy_scan_failed")


def commit(root, meta, args, state):
    expected = (args.branch, args.base)
    guard(current(root) == expected, "branch_or_head_changed")
    paths = set(args.file)
    guard(paths == staged(root), "review_file_scope")
    guard(all(allowed(path) for path in paths), "private_or_generated_path")
    guard(read(root, "write-tree") == args.tree, "staged_tree_changed")
    scan(root, "tree", args.tree, args.file)
    desk.require_review(state, "commit", args.branch, args.base, args.tree)
    guard(args.message.strip() and "\n" not in args.message and "\r" not in args.message,
          "invalid_message")
    for hook in ("pre-commit", "prepare-commit-msg", "commit-msg", "post-commit"):
        hook_path = root / read(root, "rev-parse", "--git-path", "hooks/" + hook)
        guard(not hook_path.is_file(), "review_active_commit_hook")
    if args.branch == "main":
        guard(not read(root, "remote"), "use_task_branch")
    opts = identity(root)
    read(root, "diff", "--cached", "--check")
    # A private index pins reviewed content even if a separate process stages files.
    with tempfile.TemporaryDirectory(dir=meta, prefix="git-pilot-") as folder:
        guard(Path(folder).resolve().parent == meta.resolve(), "unexpected_temp_path")
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(folder) / "index"),
                   GIT_TERMINAL_PROMPT="0", GIT_NO_LAZY_FETCH="1")
        for key in ("EMAIL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"):
            env.pop(key, None)
        def isolated(*argv):
            return subprocess.run(["git", "-C", str(root), *argv], env=env,
                                  stdin=subprocess.DEVNULL, capture_output=True, timeout=120)
        guard(isolated("read-tree", args.tree).returncode == 0, "cannot_prepare_tree")
        guard(read(root, "write-tree") == args.tree and current(root) == expected,
              "review_changed_state")
        args.started = True
        result = isolated(*opts, "commit", "-m", args.message)
        branch, head = current(root)
        if head == args.base and result.returncode:
            args.started = False
            raise Blocked("commit_failed_review_index")
        parents = [] if args.base == "unborn" else [args.base]
        guard(branch == args.branch and head != args.base and result.returncode == 0
              and read(root, "rev-list", "--parents", "-n", "1", head).split() == [head, *parents]
              and read(root, "rev-parse", head + "^{tree}") == args.tree
              and read(root, "show", "-s", "--format=%B", head) == args.message.strip(),
              "unconfirmed_check_head")
        scan(root, "commit", head, args.file)
        return head


def dispatch(root, meta, args, state):
    data = inspect(root)
    action = args.action
    if action in {"claim", "recover"}:
        if action == "claim" and args.task:
            desk.task_name(args.task)
            read(root, "check-ref-format", "--branch", args.task)
        ticket = desk.acquire(state, args, data)
        return {"status": "claimed" if action == "claim" else "recovered", "ticket": ticket, **data}
    desk.require_owner(state, args, data)
    if state.get("options"):
        info = state["options"]
        guard(action in {"renew", "handoff"} or
              (action in {"stage", "save"} and info.get("choice") in info["items"]
               and (info["mode"] == "preview" or info.get("applied"))), "waiting_for_choice")
        if action == "handoff":
            guard(not any(j["state"] == "editing" for j in info["items"].values()), "workers_active")
    pool = state.get("parallel")
    if pool and action != "renew":
        guard(not any(j["state"] == "editing" for j in pool["jobs"].values()), "workers_active")
        if action != "handoff":
            guard(action in {"stage", "save"} and pool["phase"] == "integrating"
                  and pool["queue"], "parallel_round_active")
            job = pool["jobs"][pool["queue"][0]]
            guard(set(args.file) == set(job["changed"]), "one_submission_at_a_time")
            for name, expected in job["reviewed"].items():
                file = root / name
                guard(not file.is_symlink() and file.resolve().is_relative_to(root.resolve()),
                      "submission_path_changed")
                actual = None
                if file.exists():
                    with file.open("rb") as stream:
                        digest = hashlib.sha256()
                        for block in iter(lambda: stream.read(131072), b""):
                            digest.update(block)
                        actual = digest.hexdigest()
                guard(actual == expected, "submission_changed")
    if action == "begin":
        guard(state["task"] == args.branch, "one_branch_per_task")
        status = begin(root, args)
    elif action == "stage":
        guard(not data["staged"], "review_existing_index")
        guard(all(allowed(f) and not Path(f).is_absolute() and ".." not in Path(f).parts
                  and f not in ("", ".", "./") and not (root / f).is_dir()
                  and not (root / f).is_symlink() for f in args.file), "exact_safe_files_required")
        matches = read(root, "--literal-pathspecs", "ls-files", "-z", "--cached",
                       "--others", "--exclude-standard", "--", *args.file)
        guard(set(matches.split("\0")) - {""} == set(args.file), "check_exact_paths")
        # Validate the full list before git add can mutate the shared index.
        delta = read(root, "--literal-pathspecs", "status", "--porcelain=v1", "-z",
                     "--no-renames", "-uall", "--", *args.file)
        changed = {row[3:] for row in delta.split("\0") if row}
        guard(changed == set(args.file), "include_unchanged_path")
        scan(root, "worktree", "-", args.file)
        args.started = True
        read(root, "--literal-pathspecs", "add", "--", *args.file)
        guard(staged(root) == set(args.file), "check_staged_paths")
        status = "staged"
    elif action == "save":
        args.saved = commit(root, meta, args, state)
        if pool:
            pool["jobs"][pool["queue"].pop(0)].update(state="saved", commit=args.saved)
        status = "saved"
    elif action in {"handoff", "finish"}:
        desk.release(state, args, data)
        status = state["state"]
    elif action == "verify-open":
        status = desk.open_verify(root, state, args, data)
    elif action == "verify-close":
        status = desk.close_verify(root, state, args)
    elif action == "integrate":
        status = desk.integrate(root, state, args, data)
    else:
        status = "renewed"
    if args.started:
        data = inspect(root)
    guard(not args.saved or data["head"] == args.saved, "unconfirmed_check_head")
    desk.bind(state, data)
    return {"status": status, **data}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("inspect")
    sub.add_parser("claim").add_argument("--task")
    recover = sub.add_parser("recover")
    recover.add_argument("--confirmed-stopped", action="store_true", required=True)
    recover.add_argument("--revision", type=int, required=True)
    recover.add_argument("--branch", required=True)
    recover.add_argument("--base", required=True)
    stage = sub.add_parser("stage")
    stage.add_argument("--file", action="append", required=True)
    opening = sub.add_parser("verify-open")
    opening.add_argument("--base", required=True)
    closing = sub.add_parser("verify-close")
    integration = sub.add_parser("integrate")
    integration.add_argument("--base", required=True)
    integration.add_argument("--main", required=True)
    integration.add_argument("--approved-target", required=True)
    integration.add_argument("--merged-pr", action="store_true")
    renew = sub.add_parser("renew")
    handoff = sub.add_parser("handoff")
    finish = sub.add_parser("finish")
    handoff.add_argument("--note", required=True)
    finish.add_argument("--note")
    start = sub.add_parser("begin")
    save = sub.add_parser("save")
    for op in (start, save, stage, opening, closing, renew, handoff, finish, integration):
        op.add_argument("--ticket", required=True)
    for op in (start, save):
        op.add_argument("--branch", required=True)
        op.add_argument("--base", required=True, help="expected full commit ID, or unborn for initial save")
    start.add_argument("--source", choices=("main", "origin/main"), default="main")
    save.add_argument("--tree", required=True, help="reviewed git write-tree result")
    save.add_argument("--file", action="append", required=True, help="one reviewed Git path")
    save.add_argument("--message", required=True)
    args = parser.parse_args()
    args.started = False
    args.saved = None
    root = args.root
    try:
        guard(check(root) == "managed", "unmanaged_project")
        if args.action == "inspect":
            result = {"status": "inspected", **inspect(root), **desk.view(root)}
        else:
            with desk.transaction(root) as state:
                result = dispatch(root, ready(root), args, state)
            result["coordination"] = desk.public(state)
        # This is a cue for the host, never an approval. Check only at final acceptance.
        coordination = result["coordination"]
        if args.action == "stage":
            result["nextAction"] = "review_commit"
            result["tree"] = read(root, "write-tree")
        if (coordination.get("state") in ("active", "paused")
                and result.get("branch") not in (None, "main")
                and result["branch"] == coordination.get("task")
                and not result.get("changes") and not result.get("staged")
                and not any(coordination.get(k) for k in ("parallel", "options", "verify"))):
            result["nextAction"] = "assess_merge"
        print(json.dumps(result))
        return 0
    except (Blocked, OSError, subprocess.SubprocessError, sqlite3.Error, ValueError) as error:
        reason = str(error) if isinstance(error, Blocked) else type(error).__name__
        uncertain = bool(args.started or args.saved or reason.startswith("unconfirmed") or
                         (args.action != "inspect" and not isinstance(error, Blocked)))
        reply = {"status": "unconfirmed" if uncertain else "blocked",
                 "reason": reason, "saved": args.saved}
        if reason == "handoff_until_integrated":
            reply["nextAction"] = "assess_merge"
        print(json.dumps(reply))
        return 3 if uncertain else 2


if __name__ == "__main__":
    raise SystemExit(main())
