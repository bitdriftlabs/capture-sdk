// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { withoutCollecting } from '../../packages/web-instrumentation/src/collectors.js';
import { safeCall } from '../../packages/web-instrumentation/src/safe-call.js';
import { startCapture as start } from './bootstrap.js';

// ASCII rendering of the green-to-blue Bitdrift app mark.
const logo = [
  ['#7ebc62', '            ##  ##'],
  ['#7ab669', '      ##    ##  ##    ##'],
  ['#76af70', '      ####  ##  ##  ####'],
  ['#72a977', '        ######  ######'],
  ['#6ea37e', '          ####  ####'],
  ['#6a9d85', '  ##########      ##########'],
  ['#66978b', ''],
  ['#629092', '  ##########      ##########'],
  ['#5e8a99', '          ####  ####'],
  ['#5a84a0', '        ######  ######'],
  ['#567ea6', '      ####  ##  ##  ####'],
  ['#5277ad', '      ##    ##  ##    ##'],
  ['#4e71b3', '            ##  ##'],
];

export async function startCapture(
  ...args: Parameters<typeof start>
): Promise<void> {
  if (!(await start(...args))) return;

  const art = logo.map(([, row]) => `%c${row}`).join('\n');
  const styles = logo.map(
    ([color]) => `color: ${color}; font-family: monospace; font-weight: bold`,
  );
  // This is a local startup notice. Keep it out of captured console telemetry.
  withoutCollecting(() =>
    safeCall(() =>
      console.info(
        `${art}\n%cBitdrift Capture initialized via the Chrome extension.\nExplore %cwindow.bitdriftDevTools%c for SDK access and capture controls.`,
        ...styles,
        '',
        'font-family: monospace; font-weight: bold',
        '',
      ),
    ),
  );
}
