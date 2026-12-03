// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt
// Temporary: shifts line numbers to force an iOS rebuild for a cancellation test.

#![deny(
  clippy::expect_used,
  clippy::panic,
  clippy::todo,
  clippy::unimplemented,
  clippy::unreachable,
  clippy::unwrap_used
)]

pub mod command_error;
pub mod error;
pub mod javascript_error;
pub mod metadata;

use bd_error_reporter::reporter::handle_unexpected;
use bd_logger::{
  AnnotatedLogField,
  LogFieldKind,
  LogFields,
  LoggerBuilder,
  ReportProcessingSession,
  log_level,
};
use bd_proto::protos::logging::payload::LogType;
use bd_runtime::runtime::Snapshot;
use parking_lot::Once;
use std::collections::HashMap;
use std::future::Future;
use std::ops::{Deref, DerefMut};
use std::pin::Pin;
use std::sync::Arc;

/// This is the logger ID that is passed to the platform code. It is a typed wrapper around an i64
/// that encodes the pointer to the `LoggerHolder` object.
///
/// We use a fixed size representation to ensure that we can always fit a pointer in it regardless
/// of the platform (assuming 32 or 64 bit pointers).
///
/// We use a signed type since the JVM doesn't support unsigned, though it doesn't matter too much
/// since it's really just an opaque 64 bit value.
///
/// Thanks to the captured lifetime, it is not possible to send or outside of the current function
/// scope when provided as `LoggerId<'_>` (note that `LoggerId<'static>` bypasses this .
///
/// ```compile_fail
/// fn f(logger: platform_shared::LoggerId<'_>) {
///   std::thread::spawn(move || {
///     logger.logger_holder().shutdown(false);
///   });
/// }
/// ```
///
/// This means that it is relatively safe to use `LoggerId<'_>` in FFI functions, as it is treated
/// exactly like a `i64` in terms of memory layout and passing it around but we get an automatic
/// conversion to a `LoggerHolder` when we provide it over FFI. As the FFI calls are fundamentally
/// unsafe, this seems no worse than passing i64 and doing an unsafe call at the start of the
/// function.
#[repr(transparent)]
#[derive(Clone, Copy)]
pub struct LoggerId<'a> {
  value: i64,
  // A fake lifetime to allow us to link a non-static lifetime to the type, which allows us to
  // limit its usage outside of the current function scope.
  _lifetime: std::marker::PhantomData<&'a ()>,
}

impl LoggerId<'_> {
  /// Creates a new `LoggerId` from a raw pointer to a `LoggerHolder`. Use this in cases where you
  /// need a manual conversion from an i64 to a `LoggerId`.
  ///
  /// # Safety
  /// The provided pointer *must* be a valid pointer to a `LoggerHolder` object.
  #[must_use]
  pub const unsafe fn from_raw(value: i64) -> Self {
    Self {
      value,
      _lifetime: std::marker::PhantomData,
    }
  }

  /// Returns a reference to the `LoggerHolder` object that this `LoggerId` represents. This is
  /// safe because all instances of `LoggerId` are assumed to wrap a valid `LoggerHolder` object.
  const fn logger_holder(&self) -> &LoggerHolder {
    unsafe { &*(self.value as *const LoggerHolder) }
  }
}

impl Deref for LoggerId<'_> {
  type Target = LoggerHolder;

  fn deref(&self) -> &Self::Target {
    self.logger_holder()
  }
}

impl DerefMut for LoggerId<'_> {
  fn deref_mut(&mut self) -> &mut Self::Target {
    unsafe { &mut *(self.value as *mut LoggerHolder) }
  }
}

pub type LoggerFuture =
  Pin<Box<dyn Future<Output = anyhow::Result<()>> + 'static + std::marker::Send>>;

#[must_use]
pub fn log_fields_to_string_map(fields: &LogFields) -> HashMap<&str, &str> {
  fields
    .iter()
    .filter_map(|(k, v)| v.as_str().map(|s| (k.as_ref(), s)))
    .collect()
}

//
// LoggerHolder
//

/// A wrapper around the logger and a handle to it. The platform code passes a pointer to this
/// struct as the logger ID, allowing the ffi functions to cast this to the correct type and access
/// these fields to support the logging API.
pub struct LoggerHolder {
  logger: bd_logger::Logger,
  handle: bd_logger::LoggerHandle,
  future: parking_lot::Mutex<Option<LoggerFuture>>,
  app_launch_tti_log: Once,
  static_metadata: Option<Arc<metadata::Mobile>>,
}

impl Deref for LoggerHolder {
  type Target = bd_logger::LoggerHandle;

  fn deref(&self) -> &Self::Target {
    &self.handle
  }
}

