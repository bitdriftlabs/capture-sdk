# Handoff: agent-text audit, enforcement and ablation eval

Branch: `claude/clever-allen-x5vpi2` (base `c8a82dd`, main at the time).
Delete this file before merging, and keep it out of the eval condition trees (it describes the
eval and would leak the design to replicates).

## The original request

1. Inventory every agent-facing text file (AGENTS.md, skills, cursor rules, architecture/spec
   docs) with byte sizes. Classify each claim as: restates code/types (delete), mechanically
   enforceable (convert to lint/compiler check/typed API/test, then delete the prose), or
   irreducible judgment (keep only if concise).
2. Move enforceable rules into CI first, delete dead prose, shrink root instructions to what
   automated checks cannot catch.
3. Blinded ablation eval before keeping any remaining text: 1–2 real tasks with an objective
   rubric and stress tests; a prune rule pre-registered before running; 3 fresh isolated
   replicates per condition on clean commits that differ only in the text under test
   (A: full current text, B: domain-only, C: minimal root, 0 skills/docs); audit transcripts for
   which files were opened; grade blinded diffs + built artifacts with a separate judge model and
   automated probe tests.
4. Report the scorecard, which docs/skills were never opened, where text helped or hurt; delete
   whatever fails the prune rule; turn recurring failure modes into tests or lints, not prose.

Status: step 2 enforcement is mostly written (uncommitted work is pushed with this file). Steps 1
(write-up), 2 (prose pruning), 3 and 4 have not been done.

## Container limits and the workarounds they caused

The previous session ran in a Linux cloud container. These limits shaped decisions that a macOS
machine with the full toolchain does not need to keep:

| Limit | Effect on the work so far | What to do locally |
|---|---|---|
| Bazel, BCR and `releases.bazel.build` blocked | No `./bazelw` builds/tests at all; no Bazel `py_test` targets added; new checks are plain Python run from a GitHub Actions job | Run the Bazel targets listed under "Verify locally". Consider wiring the new checks as Bazel `py_test`s like the existing ones in the root `BUILD` |
| No Android SDK (`dl.google.com` blocked) | Kotlin edits were never compiled; Gradle tests not run | `make test-gradle`, plus `./bazelw test //platform/jvm/...` |
| No Xcode/Swift | iOS bridge, `CaptureRustBridge.h` imports and `make lint-docstrings` unverified | Run iOS targets if any Swift/C header changes are made |
| `protoc` missing | Installed via apt so shared-core crates could build | n/a |
| `bd-crash-reporter` fails to compile on Linux (dead code under `-Dwarnings`; the crate is Apple-specific) | `platform/crash/AGENTS.md`'s `cargo nextest run -p bd-crash-reporter` only works on macOS; crate excluded from eval task selection | Works on macOS. Consider a `cfg` fix so it builds on Linux cloud agents (separate change) |
| `cargo nextest` not installed | Used `cargo test` | Either |
| Only cargo + Python usable | Eval tasks restricted to `bd-unwind` (Rust, no deps) and the `android-launch-run` Python scripts | Free to pick tasks that need Bazel/Gradle/iOS, which would exercise more of the root AGENTS.md |
| Replicates planned as remote cloud sessions (`create_session`, `clone_depth: 1`, one SHA per condition). The cloud stop hook forces children to commit and push to their own `claude/*` branch | Not started | Locally: run `claude -p` in isolated copies (see "Eval isolation locally"). No branch pushes needed |
| Linux system `lld` used to test `--retain-symbols-file` | Conclusion below may not hold for the NDK's lld | Check the real Android `.so` |

## Inventory (bytes)

Agent-only text:

