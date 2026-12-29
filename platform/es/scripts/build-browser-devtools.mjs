import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const [target] = process.argv.slice(2);
if (target !== 'snippet' && target !== 'extension') {
  throw new Error('Specify snippet or extension as the build target.');
}

const tools = new URL('../tools/browser-devtools/', import.meta.url);
const entry = new URL(
  target === 'snippet' ? 'bootstrap.ts' : 'extension-bootstrap.ts',
  tools,
);
const [licenseHeader] = (await readFile(entry, 'utf8')).split(/\r?\n\r?\n/, 1);
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(entry)],
  bundle: true,
  format: 'iife',
  globalName: 'bitdriftBundle',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  lineLimit: 180,
  legalComments: 'eof',
  write: false,
});

// Chrome serializes the injected function, so the whole bundle must live inside it.
const inject = `async function startBitdrift(apiKey, appId, options) {
${outputFiles[0].text}
  await bitdriftBundle.startCapture(apiKey, appId, options);
}`;

const dist = new URL('../dist/', import.meta.url);
if (target === 'snippet') {
  const output = new URL('bitdrift-devtools.js', dist);
  await mkdir(dist, { recursive: true });
  await writeFile(
    output,
    `${licenseHeader}

// Fill in the arguments on the last line and paste this file into DevTools.
// Use bitdriftDevTools.sdk to access the SDK and bitdriftDevTools.stop() to stop it.
(${inject})(/* apiKey */ '', /* appId */ '');
`,
  );
  console.log(fileURLToPath(output));
} else {
  const output = new URL('bitdrift-chrome-extension/', dist);
  await mkdir(output, { recursive: true });
  await cp(new URL('chrome-extension/', tools), output, { recursive: true });
  await cp(new URL('../LICENSE', import.meta.url), new URL('LICENSE', output));
  await writeFile(
    new URL('inject.js', output),
    `${licenseHeader}\n\nexport ${inject}\n`,
  );
  console.log(fileURLToPath(output));
}
