import io
import os
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

import ci_changes


class TempGitRepo:
    def __init__(self):
        self._tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self._tmpdir.name)
        self._git("init", "-b", "main")
        self._git("config", "user.email", "test@example.com")
        self._git("config", "user.name", "Test User")
        self.write("README.md", "initial\n")
        self.base = self.commit("initial")

    def cleanup(self):
        self._tmpdir.cleanup()

    def _git(self, *args):
        env = os.environ.copy()
        env["GIT_CONFIG_GLOBAL"] = os.devnull
        env["GIT_CONFIG_NOSYSTEM"] = "1"
        return subprocess.check_output(
            ("git", *args),
            cwd=self.root,
            env=env,
            stderr=subprocess.DEVNULL,
        ).decode().strip()

    def write(self, relpath, content="x\n"):
        path = self.root / relpath
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def remove(self, relpath):
        (self.root / relpath).unlink()

    def move(self, src, dst):
        dst_path = self.root / dst
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        (self.root / src).rename(dst_path)

    def commit(self, message):
        self._git("add", "-A")
        self._git("commit", "--allow-empty", "-m", message)
        return self._git("rev-parse", "HEAD")

    def checkout(self, rev, new_branch=None):
        if new_branch:
            self._git("checkout", "-b", new_branch, rev)
        else:
            self._git("checkout", rev)


