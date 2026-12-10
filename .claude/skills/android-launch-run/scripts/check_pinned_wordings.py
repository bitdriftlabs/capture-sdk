#!/usr/bin/env python3
"""Check every Rust-log pattern against the log statements of the pinned shared-core revision.

  python3 check_pinned_wordings.py [--shared-core <checkout>] [--repo <capture-sdk root>]

selftest.py proves each pattern matches its stored sample. It cannot tell whether the pinned
shared-core still emits that sample: a shared-core bump that rewords a message leaves the sample,
the pattern and selftest all green while the parser stops seeing the event. This check closes that
gap. For every pattern whose tag is a `bd_*` module it requires that at least one sample is a
rendering of a `log::*!` format string in the pinned source. Kinds the pinned revision no longer
emits must be listed in selftest.NOT_AT_PIN with the reason, and that list may not go stale.

Without --shared-core the checkout cargo uses is located under ~/.cargo/git/checkouts (run
`cargo fetch` first).
"""

from __future__ import annotations

import argparse
import glob
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import parse_logs  # noqa: E402
import selftest  # noqa: E402

_LOG_CALL = re.compile(
    r'\b(?:log::)?(?:trace|debug|info|warn|error)!\(\s*(?:target:\s*[^,]+,\s*)?"((?:[^"\\]|\\.)*)"',
    re.S,
)
_PLACEHOLDER = re.compile(r"\{\{|\}\}|\{[^{}]*\}")
MIN_LITERAL_CHARS = 8


def pinned_rev(repo: str) -> str:
    with open(os.path.join(repo, "Cargo.toml")) as fh:
        m = re.search(r'bd-client-common\s*=\s*\{[^}]*rev\s*=\s*"([0-9a-f]+)"', fh.read())
    if not m:
        sys.exit("could not find the bd-client-common rev in Cargo.toml")
    return m.group(1)


def find_checkout(rev: str) -> str | None:
    home = os.path.expanduser("~/.cargo/git/checkouts")
    for candidate in sorted(glob.glob(os.path.join(home, "shared-core-*", rev[:7]))):
        if os.path.isdir(candidate):
            return candidate
    return None


def format_regex(fmt: str) -> re.Pattern:
    fmt = re.sub(r"\\\n\s*", "", fmt)
    fmt = fmt.replace('\\"', '"').replace("\\\\", "\\")
    out, last = [], 0
    for m in _PLACEHOLDER.finditer(fmt):
        out.append(re.escape(fmt[last : m.start()]))
        token = m.group(0)
        out.append(re.escape(token[0]) if token in ("{{", "}}") else ".*?")
        last = m.end()
    out.append(re.escape(fmt[last:]))
    return re.compile("".join(out), re.S)


def log_formats(checkout: str) -> list[re.Pattern]:
    formats = []
    for path in glob.glob(os.path.join(checkout, "**", "*.rs"), recursive=True):
        if path.endswith("_test.rs") or f"{os.sep}tests{os.sep}" in path:
            continue
        with open(path, errors="replace") as fh:
            for m in _LOG_CALL.finditer(fh.read()):
                # A bare "{}" or "{e}" renders to anything; it cannot vouch for a wording.
                if len(_PLACEHOLDER.sub("", m.group(1)).strip()) >= MIN_LITERAL_CHARS:
                    formats.append(format_regex(m.group(1)))
    return formats


def samples_for(kind: str) -> list[str]:
    value = selftest.SAMPLES.get(kind, [])
    return [value] if isinstance(value, str) else list(value)


def check(formats: list[re.Pattern]) -> tuple[list[str], list[str]]:
    fails, notes = [], []
    for kind, tag_re, _, _ in parse_logs.PATTERNS:
        if not tag_re.startswith("bd_"):
            continue
        at_pin = []
        for line in samples_for(kind):
            m = parse_logs.LINE.match(line)
            if m and any(f.fullmatch(m["msg"].strip()) for f in formats):
                at_pin.append(line)
        exempt = selftest.NOT_AT_PIN.get(kind)
        if exempt and at_pin:
            fails.append(
                f"{kind}: listed in NOT_AT_PIN but the pinned revision emits a sample; remove "
                "the exemption"
            )
        elif exempt:
            notes.append(f"{kind}: not emitted at the pinned revision ({exempt})")
        elif not at_pin:
            fails.append(
                f"{kind}: no sample is emitted by the pinned shared-core. Update the pattern and "
                "add the current wording as a sample (keep the old one), or list the kind in "
                "selftest.NOT_AT_PIN with the reason"
            )
    return fails, notes


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--shared-core", help="shared-core checkout at the pinned revision")
    ap.add_argument("--repo", default=os.path.abspath(os.path.join(HERE, "../../../..")))
    args = ap.parse_args()

    rev = pinned_rev(args.repo)
    checkout = args.shared_core or find_checkout(rev)
    if not checkout:
        sys.exit(f"no shared-core checkout for {rev[:12]}; run `cargo fetch` or pass --shared-core")
    formats = log_formats(checkout)
    if not formats:
        sys.exit(f"found no log statements under {checkout}")

    fails, notes = check(formats)
    print(f"shared-core {rev[:12]}: {len(formats)} log statements")
    for n in notes:
        print(f"  note: {n}")
    if fails:
        print(f"\nFAILED ({len(fails)}):")
        for f in fails:
            print(f"  - {f}")
        sys.exit(1)
    print("OK — every bd_* pattern has a sample emitted by the pinned revision")


if __name__ == "__main__":
    main()
