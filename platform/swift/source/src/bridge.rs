// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

#[cfg(test)]
#[path = "./bridge_tests.rs"]
mod bridge_tests;

use crate::bridge::ffi::make_nsstring;
use crate::ffi::{
  FromObjcObject,
  make_empty_nsstring,
  nsstring_into_arc_str,
  nsstring_into_string,
};
use crate::key_value_storage::UserDefaultsStorage;
use crate::session::{SessionCallback, timeout_from_seconds};
use crate::{commands, events, ffi, resource_utilization, session_replay};
use anyhow::anyhow;
use bd_api::{PlatformNetworkManager, PlatformNetworkStream, StreamEvent};
use bd_crash_handler::{CrashReportHook, CrashReportInfo};
use bd_error_reporter::reporter::{
  MetadataErrorReporter,
  UnexpectedErrorHandler,
  handle_unexpected,
  with_handle_unexpected,
  with_handle_unexpected_or,
};
use bd_logger::{
  Block,
  CaptureSession,
  CommandError,
  CommandRegistration,
  LogAttributesOverrides,
  LogFieldKind,
  LogFields,
  LogLevel,
  MetadataProvider,
  ReportProcessingSession,
};
use bd_noop_network::NoopNetwork;
use bd_proto::flatbuffers::report::bitdrift_public::fbs::issue_reporting::v_1;
use bd_proto::protos::logging::payload::LogType;
use bd_session::Strategy;
use bd_session::configuration::{Callbacks, NoopCallbacks};
use env_logger::{Builder, Env, Target, WriteStyle};
use objc::rc::StrongPtr;
use objc::runtime::Object;
use platform_shared::javascript_error::{
  AppMetadata,
  DeviceMetadata,
  persist_javascript_error_report,
};
use platform_shared::metadata::{self, AppleStaticFields, Mobile};
use platform_shared::{LoggerHolder, LoggerId, date_to_unix_milliseconds};
use protobuf::Enum as _;
use std::borrow::{Borrow, Cow};
use std::boxed::Box;
use std::collections::HashMap;
use std::convert::From;
use std::ffi::CStr;
use std::ops::DerefMut;
use std::os::raw::c_char;
use std::sync::{Arc, Once};
use time::{Duration, OffsetDateTime};
static LOGGING_INIT: Once = Once::new();

fn initialize_logging() {
  LOGGING_INIT.call_once(|| {
    // Keep SDK diagnostics available in Xcode without installing a tracing subscriber.
    // Respect a logger already installed by the host application or test harness.
    let _ = Builder::from_env(Env::default().default_filter_or("info"))
      .target(Target::Stderr)
      .write_style(WriteStyle::Never)
      .try_init();
  });
}

// StrongPtr is Send iff T is sync, which we assume for the Network implementation.
// TODO(snowp): objc2 allows describing this better as Id<T> is generic, fix if we switch over.
#[allow(clippy::non_send_fields_in_send_ty)]
struct SwiftNetworkHandle {
  // NSObject that assumed to be conforming to the Network protocol.
  network_nsobject: objc::rc::StrongPtr,
}

// This NetworkHandle only calls methods on the underlying NSObject. We don't ever mutate it,
// and assume that the underlying calls for BitdriftNetwork are also threadsafe, and therefore
// we assume that SwiftNetworkHandle is threadsafe for Sync + Send.
unsafe impl Sync for SwiftNetworkHandle {}
unsafe impl Send for SwiftNetworkHandle {}

#[async_trait::async_trait]
impl PlatformNetworkManager<bd_runtime::runtime::ConfigLoader> for SwiftNetworkHandle {
  #[inline(never)]
  async fn start_stream(
    &self,
    event_tx: tokio::sync::mpsc::Sender<bd_api::StreamEvent>,
    runtime: &bd_runtime::runtime::ConfigLoader,
    headers: &HashMap<&str, &str>,
  ) -> anyhow::Result<Box<dyn bd_api::PlatformNetworkStream>> {
    let (stream_state_tx, stream_state_rx) = tokio::sync::watch::channel(State::Open);

    // By releasing the pointer and providing direct access to the state, we avoid having to worry
    // about manually tracking the stream states on our end. This comes at the cost of some
    // manual memory management, but given our control of the Swift StreamState this
    // seems OK. See capture_api_release_stream for cleanup.
    let stream_state = Box::into_raw(Box::new(StreamState {
      event_tx,
      stream_state_tx,
    }));

    let stream = objc::rc::autoreleasepool(|| {
      let objc_headers = ffi::convert_map(headers)?;

      Ok::<_, anyhow::Error>(unsafe {
        objc::rc::StrongPtr::retain(
          msg_send![*self.network_nsobject, startStream:stream_state headers:*objc_headers],
        )
      })
    })?;

    Ok(Box::new(SwiftNetworkStream {
      stream_writer: UrlSessionStreamWriter(stream),
      stream_state_rx,
      emit_send_data_timeout_error: runtime.register_bool_watch(),
      send_data_timeout: runtime.register_int_watch(),
    }))
  }
}

#[derive(PartialEq, Eq)]
enum State {
  Open,
  Closed,
}

struct StreamState {
  event_tx: bd_api::StreamEventSender,
  stream_state_tx: tokio::sync::watch::Sender<State>,
}

trait StreamWriter {
  /// Writes the provided slice to the stream. Returns the amount of bytes written or -1 if the
  /// write could not be performed.
  fn write_to_stream(&mut self, data: &[u8]) -> isize;

  /// Used in test to determine whether we timed out writing to the stream. This should get elided
  /// in non-test code.
  fn timeout(&mut self);

  /// Called to tear down the stream during shut down.
  fn shutdown(&mut self);
}

