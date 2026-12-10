"""Check that native entry points agree across the Rust, C/Objective-C and Kotlin layers.

A mismatch here compiles on every side and fails only at runtime: a wrong C argument count reads
garbage registers, and a Kotlin `external fun` without a matching Rust export throws
UnsatisfiedLinkError on first call. Rust-only builds cannot catch either.

Rules:
  C1  A function declared in a C header and exported from Rust with `extern "C"` has the same
      parameter count on both sides.
  C2  Where the Rust parameter is an Objective-C object (`Object`), the header uses an object type,
      not an untyped `void *`.
  J1  Every Kotlin `external fun` has a Rust `Java_*` export, and every Rust `Java_*` export has a
      Kotlin declaration.
  J2  The Rust JNI export takes exactly two more parameters (env, class) than the Kotlin declaration.
  J3  The Rust JNI export returns a value exactly when the Kotlin declaration does (non-Unit).
  U1  No Rust C/JNI export has an `_`-prefixed (unused) parameter, other than the JNI env and class
      and the reserved argument of JNI_OnLoad.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

RUST_DIRS = ("platform", "test")
HEADER_DIRS = ("platform/swift", "platform/crash", "test/platform/swift")
# C2 applies to the shipped bridge. Test shims may pass Unmanaged opaque pointers on purpose.
C2_EXEMPT_PREFIXES = ("test/",)
# Kotlin sources whose natives are implemented in Rust. NativeThreads in gradle-test-app is C++.
KOTLIN_DIRS = ("platform/jvm/capture/src",)

_RUST_EXPORT = re.compile(
    r"#\[(?:unsafe\()?no_mangle\)?\]\s*(?:(?:#\[[^\]]*\]|//[^\n]*)\s*)*"
    r'(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?extern\s+"(?P<abi>C|system)"\s+fn\s+(?P<name>\w+)'
    r"\s*(?:<[^>]*>)?\s*\(",
)


@dataclass(frozen=True)
class Param:
    name: str
    type: str


@dataclass(frozen=True)
class Function:
    name: str
    params: tuple[Param, ...]
    path: str
    line: int
    returns: bool | None = None


def _split_top_level(text: str) -> list[str]:
    parts, depth, start = [], 0, 0
    for i, ch in enumerate(text):
        if ch in "(<[{":
            depth += 1
        elif ch == ">" and i > 0 and text[i - 1] == "-":
            continue
        elif ch in ")>]}":
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(text[start:i])
            start = i + 1
    parts.append(text[start:])
    return [p.strip() for p in parts if p.strip()]


def _matching_paren(text: str, open_index: int) -> int:
    depth = 0
    for i in range(open_index, len(text)):
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
            if depth == 0:
                return i
    raise ValueError("unbalanced parentheses")


def parse_rust_exports(source: str, path: str = "<memory>") -> list[Function]:
    out = []
    for m in _RUST_EXPORT.finditer(source):
        open_index = m.end() - 1
        close = _matching_paren(source, open_index)
        params = []
        for raw in _split_top_level(source[open_index + 1 : close]):
            name, _, typ = raw.partition(":")
            params.append(Param(name.replace("mut ", "").strip(), typ.strip()))
        returns = re.match(r"\s*->", source[close + 1 :]) is not None
        out.append(
            Function(m["name"], tuple(params), path, source.count("\n", 0, m.start()) + 1, returns)
        )
    return out


def _strip_c(source: str) -> str:
    source = re.sub(r"/\*.*?\*/", " ", source, flags=re.S)
    source = re.sub(r"//[^\n]*", " ", source)
    source = re.sub(r"^\s*#[^\n]*", " ", source, flags=re.M)
    source = re.sub(r"@(protocol|interface|implementation)\b.*?@end", " ", source, flags=re.S)
    # Drop typedefs (including struct bodies and function-pointer typedefs) and other braces.
    while True:
        stripped = re.sub(r"\{[^{}]*\}", " ", source)
        if stripped == source:
            break
        source = stripped
    return re.sub(r"\btypedef\b[^;]*;", " ", source)


_C_DECL = re.compile(r"(?P<name>[A-Za-z_]\w*)\s*\(")
_C_KEYWORDS = {"if", "while", "for", "switch", "return", "sizeof", "__attribute__"}


def parse_c_prototypes(source: str, path: str = "<memory>") -> list[Function]:
    text = _strip_c(source)
    out = []
    for statement in text.split(";"):
        m = _C_DECL.search(statement)
        if not m or m["name"] in _C_KEYWORDS or m["name"].isupper():
            continue
        prefix = statement[: m.start()].strip()
        if not prefix or "=" in prefix or "(" in prefix:
            continue
        open_index = m.end() - 1
        try:
            close = _matching_paren(statement, open_index)
        except ValueError:
            continue
        raw_params = statement[open_index + 1 : close].strip()
        params = []
        if raw_params and raw_params != "void":
            for raw in _split_top_level(raw_params):
                fp = re.search(r"\(\s*\*\s*(\w+)\s*\)", raw)
                if fp:
                    params.append(Param(fp.group(1), raw))
                    continue
                tokens = re.findall(r"[A-Za-z_]\w*|\*", raw)
                name = tokens[-1] if tokens and tokens[-1] != "*" else ""
                params.append(Param(name, raw))
        out.append(Function(m["name"], tuple(params), path, 0))
    return out


def parse_kotlin_externals(source: str, path: str = "<memory>") -> list[tuple[str, Function]]:
    """Return (expected JNI symbol prefix, function) for each `external fun`."""
    package = re.search(r"^package\s+([\w.]+)", source, re.M)
    pkg = package.group(1).replace(".", "_") if package else ""
    owners = [
        (m.start(), m.group(1))
        for m in re.finditer(r"^(?:[a-z]+\s+)*(?:object|class)\s+(\w+)", source, re.M)
    ]
    out = []
    for m in re.finditer(
        r"\bexternal\s+(?:(?:override|internal|public)\s+)*fun\s+(\w+)\s*\(", source
    ):
        owner = next((name for start, name in reversed(owners) if start < m.start()), None)
        if owner is None:
            continue
        open_index = m.end() - 1
        close = _matching_paren(source, open_index)
        params = []
        for raw in _split_top_level(source[open_index + 1 : close]):
            raw = re.sub(r"@\w+(\([^)]*\))?\s*", "", raw)
            name, _, typ = raw.partition(":")
            params.append(Param(name.strip(), typ.strip()))
        ret = re.match(r"\s*:\s*([\w.]+)", source[close + 1 :])
        returns = ret is not None and ret.group(1) != "Unit"
        fn = Function(
            m.group(1), tuple(params), path, source.count("\n", 0, m.start()) + 1, returns
        )
        out.append((f"Java_{pkg}_{owner}_{m.group(1)}", fn))
    return out


def _is_objc_object(rust_type: str) -> bool:
    return re.search(r"\bObject\b", rust_type) is not None


def _is_untyped_pointer(c_type: str) -> bool:
    return re.fullmatch(r"(const\s+)?void\s*\*\s*(const\s+)?\w*", c_type.strip()) is not None


def check(
    rust: list[Function], headers: list[Function], kotlin: list[tuple[str, Function]]
) -> list[str]:
    errors = []
    by_name: dict[str, list[Function]] = {}
    for fn in rust:
        by_name.setdefault(fn.name, []).append(fn)

    for fn in rust:
        allowed = set()
        if fn.name.startswith("Java_"):
            allowed = {0, 1}
        if fn.name == "JNI_OnLoad":
            allowed = {0, 1}
        for i, p in enumerate(fn.params):
            if p.name.startswith("_") and i not in allowed:
                errors.append(
                    f"U1 {fn.path}:{fn.line}: {fn.name} parameter `{p.name}` is unused; remove "
                    "it from every layer instead of keeping a placeholder in the ABI"
                )

    for proto in headers:
        for fn in by_name.get(proto.name, []):
            if len(fn.params) != len(proto.params):
                errors.append(
                    f"C1 {proto.name}: {proto.path} declares {len(proto.params)} parameters, "
                    f"{fn.path}:{fn.line} exports {len(fn.params)}"
                )
                continue
            for i, (rp, cp) in enumerate(zip(fn.params, proto.params)):
                if proto.path.startswith(C2_EXEMPT_PREFIXES):
                    continue
                if _is_objc_object(rp.type) and _is_untyped_pointer(cp.type):
                    errors.append(
                        f"C2 {proto.name}: parameter {i} (`{rp.name}`) is an Objective-C object "
                        f"in Rust but `{cp.type}` in {proto.path}; declare the object type"
                    )

    jni = {fn.name: fn for fn in rust if fn.name.startswith("Java_")}
    declared = set()
    for symbol, kfn in kotlin:
        declared.add(symbol)
        rfn = jni.get(symbol)
        if rfn is None:
            errors.append(
                f"J1 {kfn.path}:{kfn.line}: external fun {kfn.name} has no Rust export " f"{symbol}"
            )
            continue
        if len(rfn.params) != len(kfn.params) + 2:
            errors.append(
                f"J2 {symbol}: Kotlin declares {len(kfn.params)} parameters "
                f"({kfn.path}:{kfn.line}), Rust takes {len(rfn.params)} "
                f"({rfn.path}:{rfn.line}); expected env + class + {len(kfn.params)}"
            )
        if rfn.returns != kfn.returns:
            kotlin_ret = "a value" if kfn.returns else "Unit"
            rust_ret = "a value" if rfn.returns else "nothing"
            errors.append(
                f"J3 {symbol}: Kotlin expects {kotlin_ret} ({kfn.path}:{kfn.line}), Rust "
                f"returns {rust_ret} ({rfn.path}:{rfn.line})"
            )
    for symbol, rfn in jni.items():
        if symbol not in declared:
            errors.append(f"J1 {rfn.path}:{rfn.line}: {symbol} has no Kotlin `external fun`")
    return errors


def run(root: Path) -> list[str]:
    rust, headers, kotlin = [], [], []
    for d in RUST_DIRS:
        for path in sorted((root / d).rglob("*.rs")):
            rel = str(path.relative_to(root))
            rust += parse_rust_exports(path.read_text(errors="replace"), rel)
    for d in HEADER_DIRS:
        for path in sorted((root / d).rglob("*.h")):
            rel = str(path.relative_to(root))
            headers += parse_c_prototypes(path.read_text(errors="replace"), rel)
    for d in KOTLIN_DIRS:
        for path in sorted((root / d).rglob("*.kt")):
            rel = str(path.relative_to(root))
            kotlin += parse_kotlin_externals(path.read_text(errors="replace"), rel)
    return check(rust, headers, kotlin)
