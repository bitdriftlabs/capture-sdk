"""Unit tests for ci/repo_rules: each rule must reject a violating fixture and accept a clean one.

python3 -m unittest discover -s ci/repo_rules -p '*_test.py'
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import changelog  # noqa: E402
import ffi_signatures as ffi  # noqa: E402
import release_cache_policy as release  # noqa: E402
import shared_core_pins as pins  # noqa: E402
import unwind_constraints as unwind  # noqa: E402


def rules(errors: list[str]) -> list[str]:
    return [e.split()[0] for e in errors]


RUST_C = """
#[unsafe(no_mangle)]
// A comment between attributes is allowed.
#[allow(clippy::cast_sign_loss)]
extern "C" fn capture_start(logger_id: LoggerId<'_>, session: *const Object, flags: u32) -> bool {
  true
}
"""

HEADER = """
#pragma once
/* Starts the logger. */
typedef struct { uint64_t a; } summary;
@protocol Callback <NSObject>
- (void)call:(NSString *)value;
@end
bool capture_start(logger_id logger, NSString *_Nullable session, uint32_t flags);
void capture_stop(void);
"""

KOTLIN = """
package io.bitdrift.capture

internal object CaptureJniLibrary : IBridge {
    external override fun createLogger(
        sdkDirectory: String,
        callback: (Int) -> Unit,
    ): Long

