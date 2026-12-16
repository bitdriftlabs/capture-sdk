# Native workflow reference cases

The conformance suite runs the Rust workflow tests at the [pinned shared-core revision](shared-core-exports.json). Each shared case checks its expectations in Rust and exports the workflow protobuf, input events, timing, and observed results. Jest discovers the exports and runs one test per case. For ordinary workflows it checks the TypeScript engine both continuously and across checkpoint restores.

Each export has a unique `id`, the Rust test name in `source`, and a `kind` that selects the Web assertions. Additional cases of a supported kind need no Web registration. New kinds require a matching handler in [workflow-conformance.spec.ts](../workflow-conformance.spec.ts). Unknown kinds, duplicate IDs, and empty exports fail the suite. The inline regex flags case checks that Web rejects Rust-only syntax. The portable regex case replays the same inputs on both engines.

Run the suite from `platform/es`.

```sh
npm run test:conformance -w @bitdrift/browser
```

The regular browser test target also runs conformance. A cold run fetches the pinned shared-core commit and its submodules and requires Git and a Rust toolchain. Set `CAPTURE_WEB_SHARED_CORE_DIR` to reuse a clean checkout of that exact commit with its submodules initialized. The generator publishes the validated set atomically in `platform/es/cache/browser-workflow-fixtures/<sha>/fixtures.json`. Later runs and CI reuse that cache. To adopt new cases, update only the full SHA.

To test local changes before pinning a new revision, run the following from the directory containing both repositories. The override reads a fresh directory without populating or consulting the SHA cache.

```sh
fixtures=$(mktemp -d)
(cd shared-core && WORKFLOW_FIXTURE_DIR="$fixtures" cargo test --locked -p bd-workflows --lib) &&
  (cd capture-sdk/platform/es && CAPTURE_WEB_WORKFLOW_FIXTURE_DIR="$fixtures" npm run test:conformance -w @bitdrift/browser)
```

The hand-ported `native-workflow-reference.json` contains additional cases from shared-core revision `04c551cb`. The browser runner converts them to workflow protobufs and checks observable actions and checkpoint recovery. The separate `native-regex-lite-reference.json` comes from `scripts/regex-lite-reference` using Rust `regex-lite` 0.1.9. Neither file is produced by the shared-core workflow exporters.
