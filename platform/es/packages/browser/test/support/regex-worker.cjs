// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

const { resolveObjectURL } = require('node:buffer');
const { runInNewContext } = require('node:vm');

// Run the same embedded worker program in tests that use browser API doubles.
class TestRegexWorker {
  #stopped = false;
  #self = {
    postMessage: (data) => {
      if (!this.#stopped) this.onmessage?.({ data });
    },
  };

  constructor(url) {
    this.ready = resolveObjectURL(url)
      .text()
      .then((script) => {
        runInNewContext(script, { self: this.#self });
      });
  }

  postMessage(data) {
    void this.ready
      .then(() => {
        if (!this.#stopped) this.#self.onmessage({ data });
      })
      .catch(() => this.onerror?.({ preventDefault() {} }));
  }

  terminate() {
    this.#stopped = true;
  }
}

globalThis.Worker = TestRegexWorker;
