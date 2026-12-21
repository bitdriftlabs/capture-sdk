"""Bridge rustc's Darwin clang invocation to the Mac execution platform."""

import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import shutil
import zipfile


def arguments(argv):
    # rustc can fall back to a GNU response file on E2BIG. Expand exactly
    # once, while the compiler's temporary files still exist.
    for arg in argv:
        if arg.startswith("@"):
            yield from shlex.split(Path(arg[1:]).read_text(encoding="utf-8"))
        else:
            yield arg


def record(argv):
    args = iter(arguments(argv))
    output = None
    objects = []
    flags = []
    for arg in args:
        if arg == "-o" and output is None:
            output = next(args, None)
        elif arg == "-arch" and next(args, None) == "arm64":
            flags.extend(["-arch", "arm64"])
        elif arg == "-L":
            directory = next(args, "")
            if not directory.endswith("/lib/rustlib/aarch64-apple-darwin/lib"):
                raise ValueError(f"unsupported Rust library search path: {directory!r}")
            flags.extend([arg, os.path.relpath(directory)])
        elif arg == "-framework":
            name = next(args, "")
            if not re.fullmatch(r"[A-Za-z0-9_]+", name):
                raise ValueError(f"invalid framework: {name!r}")
            flags.extend([arg, name])
        elif arg == "-oso_prefix" and next(args, None) == ".":
            # rules_rust targets a direct linker on Linux. The Apple toolchain
            # supplies its own -Wl,-oso_prefix at link time.
            continue
        elif arg in ("-nodefaultlibs", "-Wl,-dead_strip") or re.fullmatch(
            r"-l[A-Za-z0-9_+.]+|-mmacosx-version-min=\d+(?:\.\d+){0,2}", arg
        ):
            flags.append(arg)
        elif not arg.startswith(("-", "@")) and arg.endswith(".o"):
            flags.append(f"{len(objects)}.o")
            objects.append(Path(arg))
        elif not arg.startswith(("-", "@")) and arg.endswith(".rlib"):
            # Direct --extern inputs can be absolute, transitive rlibs relative.
            # Preserve the full exec path to avoid aliasing a temporary archive.
            flags.append(os.path.relpath(arg))
        else:
            raise ValueError(f"unsupported Darwin linker argument: {arg!r}")
    if not output or not objects:
        raise ValueError("expected an output and Rust objects")

    # No compiler temporary names, timestamps, absolute paths or rlib copies.
    with zipfile.ZipFile(output, "w") as bundle:
        bundle.writestr(zipfile.ZipInfo("argv"), json.dumps(flags))
        for index, obj in enumerate(objects):
            bundle.writestr(zipfile.ZipInfo(f"{index}.o"), obj.read_bytes())
    # rules_rust declares this tree even in fastbuild. Debug info stays in
    # the objects until wrapped_clang runs dsymutil on the Mac.
    Path(output + ".dSYM").mkdir(exist_ok=True)


def replay(bundle_path, output, linker, libraries, *toolchain_flags):
    paths = set(Path(libraries).read_text(encoding="utf-8").splitlines())
    if len({Path(p).name for p in paths}) != len(paths):
        raise ValueError("ambiguous declared library names")
    directories = {os.path.dirname(path) for path in paths}

    # Keep wrapped_clang in the execroot so toolchain paths and OSO remaps
    # work. Only materialize numbered objects, never extract arbitrary paths.
    # Debug maps include object paths. Use a stable name under the action's
    # output directory. Clear leftovers from an interrupted link before retrying.
    tmp = Path(output + ".objects")
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir()
    try:
        with zipfile.ZipFile(bundle_path) as bundle:
            args = []
            for arg in json.loads(bundle.read("argv")):
                if args and args[-1] == "-L":
                    if arg not in directories:
                        raise ValueError(f"undeclared library directory: {arg}")
                elif arg.endswith(".rlib"):
                    if arg not in paths:
                        raise ValueError(f"undeclared library: {arg}")
                elif arg.endswith(".o"):
                    obj = tmp / f"{len(args)}.o"
                    obj.write_bytes(bundle.read(arg))
                    arg = str(obj)
                args.append(arg)
        # wrapped_clang expects one quoted argument per line. Avoid hitting
        # macOS ARG_MAX even when the compiler used a response file itself.
        response = tmp / "link.params"
        response.write_text(
            "".join(json.dumps(arg, ensure_ascii=False) + "\n" for arg in args),
            encoding="utf-8",
        )
        subprocess.run([linker, "@" + str(response), *toolchain_flags, "-o", output], check=True)
    finally:
        shutil.rmtree(tmp)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--replay"]:
        replay(*sys.argv[2:])
    else:
        record(sys.argv[1:])
