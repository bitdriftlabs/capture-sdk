# Capture browser SDK example

The page loads the standalone `browser.global.js` bundle with a script tag, calls `window.BitdriftCapture.initialize()`, and writes one structured log. The [package README](../../packages/browser/README.md#use-a-script-tag) shows how to include the same bundle in another project.

Follow the [protocol binding setup](../../packages/browser/README.md#protocol-bindings), then run from `platform/es`:

```sh
NX_DAEMON=false NX_ISOLATE_PLUGINS=false npx nx run browser-demo:demo
```

Open `http://127.0.0.1:4175`, enter a Web SDK key that allows `http://127.0.0.1:4175`, and select **Initialize SDK**. The default API endpoint points to the local monorepo universe. To verify workflow capture across tabs, use the [browser test harness](../../tests/browser/POC.md).

Configure the CLI to use the same Loop API as the demo, then copy the displayed device ID into `bd tail deviceid <installation-id>`. Select **Initialize SDK** again to write a test log while the tail is open.
