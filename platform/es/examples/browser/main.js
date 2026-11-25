/**
 * Shows how a browser page loads the bundled Capture SDK, initializes it with
 * a local SDK key and API endpoint, and emits a structured log. The form keeps
 * the key out of the example source and lets developers select their endpoint.
 */
const setup = document.querySelector('#setup');
const status = document.querySelector('#status');

setup.addEventListener('submit', async (event) => {
  event.preventDefault();
  const values = new FormData(setup);
  const endpoint = String(values.get('endpoint'));
  try {
    const muxUrl = new URL('/v1/mux/ws', endpoint);
    muxUrl.protocol = muxUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const sdk = await window.BitdriftCapture.initialize({
      apiKey: String(values.get('apiKey')),
      appId: 'browser-demo',
      appVersion: '1.0.0',
      endpoint,
      webSocketUrl: muxUrl.href,
    });
    await sdk.log('info', 'Browser example initialized', {
      page: location.pathname,
    });
    status.textContent = `SDK initialized. Session ${sdk.sessionId}. Device ID ${sdk.installationId}`;
  } catch {
    status.textContent =
      'SDK initialization failed. Check the endpoint and try again.';
  }
});
