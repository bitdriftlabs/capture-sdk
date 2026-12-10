#!/usr/bin/env python3
"""Run every repository rule and exit non-zero on any violation.

  python3 ci/repo_rules/check_all.py [--root <repo>]

Each module documents its rules and why they exist. Rule IDs (C1, J2, R1, ...) prefix each
violation so a failure names the rule to read.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import changelog  # noqa: E402
import ffi_signatures  # noqa: E402
import release_cache_policy  # noqa: E402
import shared_core_pins  # noqa: E402
import unwind_constraints  # noqa: E402

CHECKS = {
    "ffi_signatures": ffi_signatures.run,
    "release_cache_policy": release_cache_policy.run,
    "shared_core_pins": shared_core_pins.run,
    "changelog": changelog.run,
    "unwind_constraints": unwind_constraints.run,
}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    args = parser.parse_args()
    root = Path(args.root)
    failed = 0
    for name, run in CHECKS.items():
        errors = run(root)
        print(f"{'FAIL' if errors else 'ok  '} {name}")
        for error in errors:
            print(f"     {error}")
        failed += len(errors)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