impl LoggerHolder {
  pub fn new(logger: bd_logger::Logger, future: LoggerFuture) -> Self {
    Self::new_with_static_metadata(logger, future, None)
  }

  #[must_use]
  pub fn new_with_static_metadata(
    logger: bd_logger::Logger,
    future: LoggerFuture,
    static_metadata: Option<Arc<metadata::Mobile>>,
  ) -> Self {
    let handle = logger.new_logger_handle();
    Self {
      logger,
      handle,
      future: parking_lot::Mutex::new(Some(future)),
      app_launch_tti_log: Once::new(),
      static_metadata,
    }
  }

  /// Returns the immutable client metadata supplied while creating the logger.
  #[must_use]
  pub fn static_metadata(&self) -> Option<&metadata::Mobile> {
    self.static_metadata.as_deref()
  }

  pub fn start(&self) {
    let Some(future) = self.future.lock().take() else {
      return;
    };

    // Start the logger runtime using the defaults provided by the logger builder.
    handle_unexpected(LoggerBuilder::run_logger_runtime(future), "logger runtime");
  }

  /// Consumes the logger and returns the raw pointer to it. This effectively leaks the object, so
  /// in order to avoid leaks the caller must ensure that the `destroy` is called with the returned
  /// value.
  pub fn into_raw<'a>(self) -> LoggerId<'a> {
    LoggerId {
      value: Box::into_raw(Box::new(self)) as i64,
      _lifetime: std::marker::PhantomData,
    }
  }

  /// Shuts down the logger, blocking until the logger has finished shutdown if `block` is true.
  pub fn shutdown(&self, block: bool) {
    self.logger.shutdown(block);
  }

  /// Returns a snapshot of the runtime state of the logger.
  pub fn runtime_snapshot(&self) -> Arc<Snapshot> {
    self.logger.runtime_snapshot()
  }

  /// Returns a point-in-time snapshot of the SDK's operational status.
  pub fn get_sdk_status(&self) -> bd_client_common::sdk_status::SdkStatus {
    self.logger.get_sdk_status()
  }

  /// Given a valid logger ID, destroys the logger and frees the memory associated with it.
  ///
  /// # Safety
  /// The provided id *must* correspond to the pointer of a valid `LoggerHolder` as returned by
  /// `into_raw`. This function *cannot* be called multiple times for the same id.
  pub unsafe fn destroy(id: i64) {
    let holder = unsafe { Box::from_raw(id as *mut Self) };
    holder.shutdown(false);
    drop(holder);
  }

  /// Logs an out-of-the-box app launch TTI log event. The method should be called only once.
  /// Consecutive calls have not effect.
  pub fn log_app_launch_tti(&self, duration: time::Duration) {
    self.app_launch_tti_log.call_once(|| {
      let duration_ms = duration.as_seconds_f64() * 1_000f64;
      if duration_ms < 0.0 {
        log::warn!("dropping app launch TTI log: reported TTI is negative: {duration_ms}");
        return;
      }

      let fields = [(
        "_duration_ms".into(),
        AnnotatedLogField {
          value: duration_ms.to_string().into(),
          kind: LogFieldKind::Ootb,
        },
      )]
      .into();

      self.log(
        log_level::INFO,
        LogType::LIFECYCLE,
        "AppLaunchTTI".into(),
        fields,
        [].into(),
        None,
        &bd_logger::CaptureSession::default(),
      );
    });
  }

  pub fn process_crash_reports(&mut self, report_processing_session: ReportProcessingSession) {
    if let Err(e) = self.logger.process_crash_reports(report_processing_session) {
      log::error!("failed to process crash reports: {e}");
    }
  }

  pub fn previous_memory_pressure_level(&self) -> bd_logger::MemoryPressureLevel {
    self.logger.previous_memory_pressure_level()
  }

  pub fn log_screen_view(&self, screen_name: String) {
    let fields = [(
      "_screen_name".into(),
      AnnotatedLogField::new_ootb(screen_name),
    )]
    .into();

    self.log(
      log_level::INFO,
      LogType::UX,
      "ScreenView".into(),
      fields,
      [].into(),
      None,
      &bd_logger::CaptureSession::default(),
    );
  }
}

impl<'a> From<LoggerId<'a>> for i64 {
  fn from(logger: LoggerId<'a>) -> Self {
    logger.value
  }
}

/// Converts an optional `OffsetDateTime` to epoch milliseconds.
/// Returns -1 if the time is `None`.
#[must_use]
pub fn date_to_unix_milliseconds(time: Option<time::OffsetDateTime>) -> i64 {
  time.map_or(-1, |t| {
    t.unix_timestamp() * 1000 + i64::from(t.millisecond())
  })
}
