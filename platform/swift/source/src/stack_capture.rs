// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
#[cfg(test)]
#[path = "./stack_capture_test.rs"]
mod tests;

use profiler::{CancellationToken, CaptureError};
use std::ffi::c_void;
use std::sync::atomic::{AtomicU64, Ordering};

// This process identity is independent of cancellation handles. Registration can arrive after a
// request starts; read it once after capture so every thread in the export sees the same identity.
static MAIN_THREAD_ID: AtomicU64 = AtomicU64::new(0);

#[unsafe(no_mangle)]
pub extern "C" fn capture_stack_set_main_thread_id(main_thread_id: u64) {
  MAIN_THREAD_ID.store(main_thread_id, Ordering::Relaxed);
}

pub(crate) fn main_thread_id() -> Option<u64> {
  // This atomic publishes only the ID itself, not any other initialized state.
  let id = MAIN_THREAD_ID.load(Ordering::Relaxed);
  (id != 0).then_some(id)
}

#[unsafe(no_mangle)]
pub extern "C" fn capture_stack_bridge_create() -> *mut c_void {
  Box::into_raw(Box::new(CancellationToken::default())).cast()
}

/// # Safety
/// `bridge` must be a live handle returned by `capture_stack_bridge_create`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn capture_stack_bridge_cancel(bridge: *const c_void) {
  // SAFETY: the owner retains the bridge until cancellation and capture have both finished.
  if let Some(bridge) = unsafe { bridge.cast::<CancellationToken>().as_ref() } {
    bridge.cancel();
  }
}

/// # Safety
/// `bridge` must be an owned handle from create, with no remaining capture or cancellation calls.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn capture_stack_bridge_release(bridge: *mut c_void) {
  if !bridge.is_null() {
    // SAFETY: ownership of this Box is transferred back exactly once by the Swift owner.
    drop(unsafe { Box::from_raw(bridge.cast::<CancellationToken>()) });
  }
}

pub(crate) const fn capture_error(error: CaptureError) -> i32 {
  match error {
    CaptureError::InvalidBufferSize | CaptureError::InvalidProfileConfig => 1,
    CaptureError::AlreadyCapturing => 2,
    CaptureError::UnsupportedArchitecture => 3,
    CaptureError::AllocationFailed
    | CaptureError::ThreadEnumerationFailed
    | CaptureError::ResumeFailed => 4,
    CaptureError::Cancelled => 6,
    CaptureError::NoUsefulStacks => 7,
  }
}
