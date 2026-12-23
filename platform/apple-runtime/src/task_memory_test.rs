// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use super::TaskMemory;

#[test]
fn unreadable_addresses_fail_instead_of_faulting() {
  for address in [0, 1, u64::MAX - 1] {
    assert!(!TaskMemory.read(address, &mut [0; 8]));
  }
}

#[test]
fn empty_read_does_not_touch_the_source() {
  assert!(TaskMemory.read(0, &mut []));
}
