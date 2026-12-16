# Native workflow reference cases

The workflow conformance suite runs the shared-core Rust exporters pinned in [shared-core-exports.json](shared-core-exports.json) when the fixture cache is empty. The generated JSON contains the native workflow protobuf, input events and timings, and expected actions and run state. Jest checks the TypeScript engine both continuously and across checkpoint restores.

Run the suite from `platform/es`:

```sh
npm run test:conformance -w @bitdrift/browser
```

The regular browser test target also runs conformance. A cold run fetches the pinned shared-core commit and its submodules and requires Git and a Rust toolchain. Set `CAPTURE_WEB_SHARED_CORE_DIR` to reuse a clean checkout of that exact commit with its submodules initialized. The suite reuses the outputs in `platform/es/cache/browser-workflow-fixtures/<sha>` on later runs, and CI caches that directory. Update the SHA and export mapping together when adopting new native cases.

The hand-ported `native-workflow-reference.json` contains additional cases from shared-core revision `04c551cb`. The browser runner converts them to workflow protobufs and checks observable actions and checkpoint recovery. The separate `native-regex-lite-reference.json` comes from `scripts/regex-lite-reference` using Rust `regex-lite` 0.1.9. Neither file is produced by the shared-core workflow exporters.
