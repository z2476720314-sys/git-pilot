"""One development checkout and one Git coordinator. Local SQLite coordination."""
from __future__ import annotations

from contextlib import contextmanager, closing
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import time

from init_project import check, git, guard, linked


def output(root, *args):
    r = git(root, *args)
    guard(r.returncode == 0, "git_" + args[0] + "_failed")
    return r.stdout.rstrip("\n")


def task_name(name):
    guard(name and re.fullmatch(
        r"(feat|fix|refactor|perf|test|docs|chore|hotfix)/[a-z0-9][a-z0-9._/-]*", name),
        "use_task_branch")
    return name


def inventory(root):
    common = Path(output(root, "rev-parse", "--path-format=absolute", "--git-common-dir"))
    entries = []
    for row in output(root, "worktree", "list", "--porcelain", "-z").split("\0\0"):
        if not row:
            continue
        parts = dict(field.partition(" ")[::2] for field in row.split("\0") if field)
        guard("worktree" in parts, "invalid_worktree_list")
        entries.append({"path": str(Path(parts["worktree"])), "head": parts.get("HEAD"),
                        "branch": parts.get("branch"), "detached": "detached" in parts,
                        "locked": "locked" in parts})
    guard(entries and (Path(entries[0]["path"]) / ".git").samefile(common),
          "unsupported_primary_layout")
    return common, entries


def public(s):
    data = {k: v for k, v in s.items() if k not in {"holder", "parallel", "options"}}
    if s.get("parallel"):
        pool = s["parallel"]
        data["parallel"] = {**pool, "jobs": {
            key: {k: v for k, v in job.items() if k not in {"holder", "keys", "reviewed"}}
            for key, job in pool["jobs"].items()}}
    if s.get("options"):
        info = s["options"]
        ready = all(j["state"] not in {"editing", "waiting"} for j in info["items"].values())
        data["options"] = {**info, "items": {
            key: {k: v for k, v in job.items() if k not in {"holder", "manifest"}
                  and (ready or k == "state")}
            for key, job in info["items"].items()}}
    if s.get("state") == "active":
        data["needs_review"] = time.time() - s["updated"] > 1800
    return data


def load_state(db):
    row = db.execute("SELECT data FROM pilot WHERE id=1").fetchone()
    state = json.loads(row[0]) if row else {"state": "idle", "revision": 0}
    guard(isinstance(state, dict) and state.get("state") in {"idle", "active", "paused", "done"}
          and isinstance(state.get("revision"), int), "invalid_coordination_state")
    return state


def state_path(common):
    folder = common / "git-pilot"
    store = folder / "state.sqlite3"
    for item in (folder, store):
        guard(not os.path.lexists(item) or not linked(item), "linked_registry")
    return store


def view(root):
    common, entries = inventory(root)
    store = state_path(common)
    state = {"state": "idle", "revision": 0}
    if store.is_file():
        with closing(sqlite3.connect(store.as_uri()+"?mode=ro", uri=True, timeout=5)) as db:
            state = load_state(db)
    return {"primary": entries[0]["path"], "worktrees": entries, "coordination": public(state)}


