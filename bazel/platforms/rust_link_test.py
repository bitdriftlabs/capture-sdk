"""Exercise both processes at the rustc/Apple linker boundary."""

from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import unittest


DRIVER = Path(__file__).with_name("rust_link.py").absolute()


class RustLinkTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.obj = "compiler's temporary.o"
        (self.root / self.obj).write_text("test object\n")
        self.lib = 'some dir/a"b\\c.rlib'
        self.std = "toolchain/lib/rustlib/aarch64-apple-darwin/lib"
        self.manifest = self.root / "libraries"
        self.replay = ["--replay", "bundle", "test binary", "./clang", "libraries", "-lc++"]
        # Read the objects before the replay process cleans up its working files.
        linker = self.root / "clang"
        linker.write_text("""#!/bin/sh
set -eu
cat "${1#@}"
cat "test binary.objects/0.o"
printf '%s\\n' "$2" "$3" "$4"
""")
        linker.chmod(0o755)

    def invoke(self, *args, error=None):
        result = subprocess.run(
            [sys.executable, "-I", "-B", str(DRIVER), *args],
            cwd=self.root, capture_output=True, text=True,
        )
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_round_trip(self):
        flags = [
            "-framework", "CoreServices", "-lz", self.lib, self.lib,
            "-arch", "arm64", "-mmacosx-version-min=15.1.0", "-L", self.std,
            "-Wl,-dead_strip", "-nodefaultlibs",
        ]
        self.invoke(self.obj, *flags, "-o", "bundle", "-oso_prefix", ".")
        original = (self.root / "bundle").read_bytes()
        self.assertTrue((self.root / "bundle.dSYM").is_dir())
        renamed = self.root / "other.o"
        (self.root / self.obj).rename(renamed)
        flags[3] = str(self.root / self.lib)
        (self.root / "rustc params").write_text(shlex.join([str(renamed), *flags, "-o", "new"]))
        self.invoke("@rustc params")
        self.assertEqual((self.root / "new").read_bytes(), original)
        self.assertNotIn(str(self.root).encode(), original)
        renamed.unlink()
        self.manifest.write_text(f"{self.lib}\n{self.std}/libstd.rlib\n")
        # Simulate a previous attempt killed before it could clean up.
        scratch = self.root / "test binary.objects"
        scratch.mkdir()
        (scratch / "stale.o").write_text("incomplete previous link")
        lines = self.invoke(*self.replay).splitlines()
        flags[3] = self.lib
        self.assertEqual([shlex.split(line)[0] for line in lines[:-4]], ["test binary.objects/0.o", *flags])
        self.assertEqual(lines[-4:], ["test object", "-lc++", "-o", "test binary"])
        self.assertFalse((self.root / "test binary.objects").exists())

    def test_rejects_unsupported_inputs(self):
        for flags in [
            ["libnative.a"], ["-Wl,-force_load,lib.a"], ["-arch", "x86_64"],
            ["-o", "another"], ["-oso_prefix", "/"], ["--unknown.o"],
            ["-framework", "-o"], ["-L", "/host"], ["-lfoo,bar"],
        ]:
            with self.subTest(flags=flags):
                self.invoke(self.obj, "-o", "bundle", *flags, error="ValueError")
        self.invoke(self.obj, "-o", error="expected an output")
        self.invoke("-o", "bundle", error="expected an output")
        (self.root / "nested").write_text("@hidden.o")
        self.invoke(self.obj, "-o", "bundle", "@nested", error="unsupported")
        self.invoke(self.obj, "lib.rlib", "-L", self.std, "-o", "bundle")
        for manifest, error in [
            ("dir/lib.rlib", "undeclared library:"),
            ("dir/lib.rlib\nlib.rlib", "ambiguous"),
            ("lib.rlib", "undeclared library directory"),
        ]:
            with self.subTest(manifest=manifest):
                self.manifest.write_text(manifest)
                self.invoke(*self.replay, error=error)


if __name__ == "__main__":
    unittest.main()
