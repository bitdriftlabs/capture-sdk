// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use bd_apple_runtime::TaskMemory;
use bd_unwind::memory::MemoryReader;

/// Adapts the current Mach task to the unwinder's portable memory interface.
pub(super) struct TaskMemoryReader;

impl MemoryReader for TaskMemoryReader {
  fn read(&self, address: u64, destination: &mut [u8]) -> bool {
    TaskMemory.read(address, destination)
  }
}