@contextmanager
def transaction(root):
    meta = root / ".git"
    guard(meta.is_dir() and not linked(meta), "primary_only")
    common, trees = inventory(root)
    guard(meta.samefile(common) and root.samefile(trees[0]["path"]), "primary_only")
    store = state_path(common)
    store.parent.mkdir(exist_ok=True)
    with closing(sqlite3.connect(store, timeout=10)) as db:
        # A rejected first claim must still leave an inspectable, empty registry.
        db.execute("CREATE TABLE IF NOT EXISTS pilot (id INTEGER PRIMARY KEY, data TEXT NOT NULL)")
        db.execute("BEGIN IMMEDIATE")
        state = load_state(db)
        _, trees = inventory(root)
        verify = state.get("verify")
        info = state.get("options", {})
        extra = {Path(j["path"]): j["head"] for j in info.get("items", {}).values()
                 if info.get("mode") == "code" and j.get("path")}
        guard(len(trees) == 1 + bool(verify) + len(extra), "unexpected_worktree_inspect_first")
        if extra:
            for row in trees[1:]:
                guard(row["detached"] and extra.get(Path(row["path"])) == row["head"],
                      "experiment_checkout_changed")
        if verify:
            other = trees[1]
            guard(other["detached"] and other["head"] == verify["head"]
                  and Path(other["path"]) == Path(verify["path"]), "verify_tree_changed")
        yield state
        state["updated"] = int(time.time())
        state["revision"] += 1
        db.execute("INSERT OR REPLACE INTO pilot VALUES(1,?)", (json.dumps(state),))
        db.commit()


def fingerprint(ticket):
    return hashlib.sha256(ticket.encode("ascii")).hexdigest()


def bind(s, data):
    if (s.get("branch"), s.get("head")) != (data["branch"], data["head"]):
        s.pop("mergeNotice", None)
    s.update({k: data[k] for k in ("head", "branch", "staged", "changes")})


def acquire(s, args, data):
    if args.action == "recover":
        guard(s["state"] == "active" and args.confirmed_stopped and
              args.revision == s["revision"] and args.branch == data["branch"]
              and args.base == data["head"], "confirm_current_handoff")
        guard(data["branch"] in {s["branch"], s["task"], "main"}, "unexpected_branch")
        for job in s.get("parallel", {}).get("jobs", {}).values():
            if job["state"] == "editing":
                job.pop("holder", None)
                job["state"] = "held"
        for item in s.get("options", {}).get("items", {}).values():
            if item["state"] == "editing":
                item.pop("holder", None)
                item["state"] = "stopped"
    else:
        guard(s["state"] != "active", "writer_busy")
        if s["state"] == "paused":
            guard(not args.task or args.task == s["task"], "resume_existing_task")
            guard((data["branch"], data["head"]) == (s["branch"], s["head"]),
                  "handoff_head_changed")
        else:
            task = task_name(args.task)
            guard(s.get("task") != task, "task_already_finished")
            guard(data["branch"] in {"main", task}, "review_current_branch")
            if s["state"] == "done":
                guard(not data["changes"], "review_existing_edits")
            s.update(task=task, note="", verify=None)
            for key in ("reviews", "reviewAuthors", "reviewStrict", "reviewBlocks"):
                s.pop(key, None)
    ticket = secrets.token_hex(24)
    s.update(state="active", holder=fingerprint(ticket))
    bind(s, data)
    return ticket


def require_owner(s, args, data):
    guard(s["state"] == "active" and args.ticket and
          secrets.compare_digest(s["holder"], fingerprint(args.ticket)), "writer_not_owner")
    guard((s["branch"], s["head"]) == (data["branch"], data["head"]),
          "branch_or_head_changed")
    if s.get("verify"):
        guard(args.action in {"verify-open", "verify-close", "renew", "handoff"}, "verification_active")


def release(s, args, data):
    if args.action == "finish":
        guard(not data["changes"], "unfinished_changes")
        guard(data["branch"] == "main", "handoff_until_integrated")
    note = (args.note or "").strip()
    guard(len(note) <= 500 and (note or args.action == "finish"), "short_handoff_note_required")
    s.update(state="done" if args.action == "finish" else "paused", note=note)
    s.pop("holder", None)


def require_review(s, phase, branch, base, head):
    receipt = s.get("reviews", {}).get(phase, {})
    guard(receipt.get("status") == "passed" and receipt.get("head") == head
          and receipt.get("branch") == branch and receipt.get("base") == base,
          phase + "_review_required")


