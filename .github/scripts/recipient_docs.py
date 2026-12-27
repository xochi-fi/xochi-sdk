"""Classify an immutable PR merge. Only existing, non-executable docs qualify."""

import json
import os
from pathlib import Path
import re
import subprocess


EVIDENCE = b"tools/recipient/qualify/EVIDENCE.md"
ALLOWED = {EVIDENCE, b"tools/recipient/README.md", b"tools/recipient/CHANGELOG.md"}


def git(*args):
    return subprocess.check_output(["git", *args])


def changes(before, after):
    # No pathspec, rename detection, text decoding, or API truncation. A rename
    # becomes a deletion + addition, neither of which qualifies.
    raw = git("diff-tree", "-r", "--raw", "--no-commit-id", "--no-renames",
              "--no-abbrev", "-z", before, after)
    fields = raw.split(b"\0")
    if fields[-1] or len(fields) not in (3, 5, 7):
        return set()
    paths = set()
    for header, path in zip(fields[::2], fields[1::2]):
        if not re.fullmatch(rb":100644 100644 [0-9a-f]{40} [0-9a-f]{40} M", header):
            return set()
        if path not in ALLOWED or path in paths:
            return set()
        paths.add(path)
    return paths


def classify(pr, merge):
    base, head = pr["base"]["sha"], pr["head"]["sha"]
    if not all(re.fullmatch("[0-9a-f]{40}", sha) for sha in (base, head, merge)):
        return "full"
    if git("rev-list", "--parents", "-1", "HEAD").decode().split() != [merge, base, head]:
        return "full"

    # Check the whole PR as well as what actually landed in the tested merge.
    # A stale branch may include unrelated differences against today's base.
    ancestors = git("merge-base", "--all", base, head).decode().split()
    if len(ancestors) != 1:
        return "full"
    shallow = Path(git("rev-parse", "--git-path", "shallow").decode().strip())
    if shallow.exists() and set(shallow.read_bytes().split()).intersection(
        git("rev-list", f"{base}...{head}").split()
    ):
        return "full"
    paths = changes(ancestors[0], head)
    count = pr["changed_files"]
    if not paths or type(count) is not int or len(paths) != count or paths != changes(base, merge):
        return "full"
    return "evidence" if paths == {EVIDENCE} else "recipient"


if __name__ == "__main__":
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    print(classify(event["pull_request"], os.environ["GITHUB_SHA"]))
