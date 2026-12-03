// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
#![allow(clippy::unwrap_used)]

use super::write_profile;
use crate::CancellationToken;
use crate::tests::sample_profile;
use std::io::{self, Write};

//
// ShortWriter
//

struct ShortWriter(Vec<u8>);

impl Write for ShortWriter {
  fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
    let count = bytes.len().min(1);
    self.0.extend_from_slice(&bytes[.. count]);
    Ok(count)
  }

  fn flush(&mut self) -> io::Result<()> {
    Ok(())
  }
}

#[test]
fn serialization_preserves_all_bytes_when_the_writer_only_accepts_partial_writes() {
  let profile = sample_profile();
  let cancellation = CancellationToken::default();
  let mut expected = Vec::new();
  write_profile(&profile, &mut expected, &cancellation).unwrap();
  let mut output = ShortWriter(Vec::new());
  write_profile(&profile, &mut output, &cancellation).unwrap();
  assert_eq!(output.0, expected);
}

#[test]
fn cancelled_serialization_stops_before_writing() {
  let cancellation = CancellationToken::default();
  cancellation.cancel();
  let mut output = Vec::new();
  let error = write_profile(&sample_profile(), &mut output, &cancellation).unwrap_err();
  assert_eq!(error.kind(), io::ErrorKind::ConnectionAborted);
  assert_eq!(output.len(), 0);
}

// Cancel after the first short write to exercise the serializer's subsequent writes.
struct CancellingWriter<'a> {
  cancellation: &'a CancellationToken,
  writes: usize,
}

impl Write for CancellingWriter<'_> {
  fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
    self.writes += 1;
    self.cancellation.cancel();
    Ok(bytes.len().min(1))
  }

  fn flush(&mut self) -> io::Result<()> {
    Ok(())
  }
}

#[test]
fn cancellation_during_serialization_stops_before_the_next_write() {
  let cancellation = CancellationToken::default();
  let mut output = CancellingWriter {
    cancellation: &cancellation,
    writes: 0,
  };
  let error = write_profile(&sample_profile(), &mut output, &cancellation).unwrap_err();
  assert_eq!(error.kind(), io::ErrorKind::ConnectionAborted);
  assert_eq!(output.writes, 1);
}