struct UrlSessionStreamWriter(objc::rc::StrongPtr);

// StrongPtr is Send iff T is sync, which we assume for the Stream implementation. Sending data
// and closing the stream is all safe to do from any thread, and the fact that we send everything
// from the event loop means that we won't interleave data.
// TODO(snowp): objc2 allows describing this better as Id<T> is generic, fix if we switch over.
#[allow(clippy::non_send_fields_in_send_ty)]
unsafe impl Send for UrlSessionStreamWriter {}

impl StreamWriter for UrlSessionStreamWriter {
  fn write_to_stream(&mut self, data: &[u8]) -> isize {
    objc::rc::autoreleasepool(|| unsafe {
      msg_send![*self.0, sendData:data.as_ptr() count:data.len()]
    })
  }

  fn timeout(&mut self) {}

  fn shutdown(&mut self) {
    objc::rc::autoreleasepool(|| {
      let () = unsafe { msg_send![*self.0, shutdown] };
    });
  }
}

struct SwiftNetworkStream<W: StreamWriter> {
  stream_writer: W,
  stream_state_rx: tokio::sync::watch::Receiver<State>,
  emit_send_data_timeout_error: bd_runtime::runtime::Watch<bool, flags::ReportSendDataTimeoutError>,
  send_data_timeout: bd_runtime::runtime::Watch<u32, flags::SendDataTimeout>,
}

#[async_trait::async_trait]
impl<W: StreamWriter + Send> PlatformNetworkStream for SwiftNetworkStream<W> {
  #[inline(never)]
  async fn send_data(&mut self, data: &[u8]) -> anyhow::Result<()> {
    const PER_SLICE_SLEEP_MS: u64 = 100;

    // Set a long minute timeout (see runtime flag for default) for a single write attempt. As we
    // might be dealing with process suspension via backgrounding etc., we prefer using a series
    // of smaller timeouts over a single long deadline. This should allow us to better capture
    // the idea that we want to let the system attempt to send for a period of time, and not
    // fire immediately if the process is suspended for >3m.
    let timeout_across_suspension =
      std::time::Duration::from_secs((*self.send_data_timeout.read()).into());

    // Dividing the total timeout by the slice duration gets us the number of times we want to
    // retry this operation.
    let mut timeout_slices: u128 =
      timeout_across_suspension.as_millis() / u128::from(PER_SLICE_SLEEP_MS);

    let mut slice = data;

    loop {
      let remaining = slice.len();
      let written = self.stream_writer.write_to_stream(slice);

      if written < 0 {
        log::trace!("failed to send data (rval {written}), trying again in 100ms");
        // Error. Retry after a wait.
        tokio::select! {
          () = tokio::time::sleep(std::time::Duration::from_millis(PER_SLICE_SLEEP_MS)) => {
            debug_assert!(timeout_slices > 0);
            timeout_slices -= 1;

            if timeout_slices == 0 {
              // Erroring out here if we hit the timeout to send an error report, but returning Ok.
              // Things will be pretty broken if we don't get the stream close timeout properly.
              if *self.emit_send_data_timeout_error.read() {
                handle_unexpected::<(), anyhow::Error>(Err(anyhow!("timed out!")), "send_data");
              }

              // Used for testing the timeout path. Ideally we'd do a stat here but this proves
              // difficult with how the crates are set up (stats depends on api).
              self.stream_writer.timeout();

              return Ok(());
            }
          },
          _ = self.stream_state_rx.changed() => {
            if *self.stream_state_rx.borrow() == State::Closed {
              return Ok(())
            }
          }
        }

        continue;
      }

      // Already made sure written will be positive.
      #[allow(clippy::cast_sign_loss)]
      let written = written as usize;

      if written == remaining {
        return Ok(());
      }

      slice = &slice[written ..];
    }
  }
}

impl<W: StreamWriter> Drop for SwiftNetworkStream<W> {
  fn drop(&mut self) {
    if *self.stream_state_rx.borrow() != State::Closed {
      self.stream_writer.shutdown();
    }
  }
}

#[unsafe(no_mangle)]
extern "C" fn capture_api_received_data(stream_id: &StreamState, data: *const u8, size: usize) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let data = unsafe { std::slice::from_raw_parts(data.cast(), size) };

      let _ignored = stream_id
        .event_tx
        .blocking_send(StreamEvent::Data(data.into()));

      Ok(())
    },
    "swift received chunk",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_api_stream_closed(stream_id: &StreamState, reason: *const c_char) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let reason = unsafe { CStr::from_ptr(reason) }.to_str()?;
      let _ignored = stream_id.stream_state_tx.send(State::Closed);
      let _ignored = stream_id
        .event_tx
        .blocking_send(StreamEvent::StreamClosed(reason.to_string()));

      Ok(())
    },
    "swift stream closed",
  );
}

// Safety: On the Swift end we ensure that we call this in the deinit function, at which point we
// are guaranteed exclusive access to the object.
#[unsafe(no_mangle)]
extern "C" fn capture_api_release_stream(stream_id: *mut StreamState) {
  // When we're closing the stream, take ownership over the pointer to ensure that it gets cleaned
  // up. The Swift code ensures that this will be called when the stream is dropped, which avoids us
  // leaking memory.
  unsafe { drop(Box::from_raw(stream_id)) };
}

// TODO(vincentho): Figure out a better way to represent a wrapped NSObject that doesn't require all
// this copy/paste.
pub struct SwiftErrorReporter {
  // NSObject that assumed to be conforming to the ErrorReporter protocol.
  error_reporter_nsobject: StrongPtr,
}

