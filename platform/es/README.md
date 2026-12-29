# Capture ES SDK workspace

## Setup

From the repository root, enter the Nx workspace and install dependencies with the Node version in `.nvmrc`.

```sh
cd platform/es
npm ci
```

## React Native

The React Native library needs to run in the context of an app, so use the `expo` example app
to build and develop the plugin. By opening the `expo` app in XCode or Android Studio, the
plugin files can be edited directly for a smoother development experience.

## Example Apps

To run an example app, refer to the READMEs in `examples/`.

## Browser SDK

The browser SDK is a private development preview. See the [package README](packages/browser/README.md) for setup and protobuf regeneration, the [browser example](examples/browser/README.md) for a minimal integration, and the [browser harness](tests/browser/POC.md) for workflow and capture verification. The [SDK coverage specification](../../docs/sdk-coverage.md) tracks support across Apple, Android, and browser platforms.

### DevTools script and Chrome extension

From `platform/es`, install the dependencies and the [browser protocol binding prerequisites](packages/browser/README.md#protocol-bindings), then run the build for the artifact you need.

| Command                           | Output                            |
| --------------------------------- | --------------------------------- |
| `npm run build:browser-devtools`  | `dist/bitdrift-devtools.js`       |
| `npm run build:browser-extension` | `dist/bitdrift-chrome-extension/` |

For the DevTools script, fill in the Web SDK key and app ID on the last line, then paste the whole file into the site's Console. An optional third argument accepts settings such as `{ entityId: 'Jackson', endpoint: 'https://api.example.com' }`. Use `bitdriftDevTools.sdk.getStatus()` to check the connection, `await bitdriftDevTools.sdk.capture()` to queue a session upload, and `await bitdriftDevTools.stop()` to stop capture.

For the extension, open `chrome://extensions`, enable **Developer mode**, and select **Load unpacked** with the generated extension directory. Open **Bitdrift Capture settings** from the extension's toolbar button. Save each domain with its app ID and an origin-bound Web SDK key. Chrome asks for access to the domain when you save it. The extension stores the settings in the current Chrome profile and starts Capture in the top-level page on future loads of the exact hostname. Enter the entity ID to set after initialization. New entries start with `Jackson`, and leaving the field blank skips the entity ID call. Reload the site after editing or removing a saved entry.

Both builds include the core web SDK, auto-instrumentation, and rrweb session replay. They default to `https://api.bitdrift.dev` with replay enabled. After rebuilding the extension, reload it in `chrome://extensions` to use the new SDK bundle.
