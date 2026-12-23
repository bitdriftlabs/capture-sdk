"""Classify PR file changes to skip unaffected CI workflows and Mac executor work."""

import subprocess
import sys

# Files under platform/es/ that are verified by Bazel diff tests (//:report_layout_sources_*_test).
# Those diff tests run on Linux, so changes here still run Linux Bazel tests but do not affect
# native iOS/Android release artifacts.
BAZEL_VERIFIED_ES_PATHS = frozenset(
    (
        b"platform/es/packages/react-native/android/src/main/java/com/bdreactnative/ReportLayout.kt",
        b"platform/es/packages/react-native/ios/ReportLayout.swift",
    )
)

ES_CI_PREFIXES = (
    b".github/actions/javascript-setup/",
    b".github/actions/browser-test-setup/",
)

ES_CI_FILES = frozenset(
    (
        b".github/workflows/browser-evidence.yaml",
        b".github/workflows/es-library.yaml",
        b".github/workflows/react-native-checks.yml",
        b".github/workflows/react-native-e2e.yml",
        b".github/workflows/react-native-release.yml",
        b".github/workflows/react-native-auto-release-after-capture-sdk-version-bump.yml",
        b".github/workflows/react-native-update-capture-sdk-version.yaml",
        b".github/workflows/release_capture_react.yaml",
        b".github/workflows/verify-sdk-versions.yml",
    )
)

FLUTTER_PREFIXES = (
    b"platform/capture_flutter/",
    b"examples/flutter/",
)

FLUTTER_CI_FILES = frozenset(
    (
        b".github/workflows/flutter_sdk.yaml",
        b".github/workflows/publish_flutter_pub_dev.yaml",
    )
)

ANDROID_ONLY_PREFIXES = (
    b"platform/jvm/",
    b"examples/android/",
    b"test/platform/jvm/",
    b"test/platform/pom_checker/",
)

ANDROID_ONLY_FILES = frozenset(
    (
        b".github/workflows/android.yaml",
        b".github/workflows/example_apps_android.yaml",
        b".github/workflows/integrations_android.yaml",
        b".github/workflows/gradle_test_app_random_native_crashes.yaml",
        b"ci/android_ci_changes.sh",
    )
)

IOS_ONLY_PREFIXES = (
    b"platform/swift/",
    b"examples/swift/",
    b"test/platform/swift/",
)

IOS_ONLY_FILES = frozenset(
    (
        b".github/workflows/ios.yaml",
        b".github/workflows/example_apps_ios.yaml",
        b".github/workflows/integrations_ios.yaml",
    )
)

NATIVE_FORMATTED_EXTENSIONS = (
    b".rs",
    b".toml",
    b".kt",
    b".kts",
    b".java",
    b".swift",
    b".sh",
    b".bzl",
)

NATIVE_FORMATTED_BASENAMES = frozenset(
    (
        b"BUILD",
        b"BUILD.bazel",
        b"MODULE.bazel",
        b"WORKSPACE",
        b"WORKSPACE.bazel",
        b"REPO.bazel",
    )
)


def git(*args, cwd=None):
    return subprocess.check_output(("git", *args), cwd=cwd)


def is_safe_path(path):
    return bool(path) and all(part not in (b"", b".", b"..") for part in path.split(b"/"))


def is_cargo_manifest(path):
    return path.rsplit(b"/", 1)[-1] == b"Cargo.toml"


def is_docs_path(path):
    return is_safe_path(path) and (path.endswith(b".md") or path.startswith(b"docs/"))


def is_unformatted_docs_path(path):
    if not is_docs_path(path):
        return False
    basename = path.rsplit(b"/", 1)[-1]
    if basename in NATIVE_FORMATTED_BASENAMES:
        return False
    return not path.endswith(NATIVE_FORMATTED_EXTENSIONS)


def is_es_subtree_path(path):
    return is_safe_path(path) and path.startswith(b"platform/es/")


def is_es_path(path):
    return is_safe_path(path) and (
        path.startswith(b"platform/es/")
        or path.startswith(ES_CI_PREFIXES)
        or path in ES_CI_FILES
    )


def is_flutter_path(path):
    return is_safe_path(path) and (
        path.startswith(FLUTTER_PREFIXES) or path in FLUTTER_CI_FILES
    )


def is_android_only_path(path):
    if not is_safe_path(path) or is_cargo_manifest(path):
        return False
    return path.startswith(ANDROID_ONLY_PREFIXES) or path in ANDROID_ONLY_FILES


def is_ios_only_path(path):
    if not is_safe_path(path) or is_cargo_manifest(path):
        return False
    return path.startswith(IOS_ONLY_PREFIXES) or path in IOS_ONLY_FILES


def module_config(revision, cwd=None):
    entry = git("ls-tree", revision, "--", ".gitmodules", cwd=cwd)
    if not entry:
        return {}
    if not entry.startswith((b"100644 blob ", b"100755 blob ")):
        raise ValueError(".gitmodules is not a regular file")

    sections = {}
    config = git(
        "config",
        "--no-includes",
        "--null",
        "--list",
        "--blob",
        f"{revision}:.gitmodules",
        cwd=cwd,
    )
    for item in config.split(b"\0")[:-1]:
        key, _, value = item.partition(b"\n")
        section, _, name = key.rpartition(b".")
        sections.setdefault(section, {}).setdefault(name, []).append(value)
    return sections


