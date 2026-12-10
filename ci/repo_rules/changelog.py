"""Check the structure of the `[Unreleased]` section of CHANGELOG.md, the only section edited by
changes. Published release sections are history and are not rewritten.

  L1  Each release section (`## [...]`) contains only `### Both`, `### Android` and `### iOS`.
  L2  Each platform section groups entries under `**Added**`, `**Changed**` or `**Fixed**`.
  L3  Entries appear under a category, not directly under a platform heading.

Whether a change is user-facing, and so needs an entry at all, is a judgment CI cannot make.
"""

from __future__ import annotations

import re
from pathlib import Path

PLATFORMS = ("Both", "Android", "iOS")
CATEGORIES = ("Added", "Changed", "Fixed")
_CATEGORY = re.compile(r"^\*\*([^*]+)\*\*\s*$")


def check(text: str, path: str = "CHANGELOG.md") -> list[str]:
    errors = []
    release = platform = category = None
    for n, line in enumerate(text.splitlines(), start=1):
        if line.startswith("## "):
            if release is not None:
                break
            release, platform, category = line[3:].strip(), None, None
            if release != "[Unreleased]":
                errors.append(f"L1 {path}:{n}: the first release section must be `## [Unreleased]`")
            continue
        if release is None:
            continue
        if line.startswith("### "):
            platform, category = line[4:].strip(), None
            if platform not in PLATFORMS:
                errors.append(
                    f"L1 {path}:{n}: `{line}` under {release}; use one of "
                    + ", ".join(f"### {p}" for p in PLATFORMS)
                )
            continue
        if line.startswith("#"):
            errors.append(f"L1 {path}:{n}: unexpected heading `{line}` under {release}")
            continue
        m = _CATEGORY.match(line)
        if m:
            category = m.group(1)
            if category not in CATEGORIES:
                errors.append(
                    f"L2 {path}:{n}: category `{line}`; use one of "
                    + ", ".join(f"**{c}**" for c in CATEGORIES)
                )
            continue
        if line.startswith("- ") and platform is not None and category is None:
            errors.append(
                f"L3 {path}:{n}: entry under ### {platform} has no **Added**/**Changed**/"
                "**Fixed** category"
            )
    return errors


def run(root: Path) -> list[str]:
    path = root / "CHANGELOG.md"
    return check(path.read_text()) if path.is_file() else []
