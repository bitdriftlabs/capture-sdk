# Browser Capture local proof of concept

The PoC demonstrates tab-scoped sessions, shared IndexedDB history, workflow-triggered capture, and original-session attribution. It runs either against the local WebSocket simulator or the local Loop API. The simulator needs no account or backend credentials. For a simple SDK integration, see the [browser example](../../examples/browser/README.md).

## Simulator: five-minute demo

From `platform/es`:

```sh
NX_DAEMON=false NX_ISOLATE_PLUGINS=false npx nx run browser-demo:simulator
```

Open `http://127.0.0.1:4175` in two tabs. If port 4175 serves the backend demo, start the simulator with `PORT=4176` and use that port. Check that the displayed session and tab IDs differ. Click **Log retained event** in both tabs, then **Trigger workflow capture** in the first. Click **Refresh simulator result**: the upload should contain both retained logs and the trigger, with each retained log under its originating session. `GET /__received` exposes the same result for inspection.

To reproduce the focused browser checks on an isolated port:

```sh
BROWSER_TEST_PORT=4178 npx playwright test --config=playwright.config.ts --grep 'BUF-06/BUF-04|BUF-02/NET-03' --reporter=dot
```

These six Chromium, Firefox, and WebKit cases cover two-tab attribution and a two-trigger-buffer workflow with one counted upload intent. `npm run test -w @bitdrift/browser` runs the SDK unit and Rust-fixture conformance suite. The broader browser suite is `BROWSER_TEST_PORT=4178 npx playwright test --config=playwright.config.ts`.

## Actual local backend

Run `just local-dev::universe` from a monorepo checkout that includes [Web platform support](https://github.com/bitdriftlabs/monorepo/pull/1048) and [origin-bound Web SDK keys](https://github.com/bitdriftlabs/monorepo/pull/1051). Provision a Web SDK key that allows `http://127.0.0.1:4175`. See the [Loop API WebSocket documentation](https://github.com/bitdriftlabs/monorepo/blob/c41545520/loop-api/docs/mux-tracing.md#websocket-transport) for provisioning and origin requirements.

The browser reports `platform=web` and `config_version=41` for workflow targeting. Its `os` metadata reflects the detected host OS, such as `macos` or `windows`. Deploy a **Web** workflow scoped to `browser-demo` and retain the returned workflow ID:

```sh
just local-dev::bd workflow create ../capture-sdk/platform/es/tests/browser/backend-workflow.json --platform web --app-id browser-demo --deploy -ojson
```

Set `WEB_SDK_KEY` to the provisioned key and run the demo from `platform/es`.

```sh
BROWSER_API_KEY="$WEB_SDK_KEY" \
BROWSER_BACKEND_WS_URL=ws://127.0.0.1:8001/v1/mux/ws \
NX_DAEMON=false NX_ISOLATE_PLUGINS=false npx nx run browser-demo:harness
```

Open `http://127.0.0.1:4175` and follow the same two-tab sequence. Query the reported IDs from the same monorepo checkout:

```sh
just local-dev::bd timeline logs <sessionId> -ojson
just local-dev::bd workflow captured-sessions <workflowId> --last 2h -ojson
just local-dev::bd workflow charts <workflowId> --last 30m --platform web --app-id browser-demo -ojson
```

The backend demo's `/__received` only identifies backend mode. For the automated two-tab check, run from `platform/es` with the demo still running:

```sh
BROWSER_CAPTURE_WORKFLOW_ID=<workflowId> \
NX_DAEMON=false NX_ISOLATE_PLUGINS=false npx nx run browser-demo:backend-two-tab
```

The probe defaults to the `monorepo` checkout beside the SDK repository. Set `BROWSER_MONOREPO_DIR` for a different checkout and `BROWSER_TEST_EDGE=1` to use installed Microsoft Edge.

Expect distinct session IDs, both retained logs and the trigger in Timeline with original attribution, and the capture and charts under Web. The probe checks Timeline and the captured-session list. When finished, stop and delete the temporary workflow and stop the demo process.

Web targeting honors the app and capability version. Use generic workflows supported by the browser SDK. Workflows requiring a config version above 41 are ineligible, and the SDK can reject delivered configurations with unsupported native features. This PoC inherits upstream ingestion behavior for upload retries and structured fields.

## Verified handoff and limits

On 2026-11-20, upstream `monorepo` `e8b7caa12` delivered the expected capture action over `/v1/mux/ws`. One trigger in Edge captured two IndexedDB-backed sessions. Timeline returned all three logs in their original sessions, the workflow listed both captures, and the Android charts returned a count of 1 and a P10 estimate of 42.11 ms for the 42.5 ms input. The temporary workflow was deleted after verification. [Upstream verification evidence](evidence/backend-upstream-mux-local.json)

On the earlier transport and backend branch, at `capture-es` `828baa2`, the focused simulator cases passed **6/6** on 2026-10-31. A fresh backend probe found two distinct sessions, one retained log in each, and the trigger in the first; all three events had unique event IDs and correct tab attribution. The raw [backend result](evidence/local-poc-backend-two-tab.json) and [validation record](evidence/local-poc-validation.json) preserve the check. The SDK Jest suite passed **410/410** and the `bd-workflows` native suite passed **193/193**. The earlier complete simulator matrix passed **115 tests with five existing skips** on Chromium, Firefox, and WebKit ([record](https://github.com/bitdriftlabs/capture-sdk/blob/7f9c86de72a9a7d294e4e16e02ef39cc2632bb8d/platform/es/tests/browser/evidence/multi-buffer-browser-matrix.json)).

Release verification still needs real Loop API multi-buffer intent accounting, authenticated Explorations UI, physical Safari and restart behavior, and the remaining checks in the [Web v1 release plan](../../../../docs/browser-sdk-v1.md). The package remains a private preview.
