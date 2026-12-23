// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { build } from 'esbuild';

const options = {
  bundle: true,
  platform: 'browser',
  target: 'es2020',
  format: 'iife',
  minify: true,
  metafile: true,
};

const instrumentation = await build({
  ...options,
  entryPoints: ['src/browser.ts'],
  globalName: 'BitdriftInstrumentation',
  outfile: 'dist/instrumentation.global.js',
});
if (
  Object.keys(instrumentation.metafile.inputs).some((path) =>
    /(?:\brrweb\b|\bfflate\b|replay(?:-privacy|-css)?\.ts)/.test(path),
  )
) {
  throw new Error(
    'The auto-instrumentation bundle must exclude session replay',
  );
}

await build({
  ...options,
  entryPoints: ['src/replay.ts'],
  globalName: 'BitdriftReplay',
  outfile: 'dist/replay.global.js',
});