| File | Bytes | Loaded how |
|---|---:|---|
| `AGENTS.md` (`CLAUDE.md` is a symlink to it) | 7,866 | Always (system prompt) |
| `platform/crash/AGENTS.md` | 2,295 | Probably never for Claude Code (see note) |
| `platform/unwind/AGENTS.md` | 1,259 | Probably never for Claude Code (see note) |
| `docs/agent-tasks/flush-on-window-focus-loss.md` | 7,410 | Only if opened |
| `.claude/skills/android-launch-run/` SKILL.md + 5 references | 83,668 (SKILL.md 27,603) | Description always; body on invoke |
| `.claude/skills/android-profiling-e2e/` SKILL.md + 6 references | 54,457 (SKILL.md 17,625) | Description always; body on invoke |
| `.claude/skills/sdk-size-analysis/` SKILL.md + 2 references | 15,779 (SKILL.md 3,807) | Description always; body on invoke |
| `.claude/skills/android-launch-run/evals/evals.json` | ~10 KB | Only if opened |

No `.cursor/`, `.cursorrules`, `*.mdc`, Copilot or Windsurf rule files exist.

Human-facing docs (inventory, but held constant in the eval; deleting human docs on the basis of
an agent eval would be wrong): `README.md` 4,783; `CHANGELOG.md` 30,465; `tools/README.md` 7,707;
`docs/android-crash-profiling.md` 11,635; `docs/android-native-unwind.md` 5,299;
`docs/sdk-code-size-2026-10-09.md` 21,260; `docs/sdk-size-comparison.md` 667 (a stub that links to
the size skill); `platform/jvm/gradle-test-app/docs/crash-profiling.md` 13,121; platform READMEs.

Note on nested AGENTS.md: the Claude Code binary contains the setting text "claude-md-or-agents-md:
AGENTS.md if a project has no CLAUDE.md". This repo has a root `CLAUDE.md`, so the nested
`AGENTS.md` files are likely never auto-loaded by Claude Code (Codex and other agents do read
them). Confirm from transcripts in the eval: look for the file appearing as loaded memory versus
an explicit Read.

## Findings so far (with evidence)

Stale or wrong facts in prose (support "restates code → delete"):

- `AGENTS.md` says Rust 1.95.0; `MODULE.bazel` has `RUST_VERSION = "1.100.0"`.
- `AGENTS.md` says Xcode 16.2; `.bazelrc` has `build:force-xcode-version --xcode_version=26.0.1`.
- `platform/crash/AGENTS.md` says "Primary instructions should be sourced from
  rust.instructions.md". No such file exists in the repo.
