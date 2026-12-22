// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

//! Command-driven ARM64 periodic stack profiles.

#[cfg(all(target_vendor = "apple", target_arch = "aarch64"))]
mod apple;
mod cancellation;
mod encode;
mod image;
#[cfg(all(target_vendor = "apple", target_arch = "aarch64"))]
mod image_cache;
#[cfg(all(target_vendor = "apple", target_arch = "aarch64"))]
mod mach;
mod output;
mod profile;
#[cfg(test)]
#[path = "./lib_test.rs"]
mod tests;

#[cfg(any(test, all(target_vendor = "apple", target_arch = "aarch64")))]
use bd_unwind::aarch64::Frame;
use bd_unwind::aarch64::StopReason;
pub use cancellation::CancellationToken;
pub use image::Image;
pub use output::write_profile;
#[cfg(all(target_vendor = "apple", target_arch = "aarch64"))]
use profile::ProfileSample;
pub use profile::{Profile, ProfileConfig, ProfileSummary};
use std::sync::atomic::{AtomicBool, Ordering};

static CAPTURING: AtomicBool = AtomicBool::new(false);

//
// CaptureError
//

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CaptureError {
  UnsupportedArchitecture,
  AlreadyCapturing,
  InvalidBufferSize,
  InvalidProfileConfig,
  AllocationFailed,
  ThreadEnumerationFailed,
  ResumeFailed,
  Cancelled,
  NoUsefulStacks,
}

//
// Profiler
//

/// Owns the process-wide profiling request slot. Keep it alive through attachment export.
pub struct Profiler {
  buffer_size_kb: u32,
}

impl Profiler {
  pub fn new(buffer_size_kb: u32, cancellation: &CancellationToken) -> Result<Self, CaptureError> {
    cancellation.check()?;
    if buffer_size_kb == 0 {
      return Err(CaptureError::InvalidBufferSize);
    }
    CAPTURING
      .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
      .map(|_| Self { buffer_size_kb })
      .map_err(|_| CaptureError::AlreadyCapturing)
  }
}

impl Drop for Profiler {
  fn drop(&mut self) {
    CAPTURING.store(false, Ordering::Release);
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ThreadStatus {
  Captured(StopReason),
  CaptureThread,
  SuspendFailed,
  RegistersUnavailable,
  StackUnavailable,
  /// The sampled PC and SP are both zero; there is no user stack to walk.
  NoUserContext,
}

//
// Observation
//

#[cfg(any(test, all(target_vendor = "apple", target_arch = "aarch64")))]
pub(crate) struct Observation<'a> {
  pub native_id: u64,
  pub name: &'a str,
  pub status: ThreadStatus,
  pub frames: &'a [Frame],
  pub stack_truncated: bool,
  pub timestamp_ns: u64,
}

#[cfg(all(test, target_vendor = "apple", target_arch = "aarch64"))]
mod test_support;