impl SwiftErrorReporter {
  /// Constructs a wrapper around a pointer to an Objective-C object conforming to the
  /// `ErrorReporter` protocol.
  ///
  /// # Safety
  /// The provided pointer must point to a valid object conforming to the `ErrorReporter` protocol.
  #[must_use]
  pub unsafe fn new(error_reporter_nsobject: *mut Object) -> Self {
    Self {
      error_reporter_nsobject: unsafe { StrongPtr::retain(error_reporter_nsobject) },
    }
  }
}

// This SwiftErrorReporter only calls methods on the underlying id<ErrorReporter>, which we
// guarantee to be thread safe. For the default UrlSession implementation, each call fires off a
// oneoff request via the ephemeral URLSession instance, maintaining no mutable state.
unsafe impl Sync for SwiftErrorReporter {}
#[allow(clippy::non_send_fields_in_send_ty)]
// TODO(snowp): objc2 allows describing this better as Id<T> is generic, fix if we switch over.
unsafe impl Send for SwiftErrorReporter {}

impl bd_error_reporter::reporter::Reporter for SwiftErrorReporter {
  #[inline(never)]
  fn report(
    &self,
    message: &str,
    _details: &Option<String>,
    fields: &HashMap<Cow<'_, str>, Cow<'_, str>>,
  ) {
    objc::rc::autoreleasepool(|| {
      // This should never fail in safe code because this only fails when there is an internal null
      // character, but we want to be super safe in this error handler.
      if let Ok(c_str) = std::ffi::CString::new(message)
        && let Ok(fields) = ffi::convert_map::<std::hash::RandomState>(
          &fields
            .iter()
            .map(|(k, v)| (k.borrow(), v.borrow()))
            .collect(),
        )
      {
        unsafe {
          let () =
            msg_send![*self.error_reporter_nsobject, reportError:c_str.as_ptr() fields:*fields];
        };
      }
    });
  }
}

/// Wrapper around the optional Objective-C metadata callbacks used by the native logger.
struct LogMetadataProvider {
  timestamp_provider: Option<objc::rc::StrongPtr>,
  custom_fields_provider: Option<objc::rc::StrongPtr>,
}

// The implementation of LogMetadata has only final fields, all interior mutability behind locks.
// This relies on the user provided providers also being Send + Sync, and so care must be taken that
// this is the case.
unsafe impl Sync for LogMetadataProvider {}
// TODO(snowp): objc2 allows describing this better as Id<T> is generic, fix if we switch over.
#[allow(clippy::non_send_fields_in_send_ty)]
unsafe impl Send for LogMetadataProvider {}

#[allow(clippy::non_send_fields_in_send_ty)]
struct IssueCallbackConfigurationHandle {
  swift_object: StrongPtr,
}

unsafe impl Sync for IssueCallbackConfigurationHandle {}
unsafe impl Send for IssueCallbackConfigurationHandle {}

impl IssueCallbackConfigurationHandle {
  #[allow(clippy::not_unsafe_ptr_arg_deref)]
  fn new(swift_object: *mut Object) -> Self {
    Self {
      swift_object: unsafe { StrongPtr::retain(swift_object) },
    }
  }
}

impl CrashReportHook for IssueCallbackConfigurationHandle {
  fn on_crash_report(&self, info: &CrashReportInfo) {
    with_handle_unexpected(
      || -> anyhow::Result<()> {
        objc::rc::autoreleasepool(|| {
          let report_type = make_nsstring(&info.report_type)?;
          let reason = make_nsstring(info.crash_reason.as_deref().unwrap_or_default())?;
          let details = make_nsstring(info.crash_details.as_deref().unwrap_or_default())?;
          let session_id = make_nsstring(&info.session_id)?;

          let fields_map = platform_shared::log_fields_to_string_map(&info.fields);
          let fields = ffi::convert_map(&fields_map)?;

          let report_alloc: *mut Object = unsafe { msg_send![class!(CAPIssueReport), alloc] };
          let report_obj: *mut Object = unsafe {
            msg_send![report_alloc,
              initWithReportType:*report_type
              reason:*reason
              details:*details
              sessionID:*session_id
              fields:*fields
            ]
          };

          let () = unsafe { msg_send![*self.swift_object, dispatch: report_obj] };

          Ok(())
        })
      },
      "swift issue report callback",
    );
  }
}

impl MetadataProvider for LogMetadataProvider {
  #[allow(clippy::cast_possible_truncation)]
  fn timestamp(&self) -> anyhow::Result<time::OffsetDateTime> {
    let Some(timestamp_provider) = &self.timestamp_provider else {
      return Ok(time::OffsetDateTime::now_utc());
    };

    objc::rc::autoreleasepool(|| {
      // Safety: Since we receive TimestampProvider as a typed protocol, we know that it
      // responds to `timestamp` and will return a TimeInterval, which is backed by a double.
      let timestamp_double: f64 = unsafe { msg_send![**timestamp_provider, timestamp] };

      // To get the seconds component, get the integral part of the double. This can safely be
      // cast to i64 as it must be integral (due to trunc()).
      let seconds = time::OffsetDateTime::from_unix_timestamp(timestamp_double.trunc() as i64)?;

      #[allow(clippy::cast_sign_loss)]
      // To the get nanos, take the fractional part of the double to get the fractional time in
      // seconds, then multiply it with 1E9 to convert it to nanoseconds. Truncating this
      // drops sub-ns precision, and it should always fit within a u64 since it must be <= 1E9
      // which is < 2^31.
      let nanos = Duration::nanoseconds((timestamp_double.fract() * 1E9).trunc() as i64);

      Ok(seconds + nanos)
    })
  }