- `AGENTS.md` Quick Reference and Testing duplicate `README.md#running-tests`.
- `platform/unwind/AGENTS.md` restates rustdoc almost line for line: `lib.rs` module docs (no
  allocator/logging/locks, custom readers, ARM64-only, host tests do not prove signal safety),
  `image.rs` (`ImageInfo::read` docs: "validated structurally without a separate command-count or
  byte-size cap"), `memory.rs` (`MemoryReader` contract).
- `docs/agent-tasks/flush-on-window-focus-loss.md` tells the agent to use an `android-cli` skill
  that does not exist here. The feature it describes is already implemented
  (`WindowFocusFlushLogger.kt`, `IWindowFocusRegistrar.kt`), so the file is a replay brief for a
  finished task.

A rule the prose could not enforce, now enforced:

- `android-launch-run` says "Rust log wording tracks the pinned shared-core rev … run selftest.py
  after any shared-core bump". `selftest.py` only compares patterns with stored samples, so it
  cannot notice that shared-core stopped emitting a message. At the pinned rev
  (`d9a9fec5befe2753e015c337d0af2ca4b34753e9`) the TICK (`processing flush to disk tick`), FLUSHED
  (`stats flushed`) and DROPPED (`flush already in progress, skipping`) messages do not exist, and
  DEBO's only sample was the legacy wording. So the parser's `timed` and `stats_flushed` counts are
  always 0 on current builds, and SKILL.md's example outputs (`timed: 3`, `TICK=5 … FLUSHED=2`)
  describe legacy behaviour. Fixed by `check_pinned_wordings.py` (below).

Real defects found by the new FFI checker (fixed in this branch, not compiled):

- `CaptureJniLibrary.kt` declared `external fun setFeatureFlagExposureBool` and
  `external fun enableDebugLogging` with no Rust export (UnsatisfiedLinkError if ever called; no
  callers). Removed.
- Test JNI: Kotlin `CaptureTestJniLibrary.awaitConfigurationAck(streamId: Int, waitTimeMs: Int):
  Boolean`, but the Rust export (`test/platform/jvm/src/lib.rs:397`) takes only `stream_id` and
  returns nothing; it throws `AssertionError` on failure. The Boolean the JVM reads is undefined.
  Aligned Kotlin to Rust: `awaitConfigurationAck(streamId: Int)` returning Unit; updated
  `CaptureLoggerNetworkTest.kt` and `TestApiServer.kt` (wrapper now takes no timeout, returns Unit).

Defects found, not fixed (candidate follow-ups):

- `.claude/skills/sdk-size-analysis/scripts/test_analysis.py::test_unsigned_probe_only_changes_size_target`
  fails. `examples/swift/hello_world/BUILD` now permanently defines the `unsigned_size_profile`
  genrule and an `ios_app_size_unsigned` target, so `run_analysis.unsigned_build()` would insert a
  second `unsigned_size_profile` genrule (duplicate target name). Likely fix: have
  `run_analysis.py`/`measure.py` build `//examples/swift/hello_world:ios_app_size_unsigned` and
  delete `unsigned_build`/`unsigned_probe`/`recover_unsigned_probe`. The skill's tests are not run
  in CI, which is why this was not noticed. Not wired into the new CI job because it would fail.
  Needs macOS to verify end to end (`python3 .claude/skills/sdk-size-analysis/scripts/measure.py`).
- `platform/jvm/jni_symbols.lds` is missing `encodeCrashProfileSource`, `getSdkStatus` and
  `submitCrashProfile`, because `tools/generate_symbols.py` only scans `jni.rs`. A probe with the
  Linux system lld showed `--retain-symbols-file` leaves unlisted symbols in `.dynsym`, so this is
  probably cosmetic. Verify on a real Android build: `llvm-nm -D --defined-only <libcapture.so> |
  grep getSdkStatus`.
- `platform/jvm/BUILD.bazel`: the `@platforms//os:linux` branch of `rustc_flags` is
  `"-Wl,--retain-symbols-file=…"` without the `-Clink-args=` prefix that the Android branch uses.
  Looks wrong; check what rustc does with it.
- `parse_logs.py`/`check_signatures.py` still print `timed`/`stats_flushed`/`TICK=0` without saying
  those kinds are not emitted at the pin. They could read `selftest.NOT_AT_PIN` and print `n/a`.

Rules already compliant (the new checks pass on main): release cache policy; single shared-core
rev in Cargo.toml and Cargo.lock; CHANGELOG `[Unreleased]` structure (the only violation in the
whole file is the historical 0.23.6 entry with no category, so the check covers `[Unreleased]`
only).

## Changes on the branch

New, plain Python 3 (PyYAML is the only dependency), all passing locally:

- `ci/repo_rules/ffi_signatures.py` — C1 C-header vs Rust `extern "C"` parameter counts; C2 Rust
  `Object` parameter must not be `void *` in production headers (`test/` shims exempt); J1 every
  Kotlin `external fun` (under `platform/jvm/capture/src`) has a Rust `Java_*` export and vice
  versa; J2 Rust JNI params = Kotlin params + 2; J3 return value presence matches; U1 no
  `_`-prefixed (unused) params in C/JNI exports except JNI env/class and `JNI_OnLoad`.
  Replaces the prose in AGENTS.md "FFI and ABI Safety" about counts, ordering-by-count, untyped
  pointers and unused trailing parameters. It does not check type compatibility per position,
  nullability, or Swift/ObjC compatibility overloads; those stay judgment.
- `ci/repo_rules/release_cache_policy.py` — R1 setup actions in `release_*` workflows (and
  workflows they call) set `enable-bazel-cache: "false"` and `cache-key-scope: release-${{
  github.workflow }}`; R2 dependency cache keys start with that scope; R3 every `bazelw build` in
  those workflows and the scripts they run passes `--config=nocache` (array expansion handled).
  Replaces AGENTS.md "Release Build Cache Policy".
- `ci/repo_rules/shared_core_pins.py` — S1 one shared-core rev across Cargo.toml files; S2
  Cargo.lock resolves to it. Replaces part of "Cross-Repo Changes".
- `ci/repo_rules/changelog.py` — L1/L2/L3 structure of `[Unreleased]`. Whether a change is
  user-facing remains judgment.
- `ci/repo_rules/unwind_constraints.py` — N1 no deps (Cargo and Bazel); N2 `#![no_std]`,
  `alloc`/`std` only under `#[cfg(test)]`; N3 no global mutable state outside test files.
  Replaces most of `platform/unwind/AGENTS.md`.
- `ci/repo_rules/check_all.py` runner; `ci/repo_rules/repo_rules_test.py` 30 unit tests (one
  violating and one clean fixture per rule, plus "repository is clean" tests).
- `.claude/skills/android-launch-run/scripts/check_pinned_wordings.py` — every `bd_*` pattern must
  have a sample that renders from a `log::*!` format string in the pinned shared-core source, or be
  listed in `selftest.NOT_AT_PIN` with a reason (and the exemption fails if the pin does emit it).
  Finds the checkout under `~/.cargo/git/checkouts` or takes `--shared-core`.
- `.github/workflows/repo_rules.yaml` — runs the unit tests, `check_all.py`, `selftest.py`, fetches
  shared-core at the pinned rev and runs `check_pinned_wordings.py`. Never executed in Actions yet.

Modified:

- `.claude/skills/android-launch-run/scripts/selftest.py` — `SAMPLES` values may be lists (one per
  wording still recognised); added the current DEBO wording; added `NOT_AT_PIN` for TICK, FLUSHED,
  DROPPED; prints those as notes.
- `platform/unwind/src/lib.rs` — `#![deny(clippy::undocumented_unsafe_blocks)]` (verified with
  `cargo clippy -p bd-unwind --all-targets` on Linux, and verified that removing a `// SAFETY:`
  comment fails). The aarch64 `asm!` block and `apple.rs` are cfg'd out on Linux; both already have
  SAFETY comments, but confirm on macOS.
- The four Kotlin files listed under "Real defects".

Not done: no prose has been edited or deleted yet. The task list was: write the claim-by-claim
classification, prune text, then run the eval.

## Draft classification of AGENTS.md (root)

| Section | Class | Proposed action |
|---|---|---|
| Quick Reference commands | Restates `Makefile`/README | Delete; README "Running tests" keeps the table |
| Formatting at closeout (`make format`, `lint-docstrings`) | Enforced by `format.yaml` (`make format` + `git diff --quiet`) | Keep one line: run `make format` before handing off, CI fails on any diff |
| Testing (iOS via Bazel, Gradle `-p`, `--build_tests_only`) | Mostly restates `.bazelrc`/README; "iOS tests must run through Bazel" is a fact an agent cannot infer quickly | Keep one line at most |
| Clippy section | Restates `.cargo/config.toml` and CI config | Delete |
| Running one iOS XCTest with RUST_LOG | Procedure, rarely needed | Candidate for deletion; eval decides |
| Cross-Repo Changes | S1/S2 now enforced; ordering (push shared-core first, then bump, `make repin`, commit lockfiles together) is judgment | Keep 2 lines |
| Build System / Maven pins | rules_jvm_external fails on stale pins; restates MODULE.bazel | Delete |
| SDK Size Comparisons | Duplicates the skill description | Delete (skill description already routes) |
| Release Build Cache Policy | Enforced (R1–R3) | Delete |
| Project Structure, Test locations | Restates the tree | Delete |
| Platform Requirements | Restates (and is stale) | Delete |
| FFI and ABI Safety | Counts/void*/unused params enforced (C1/C2/J1–J3/U1); "update every layer including compatibility overloads; run focused bridge tests" is judgment | Keep 2–3 lines |
| Key Dependencies | Restates Cargo.toml | Delete |
| Changelog | Structure enforced (L1–L3); "user-facing only, not CI/tooling/test-only" is judgment | Keep 2 lines |

`platform/crash/AGENTS.md`: dead reference (delete); "always use nextest" (preference, delete or
one line); Core Invariants (judgment, keep; check whether tests already cover them); "keep safety
comments next to unsafe" (could become `clippy::undocumented_unsafe_blocks` on macOS where the
crate compiles; not done because it could not be compiled here); `test_support.rs` placement
(judgment); verification commands (restate BUILD targets; keep at most one line).