def protect_local_rules(root, *commits):
    """Do not let a switch or fast-forward replace an ignored local bootstrap."""
    if not (root / ".git" / "git-pilot" / "managed").is_file():
        return
    for commit in dict.fromkeys(commits):
        names = output(root, "ls-tree", "--name-only", "-z", commit).split("\0")
        guard(not any(n.casefold() == "agents.md" for n in names), "local_rules_conflict")


def integrate(root, s, args, data):
    """Only fast-forward the same primary checkout to a separately approved commit."""
    guard(not data["changes"] and data["branch"] == s["task"] and
          data["head"] == args.base, "review_task_before_integration")
    guard(output(root, "rev-parse", "refs/heads/main") == args.main,
          "main_changed")
    guard(not s.get("reviewBlocks", {}).get("push:" + args.base), "push_changes_unresolved")
    target = args.approved_target
    if data["has_remote"]:
        guard(args.merged_pr and output(root, "rev-parse", "refs/remotes/origin/main") == target,
              "verify_merged_pr_and_origin_main")
        # Local main may lag the reviewed PR base. Verify both before switching.
        reviewed = s.get("reviews", {}).get("merge", {}).get("base")
        guard(reviewed, "merge_review_required")
        require_review(s, "merge", data["branch"], reviewed, args.base)
        guard(git(root, "merge-base", "--is-ancestor", reviewed, target).returncode == 0,
              "reviewed_base_not_integrated")
    else:
        require_review(s, "merge", data["branch"], args.main, args.base)
        guard(not args.merged_pr and target == args.base, "expected_approved_task_head")
    guard(git(root, "merge-base", "--is-ancestor", args.main, target).returncode == 0,
          "not_fast_forward")
    protect_local_rules(root, args.base, args.main, target)
    args.started = True
    output(root, "switch", "--no-overwrite-ignore", "main")
    guard(output(root, "rev-parse", "HEAD") == args.main, "unconfirmed_main_changed")
    output(root, "merge", "--no-overwrite-ignore", "--ff-only", target)
    guard(output(root, "rev-parse", "HEAD") == target and
          output(root, "symbolic-ref", "HEAD") == "refs/heads/main", "unconfirmed_integration")
    return "integrated"


def open_verify(root, s, args, data):
    guard(args.base == data["head"] != "unborn", "verify_exact_head_only")
    if s.get("verify"):
        guard(s["verify"]["head"] == args.base, "verification_active")
        return "verification_reused"
    path = root.parent / (".git-pilot-verify-" + secrets.token_hex(10))
    guard(not os.path.lexists(path) and check(path) == "eligible", "verify_path_busy")
    args.started = True
    output(root, "worktree", "add", "--detach", str(path), args.base)
    _, trees = inventory(root)
    guard(len(trees) == 2 and trees[1]["detached"] and trees[1]["head"] == args.base
          and path.samefile(trees[1]["path"]), "verify_checkout_uncertain")
    s["verify"] = {"path": str(path), "head": args.base}
    return "verification_opened"


def close_verify(root, s, args):
    info = s.get("verify")
    guard(info, "no_managed_verification")
    path = Path(info["path"])
    guard(path.is_absolute() and path.parent == root.parent and
          re.fullmatch(r"\.git-pilot-verify-[a-f0-9]{20}", path.name)
          and path.is_dir() and not linked(path) and not linked(path / ".git")
          and path.resolve().parent == root.parent.resolve(), "verify_path_invalid")
    common, trees = inventory(path)
    guard(common.samefile(root / ".git") and len(trees) == 2 and trees[1]["detached"]
          and Path(trees[1]["path"]).samefile(path) and not trees[1]["locked"]
          and trees[1]["head"] == info["head"], "verify_ownership_changed")
    guard(not output(path, "status", "--porcelain", "--ignored", "-uall"),
          "verify_files_to_preserve")
    args.started = True
    output(root, "worktree", "remove", str(path))
    guard(not os.path.lexists(path) and len(inventory(root)[1]) == 1, "verify_removal_uncertain")
    s["verify"] = None
    return "verification_closed"