    external fun stop(loggerId: Long)
}
"""

RUST_JNI = """
#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_createLogger(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  sdk_directory: JString<'_>,
  callback: JObject<'_>,
) -> jlong {
  0
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_stop(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) {
}
"""


class FfiSignaturesTest(unittest.TestCase):
    def run_check(self, rust=RUST_C + RUST_JNI, header=HEADER, kotlin=KOTLIN, header_path="h.h"):
        return ffi.check(
            ffi.parse_rust_exports(rust, "lib.rs"),
            ffi.parse_c_prototypes(header, header_path),
            ffi.parse_kotlin_externals(kotlin, "Lib.kt"),
        )

    def test_clean_fixture_passes(self):
        self.assertEqual(self.run_check(), [])

    def test_parses_c_prototypes_and_skips_typedefs_and_protocols(self):
        protos = {p.name: len(p.params) for p in ffi.parse_c_prototypes(HEADER)}
        self.assertEqual(protos, {"capture_start": 3, "capture_stop": 0})

    def test_c_parameter_count_mismatch(self):
        header = HEADER.replace(", uint32_t flags", "")
        self.assertEqual(rules(self.run_check(header=header)), ["C1"])

    def test_objc_object_declared_as_void_pointer(self):
        header = HEADER.replace("NSString *_Nullable session", "const void *session")
        self.assertEqual(rules(self.run_check(header=header)), ["C2"])

    def test_objc_rule_exempts_test_shims(self):
        header = HEADER.replace("NSString *_Nullable session", "const void *session")
        self.assertEqual(self.run_check(header=header, header_path="test/x/Bridge.h"), [])

    def test_kotlin_external_without_rust_export(self):
        kotlin = KOTLIN.replace("external fun stop", "external fun stopAll")
        self.assertEqual(sorted(rules(self.run_check(kotlin=kotlin))), ["J1", "J1"])

    def test_jni_parameter_count_mismatch(self):
        kotlin = KOTLIN.replace("stop(loggerId: Long)", "stop(loggerId: Long, blocking: Boolean)")
        self.assertEqual(rules(self.run_check(kotlin=kotlin)), ["J2"])

    def test_jni_return_mismatch(self):
        kotlin = KOTLIN.replace("stop(loggerId: Long)", "stop(loggerId: Long): Boolean")
        self.assertEqual(rules(self.run_check(kotlin=kotlin)), ["J3"])

    def test_lambda_arrow_does_not_split_parameters(self):
        fns = ffi.parse_kotlin_externals(KOTLIN)
        self.assertEqual([len(f.params) for _, f in fns], [2, 1])

    def test_unused_trailing_parameter(self):
        rust = RUST_C.replace("flags: u32", "_flags: u32")
        self.assertEqual(rules(self.run_check(rust=rust + RUST_JNI)), ["U1"])

    def test_repository_is_clean(self):
        self.assertEqual(ffi.run(Path(__file__).resolve().parents[2]), [])


WORKFLOW = {
    "jobs": {
        "build": {
            "steps": [
                {
                    "uses": "./.github/actions/setup",
                    "with": {
                        "enable-bazel-cache": "false",
                        "cache-key-scope": "release-${{ github.workflow }}",
                    },
                },
                {"run": "./tools/release.sh 1.0"},
                {"uses": "actions/cache@v4", "with": {"key": "release-${{ github.workflow }}-x"}},
            ]
        }
    }
}

SCRIPT = """
args=(
  --config=ci
  --config=nocache
)
./bazelw build \\
  "${args[@]}" \\
  //:target
"""


class ReleaseCachePolicyTest(unittest.TestCase):
    def check(self, workflow=WORKFLOW, script=SCRIPT):
        return release.check_workflow("w.yaml", workflow, lambda _: script)

    def test_clean_fixture_passes(self):
        self.assertEqual(self.check(), [])

    def test_setup_with_cache_enabled(self):
        import copy

        workflow = copy.deepcopy(WORKFLOW)
        workflow["jobs"]["build"]["steps"][0]["with"]["enable-bazel-cache"] = "true"
        self.assertEqual(rules(self.check(workflow)), ["R1"])

    def test_cache_key_outside_release_scope(self):
        import copy

        workflow = copy.deepcopy(WORKFLOW)
        workflow["jobs"]["build"]["steps"][2]["with"]["key"] = "ci-x"
        self.assertEqual(rules(self.check(workflow)), ["R2"])

    def test_script_build_without_nocache(self):
        self.assertEqual(rules(self.check(script=SCRIPT.replace("--config=nocache", ""))), ["R3"])

    def test_inline_build_without_nocache(self):
        import copy

        workflow = copy.deepcopy(WORKFLOW)
        workflow["jobs"]["build"]["steps"][1]["run"] = "./bazelw build //:ios_dist"
        self.assertEqual(rules(self.check(workflow)), ["R3"])

    def test_repository_is_clean(self):
        self.assertEqual(release.run(Path(__file__).resolve().parents[2]), [])


TOML = """
bd-api = { git = "https://github.com/bitdriftlabs/shared-core.git", rev = "aaaa1111" }
bd-log = { git = "https://github.com/bitdriftlabs/shared-core.git", rev = "aaaa1111" }
"""
LOCK = 'source = "git+https://github.com/bitdriftlabs/shared-core.git?rev=aaaa1111#aaaa111"\n'


class SharedCorePinsTest(unittest.TestCase):
    def test_clean_fixture_passes(self):
        self.assertEqual(pins.check({"Cargo.toml": TOML}, LOCK), [])

    def test_partial_bump(self):
        toml = TOML.replace('rev = "aaaa1111" }\n', 'rev = "bbbb2222" }\n', 1)
        self.assertEqual(rules(pins.check({"Cargo.toml": toml}, LOCK)), ["S1"])

    def test_stale_lockfile(self):
        self.assertEqual(
            rules(pins.check({"Cargo.toml": TOML}, LOCK.replace("aaaa", "cccc"))), ["S2"]
        )


CHANGELOG = """# Change Log

## [Unreleased]

### Both

**Added**

- A thing.

### iOS

**Fixed**

- Nothing yet!

## [0.1.0]

### Both

- Historic entries are not checked.
"""


class ChangelogTest(unittest.TestCase):
    def test_clean_fixture_passes(self):
        self.assertEqual(changelog.check(CHANGELOG), [])

    def test_unknown_platform(self):
        self.assertEqual(rules(changelog.check(CHANGELOG.replace("### iOS", "### Swift"))), ["L1"])

    def test_unknown_category(self):
        self.assertEqual(
            rules(changelog.check(CHANGELOG.replace("**Added**", "**Improved**"))), ["L2"]
        )

    def test_entry_without_category(self):
        self.assertEqual(rules(changelog.check(CHANGELOG.replace("**Added**\n", ""))), ["L3"])


LIB = """#![no_std]
#[cfg(test)]
extern crate std;
"""


class UnwindConstraintsTest(unittest.TestCase):
    def check(self, toml="[package]\nname = 'x'\n", build="rust_library(name = 'x')", src=None):
        return unwind.check(toml, build, src or {"src/lib.rs": LIB, "src/a.rs": "fn a() {}"})

    def test_clean_fixture_passes(self):
        self.assertEqual(self.check(), [])

    def test_dependency(self):
        self.assertEqual(rules(self.check(toml="[dependencies]\nlibc = '1'\n")), ["N1"])

    def test_bazel_deps(self):
        self.assertEqual(rules(self.check(build="rust_library(deps = [':x'])")), ["N1"])

    def test_std_without_no_std(self):
        src = {"src/lib.rs": "extern crate alloc;\n"}
        self.assertEqual(sorted(rules(self.check(src=src))), ["N2", "N2"])

    def test_global_mutable_state(self):
        src = {"src/lib.rs": LIB, "src/a.rs": "static COUNT: AtomicUsize = AtomicUsize::new(0);"}
        self.assertEqual(rules(self.check(src=src)), ["N3"])

    def test_test_files_are_exempt(self):
        src = {"src/lib.rs": LIB, "src/a_test.rs": "thread_local! { static A: u8 = 0; }"}
        self.assertEqual(self.check(src=src), [])


if __name__ == "__main__":
    unittest.main()