def web_submodule_changes(base, head, cwd=None):
    before, after = module_config(base, cwd=cwd), module_config(head, cwd=cwd)
    changed = {
        name for name in before.keys() | after.keys() if before.get(name) != after.get(name)
    }
    for name in changed:
        if not name.startswith(b"submodule."):
            return False
        for config in (before, after):
            if name in config:
                paths = config[name].get(b"path", [])
                if len(paths) != 1 or not is_es_subtree_path(paths[0]):
                    return False
    return bool(changed)


def changed_paths(base, head, cwd=None):
    base_sha = (
        git("rev-parse", "--verify", "--end-of-options", f"{base}^{{commit}}", cwd=cwd)
        .strip()
        .decode()
    )
    head_sha = (
        git("rev-parse", "--verify", "--end-of-options", f"{head}^{{commit}}", cwd=cwd)
        .strip()
        .decode()
    )
    merge_base = git("merge-base", base_sha, head_sha, cwd=cwd).strip().decode()
    paths = git(
        "diff", "--name-only", "-z", "--no-renames", merge_base, head_sha, "--", cwd=cwd
    ).split(b"\0")[:-1]
    return merge_base, head_sha, paths


def _is_web_gitmodules(path, merge_base, head_sha, cache, cwd=None):
    if path != b".gitmodules":
        return False
    if "web_gitmodules" not in cache:
        cache["web_gitmodules"] = web_submodule_changes(merge_base, head_sha, cwd=cwd)
    return cache["web_gitmodules"]


def bazel_test_mode(base, head, cwd=None):
    """Return 'skip', 'linux', or 'full' for BuildBuddy's Test workflow."""
    merge_base, head_sha, paths = changed_paths(base, head, cwd=cwd)
    if not paths:
        return "full"

    cache = {}
    needs_linux = False
    for path in paths:
        if path in BAZEL_VERIFIED_ES_PATHS:
            needs_linux = True
        elif (
            is_docs_path(path)
            or is_es_path(path)
            or is_flutter_path(path)
            or _is_web_gitmodules(path, merge_base, head_sha, cache, cwd=cwd)
        ):
            continue
        elif is_android_only_path(path):
            needs_linux = True
        else:
            return "full"
    return "linux" if needs_linux else "skip"


def run_ios_artifacts(base, head, cwd=None):
    """Return True when the PR may affect iOS CI artifacts."""
    merge_base, head_sha, paths = changed_paths(base, head, cwd=cwd)
    if not paths:
        return True

    cache = {}
    for path in paths:
        if (
            is_docs_path(path)
            or is_es_path(path)
            or is_flutter_path(path)
            or is_android_only_path(path)
            or _is_web_gitmodules(path, merge_base, head_sha, cache, cwd=cwd)
        ):
            continue
        return True
    return False


def run_android_ci(base, head, cwd=None):
    """Return True when the PR may affect Android CI artifacts or Gradle checks."""
    merge_base, head_sha, paths = changed_paths(base, head, cwd=cwd)
    if not paths:
        return True

    cache = {}
    for path in paths:
        if (
            is_docs_path(path)
            or is_es_path(path)
            or is_flutter_path(path)
            or is_ios_only_path(path)
            or _is_web_gitmodules(path, merge_base, head_sha, cache, cwd=cwd)
        ):
            continue
        return True
    return False


def run_native_format(base, head, cwd=None):
    """Return True when the PR requires running native formatters beyond check_license.sh."""
    merge_base, head_sha, paths = changed_paths(base, head, cwd=cwd)
    if not paths:
        return True

    cache = {}
    for path in paths:
        if (
            is_unformatted_docs_path(path)
            or is_es_path(path)
            or _is_web_gitmodules(path, merge_base, head_sha, cache, cwd=cwd)
        ):
            continue
        return True
    return False


MODES = {
    "bazel-test-mode": (bazel_test_mode, "full"),
    "run-ios-artifacts": (lambda b, h, cwd=None: "true" if run_ios_artifacts(b, h, cwd=cwd) else "false", "true"),
    "run-android-ci": (lambda b, h, cwd=None: "true" if run_android_ci(b, h, cwd=cwd) else "false", "true"),
    "run-native-format": (lambda b, h, cwd=None: "true" if run_native_format(b, h, cwd=cwd) else "false", "true"),
}


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 3 or args[0] not in MODES:
        modes = "|".join(MODES)
        sys.exit(f"Usage: ci_changes.py <{modes}> BASE HEAD")

    mode, base, head = args
    classifier, default = MODES[mode]
    try:
        print(classifier(base, head))
    except (subprocess.CalledProcessError, ValueError) as error:
        print(
            f"Unable to classify changes for {mode}, defaulting to {default}: {error}",
            file=sys.stderr,
        )
        print(default)


if __name__ == "__main__":
    main()