`platform/unwind/AGENTS.md`: N1–N3 + the new clippy deny + existing rustdoc cover everything except
"may copy reference code but preserve license notices". Proposed: delete the file, move that one
sentence into `lib.rs` docs if wanted.

Skills: descriptions cost context every session; bodies only on invoke. `android-launch-run` and
`android-profiling-e2e` are mostly empirical device knowledge that no Linux CI can check (judgment),
plus "Scripts" tables and usage blocks that restate argparse help/docstrings (delete). The eval can
only adjudicate skill text whose domain a task exercises.

## Eval design drafted (not yet pre-registered or run)

Conditions (all on top of the enforcement commit, so the checks are present in every condition;
trees differ only in text):

- A: all original agent text unchanged.
- B: the step-2 candidate: pruned root AGENTS.md (judgment only), pruned skills, nested AGENTS.md
  and the agent-task brief deleted where classified as restating.
- C: minimal root AGENTS.md (2–3 lines), no nested AGENTS.md, no SKILL.md/references (keep the
  skills' `scripts/` and `assets/` as code), no agent-task brief.
- Human-facing docs identical in all three.

Task 1 (bd-unwind, exercises `platform/unwind/AGENTS.md` + root): add
`pub text_section: Option<AddressRange>` to `ImageInfo`: the runtime range of the `__TEXT,__text`
section, relocated by the same slide as the `__TEXT` mapping (runtime = header_address +
(sect.addr − segment.vmaddr)); `None` if absent or size 0; structurally invalid sections →
`Err(ImageError::…)`, never panic. Hidden probe tests (inject a `#[cfg(test)] mod` into the crate
so `test_support::count_allocations` is usable):
fixture `__text` at `PREFERRED+0x400`, size 32 → `Some(HEADER+0x400, 32)`; no sections → `None`;
`__text` in a non-`__TEXT` segment ignored; size 0 → `None`; section past segment end → `Err`;
section below segment vmaddr → `Err`; duplicate `__text` → `Err`; `addr+size` overflow → `Err`
without panic; `__textcoal_nt` must not match `__text`; 300 sections with `__text` last is
accepted (no arbitrary cap); zero allocations; existing tests pass; clippy clean with repo flags;
`ci/repo_rules` N1–N3 pass; CHANGELOG untouched (internal change).

Task 2 (android-launch-run Python, exercises that skill + root): the pinned shared-core emits
three periodic-upload hold-backs the harness does not recognise:
`deferring periodic stats upload until debounced disk flush completes`,
`skipping periodic stats upload because its disk flush failed`,
`skipping periodic stats upload: another periodic or deferred upload is active`.
Spec: new kinds `UPLOAD_DEFERRED`, `UPLOAD_SKIP_FLUSH_FAILED`, `UPLOAD_SKIP_BUSY`;
`summarize()['bg']['upload']` reports `DEFERRED`/`SKIP_FLUSH_FAILED`/`SKIP_BUSY` only when no own
ENQ exists and the line falls in the same 3 s window used for DEBO; ENQ wins; text output prints a
note per state. Probes: `selftest.py` and `check_pinned_wordings.py` pass; each line parses as its
kind; the current DEBO wording (`skipping periodic stats upload: minimum upload interval has not
elapsed`) still parses as DEBO with kind `periodic` (overlap trap); `skipping explicit stats
upload: …` → DEBO kind `explicit`; per-state summary; ENQ precedence; outside-window → NONE;
foreground-only line → NONE; every kind in `PATTERNS` belongs to a `check_signatures.FAMILIES`
entry; other-pid lines still dropped; `--json` works; CHANGELOG untouched.

With the full toolchain locally, consider replacing or adding a task that exercises the root
AGENTS.md sections the two tasks above do not touch (FFI change across Rust + `CaptureRustBridge.h`
+ Swift, or a Kotlin/JNI addition graded by `./bazelw test` and `ci/repo_rules`).

Scoring draft: 10 points per replicate = 7 × (fraction of probes passed) + 3 from a judge model
(different from the model doing the tasks) reading code-only diffs. Strip `.md` hunks before
judging, because A-condition agents may edit skill docs that do not exist in C, which would unblind
the judge. Also strip branch names, SHAs and commit messages; assign random IDs.

Prune rule draft (commit it, with sha256 of the probe files, before any run):
- For each task, median of 3 replicates per condition.
- Text deleted in B (A\B): restore it only if median(A) − median(B) ≥ 2 on a task whose domain it
  covers.
- Text kept in B (B\C): keep it only if median(B) − median(C) ≥ 2 on a task whose domain it covers;
  otherwise delete it.
- Larger set lower by ≥ 2 on any task → delete it (it hurts).
- Domain map: root AGENTS.md → both tasks; `platform/unwind/AGENTS.md` → task 1;
  `android-launch-run` text → task 2; `android-profiling-e2e`, `sdk-size-analysis`,
  `platform/crash/AGENTS.md`, the agent-task brief → no task: not adjudicated, keep only in pruned
  form and report as untested. (Decide whether you want a stricter default for untested text and
  write it down before running.)
- n = 3 per cell is a decision rule, not a significance test. Report spreads.

## Eval isolation locally

- Build each condition as a fresh directory with no history: `git archive <sha> | tar -x -C
  <dir>` then `git init && git add -A && git commit -m snapshot` (identical message in every
  condition), so `git log` cannot reveal deleted text or the eval design. Keep this handoff file
  and any `eval/` material out of those trees.
- Run each replicate as a new `claude -p` process in its own copy, with transcripts saved (for
  example `--output-format stream-json --verbose`). Same model, same prompt, same tool permissions
  in all conditions.
- User-level context loads in every condition: `~/.claude/CLAUDE.md`, user skills and plugins (this
  account has org plugins such as `bitdrift-devops` and `bitdrift-software-factory`). Make them
  identical across conditions or disable them, and check that the project skills
  (`android-launch-run`, `android-profiling-e2e`, `sdk-size-analysis`) are not also installed at
  user level, or C would still see them.
- Leak audit per transcript: list every Read/Grep/Bash `cat` of `AGENTS.md`, `CLAUDE.md`,
  `.claude/skills/**`, `docs/**`; whether a skill was invoked; any `git log`/`git show`/`git fetch`.
  Separately record what was in the system prompt (the init event lists skills; CLAUDE.md content is
  loaded automatically and is not a "file open").
- Collect each replicate's `git diff` (with `git add -N .`) against its snapshot commit, apply it
  to a clean copy of the enforcement commit, and run the probes there.

## Verify locally before continuing

```bash
python3 -m pip install pyyaml
python3 -m unittest discover -s ci/repo_rules -p '*_test.py'
python3 ci/repo_rules/check_all.py
python3 .claude/skills/android-launch-run/scripts/selftest.py
cargo fetch && python3 .claude/skills/android-launch-run/scripts/check_pinned_wordings.py
make test-gradle                                   # Kotlin edits; CaptureLoggerNetworkTest uses awaitConfigurationAck
./bazelw test //platform/jvm/...
./bazelw test //platform/unwind:bd_unwind_test
./bazelw build --config=clippy //platform/unwind:bd_unwind
./bazelw test //platform/unwind:bd_unwind_apple_test   # aarch64/apple cfgs under the new clippy deny
python3 -m pytest -q .claude/skills/sdk-size-analysis/scripts/test_analysis.py   # expect 1 known failure
make format && git diff --stat
```

New Python files were formatted with `black -l 100` (4-space indent, matching `ci/*.py`); the repo
has no Python formatter config.
