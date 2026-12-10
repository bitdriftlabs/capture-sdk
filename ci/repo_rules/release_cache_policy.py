"""Check that release artifacts are built without shared caches.

Rules, applied to `release_*` workflows and the reusable workflows they call:
  R1  Every `./.github/actions/setup` and `./.github/actions/android-setup` step sets
      `enable-bazel-cache: "false"` and `cache-key-scope: release-${{ github.workflow }}`.
  R2  Every GitHub Actions dependency cache (`actions/cache`, `gradle/actions/setup-gradle`) uses a
      key or cache scope that starts with `release-${{ github.workflow }}`.
  R3  Every `bazelw build` in those workflows, and in the repository scripts their steps run,
      passes `--config=nocache`.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

RELEASE_SCOPE = "release-${{ github.workflow }}"
SETUP_ACTIONS = ("./.github/actions/setup", "./.github/actions/android-setup")
CACHE_ACTIONS = ("actions/cache", "gradle/actions/setup-gradle")
_SCRIPT = re.compile(r"\./((?:tools|ci)/[\w./-]+\.sh)")


def _steps(workflow: dict):
    for job_name, job in (workflow.get("jobs") or {}).items():
        for i, step in enumerate(job.get("steps") or []):
            yield job_name, i, step


def _called_workflows(workflow: dict) -> list[str]:
    out = []
    for job in (workflow.get("jobs") or {}).values():
        uses = job.get("uses", "")
        if uses.startswith("./.github/workflows/"):
            out.append(uses[2:])
    return out


def _bazel_builds_without_nocache(script: str) -> list[str]:
    """Return each `bazelw build` command (with continuations) that lacks --config=nocache."""
    bad = []
    lines = script.splitlines()
    arrays = {}
    for m in re.finditer(r"^\s*(\w+)=\((.*?)^\s*\)", script, re.M | re.S):
        arrays[m.group(1)] = m.group(2)
    for i, line in enumerate(lines):
        if not re.search(r"bazelw\s+build\b", line):
            continue
        command = line
        j = i
        while command.rstrip().endswith("\\") and j + 1 < len(lines):
            j += 1
            command += "\n" + lines[j]
        expanded = command
        for name in re.findall(r"\$\{(\w+)\[@\]\}", command):
            expanded += arrays.get(name, "")
        if not re.search(r"--config[= ]nocache\b", expanded):
            bad.append(command.strip().splitlines()[0])
    return bad


def check_workflow(path: str, workflow: dict, read_script) -> list[str]:
    errors = []
    for job, i, step in _steps(workflow):
        where = f"{path} job `{job}` step {i}"
        uses = step.get("uses", "")
        with_ = step.get("with") or {}
        if uses in SETUP_ACTIONS:
            if str(with_.get("enable-bazel-cache")).lower() != "false":
                errors.append(f'R1 {where}: {uses} must set enable-bazel-cache: "false"')
            if with_.get("cache-key-scope") != RELEASE_SCOPE:
                errors.append(f"R1 {where}: {uses} must set cache-key-scope: {RELEASE_SCOPE}")
        if uses.startswith(CACHE_ACTIONS):
            key = str(with_.get("key") or with_.get("cache-key-prefix") or "")
            if not key.startswith(RELEASE_SCOPE):
                errors.append(f"R2 {where}: {uses} cache key must start with {RELEASE_SCOPE}")
        run = step.get("run", "")
        for command in _bazel_builds_without_nocache(run):
            errors.append(f"R3 {where}: `{command}` must pass --config=nocache")
        for script in sorted(set(_SCRIPT.findall(run))):
            text = read_script(script)
            if text is None:
                continue
            for command in _bazel_builds_without_nocache(text):
                errors.append(
                    f"R3 {script} (run by {where}): `{command}` must pass --config=nocache"
                )
    return errors


def run(root: Path) -> list[str]:
    workflows_dir = root / ".github/workflows"
    pending = sorted(str(p.relative_to(root)) for p in workflows_dir.glob("release_*.y*ml"))
    seen: set[str] = set()
    errors = []

    def read_script(rel: str):
        path = root / rel
        return path.read_text() if path.is_file() else None

    while pending:
        rel = pending.pop(0)
        if rel in seen or not (root / rel).is_file():
            continue
        seen.add(rel)
        workflow = yaml.safe_load((root / rel).read_text()) or {}
        errors += check_workflow(rel, workflow, read_script)
        pending += _called_workflows(workflow)
    return errors
