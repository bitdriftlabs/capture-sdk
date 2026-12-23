# BuildBuddy macOS executor

Merge [macos-executor.yaml](macos-executor.yaml) into the existing configuration on
one self-hosted macOS executor and restart its service. For a service configured with
command-line flags, add `--executor.local_cache_use_hardlinks=true` to the executor
arguments.

BuildBuddy's default copy-on-write clones give staged binaries and dynamic libraries
a fresh inode for each action. macOS can rescan each clone at first launch. Hardlinks
reuse the cached inode and its scan result. Use this setting for trusted workloads
that treat action inputs as read-only, since the cache and the workspace share the
same file. [BuildBuddy's implementation notes](https://github.com/buildbuddy-io/buildbuddy/pull/13098)

Compare iOS artifact wall time and the execution phase of uncached Rust actions on
the same SDK revision at comparable action-cache hit rates. To roll back, remove
the setting and restart the executor.