class CiChangesTest(unittest.TestCase):
    def setUp(self):
        self.repo = TempGitRepo()
        self.addCleanup(self.repo.cleanup)

    def classify(self, base, head):
        return {
            "bazel_test_mode": ci_changes.bazel_test_mode(base, head, cwd=self.repo.root),
            "run_ios_artifacts": ci_changes.run_ios_artifacts(base, head, cwd=self.repo.root),
            "run_android_ci": ci_changes.run_android_ci(base, head, cwd=self.repo.root),
            "run_native_format": ci_changes.run_native_format(base, head, cwd=self.repo.root),
        }

    def test_web_only_skips_native_ci_and_format(self):
        self.repo.write("platform/es/packages/browser/src/index.ts", "export {};\n")
        self.repo.write("docs/browser-sdk-v1.md", "# Web\n")
        self.repo.write("CHANGELOG.md", "## Unreleased\n")
        self.repo.write(".github/actions/browser-test-setup/action.yaml", "name: browser\n")
        self.repo.write(".github/workflows/browser-evidence.yaml", "name: browser-evidence\n")
        self.repo.write(".github/workflows/es-library.yaml", "name: es\n")
        self.repo.write(".github/workflows/verify-sdk-versions.yml", "name: versions\n")
        head = self.repo.commit("web only")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": False,
            },
        )

    def test_bazel_verified_es_report_layout_runs_linux_bazel_test(self):
        self.repo.write(
            "platform/es/packages/react-native/ios/ReportLayout.swift",
            "enum ReportLayout {}\n",
        )
        head = self.repo.commit("rn report layout")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "linux",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": False,
            },
        )

    def test_flutter_only_skips_native_builds_but_keeps_format(self):
        self.repo.write("platform/capture_flutter/lib/src/capture.dart", "void main() {}\n")
        self.repo.write(
            "platform/capture_flutter/ios/bitdrift_capture/CaptureFlutterPlugin.swift",
            "final class Plugin {}\n",
        )
        self.repo.write("examples/flutter/lib/main.dart", "void main() {}\n")
        self.repo.write(".github/workflows/flutter_sdk.yaml", "name: flutter\n")
        head = self.repo.commit("flutter only")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": True,
            },
        )

    def test_docs_only_skips_native_ci_and_format(self):
        self.repo.write("docs/guide.md", "# Guide\n")
        self.repo.write("docs/images/diagram.png", "png\n")
        self.repo.write("platform/jvm/README.md", "# JVM\n")
        head = self.repo.commit("docs only")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": False,
            },
        )

    def test_docs_with_formatted_source_keeps_format(self):
        self.repo.write("docs/snippet.swift", "let x = 1\n")
        head = self.repo.commit("docs swift snippet")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": True,
            },
        )

    def test_android_only_runs_linux_tests_and_skips_ios(self):
        self.repo.write("platform/jvm/replay/src/main/kotlin/Replay.kt", "class Replay\n")
        self.repo.write("platform/jvm/capture/BUILD.bazel", "# build\n")
        self.repo.write("examples/android/MainActivity.kt", "class Main\n")
        self.repo.write("test/platform/pom_checker/src/lib.rs", "// pom\n")
        self.repo.write("ci/android_ci_changes.sh", "#!/usr/bin/env bash\n")
        head = self.repo.commit("android only")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "linux",
                "run_ios_artifacts": False,
                "run_android_ci": True,
                "run_native_format": True,
            },
        )

    def test_ios_only_runs_full_test_and_skips_android(self):
        self.repo.write("platform/swift/source/replay/Controller.swift", "struct C {}\n")
        self.repo.write("test/platform/swift/unit_integration/core/ReplayTests.swift", "struct T {}\n")
        self.repo.write(".github/workflows/ios.yaml", "name: ios\n")
        head = self.repo.commit("ios only")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "full",
                "run_ios_artifacts": True,
                "run_android_ci": False,
                "run_native_format": True,
            },
        )

    def test_platform_cargo_toml_runs_full_ci(self):
        for manifest in (
            "platform/jvm/core/Cargo.toml",
            "platform/swift/source/Cargo.toml",
            "test/platform/swift/bridging/Cargo.toml",
        ):
            with self.subTest(manifest=manifest):
                self.repo.checkout(self.repo.base)
                self.repo.write(manifest, "[package]\nname = 'x'\n")
                head = self.repo.commit(f"edit {manifest}")
                self.assertEqual(
                    self.classify(self.repo.base, head),
                    {
                        "bazel_test_mode": "full",
                        "run_ios_artifacts": True,
                        "run_android_ci": True,
                        "run_native_format": True,
                    },
                )

    def test_mixed_web_and_shared_rust_runs_full_ci(self):
        self.repo.write("platform/es/packages/browser/src/index.ts", "export {};\n")
        self.repo.write("platform/shared/src/lib.rs", "pub fn f() {}\n")
        head = self.repo.commit("mixed")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "full",
                "run_ios_artifacts": True,
                "run_android_ci": True,
                "run_native_format": True,
            },
        )

    def test_move_out_of_es_runs_full_ci(self):
        self.repo.write("platform/es/file.txt", "same content for rename detection\n" * 10)
        base = self.repo.commit("add es file")
        self.repo.move("platform/es/file.txt", "platform/shared/file.txt")
        head = self.repo.commit("move out of es")

        self.assertEqual(
            self.classify(base, head),
            {
                "bazel_test_mode": "full",
                "run_ios_artifacts": True,
                "run_android_ci": True,
                "run_native_format": True,
            },
        )

    def test_web_gitmodules_edit_skips_native_ci(self):
        self.repo.write(
            ".gitmodules",
            '[submodule "web-api"]\n'
            "\tpath = platform/es/api\n"
            "\turl = https://example.com/api.git\n",
        )
        head = self.repo.commit("add web submodule")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": False,
            },
        )

    def test_native_gitmodules_edit_runs_full_ci(self):
        self.repo.write(
            ".gitmodules",
            '[submodule "native-dep"]\n'
            "\tpath = third_party/native\n"
            "\turl = https://example.com/native.git\n",
        )
        head = self.repo.commit("add native submodule")

        self.assertEqual(
            self.classify(self.repo.base, head),
            {
                "bazel_test_mode": "full",
                "run_ios_artifacts": True,
                "run_android_ci": True,
                "run_native_format": True,
            },
        )

    def test_symlink_gitmodules_raises_and_cli_fails_closed(self):
        env = os.environ.copy()
        env["GIT_CONFIG_GLOBAL"] = os.devnull
        env["GIT_CONFIG_NOSYSTEM"] = "1"
        blob = (
            subprocess.check_output(
                ("git", "hash-object", "-w", "--stdin"),
                input=b"README.md",
                cwd=self.repo.root,
                env=env,
            )
            .decode()
            .strip()
        )
        base_tree = self.repo._git("ls-tree", self.repo.base)
        tree_input = f"{base_tree}\n120000 blob {blob}\t.gitmodules\n".encode()
        tree = (
            subprocess.check_output(
                ("git", "mktree"),
                input=tree_input,
                cwd=self.repo.root,
                env=env,
            )
            .decode()
            .strip()
        )
        head = self.repo._git("commit-tree", tree, "-p", self.repo.base, "-m", "symlink gitmodules")

        with self.assertRaises(ValueError):
            ci_changes.bazel_test_mode(self.repo.base, head, cwd=self.repo.root)

        old_cwd = os.getcwd()
        os.chdir(self.repo.root)
        try:
            stdout, stderr = io.StringIO(), io.StringIO()
            with redirect_stdout(stdout), redirect_stderr(stderr):
                ci_changes.main(["bazel-test-mode", self.repo.base, head])
            self.assertEqual(stdout.getvalue().strip(), "full")
            self.assertIn("Unable to classify changes", stderr.getvalue())
        finally:
            os.chdir(old_cwd)

    def test_empty_diff_fails_closed(self):
        self.assertEqual(
            self.classify(self.repo.base, self.repo.base),
            {
                "bazel_test_mode": "full",
                "run_ios_artifacts": True,
                "run_android_ci": True,
                "run_native_format": True,
            },
        )

    def test_merge_base_ignores_unrelated_main_commits(self):
        self.repo.checkout(self.repo.base, new_branch="pr")
        self.repo.write("platform/capture_flutter/lib/a.dart", "void a() {}\n")
        pr_head = self.repo.commit("pr flutter change")

        self.repo.checkout("main")
        self.repo.write("platform/shared/src/lib.rs", "pub fn main_change() {}\n")
        main_head = self.repo.commit("unrelated main rust change")

        self.assertEqual(
            self.classify(main_head, pr_head),
            {
                "bazel_test_mode": "skip",
                "run_ios_artifacts": False,
                "run_android_ci": False,
                "run_native_format": True,
            },
        )

    def test_cli_git_failure_and_option_like_ref_fail_closed(self):
        old_cwd = os.getcwd()
        os.chdir(self.repo.root)
        try:
            for mode, expected in (
                ("bazel-test-mode", "full"),
                ("run-ios-artifacts", "true"),
                ("run-android-ci", "true"),
                ("run-native-format", "true"),
            ):
                with self.subTest(mode=mode):
                    stdout, stderr = io.StringIO(), io.StringIO()
                    with redirect_stdout(stdout), redirect_stderr(stderr):
                        ci_changes.main([mode, "--help", "nonexistent-ref"])
                    self.assertEqual(stdout.getvalue().strip(), expected)
                    self.assertIn("Unable to classify changes", stderr.getvalue())
        finally:
            os.chdir(old_cwd)


if __name__ == "__main__":
    unittest.main()