  fn fields(&self) -> anyhow::Result<(LogFields, LogFields)> {
    let Some(custom_fields_provider) = &self.custom_fields_provider else {
      return Ok((LogFields::default(), LogFields::default()));
    };

    // Safety: Since we receive CustomFieldsProvider as a typed protocol, we know that it
    // responds to the `customFields` selector.
    objc::rc::autoreleasepool(|| unsafe {
      let custom_fields = ffi::convert_fields(msg_send![**custom_fields_provider, customFields])?;

      Ok((custom_fields, LogFields::default()))
    })
  }
}

#[unsafe(no_mangle)]
extern "C" fn capture_report_error(error_message: *const c_char) {
  let error_message = unsafe { CStr::from_ptr(error_message) }
    .to_str()
    .unwrap_or_default();
  handle_unexpected::<(), anyhow::Error>(
    std::result::Result::Err(anyhow!(error_message)),
    "swift_platform_layer",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_create_logger(
  path: *const c_char,
  api_key: *const c_char,
  target_domain: *const c_char,
  initial_session_id: *const Object,
  inactivity_timeout_seconds: f64,
  session_callback: *mut Object,
  timestamp_provider: *mut Object,
  custom_fields_provider: *mut Object,
  initial_ootb_fields_array: *mut Object,
  resource_utilization_target: *mut Object,
  session_replay_target: *mut Object,
  events_listener_target: *mut Object,
  app_id: *const c_char,
  app_version: *const c_char,
  build_number: *const c_char,
  os_version: *const c_char,
  model: *const c_char,
  bd_network_nsobject: *mut Object,
  error_reporter_ns_object: *mut Object,
  start_in_sleep_mode: bool,
  initial_fields: *const Object,
  initial_labels: *const Object,
  issue_callback_configuration: *mut Object,
) -> LoggerId<'static> {
  initialize_logging();

  let metadata_provider = Arc::new(LogMetadataProvider {
    timestamp_provider: (!timestamp_provider.is_null())
      .then(|| unsafe { objc::rc::StrongPtr::retain(timestamp_provider) }),
    custom_fields_provider: (!custom_fields_provider.is_null())
      .then(|| unsafe { objc::rc::StrongPtr::retain(custom_fields_provider) }),
  });

  with_handle_unexpected_or(
    || {
      let sdk_directory = unsafe { CStr::from_ptr(path) }.to_str()?;
      let storage = Box::<UserDefaultsStorage>::default();
      let store = Arc::new(bd_key_value::Store::new(storage));

      let initial_session_id = (!initial_session_id.is_null())
        .then(|| unsafe { nsstring_into_arc_str(initial_session_id) })
        .transpose()?;
      let callbacks: Arc<dyn Callbacks> = if session_callback.is_null() {
        Arc::new(NoopCallbacks)
      } else {
        Arc::new(SessionCallback::new(session_callback))
      };
      let session = Strategy::configuration(
        sdk_directory,
        initial_session_id,
        timeout_from_seconds(inactivity_timeout_seconds),
        callbacks,
        Arc::new(bd_time::SystemTimeProvider {}),
      );
      let active_session = session.strategy();

      let device: Arc<bd_device::Device> = Arc::new(bd_device::Device::new(store.clone()));

      let static_metadata = Arc::new(Mobile::apple(
        Some(unsafe { CStr::from_ptr(app_id) }.to_str()?.to_string()),
        Some(unsafe { CStr::from_ptr(app_version) }.to_str()?.to_string()),
        Some(unsafe { CStr::from_ptr(os_version) }.to_str()?.to_string()),
        device.clone(),
        unsafe { CStr::from_ptr(model) }.to_str()?.to_string(),
        AppleStaticFields {
          build_number: unsafe { CStr::from_ptr(build_number) }
            .to_str()?
            .to_string(),
        },
      ));
      let initial_custom_fields = unsafe { ffi::convert_fields(initial_fields) }
        .inspect_err(|error| log::warn!("failed to convert initial fields: {error:#}"))
        .unwrap_or_default();
      let mut initial_ootb_fields = static_metadata.static_log_fields();
      initial_ootb_fields.extend(unsafe { ffi::convert_fields(initial_ootb_fields_array) }?);

      let error_reporter = MetadataErrorReporter::new(
        Arc::new(unsafe { SwiftErrorReporter::new(error_reporter_ns_object) }),
        Arc::new(platform_shared::error::SessionProvider::new(active_session)),
        static_metadata.clone(),
      );

      // Errors emitted up until this point are not reported to bitdrift remote.
      // TODO(Augustyniak): Make it more obvious that as much work as possible should be done after
      // the error reporter is set up.
      UnexpectedErrorHandler::set_reporter(Arc::new(error_reporter));

      let network_manager: Box<dyn PlatformNetworkManager<bd_runtime::runtime::ConfigLoader>> =
        if bd_network_nsobject.is_null() {
          // Intended to be used for testing purposes only.
          Box::new(NoopNetwork {})
        } else {
          Box::new(SwiftNetworkHandle {
            network_nsobject: unsafe { objc::rc::StrongPtr::retain(bd_network_nsobject) },
          })
        };

      let path = unsafe { CStr::from_ptr(path) }.to_str()?;
      let initial_labels = if initial_labels.is_null() {
        bd_logger::InitialLabels::UseExisting
      } else {
        let labels = unsafe {
          commands::decode_string_dictionary(initial_labels, |value| {
            ffi::nsstring_into_label(value)
          })
        }?;
        bd_logger::InitialLabels::Set(labels.into_iter().collect())
      };
      let logger = bd_logger::LoggerBuilder::new(bd_logger::InitParams {
        sdk_directory: path.into(),
        api_key: unsafe { CStr::from_ptr(api_key) }.to_str()?.to_string(),
        target_domain: unsafe { CStr::from_ptr(target_domain) }
          .to_str()?
          .to_string(),
        session,
        metadata_provider,
        initial_ootb_fields,
        initial_custom_fields,
        resource_utilization_target: Box::new(resource_utilization::Target::new(
          resource_utilization_target,
        )),
        session_replay_target: Box::new(session_replay::Target::new(session_replay_target)),
        events_listener_target: Box::new(events::Target::new(events_listener_target)),
        network: network_manager,
        store,
        device,
        static_metadata: static_metadata.clone(),
        start_in_sleep_mode,
      })
      .with_initial_labels(initial_labels)
      .with_crash_report_hook(
        if issue_callback_configuration.is_null() {
          None
        } else {
          Some(Arc::new(IssueCallbackConfigurationHandle::new(
            issue_callback_configuration,
          )))
        },
      )
      .with_internal_logger(true)
      .build()
      .map(|(logger, _, future, _)| {
        LoggerHolder::new_with_static_metadata(logger, future, Some(static_metadata))
      })?;

      Ok(logger.into_raw())
    },
    unsafe { LoggerId::from_raw(-1) },
    "swift create logger",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_start_logger(logger_id: LoggerId<'_>) {
  with_handle_unexpected_or(
    move || {
      logger_id.start();
      Ok(())
    },
    (),
    "swift start logger",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_shutdown_logger(logger_id: LoggerId<'_>, blocking: bool) {
  logger_id.shutdown(blocking);
}

#[unsafe(no_mangle)]
extern "C" fn capture_process_issue_reports(
  mut logger_id: LoggerId<'_>,
  report_processing_session_value: i32,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let session = match report_processing_session_value {
        0 => ReportProcessingSession::Current,
        1 => ReportProcessingSession::PreviousRun,
        _ => {
          log::error!(
            "invalid session value: {report_processing_session_value}, defaulting to Current"
          );
          ReportProcessingSession::Current
        },
      };

      logger_id.deref_mut().process_crash_reports(session);
      Ok(())
    },
    "swift process issue reports",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_runtime_bool_variable_value(
  logger_id: LoggerId<'_>,
  variable_name: *const c_char,
  default_value: bool,
) -> bool {
  with_handle_unexpected_or(
    move || {
      let variable_name = unsafe { CStr::from_ptr(variable_name) }.to_str()?;
      Ok(
        logger_id
          .runtime_snapshot()
          .get_bool(variable_name, default_value),
      )
    },
    default_value,
    "swift runtime feature check",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_is_tracing_active(logger_id: LoggerId<'_>) -> bool {
  logger_id.is_tracing_active()
}

#[unsafe(no_mangle)]
extern "C" fn capture_runtime_uint32_variable_value(
  logger_id: LoggerId<'_>,
  variable_name: *const c_char,
  default_value: u32,
) -> u32 {
  with_handle_unexpected_or(
    move || {
      let variable_name = unsafe { CStr::from_ptr(variable_name) }.to_str()?;
      Ok(
        logger_id
          .runtime_snapshot()
          .get_integer(variable_name, default_value),
      )
    },
    default_value,
    "swift runtime int value",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_runtime_string_variable_value(
  logger_id: LoggerId<'_>,
  variable_name: *const c_char,
  default_value: *const c_char,
) -> *const Object {
  with_handle_unexpected_or(
    move || {
      let variable_name = unsafe { CStr::from_ptr(variable_name) }.to_str()?;
      let default_value = unsafe { CStr::from_ptr(default_value) }
        .to_str()?
        .to_string();
      let value = logger_id
        .runtime_snapshot()
        .get_string(variable_name, default_value);

      Ok(
        make_nsstring(&value)
          .unwrap_or_else(|_| make_empty_nsstring())
          .autorelease(),
      )
    },
    make_empty_nsstring().autorelease(),
    "swift runtime string value",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_log(
  logger_id: LoggerId<'_>,
  log_level: LogLevel,
  log_type: u32,
  log: *const c_char,
  fields: *const Object,
  matching_fields: *const Object,
  override_occurred_at_unix_milliseconds: i64,
) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let log_str = unsafe { CStr::from_ptr(log) }.to_str()?.to_string();

      // TODO(Augustyniak): Differentiate between incoming OOTB and custom log fields.
      let fields = unsafe { ffi::convert_annotated_fields(fields, LogFieldKind::Ootb) }?;

      let matching_fields =
        unsafe { ffi::convert_annotated_fields(matching_fields, LogFieldKind::Ootb) }?;

      let attributes_overrides = if override_occurred_at_unix_milliseconds <= 0 {
        None
      } else {
        Some(LogAttributesOverrides::OccurredAt(
          unix_milliseconds_to_date(override_occurred_at_unix_milliseconds)?,
        ))
      };

      logger_id.log(
        log_level,
        LogType::from_i32(log_type.try_into().unwrap_or_default()).unwrap_or(LogType::NORMAL),
        log_str.into(),
        fields,
        matching_fields,
        attributes_overrides,
        &CaptureSession::default(),
      );

      Ok(())
    },
    "swift write log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_session_replay_screen_log(
  logger_id: LoggerId<'_>,
  fields: *const Object,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = unsafe { ffi::convert_annotated_fields(fields, LogFieldKind::Ootb) }?;

      logger_id.log_session_replay_screen(fields, time::Duration::seconds_f64(duration_s));
      Ok(())
    },
    "swift write session replay screen log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_register_builtin_command(
  logger_id: LoggerId<'_>,
  command_type: i32,
  key: *const Object,
  artifact_type: *const Object,
  timeout_ms: i64,
  target: *mut Object,
) -> bool {
  with_handle_unexpected_or(
    || -> anyhow::Result<bool> {
      anyhow::ensure!(timeout_ms >= 0, "negative command timeout");
      anyhow::ensure!(!target.is_null(), "missing command target");
      logger_id.register_command(CommandRegistration::Builtin {
        command_type,
        key: unsafe { nsstring_into_string(key) }?,
        artifact_type_id: unsafe { nsstring_into_string(artifact_type) }?,
        // A zero timeout inherits the command executor's runtime-configured default.
        timeout: (timeout_ms > 0).then(|| time::Duration::milliseconds(timeout_ms)),
        handler: Arc::new(commands::Target::new(target)),
      })?;
      Ok(true)
    },
    false,
    "swift register built-in command",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_register_command(
  logger_id: LoggerId<'_>,
  key: *const c_char,
  target: *mut Object,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { CStr::from_ptr(key) }.to_str()?.to_string();
      logger_id.register_command(CommandRegistration::Registered(
        key,
        Arc::new(commands::Target::new(target)),
      ))
    },
    "swift register command",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_unregister_command(logger_id: LoggerId<'_>, key: *const c_char) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { CStr::from_ptr(key) }.to_str()?;
      let _ = logger_id.unregister_command(key);
      Ok(())
    },
    "swift unregister command",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_complete_command(
  request_id: u64,
  succeeded: bool,
  context: *const Object,
  attachment: *const Object,
  attachment_path: *const Object,
  attachment_mime_type: *const Object,
  error_code: *const Object,
  error_message: *const Object,
) -> bool {
  let Some(sender) = commands::take_completion(request_id) else {
    log::debug!("ignoring completion for unknown command {request_id}");
    return false;
  };
  with_handle_unexpected_or(
    || -> anyhow::Result<bool> {
      let converted = (|| -> anyhow::Result<_> {
        let context = unsafe { commands::string_dictionary_from_objc(context) }?;
        anyhow::ensure!(
          attachment.is_null() || attachment_path.is_null(),
          "multiple attachment sources"
        );
        let has_source = !attachment.is_null() || !attachment_path.is_null();
        anyhow::ensure!(
          has_source != attachment_mime_type.is_null(),
          "attachment MIME/source mismatch"
        );
        anyhow::ensure!(
          succeeded || !has_source,
          "failed command cannot return an attachment"
        );
        let attachment = if !attachment_path.is_null() {
          let path = std::path::PathBuf::from(unsafe { nsstring_into_string(attachment_path) }?);
          anyhow::ensure!(
            path.is_absolute() && path.is_file(),
            "attachment is not an absolute file"
          );
          std::fs::File::open(&path)?;
          Some(bd_artifact_upload::UploadSource::Path(path))
        } else if attachment.is_null() {
          None
        } else {
          Some(bd_artifact_upload::UploadSource::Bytes(
            unsafe { <[u8]>::from_objc(attachment)? }.to_vec(),
          ))
        };
        let attachment_mime_type = if attachment_mime_type.is_null() {
          None
        } else {
          Some(unsafe { nsstring_into_string(attachment_mime_type) }?)
        };
        let error_code = if error_code.is_null() {
          None
        } else {
          Some(unsafe { nsstring_into_string(error_code) }?)
        };
        let error_message = if error_message.is_null() {
          None
        } else {
          Some(unsafe { nsstring_into_string(error_message) }?)
        };
        Ok((
          context,
          attachment,
          attachment_mime_type,
          error_code,
          error_message,
        ))
      })();
      let accepted = converted.is_ok();
      let result = match converted {
        Ok((context, attachment, attachment_mime_type, error_code, error_message)) => {
          commands::result_from_platform_completion(
            succeeded,
            &context,
            attachment,
            attachment_mime_type,
            error_code.as_deref(),
            error_message,
          )
        },
        Err(error) => commands::failed_result(
          CommandError::HandlerFailed(format!("failed to convert command completion: {error}")),
          &std::collections::HashMap::new(),
        ),
      };
      commands::complete_taken(request_id, sender, result);
      Ok(accepted)
    },
    false,
    "swift complete command",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_complete_builtin_command(
  request_id: u64,
  context: *const Object,
  command_type: i32,
  arguments: *const Object,
) {
  let Some(sender) = commands::take_completion(request_id) else {
    log::debug!("ignoring built-in attachment for unknown command {request_id}");
    return;
  };
  let converted = (|| -> anyhow::Result<_> {
    let context = unsafe { commands::string_dictionary_from_objc(context) }?;
    let arguments = unsafe { commands::arguments_from_objc(arguments) }?;
    Ok(commands::builtin_result(&context, command_type, arguments))
  })();
  let result = converted.unwrap_or_else(|error| {
    commands::failed_result(
      CommandError::InvalidArguments(error.to_string()),
      &HashMap::new(),
    )
  });
  commands::complete_taken(request_id, sender, result);
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_resource_utilization_log(
  logger_id: LoggerId<'_>,
  fields: *const Object,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = unsafe { ffi::convert_annotated_fields(fields, LogFieldKind::Ootb) }?;

      logger_id.log_resource_utilization(fields, time::Duration::seconds_f64(duration_s));
      Ok(())
    },
    "swift write resource utilization log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_sdk_start_log(
  logger_id: LoggerId<'_>,
  fields: *const Object,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = unsafe { ffi::convert_annotated_fields(fields, LogFieldKind::Ootb) }?;

      logger_id.log_sdk_start(fields, time::Duration::seconds_f64(duration_s));
      Ok(())
    },
    "swift write sdk started log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_should_write_app_update_log(
  logger_id: LoggerId<'_>,
  app_version: *const Object,
  build_number: *const Object,
) -> bool {
  with_handle_unexpected_or(
    || {
      let app_version = unsafe { nsstring_into_string(app_version) }?;
      let build_number = unsafe { nsstring_into_string(build_number) }?;

      Ok(logger_id.should_log_app_update(
        app_version,
        bd_logger::AppVersionExtra::BuildNumber(build_number),
      ))
    },
    false,
    "swift should log app update",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_app_update_log(
  logger_id: LoggerId<'_>,
  app_version: *const Object,
  build_number: *const Object,
  app_install_size_bytes: u64,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let app_version = unsafe { nsstring_into_string(app_version) }?;
      let build_number = unsafe { nsstring_into_string(build_number) }?;

      logger_id.log_app_update(
        app_version,
        bd_logger::AppVersionExtra::BuildNumber(build_number),
        app_install_size_bytes.into(),
        [].into(),
        Duration::seconds_f64(duration_s),
      );
      Ok(())
    },
    "swift wite app update log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_app_launch_tti_log(logger_id: LoggerId<'_>, duration_s: f64) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      logger_id.log_app_launch_tti(Duration::seconds_f64(duration_s));
      Ok(())
    },
    "swift write app launch TTI log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_write_screen_view_log(logger_id: LoggerId<'_>, screen_name: *const Object) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let screen_name = unsafe { nsstring_into_string(screen_name) }?;
      logger_id.log_screen_view(screen_name);
      Ok(())
    },
    "swift write screen view log",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_start_new_session(logger_id: LoggerId<'_>, session_id: *const Object) {
  with_handle_unexpected(
    || {
      let session_id = (!session_id.is_null())
        .then(|| unsafe { nsstring_into_arc_str(session_id) })
        .transpose()?;
      logger_id.start_new_session(session_id)
    },
    "swift start new session",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_get_session_id(logger_id: LoggerId<'_>) -> *const Object {
  with_handle_unexpected_or(
    || {
      let session_id = logger_id.session_id()?;
      Ok(
        make_nsstring(&session_id)
          .unwrap_or_else(|_| make_empty_nsstring())
          .autorelease(),
      )
    },
    make_empty_nsstring().autorelease(),
    "swift get session id",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_get_device_id(logger_id: LoggerId<'_>) -> *const Object {
  make_nsstring(&logger_id.device_id())
    .unwrap_or_else(|_| make_empty_nsstring())
    .autorelease()
}

#[unsafe(no_mangle)]
extern "C" fn capture_get_sdk_version() -> *const Object {
  make_nsstring(&metadata::SDK_VERSION)
    .unwrap_or_else(|_| make_empty_nsstring())
    .autorelease()
}

/// A C-compatible representation of the SDK status returned to Swift.
/// Timestamps are epoch milliseconds, or -1 if not yet available.
#[repr(C)]
pub struct SdkStatusFFI {
  pub initialization_state: i32,
  pub last_handshake_time_ms: i64,
  pub last_config_delivery_time_ms: i64,
}

#[unsafe(no_mangle)]
extern "C" fn capture_get_sdk_status(logger_id: LoggerId<'_>) -> SdkStatusFFI {
  let status = logger_id.get_sdk_status();
  SdkStatusFFI {
    initialization_state: status.initialization_state as i32,
    last_handshake_time_ms: date_to_unix_milliseconds(status.last_handshake_time),
    last_config_delivery_time_ms: date_to_unix_milliseconds(status.last_config_delivery_time),
  }
}

#[unsafe(no_mangle)]
extern "C" fn capture_add_log_field(
  logger_id: LoggerId<'_>,
  key: *const c_char,
  value: *const c_char,
) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let key = unsafe { CStr::from_ptr(key) }.to_str()?.to_string();
      let value = unsafe { CStr::from_ptr(value) }.to_str()?.to_string();

      logger_id.add_log_field(key, value.into());

      Ok(())
    },
    "swift add field",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_update_ootb_log_field(
  logger_id: LoggerId<'_>,
  key: *const c_char,
  value: *const c_char,
) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let key = unsafe { CStr::from_ptr(key) }.to_str()?.to_string();
      let value = unsafe { CStr::from_ptr(value) }.to_str()?.to_string();

      logger_id.update_ootb_log_field(key, value.into());

      Ok(())
    },
    "swift update OOTB field",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_remove_log_field(logger_id: LoggerId<'_>, key: *const c_char) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let key = unsafe { CStr::from_ptr(key) }.to_str()?.to_string();
      logger_id.remove_log_field(&key);

      Ok(())
    },
    "swift remove field",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_flush(
  logger_id: LoggerId<'_>,
  blocking: bool,
  poll_callback: Option<extern "C" fn()>,
) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let block = match (blocking, poll_callback) {
        (true, Some(callback)) => Block::Yes {
          timeout: std::time::Duration::from_secs(1),
          poll_callback: Some(Box::new(move || callback())),
        },
        (true, None) => Block::Yes {
          timeout: std::time::Duration::from_secs(1),
          poll_callback: None,
        },
        (false, _) => Block::No,
      };
      logger_id.flush_state(block);

      Ok(())
    },
    "swift flush state",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_set_feature_flag_exposure(
  logger_id: LoggerId<'_>,
  flag: *const c_char,
  variant: *const c_char,
) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let flag = unsafe { CStr::from_ptr(flag) }.to_str()?;
      let variant = if variant.is_null() {
        None
      } else {
        unsafe { CStr::from_ptr(variant) }
          .to_str()
          .ok()
          .map(std::string::ToString::to_string)
      };
      logger_id.set_feature_flag_exposure(flag.to_string(), variant);

      Ok(())
    },
    "swift set feature flag exposure",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_notify_memory_pressure(logger_id: LoggerId<'_>, level: i8) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      logger_id.notify_memory_pressure(v_1::MemoryPressureLevel(level));
      Ok(())
    },
    "swift notify memory pressure",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_get_previous_memory_pressure_level(logger_id: LoggerId<'_>) -> i8 {
  with_handle_unexpected_or(
    move || -> anyhow::Result<i8> { Ok(logger_id.previous_memory_pressure_level().0) },
    0,
    "swift get previous memory pressure level",
  )
}

#[unsafe(no_mangle)]
extern "C" fn capture_set_entity_id(logger_id: LoggerId<'_>, entity_id: *const c_char) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      let entity_id = unsafe { CStr::from_ptr(entity_id) }.to_str()?;
      logger_id.register_opaque_entity_id(Some(entity_id));
      Ok(())
    },
    "swift set entity id",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_clear_entity_id(logger_id: LoggerId<'_>) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      logger_id.register_opaque_entity_id(None);
      Ok(())
    },
    "swift clear entity id",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_set_label(
  logger_id: LoggerId<'_>,
  key: *const Object,
  value: *const Object,
) -> bool {
  let (Ok(key), Ok(value)) = (unsafe { ffi::nsstring_into_label(key) }, unsafe {
    ffi::nsstring_into_label(value)
  }) else {
    return false;
  };
  logger_id.set_label(key, value).is_ok()
}

#[unsafe(no_mangle)]
extern "C" fn capture_remove_label(logger_id: LoggerId<'_>, key: *const Object) -> bool {
  unsafe { ffi::nsstring_into_label(key) }.is_ok_and(|key| logger_id.remove_label(&key).is_ok())
}

#[unsafe(no_mangle)]
extern "C" fn capture_replace_labels(logger_id: LoggerId<'_>, labels: *const Object) -> bool {
  let Ok(labels) = (unsafe {
    commands::decode_string_dictionary(labels, |value| ffi::nsstring_into_label(value))
  }) else {
    return false;
  };
  logger_id
    .replace_labels(labels.into_iter().collect())
    .is_ok()
}

#[unsafe(no_mangle)]
extern "C" fn capture_set_sleep_mode(logger_id: LoggerId<'_>, enabled: bool) {
  with_handle_unexpected(
    move || -> anyhow::Result<()> {
      logger_id.transition_sleep_mode(enabled);

      Ok(())
    },
    "swift transition sleep mode",
  );
}

#[unsafe(no_mangle)]
extern "C" fn capture_persist_javascript_error_report(
  error_name: *const c_char,
  error_message: *const c_char,
  stack_trace: *const c_char,
  is_fatal: bool,
  engine: *const c_char,
  debug_id: *const c_char,
  timestamp_seconds: u64,
  timestamp_nanos: u32,
  destination_path: *const c_char,
  manufacturer: *const c_char,
  model: *const c_char,
  os_version: *const c_char,
  os_brand: *const c_char,
  app_id: *const c_char,
  app_version: *const c_char,
  version_code: *const c_char,
  sdk_version: *const c_char,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let error_name = unsafe { CStr::from_ptr(error_name) }.to_str()?;
      let error_message = unsafe { CStr::from_ptr(error_message) }.to_str()?;
      let stack_trace = unsafe { CStr::from_ptr(stack_trace) }.to_str()?;
      let engine = unsafe { CStr::from_ptr(engine) }.to_str()?;
      let destination_path = unsafe { CStr::from_ptr(destination_path) }.to_str()?;

      let debug_id = {
        let id = unsafe { CStr::from_ptr(debug_id) }.to_str()?;
        if id.is_empty() { None } else { Some(id) }
      };

      let manufacturer = unsafe { CStr::from_ptr(manufacturer) }
        .to_str()?
        .to_string();
      let model = unsafe { CStr::from_ptr(model) }.to_str()?.to_string();
      let os_version = unsafe { CStr::from_ptr(os_version) }.to_str()?.to_string();
      let os_brand = unsafe { CStr::from_ptr(os_brand) }.to_str()?.to_string();
      let app_id = unsafe { CStr::from_ptr(app_id) }.to_str()?.to_string();
      let app_version = unsafe { CStr::from_ptr(app_version) }.to_str()?.to_string();
      let version_code = unsafe { CStr::from_ptr(version_code) }
        .to_str()?
        .to_string();
      let sdk_version = unsafe { CStr::from_ptr(sdk_version) }.to_str()?;

      let device_metadata = DeviceMetadata {
        manufacturer: Some(manufacturer),
        model: Some(model),
        os_version: Some(os_version),
        os_brand: Some(os_brand),
        architecture: None,
        cpu_abis: None,
      };

      let app_metadata = AppMetadata {
        app_id: Some(app_id),
        app_version: Some(app_version),
        version_code: version_code.parse::<i64>().ok(),
      };

      persist_javascript_error_report(
        error_name,
        error_message,
        stack_trace,
        is_fatal,
        debug_id,
        timestamp_seconds,
        timestamp_nanos,
        v_1::Platform::iOS,
        "io.bitdrift.capture-apple",
        sdk_version,
        destination_path,
        device_metadata,
        app_metadata,
        engine,
      )?;

      Ok(())
    },
    "swift persist javascript error report",
  );
}

mod flags {
  use bd_runtime::{bool_feature_flag, int_feature_flag};

  bool_feature_flag!(
    ReportSendDataTimeoutError,
    "ios.report_send_data_timeout",
    false
  );

  int_feature_flag!(SendDataTimeout, "ios.report_send_data_timeout_s", 60 * 3);
}

fn unix_milliseconds_to_date(millis_since_utc_epoch: i64) -> anyhow::Result<OffsetDateTime> {
  let seconds = millis_since_utc_epoch / 1000;
  let nano = (millis_since_utc_epoch % 1000) * 10_i64.pow(6);

  Ok(time::OffsetDateTime::from_unix_timestamp(seconds)? + Duration::nanoseconds(nano))
}
