// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

const ARM_THREAD_STATE64: i32 = 6;
const ARM_THREAD_STATE64_COUNT: u32 = 68;

#[link(name = "System")]
unsafe extern "C" {
  fn thread_get_state(thread: u32, flavor: i32, state: *mut u32, count: *mut u32) -> i32;
}

// ARM_THREAD_STATE64 consists of 29 integer registers, FP, LR, SP, PC, CPSR and flags.
// This mirrors the plain-arm64 accessors in Apple's mach/arm/_structs.h; arm64e compilation is
// not supported here. The unwinder strips PAC from instruction addresses using XPACLRI.
#[repr(C)]
#[derive(Default)]
pub struct ThreadState {
  pub x: [u64; 29],
  pub fp: u64,
  pub lr: u64,
  pub sp: u64,
  pub pc: u64,
  pub cpsr: u32,
  pub flags: u32,
}

/// Reads the general-purpose registers of a Mach thread. The caller controls suspension.
#[must_use]
pub fn thread_state(port: u32) -> Option<ThreadState> {
  let mut state = ThreadState::default();
  let mut count = ARM_THREAD_STATE64_COUNT;
  // SAFETY: state provides 68 writable u32 words, with C layout and sufficient alignment.
  let status = unsafe {
    thread_get_state(
      port,
      ARM_THREAD_STATE64,
      (&raw mut state).cast(),
      &raw mut count,
    )
  };
  if status != 0 || count != ARM_THREAD_STATE64_COUNT {
    return None;
  }
  Some(state)
}
