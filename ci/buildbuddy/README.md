# BuildBuddy macOS executor

Merge [macos-executor.yaml](macos-executor.yaml) into the existing configuration on
one self-hosted macOS executor and restart its service. For a service configured with
command-line flags, add `--executor.local_cache_use_hardlinks=true` and
`--executor.max_concurrent_tasks=12` to the executor arguments.

## Local cache hardlinks

BuildBuddy's default copy-on-write clones give staged binaries and dynamic libraries
a fresh inode for each action. macOS can rescan each clone at first launch. Hardlinks
reuse the cached inode and its scan result. Use this setting for trusted workloads
that treat action inputs as read-only, since the cache and the workspace share the
same file. [BuildBuddy's implementation notes](https://github.com/buildbuddy-io/buildbuddy/pull/13098)

## Max concurrent tasks

BuildBuddy's scheduler sizes tasks from historical CPU utilization. When macOS
first-launch scanning stalls Rust actions at low CPU utilization, the scheduler can
over-pack the Mac executor (up to ~40 concurrent tasks), causing severe execution and
staging contention while leaving Linux RBE unaffected (`--jobs=200`). Setting
`executor.max_concurrent_tasks` caps concurrency on the Mac executor across all
concurrent workflows (`Test`, `iOS CI artifacts`, PRs, and `main`). Start near the
host's physical performance core count (for example `12`) and tune upward only after
confirming hardlinks eliminate the low CPU/wall stall.

## Verification and rollback

Compare iOS artifact wall time, Mac action `cpu/wall` ratio, and the execution phase
of uncached Rust actions on the same SDK revision at comparable action-cache hit
rates. To roll back, remove the settings and restart the executor.
