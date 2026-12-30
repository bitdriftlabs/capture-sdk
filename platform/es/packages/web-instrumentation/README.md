# Browser auto-instrumentation and replay

Build the add-ons from the `platform/es` workspace:

```sh
npm ci
npm run build -w @bitdrift/web-instrumentation
```

The build produces npm entry points with TypeScript declarations and two standalone scripts in `packages/web-instrumentation/dist`. Use them alongside the core `@bitdrift/browser` SDK. Each add-on can be loaded on its own.

## npm

Call `startBrowserInstrumentation()` before initializing the core SDK to collect startup activity. Pass initialization to `attach()`. The add-on holds up to 256 events or 256 KiB in memory until the core accepts them. `stop()` removes the collectors immediately. Await it to drain queued telemetry and end the active page span before shutting down the SDK.

```ts
import { initialize } from '@bitdrift/browser';
import { startBrowserInstrumentation } from '@bitdrift/web-instrumentation';
import { registerReplay } from '@bitdrift/web-instrumentation/replay';

const instrumentation = startBrowserInstrumentation();
const initializing = initialize({
  apiKey: 'YOUR_WEB_SDK_KEY',
  appId: 'my-app',
  endpoint: 'https://api.example.com',
  sessionReplay: true,
});
await instrumentation.attach(initializing);
const sdk = await initializing;

const unregisterReplay = registerReplay(sdk, {
  getPageSpanId: instrumentation.getPageSpanId,
});

// On teardown:
unregisterReplay();
await instrumentation.stop();
await sdk.shutdown();
```

If you only use replay, initialize with `sessionReplay: true` and call `registerReplay(sdk)`. To load the replay entry on demand, use `import('@bitdrift/web-instrumentation/replay')` when your app enables recording.

## Script tags

Serve the three built scripts as static assets. A page can call `startBrowserInstrumentation()` before loading the core SDK.

```html
<script src="/bitdrift/instrumentation.global.js"></script>
<script>
  const instrumentation = BitdriftInstrumentation.startBrowserInstrumentation();
</script>
<script src="/bitdrift/browser.global.js"></script>
<script src="/bitdrift/replay.global.js"></script>
<script>
  const initializing = BitdriftCapture.initialize({
    apiKey: 'YOUR_WEB_SDK_KEY',
    appId: 'my-app',
    endpoint: 'https://api.example.com',
    sessionReplay: true,
  });

  instrumentation.attach(initializing).then(async () => {
    BitdriftReplay.registerReplay(await initializing, {
      getPageSpanId: instrumentation.getPageSpanId,
    });
  });
</script>
```

The `browser.global.js` script comes from the core browser SDK package. Copy `instrumentation.global.js` and `replay.global.js` from this package.

On teardown, await `instrumentation.stop()` before calling `sdk.shutdown()`, just as with the npm entry point.

## What the add-ons capture

Auto-instrumentation records page spans and lifecycle events, History API navigation, fetch and XHR, resource timing, Web Vitals, long tasks, console calls, clicks and rage clicks, and script, promise, and resource failures. Payloads include the details captured by WebView, such as URLs, console arguments, and click labels. Set individual flags under `collectors` to `false` to disable them. Use `ignoreRequest` to exclude network URLs that belong to your application's telemetry.

Automatic instrumentation removes credentials and fragments from URL fields. Query parameters are omitted by default. Pass `captureQueryParameters: true` to include all parameters, or pass an array of case-sensitive, decoded names to include only those parameters and their values.

```ts
const instrumentation = startBrowserInstrumentation({
  captureQueryParameters: ['page', 'sort'],
});
```

`ignoreRequest` receives the original request URL. The optional `sanitizeEvent` hook receives the event after the URL policy has been applied and before the event is queued. Return the event with fields removed or return `undefined` to drop it. Pass `omitDiagnosticDetails` to remove free-form errors, long-task attribution, raw Web Vitals entries, and server timing descriptions while retaining event categories and measurements.

Replay records DOM snapshots and changes with rrweb. It masks text and inputs, strips URLs and resource references, and omits image, font, canvas, and iframe content. Mark private subtrees with `data-bitdrift-replay-block`, `data-redacted`, or `.rr-block`. Sanitized CSS is captured by default. It can include classes, IDs, and CSS values. Set `captureStyles: false` in `registerReplay()` to omit page styles, classes, and IDs. Replay still records media dimensions and generates sizing and display rules for canvas placeholders.

The browser SDK sends recordings using its existing session capture workflow. Use a Record Session workflow or `sdk.capture()` to upload a session to Timeline. The mobile WebView build consumes the shared collectors and continues to use the native bridge.
