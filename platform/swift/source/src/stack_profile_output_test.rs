// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
#![allow(clippy::unwrap_used)]

use super::{ExportError, write_file};
use profiler::CancellationToken;
use std::fs;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT_PATH: AtomicUsize = AtomicUsize::new(0);

//
// TestPath
//

struct TestPath(PathBuf);

impl TestPath {
  fn new() -> Self {
    Self(std::env::temp_dir().join(format!(
      "bd-stack-output-{}-{}.pb",
      std::process::id(),
      NEXT_PATH.fetch_add(1, Ordering::Relaxed)
    )))
  }
}

impl Drop for TestPath {
  fn drop(&mut self) {
    let _ = fs::remove_file(&self.0);
  }
}

#[test]
fn exports_larger_than_five_mib_are_not_rejected_by_the_platform() {
  let path = TestPath::new();
  write_file(&path.0, &CancellationToken::default(), |output| {
    output.write_all(&vec![0; 5 * 1024 * 1024 + 1])
  })
  .unwrap();
  assert!(fs::metadata(&path.0).unwrap().len() > 5 * 1024 * 1024);
}

#[test]
fn existing_files_are_never_overwritten_or_removed() {
  let path = TestPath::new();
  fs::write(&path.0, b"existing file").unwrap();
  assert_eq!(
    write_file(&path.0, &CancellationToken::default(), |_| Ok(())),
    Err(ExportError::Io)
  );
  assert_eq!(fs::read(&path.0).unwrap(), b"existing file");
}

#[test]
fn cancelled_export_creates_no_file() {
  let path = TestPath::new();
  let cancellation = CancellationToken::default();
  cancellation.cancel();
  assert_eq!(
    write_file(&path.0, &cancellation, |_| Ok(())),
    Err(ExportError::Cancelled)
  );
  assert!(!path.0.exists());
}

#[test]
fn cancellation_at_successful_completion_still_removes_the_owned_file() {
  let path = TestPath::new();
  let cancellation = CancellationToken::default();
  let result = write_file(&path.0, &cancellation, |output| {
    output.write_all(b"profile")?;
    cancellation.cancel();
    Ok(())
  });
  assert_eq!(result, Err(ExportError::Cancelled));
  assert!(!path.0.exists());
}

#[test]
fn io_failure_removes_the_owned_partial_file() {
  let path = TestPath::new();
  let cancellation = CancellationToken::default();
  let result = write_file(&path.0, &cancellation, |output| {
    output.write_all(b"partial file")?;
    Err(io::ErrorKind::StorageFull.into())
  });
  assert_eq!(result, Err(ExportError::Io));
  assert!(!path.0.exists());
}
