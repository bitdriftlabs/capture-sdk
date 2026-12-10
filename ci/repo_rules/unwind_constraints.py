"""Check the bd-unwind crate's capture-path constraints.

The unwinder runs against suspended threads and inside crash handlers, so it must not allocate,
lock or hold global mutable state. `#![no_std]` without `alloc` makes allocation a compile error;
these rules keep that property from being removed quietly.

  N1  platform/unwind has no `[dependencies]` or `[build-dependencies]`, and its Bazel library has
      no `deps`.
  N2  src/lib.rs declares `#![no_std]`; `alloc` and `std` are linked only under `#[cfg(test)]`.
  N3  Production sources declare no `static mut`, lock, cell, once or atomic statics, and use no
      `thread_local!`. Test files (`*_test.rs`, `test_support.rs`) are exempt.
"""

from __future__ import annotations

import re
from pathlib import Path

CRATE = Path("platform/unwind")
_GLOBAL_STATE = re.compile(
    r"\bstatic\s+mut\b"
    r"|\bstatic\s+\w+\s*:\s*[^=;]*\b(Mutex|RwLock|Cell|RefCell|UnsafeCell|OnceCell|OnceLock|LazyLock"
    r"|Atomic\w+)\b"
    r"|\bthread_local!"
)


def check(cargo_toml: str, build: str, sources: dict[str, str]) -> list[str]:
    errors = []
    for section in re.findall(r"^\[([^\]]+)\]", cargo_toml, re.M):
        if (
            section.endswith(("dependencies", "build-dependencies"))
            and "dev-dependencies" not in section
        ):
            errors.append(
                f"N1 {CRATE}/Cargo.toml: [{section}] is not allowed; bd-unwind stays "
                "dependency-free"
            )
    if re.search(r"\bdeps\s*=", build):
        errors.append(f"N1 {CRATE}/BUILD: the library must not declare deps")

    lib = sources.get("src/lib.rs", "")
    if not re.search(r"^#!\[no_std\]", lib, re.M):
        errors.append(f"N2 {CRATE}/src/lib.rs: `#![no_std]` is required")
    for name, text in sources.items():
        is_test = name.endswith("_test.rs") or name.endswith("test_support.rs")
        lines = text.splitlines()
        for i, line in enumerate(lines):
            if re.search(r"\bextern\s+crate\s+(alloc|std)\b", line):
                previous = lines[i - 1].strip() if i else ""
                if not is_test and previous != "#[cfg(test)]":
                    errors.append(
                        f"N2 {CRATE}/{name}:{i + 1}: `{line.strip()}` must be under #[cfg(test)]"
                    )
            if not is_test and _GLOBAL_STATE.search(line):
                errors.append(
                    f"N3 {CRATE}/{name}:{i + 1}: global mutable state is not allowed in the "
                    f"capture path: `{line.strip()}`"
                )
    return errors


def run(root: Path) -> list[str]:
    crate = root / CRATE
    if not crate.is_dir():
        return []
    sources = {str(p.relative_to(crate)): p.read_text() for p in sorted(crate.rglob("*.rs"))}
    return check((crate / "Cargo.toml").read_text(), (crate / "BUILD").read_text(), sources)
