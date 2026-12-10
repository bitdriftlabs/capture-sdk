"""Check that every shared-core crate is pinned to one revision, and that Cargo.lock agrees.

A partial bump compiles two copies of shared-core types that do not unify, and a stale Cargo.lock
makes Bazel (which reads Cargo.lock through rules_rs) build a different revision from Cargo.

  S1  All `shared-core.git` dependencies in Cargo.toml files use the same `rev`.
  S2  Every shared-core package in Cargo.lock resolves to that rev. Run `make repin` after a bump.
"""

from __future__ import annotations

import re
from pathlib import Path

_TOML_REV = re.compile(r'shared-core\.git"\s*,\s*rev\s*=\s*"([0-9a-f]+)"')
_LOCK_SOURCE = re.compile(
    r'source = "git\+https://github\.com/bitdriftlabs/shared-core\.git'
    r'\?rev=([0-9a-f]+)#([0-9a-f]+)"'
)


def check(manifests: dict[str, str], lock: str | None) -> list[str]:
    errors = []
    revs: dict[str, list[str]] = {}
    for path, text in manifests.items():
        for rev in _TOML_REV.findall(text):
            revs.setdefault(rev, []).append(path)
    if len(revs) > 1:
        detail = "; ".join(
            f"{rev[:12]} in {', '.join(sorted(set(paths)))}" for rev, paths in sorted(revs.items())
        )
        errors.append(f"S1 shared-core is pinned to {len(revs)} revisions: {detail}")
    if lock is None or len(revs) != 1:
        return errors
    (rev,) = revs
    for requested, resolved in sorted(set(_LOCK_SOURCE.findall(lock))):
        if requested != rev or not rev.startswith(resolved):
            errors.append(
                f"S2 Cargo.lock resolves shared-core rev={requested[:12]}#{resolved[:12]} but "
                f"Cargo.toml pins {rev[:12]}; run `make repin`"
            )
    return errors


def run(root: Path) -> list[str]:
    manifests = {}
    for path in sorted(root.rglob("Cargo.toml")):
        rel = path.relative_to(root)
        if rel.parts[0] in {"target", "bazel-out", ".git"} or rel.parts[0].startswith("bazel-"):
            continue
        manifests[str(rel)] = path.read_text()
    lock = root / "Cargo.lock"
    return check(manifests, lock.read_text() if lock.is_file() else None)
