# arm64 macOS Rust test links

Only the Swift bridge, memory dump and Apple profiler suites opt in. In
`--config=mixed-rbe`, Linux rustc and ld64.lld produce Mach-O executables for
the existing Mac runners. Add `--//bazel/platforms:linux_compile_macos_rust_tests=false`
to use the ordinary Mac build. Keep these inputs out of SDK and release builds.

## Where the names came from

At capture-sdk bc49bc99, linking the three fastbuild tests against empty
arm64 stubs reported 196 distinct undefined names. The probe used the tests'
objects and dependencies, without reading Xcode stubs, SDK generator tables
or a binary import dump. This says nothing about how dependencies acquired
their API declarations.

We grouped 20 Objective-C names by prefix and four deflate and zlib names
by API. Assigning the remaining 172 to libSystem is an assumption tested on
the current runners. The files model neither version availability nor the
full ABI, weak imports, TLS or reexports. Passing on these Macs establishes
no compatibility with older or future systems.

On 3ad6b1a6 the bridge also needed `_pthread_cond_broadcast` for Rust
`Condvar::notify_all` in all three modes. We checked that looking up
`pthread_cond_broadcast` through libSystem on arm64 macOS resolves to
libsystem_pthread before adding this 197th name.

Public source corroborates the runtime paths.

- https://github.com/apple-oss-distributions/Libsystem/blob/c23b51183e46e613375dc7639fb4bf11fbf59ba8/enable_asan_mode#L6
- https://github.com/apple-oss-distributions/objc4/blob/fb265098298302243cd7eeaa1f63f0ba7786dd9a/test/libraryPath.c#L7-L10
- https://github.com/apple-oss-distributions/zlib/blob/06673bf7cb4066003fd14a0b87085c05739fc4ac/zlib.xcconfig#L7-L13
- https://github.com/apple-oss-distributions/objc4/blob/fb265098298302243cd7eeaa1f63f0ba7786dd9a/test/realizedClassGenerationCount.m#L17

Five empty stubs satisfy library and framework searches. Their deliberately
invalid `/unused/` paths must disappear with `-dead_strip_dylibs`. The bridge
explicitly retains Foundation because Objective-C looks up classes such as
NSString and NSMutableArray at runtime. Omitting it broke 12 bridge tests
despite a successful link.

## Updating the list

1. For an undefined symbol, inspect the caller and verify its spelling,
   owning library and availability on the runners. Add only reviewed names
   in sorted order. Never turn linker diagnostics into exports automatically.
2. To repeat the probe, temporarily remove the three `exports` sections and
   pass `-Clink-arg=--error-limit=0` alongside `-dead_strip_dylibs`. Expect
   all three links to fail. Restore the files and compare the requested names.
3. Run the three public tests on mixed RBE in fastbuild with CI Clippy,
   dbg and plain opt. To download the binaries and debug bundles locally, add
   `--remote_download_outputs=toplevel --remote_download_regex='.*_macos_link.*' --output_groups=+dsym_folder`.
   Inspect `otool -L` for unexpected loads, including `/unused/`, and check
   that only the bridge loads Foundation. In dbg compare binary and dSYM
   UUIDs with `dwarfdump --uuid` and check a Rust source breakpoint in LLDB.
