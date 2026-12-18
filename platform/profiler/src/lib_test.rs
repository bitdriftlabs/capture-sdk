// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
#![allow(clippy::unwrap_used)]

use super::{
  CancellationToken,
  CaptureError,
  Observation,
  Profile,
  ProfileConfig,
  Profiler,
  ThreadStatus,
  write_profile,
};
use crate::profile::ProfileSample;
use bd_unwind::aarch64::{Frame, FrameKind, StopReason};
use std::sync::Mutex;

// Bazel runs tests in parallel threads; serialize tests that own the process-wide capture slot.
pub(crate) static CAPTURE_TEST_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn sample_profile() -> Profile {
  let mut profile = Profile::new(ProfileConfig::new(100, 100).unwrap(), 8192).unwrap();
  let frames = [
    Frame {
      address: u64::MAX,
      kind: FrameKind::ProgramCounter,
    },
    Frame {
      address: 0x1000,
      kind: FrameKind::ReturnAddress,
    },
  ];
  let observation = Observation {
    native_id: u64::MAX,
    name: "worker",
    status: ThreadStatus::Captured(StopReason::EndOfStack),
    frames: &frames,
    stack_truncated: false,
    timestamp_ns: 1_234_567,
  };
  profile.record(ProfileSample::new(&observation), &frames);
  profile
}

#[test]
fn only_one_profiler_can_run_and_export_keeps_the_slot_until_drop() {
  let _capture = CAPTURE_TEST_LOCK.lock().unwrap();
  let guard = Profiler::new(256, &CancellationToken::default()).unwrap();
  let rejected = std::thread::spawn(|| {
    matches!(
      Profiler::new(256, &CancellationToken::default()),
      Err(CaptureError::AlreadyCapturing)
    )
  })
  .join()
  .unwrap();
  assert!(rejected);
  write_profile(
    &sample_profile(),
    &mut Vec::new(),
    &CancellationToken::default(),
  )
  .unwrap();
  assert!(matches!(
    Profiler::new(256, &CancellationToken::default()),
    Err(CaptureError::AlreadyCapturing)
  ));
  drop(guard);
  for size in [1, 15, 16385, u32::MAX] {
    assert!(Profiler::new(size, &CancellationToken::default()).is_ok());
  }
}

#[test]
fn rejects_invalid_capture_budgets() {
  assert!(matches!(
    Profiler::new(0, &CancellationToken::default()),
    Err(CaptureError::InvalidBufferSize)
  ));
}

#[test]
fn cancellation_before_capture_never_acquires_the_slot() {
  let cancellation = CancellationToken::default();
  cancellation.cancel();
  assert!(matches!(
    Profiler::new(256, &cancellation),
    Err(CaptureError::Cancelled)
  ));
}
