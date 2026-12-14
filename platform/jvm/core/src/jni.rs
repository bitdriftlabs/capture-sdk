// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

#[cfg(test)]
#[path = "./jni_test.rs"]
mod tests;

use crate::events::ListenerTargetHandler as EventsListenerTargetHandler;
use crate::key_value_storage::PreferencesHandle;
use crate::resource_utilization::TargetHandler as ResourceUtilizationTargetHandler;
use crate::session::SessionCallback;
use crate::session_replay::{self, TargetHandler as SessionReplayTargetHandler};
use crate::{
  commands,
  define_object_wrapper,
  events,
  ffi,
  key_value_storage,
  report_processing,
  resource_utilization,
  session,
};
use anyhow::{anyhow, bail};
use bd_api::{PlatformNetworkStream, StreamEvent};
use bd_client_common::error::InvariantError;
use bd_crash_handler::CrashReportHook;
use bd_error_reporter::reporter::{
  MetadataErrorReporter,
  UnexpectedErrorHandler,
  handle_unexpected,
  handle_unexpected_error_with_details,
  with_handle_unexpected,
  with_handle_unexpected_or,
};
use bd_logger::{
  Block,
  CaptureSession,
  CommandError,
  CommandRegistration,
  CommandResult,
  LogAttributesOverrides,
  LogFieldKind,
  LogFields,
};
use bd_proto::flatbuffers::report::bitdrift_public::fbs::issue_reporting::v_1::MemoryPressureLevel;
use bd_proto::protos::logging::payload::LogType;
use bd_session::Strategy;
use bd_session::configuration::{Callbacks, NoopCallbacks};
use futures_util::FutureExt;
use jni::descriptors::Desc;
use jni::objects::{
  GlobalRef,
  JByteArray,
  JClass,
  JIntArray,
  JMethodID,
  JObject,
  JObjectArray,
  JPrimitiveArray,
  JString,
  JValueGen,
  JValueOwned,
};
use jni::signature::{Primitive, ReturnType};
use jni::sys::{
  JNI_ERR,
  JNI_FALSE,
  JNI_TRUE,
  jboolean,
  jbyteArray,
  jdouble,
  jint,
  jlong,
  jobject,
  jstring,
  jvalue,
};
use jni::{JNIEnv, JavaVM};
use platform_shared::metadata::{AndroidStaticFields, Mobile};
use platform_shared::{LoggerHolder, LoggerId, date_to_unix_milliseconds};
use protobuf::Enum as _;
use std::borrow::{Borrow, Cow};
use std::collections::HashMap;
use std::ffi::c_void;
use std::ops::DerefMut;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use time::{Duration, OffsetDateTime};

// If we are running on Android, we need to initialize the logging system to send logs to
// `android_log` instead of `stderr. Use a compile time flag to determine if we are running on
// Android to avoid setting this up in JVM tests where we want to log to stderr.
#[cfg(target_os = "android")]
fn initialize_logging() {
  use android_logger::{Config, FilterBuilder};
  use log::LevelFilter;
  use std::sync::Once;

  static LOGGING_INIT: Once = Once::new();

  LOGGING_INIT.call_once(|| {
    // TODO(snowp): Ideally we use a tracing subscriber which embeds the span information like we
    // do everywhere else, as that would let us use trace spans to provide context for the logs.
    // Look into forking `tracing-android`.
    let rust_log = std::env::var("RUST_LOG").unwrap_or_else(|_| "info".to_string());

    // This can be called only once.
    android_logger::init_once(
      Config::default()
        .with_max_level(LevelFilter::Trace)
        .with_filter(FilterBuilder::new().parse(&rust_log).build()),
    );
  });
}

#[cfg(not(target_os = "android"))]
const fn initialize_logging() {}

//
// JValueWrapper
//

// Wrapper around jni related types that simplifies their conversion into a `jvalue`.
#[derive(Debug)]
pub enum JValueWrapper<'a> {
  Boolean(jboolean),
  I32(i32),
  I64(i64),
  Object(JObject<'a>),
  JObject(jobject),
}

impl From<JValueWrapper<'_>> for jvalue {
  fn from(wrapper: JValueWrapper<'_>) -> Self {
    match wrapper {
      JValueWrapper::Boolean(boolean) => jvalue { z: boolean },
      JValueWrapper::I32(int) => jvalue { i: int },
      JValueWrapper::I64(long) => jvalue { j: long },
      JValueWrapper::Object(object) => jvalue { l: object.as_raw() },
      JValueWrapper::JObject(jobject) => jvalue { l: jobject },
    }
  }
}

//
// CachedMethod
//

/// Wrapper around an method id that is initialized in `JNI_OnLoad` and can be used at a
/// later time to call a JVM method without first resolving the relevant class and method ids.
#[derive(Debug)]
pub(crate) struct CachedMethod {
  method_id: JMethodID,
}

impl CachedMethod {
  fn new<'local, 'other_local, T: Desc<'local, JClass<'other_local>>>(
    env: &mut JNIEnv<'local>,
    class: T,
    name: &str,
    sig: &str,
  ) -> anyhow::Result<Self> {
    Ok(Self {
      method_id: env.get_method_id(class, name, sig)?,
    })
  }

  /// Invokes the method using the cached handle.
  pub(crate) fn call_method<'a>(
    &self,
    env: &mut JNIEnv<'a>,
    object: &JObject<'_>,
    return_type: ReturnType,
    args: &[jvalue],
  ) -> anyhow::Result<JValueOwned<'a>> {
    unsafe { Ok(env.call_method_unchecked(object, self.method_id, return_type, args)?) }
  }
}

//
// CachedClass
//

/// A cached global reference to a Class. Used to avoid continuously re-resolving the same class
/// multiple times and instead perform the lookup once during `JNI_OnLoad`.
#[derive(Debug, Clone)]
pub(crate) struct CachedClass {
  pub(crate) class: GlobalRef,
}

impl CachedClass {
  /// Looks up the class by name from the provided environment.
  fn new(env: &mut JNIEnv<'_>, class_name: &str) -> jni::errors::Result<Self> {
    let class = env.find_class(class_name)?;

    Ok(Self {
      class: env.new_global_ref(class)?,
    })
  }
}

// Below is the list of classes and methods that are used by the JNI layer and are initialized and
// cached at library load time.
// Caching of all classes and methods - including the ones that aren't on the hot path and don't
// need performance boost - is done to verify that library's ProGuard definition is correct at
// library load time.

// Cached method IDs

static METADATA_PROVIDER_TIMESTAMP: OnceLock<CachedMethod> = OnceLock::new();
static METADATA_PROVIDER_CUSTOM_FIELDS: OnceLock<CachedMethod> = OnceLock::new();

static NETWORK_START_STREAM: OnceLock<CachedMethod> = OnceLock::new();

static STREAM_SEND_DATA: OnceLock<CachedMethod> = OnceLock::new();
static STREAM_SHUTDOWN: OnceLock<CachedMethod> = OnceLock::new();

static ERROR_REPORTER_REPORT_ERROR: OnceLock<CachedMethod> = OnceLock::new();

static STACK_TRACE_PROVIDER_INVOKE: OnceLock<CachedMethod> = OnceLock::new();

static REPORT_PROCESSING_SESSION_CURRENT: OnceLock<CachedClass> = OnceLock::new();
static REPORT_PROCESSING_SESSION_PREVIOUS_RUN: OnceLock<CachedClass> = OnceLock::new();

static ISSUE_REPORT_DISPATCHER_DISPATCH: OnceLock<CachedMethod> = OnceLock::new();
static ISSUE_REPORT_CLASS: OnceLock<CachedClass> = OnceLock::new();
static ISSUE_REPORT_CONSTRUCTOR: OnceLock<CachedMethod> = OnceLock::new();

static SDK_STATUS_CLASS: OnceLock<CachedClass> = OnceLock::new();
static SDK_STATUS_CONSTRUCTOR: OnceLock<CachedMethod> = OnceLock::new();

pub(crate) fn initialize_method_handle<
  'local,
  'other_local,
  T: Desc<'local, JClass<'other_local>>,
>(
  env: &mut JNIEnv<'local>,
  class: T,
  method_name: &str,
  signature: &str,
  handle: &OnceLock<CachedMethod>,
) -> anyhow::Result<()> {
  let method_id = CachedMethod::new(env, class, method_name, signature);

  let Ok(cached_id) = method_id else {
    check_exception(env);
    bail!("failed to resolve method");
  };

  // Safety: As long as this is called from within JNI_OnLoad this is called immediately following
  // dlopen for this JNI library. This means that it is guaranteed to complete before any other
  // JNI function from this library is invoked.
  handle
    .set(cached_id)
    .map_err(|_| InvariantError::Invariant)?;
  Ok(())
}

pub(crate) fn initialize_class(
  env: &mut JNIEnv<'_>,
  class: &str,
  // Optional reference to `OnceLock` for cases when we don't want to store the cached value using
  // `OnceLock` to limit the number of locks we perform.
  handle: Option<&OnceLock<CachedClass>>,
) -> anyhow::Result<CachedClass> {
  let Ok(cached_class) = CachedClass::new(env, class) else {
    log::error!("failed to find {class} class");
    check_exception(env);
    bail!("failed to find class");
  };

  // Safety: As long as this is called from within JNI_OnLoad this is called immediately following
  // dlopen for this JNI library. This means that it is guaranteed to complete before any other
  // JNI function from this library is invoked.
  if let Some(handle) = handle {
    handle
      .set(cached_class.clone())
      .map_err(|_| InvariantError::Invariant)?;
  }

  Ok(cached_class)
}

fn check_exception(env: &mut JNIEnv<'_>) {
  match crate::executor::check_exception(env) {
    Ok(Some(exception)) => log::error!("failed with exception {exception}"),
    Ok(None) => log::error!("no active exception"),
    Err(e) => {
      log::error!("unable to resolve exception: {e}");
    },
  }
}

fn throw_java_exception(env: &mut JNIEnv<'_>, class: &str, message: &str) {
  if let Err(e) = env.throw_new(class, message) {
    log::error!("failed to throw Java exception {class}: {e}; original message: {message}");
    check_exception(env);
  }
}

fn jni_load_inner(vm: &JavaVM) -> anyhow::Result<jint> {
  let mut env = vm.get_env()?;

  let timestamp_provider =
    initialize_class(&mut env, "io/bitdrift/capture/ITimestampProvider", None)?;

  initialize_method_handle(
    &mut env,
    &timestamp_provider.class,
    "timestamp",
    "()J",
    &METADATA_PROVIDER_TIMESTAMP,
  )?;
  let custom_fields_provider =
    initialize_class(&mut env, "io/bitdrift/capture/ICustomFieldsProvider", None)?;
  initialize_method_handle(
    &mut env,
    &custom_fields_provider.class,
    "customFields",
    "()[Lio/bitdrift/capture/providers/Field;",
    &METADATA_PROVIDER_CUSTOM_FIELDS,
  )?;

  initialize_method_handle(
    &mut env,
    "io/bitdrift/capture/network/ICaptureNetwork",
    "startStream",
    "(JLjava/util/Map;)Lio/bitdrift/capture/network/ICaptureStream;",
    &NETWORK_START_STREAM,
  )?;

  let stream_class =
    initialize_class(&mut env, "io/bitdrift/capture/network/ICaptureStream", None)?;

  initialize_method_handle(
    &mut env,
    &stream_class.class,
    "sendData",
    "([B)V",
    &STREAM_SEND_DATA,
  )?;

  initialize_method_handle(
    &mut env,
    &stream_class.class,
    "shutdown",
    "()V",
    &STREAM_SHUTDOWN,
  )?;

  initialize_method_handle(
    &mut env,
    "io/bitdrift/capture/error/IErrorReporter",
    "reportError",
    "(Ljava/lang/String;Ljava/lang/String;Ljava/util/Map;)V",
    &ERROR_REPORTER_REPORT_ERROR,
  )?;

  initialize_method_handle(
    &mut env,
    "io/bitdrift/capture/StackTraceProvider",
    "invoke",
    "()Ljava/lang/String;",
    &STACK_TRACE_PROVIDER_INVOKE,
  )?;

  initialize_class(
    &mut env,
    "io/bitdrift/capture/reports/processor/ReportProcessingSession$Current",
    Some(&REPORT_PROCESSING_SESSION_CURRENT),
  )?;
  initialize_class(
    &mut env,
    "io/bitdrift/capture/reports/processor/ReportProcessingSession$PreviousRun",
    Some(&REPORT_PROCESSING_SESSION_PREVIOUS_RUN),
  )?;

  initialize_method_handle(
    &mut env,
    "io/bitdrift/capture/reports/IssueCallbackConfiguration",
    "dispatch",
    "(Lio/bitdrift/capture/reports/Report;)V",
    &ISSUE_REPORT_DISPATCHER_DISPATCH,
  )?;

  let issue_report_class = initialize_class(
    &mut env,
    "io/bitdrift/capture/reports/Report",
    Some(&ISSUE_REPORT_CLASS),
  )?;

  initialize_method_handle(
    &mut env,
    &issue_report_class.class,
    "<init>",
    "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/util/Map;)V",
    &ISSUE_REPORT_CONSTRUCTOR,
  )?;

  let sdk_status_class = initialize_class(
    &mut env,
    "io/bitdrift/capture/SdkStatus",
    Some(&SDK_STATUS_CLASS),
  )?;

  initialize_method_handle(
    &mut env,
    &sdk_status_class.class,
    "<init>",
    "(IJJ)V",
    &SDK_STATUS_CONSTRUCTOR,
  )?;

  key_value_storage::initialize(&mut env)?;
  events::initialize(&mut env)?;
  ffi::initialize(&mut env)?;
  session::initialize(&mut env)?;
  report_processing::initialize(&mut env)?;
  resource_utilization::initialize(&mut env)?;
  session_replay::initialize(&mut env)?;
  commands::initialize(&mut env)?;

  Ok(env.get_version()?.into())
}

#[unsafe(no_mangle)]
pub extern "system" fn JNI_OnLoad(vm: JavaVM, _: *mut c_void) -> jint {
  initialize_logging();
  jni_load_inner(&vm)
    .inspect_err(|e| log::error!("JNI_OnLoad failed: {e}"))
    .unwrap_or(JNI_ERR)
}

//
// StreamState
//
struct StreamState {
  event_tx: bd_api::StreamEventSender,

  // Used to sanity check that we are correctly deallocating stream handles.
  active_streams: Arc<AtomicU32>,
}

impl Drop for StreamState {
  fn drop(&mut self) {
    self.active_streams.fetch_sub(1, Ordering::Relaxed);
  }
}

define_object_wrapper!(NetworkHandle);

struct Network {
  handle: NetworkHandle,

  // Used to track how many active streams there are, allowing us to sanity check cleanup in test.
  active_streams: Arc<AtomicU32>,
}

#[async_trait::async_trait]
impl bd_api::PlatformNetworkManager<bd_runtime::runtime::ConfigLoader> for Network {
  async fn start_stream(
    &self,
    event_tx: bd_api::StreamEventSender,
    _runtime: &bd_runtime::runtime::ConfigLoader,
    headers: &HashMap<&str, &str>,
  ) -> anyhow::Result<Box<dyn PlatformNetworkStream>> {
    self.active_streams.fetch_add(1, Ordering::Relaxed);

    let stream_event = Box::into_raw(Box::new(StreamState {
      event_tx,
      active_streams: self.active_streams.clone(),
    }));

    let res = self.handle.execute(|e, network| {
      let headers = ffi::map_to_jmap(e, headers)?;

      let handle = NETWORK_START_STREAM
        .get()
        .ok_or(InvariantError::Invariant)?
        .call_method(
          e,
          network,
          ReturnType::Object,
          &[
            JValueWrapper::I64(stream_event as i64).into(),
            JValueWrapper::Object(headers).into(),
          ],
        )
        .and_then(|v| JValueGen::l(v).map_err(|e| anyhow!(e)))?;

      Ok(Box::new(StreamHandle::new_global(e, handle)?) as Box<dyn PlatformNetworkStream>)
    });

    // At this point we should have allocated a new one but also deallocated the previous one. This
    // failing would indicate a leak.
    debug_assert_eq!(self.active_streams.load(Ordering::Relaxed), 1);

    res
  }
}

define_object_wrapper!(StreamHandle);

#[async_trait::async_trait]
impl bd_api::PlatformNetworkStream for StreamHandle {
  async fn send_data(&mut self, data: &[u8]) -> anyhow::Result<()> {
    self.execute(|e, stream| {
      let jarray = e.byte_array_from_slice(data)?;

      STREAM_SEND_DATA
        .get()
        .ok_or(InvariantError::Invariant)?
        .call_method(
          e,
          stream,
          ReturnType::Primitive(Primitive::Void),
          &[JValueWrapper::JObject(jarray.as_raw()).into()],
        )
        .map(|_| ())
    })
  }
}

impl Drop for StreamHandle {
  fn drop(&mut self) {
    handle_unexpected(
      self.execute(|e, stream| {
        STREAM_SHUTDOWN
          .get()
          .ok_or(InvariantError::Invariant)?
          .call_method(e, stream, ReturnType::Primitive(Primitive::Void), &[])
          .map(|_| ())
      }),
      "stream shutdown",
    );
  }
}

#[allow(clippy::cast_sign_loss)]
#[unsafe(no_mangle)]
extern "system" fn Java_io_bitdrift_capture_network_Jni_onApiChunkReceived(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  stream_id: jlong,
  data: jbyteArray,
  size: jint,
) {
  let stream_state: &StreamState = unsafe { &*(stream_id as *const StreamState) };

  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let slice = env.convert_byte_array(unsafe { JPrimitiveArray::from_raw(data) })?;

      let _ignored = stream_state
        .event_tx
        .blocking_send(StreamEvent::Data((&slice[.. (size as usize)]).into()));

      Ok(())
    },
    "jni chunk received",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_network_Jni_onApiStreamClosed(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  stream_id: jlong,
  reason: JString<'_>,
) {
  let stream_state: &StreamState = unsafe { &*(stream_id as *const StreamState) };

  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let rust_str = unsafe { env.get_string_unchecked(&reason)? }.into();

      let _ignored = stream_state
        .event_tx
        .blocking_send(StreamEvent::StreamClosed(rust_str));

      Ok(())
    },
    "jni stream closed",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_network_Jni_releaseApiStream(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  stream_id: jlong,
) {
  unsafe {
    let stream_state: &mut StreamState = &mut *(stream_id as *mut StreamState);
    drop(Box::from_raw(stream_state));
  };
}

define_object_wrapper!(ErrorReporterHandle);

impl bd_error_reporter::reporter::Reporter for ErrorReporterHandle {
  fn report(
    &self,
    message: &str,
    details: &Option<String>,
    fields: &HashMap<Cow<'_, str>, Cow<'_, str>>,
  ) {
    // No error handling to avoid a recursion.
    let _ignored = self.execute(|e, error_reporter| {
      let java_str = e.new_string(message)?;
      let details_str = e.new_string(details.clone().unwrap_or_default())?;
      let fields = ffi::map_to_jmap::<std::hash::RandomState>(
        e,
        &fields
          .iter()
          .map(|(k, v)| (k.borrow(), v.borrow()))
          .collect(),
      )?;

      ERROR_REPORTER_REPORT_ERROR
        .get()
        .ok_or(InvariantError::Invariant)?
        .call_method(
          e,
          error_reporter,
          ReturnType::Primitive(Primitive::Void),
          &[
            JValueWrapper::JObject(java_str.as_raw()).into(),
            JValueWrapper::JObject(details_str.as_raw()).into(),
            JValueWrapper::Object(fields).into(),
          ],
        )
        .map(|_| ())
    });
  }
}

define_object_wrapper!(JniTimestampProvider);
define_object_wrapper!(JniCustomFieldsProvider);

//
// MetadataProvider
//

struct MetadataProvider {
  timestamp_provider: Option<JniTimestampProvider>,
  custom_fields_provider: Option<JniCustomFieldsProvider>,
}

impl MetadataProvider {
  fn new_global(
    env: &JNIEnv<'_>,
    timestamp_provider: JObject<'_>,
    custom_fields_provider: JObject<'_>,
  ) -> jni::errors::Result<Self> {
    Ok(Self {
      timestamp_provider: (!timestamp_provider.is_null())
        .then(|| JniTimestampProvider::new_global(env, timestamp_provider))
        .transpose()?,
      custom_fields_provider: (!custom_fields_provider.is_null())
        .then(|| JniCustomFieldsProvider::new_global(env, custom_fields_provider))
        .transpose()?,
    })
  }
}

impl bd_logger::MetadataProvider for MetadataProvider {
  #[allow(clippy::cast_possible_truncation)]
  fn timestamp(&self) -> anyhow::Result<time::OffsetDateTime> {
    let Some(timestamp_provider) = &self.timestamp_provider else {
      return Ok(OffsetDateTime::now_utc());
    };

    timestamp_provider.execute(|e, provider| {
      let millis_since_utc_epoch = METADATA_PROVIDER_TIMESTAMP
        .get()
        .ok_or(InvariantError::Invariant)?
        .call_method(e, provider, ReturnType::Primitive(Primitive::Long), &[])?
        .j()?;

      unix_milliseconds_to_date(millis_since_utc_epoch)
    })
  }

  fn fields(&self) -> anyhow::Result<(LogFields, LogFields)> {
    let Some(custom_fields_provider) = &self.custom_fields_provider else {
      return Ok((LogFields::default(), LogFields::default()));
    };

    custom_fields_provider.execute(|e, provider| {
      let custom_fields = METADATA_PROVIDER_CUSTOM_FIELDS
        .get()
        .ok_or(InvariantError::Invariant)?
        .call_method(e, provider, ReturnType::Object, &[])?
        .l()?;
      let custom_fields_array = unsafe { JObjectArray::from_raw(custom_fields.as_raw()) };
      let custom_fields = ffi::jarray_to_fields(e, &custom_fields_array)?;

      Ok((custom_fields, LogFields::default()))
    })
  }
}

define_object_wrapper!(IssueCallbackConfigurationHandle);

impl CrashReportHook for IssueCallbackConfigurationHandle {
  fn on_crash_report(&self, info: &bd_crash_handler::CrashReportInfo) {
    with_handle_unexpected(
      || -> anyhow::Result<()> {
        self.execute(|env, dispatcher| {
          let report_type = env.new_string(&info.report_type)?;
          let reason = env.new_string(info.crash_reason.as_deref().unwrap_or(""))?;
          let details = env.new_string(info.crash_details.as_deref().unwrap_or(""))?;
          let session_id = env.new_string(&info.session_id)?;

          let fields_map = platform_shared::log_fields_to_string_map(&info.fields);
          let fields = ffi::map_to_jmap(env, &fields_map)?;

          let report_class = ISSUE_REPORT_CLASS.get().ok_or(InvariantError::Invariant)?;
          let report_obj = unsafe {
            env.new_object_unchecked(
              &report_class.class,
              ISSUE_REPORT_CONSTRUCTOR
                .get()
                .ok_or(InvariantError::Invariant)?
                .method_id,
              &[
                jvalue {
                  l: report_type.as_raw(),
                },
                jvalue { l: reason.as_raw() },
                jvalue {
                  l: details.as_raw(),
                },
                jvalue {
                  l: session_id.as_raw(),
                },
                jvalue { l: fields.as_raw() },
              ],
            )?
          };

          ISSUE_REPORT_DISPATCHER_DISPATCH
            .get()
            .ok_or(InvariantError::Invariant)?
            .call_method(
              env,
              dispatcher,
              ReturnType::Primitive(Primitive::Void),
              &[jvalue {
                l: report_obj.as_raw(),
              }],
            )?;

          Ok(())
        })?;

        Ok(())
      },
      "jni issue report callback",
    );
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_createLogger(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  directory: JString<'_>,
  api_key: JString<'_>,
  target_domain: JString<'_>,
  initial_session_id: JString<'_>,
  inactivity_timeout_milliseconds: jlong,
  session_callback: JObject<'_>,
  timestamp_provider: JObject<'_>,
  custom_fields_provider: JObject<'_>,
  initial_ootb_fields_array: JObjectArray<'_>,
  resource_utilization_target: JObject<'_>,
  session_replay_target: JObject<'_>,
  events_listener_target: JObject<'_>,
  application_id: JString<'_>,
  application_version: JString<'_>,
  os_version: JString<'_>,
  manufacturer: JString<'_>,
  model: JString<'_>,
  app_version_code: jlong,
  os_api_level: jint,
  architecture: JString<'_>,
  network: JObject<'_>,
  preferences: JObject<'_>,
  error_reporter: JObject<'_>,
  start_in_sleep_mode: jboolean,
  issue_report_callback: JObject<'_>,
  initial_fields: JObject<'_>,
  initial_labels: JObject<'_>,
) -> jlong {
  with_handle_unexpected_or(
    || {
      let sdk_directory = PathBuf::from(
        unsafe { env.get_string_unchecked(&directory) }?
          .to_string_lossy()
          .to_string(),
      );
      let network_manager = Box::new(Network {
        handle: NetworkHandle::new_global(&env, network)?,
        active_streams: Arc::new(AtomicU32::new(0)),
      });

      let preferences = PreferencesHandle::new_global(&env, preferences)?;
      let store = Arc::new(bd_key_value::Store::new(Box::new(preferences)));

      let initial_session_id = if initial_session_id.is_null() {
        None
      } else {
        let session_id = unsafe { env.get_string_unchecked(&initial_session_id) }?;
        Some(Arc::from(Cow::<str>::from(&session_id)))
      };
      let callbacks: Arc<dyn Callbacks> = if session_callback.is_null() {
        Arc::new(NoopCallbacks)
      } else {
        Arc::new(SessionCallback::new_global(&env, session_callback)?)
      };
      let session = Strategy::configuration(
        &sdk_directory,
        initial_session_id,
        (inactivity_timeout_milliseconds >= 0)
          .then(|| time::Duration::milliseconds(inactivity_timeout_milliseconds)),
        callbacks,
        Arc::new(bd_time::SystemTimeProvider {}),
      );
      let active_session = session.strategy();

      let device = Arc::new(bd_device::Device::new(store.clone()));
      let static_metadata = Arc::new(Mobile::android(
        Some(unsafe { env.get_string_unchecked(&application_id) }?.into()),
        Some(unsafe { env.get_string_unchecked(&application_version) }?.into()),
        Some(unsafe { env.get_string_unchecked(&os_version) }?.into()),
        device.clone(),
        unsafe { env.get_string_unchecked(&model) }?.into(),
        AndroidStaticFields {
          manufacturer: unsafe { env.get_string_unchecked(&manufacturer) }?.into(),
          app_version_code,
          os_api_level,
          architecture: unsafe { env.get_string_unchecked(&architecture) }?
            .to_string_lossy()
            .to_string(),
        },
      ));
      let initial_fields = unsafe { JObjectArray::from_raw(initial_fields.as_raw()) };
      let initial_custom_fields = ffi::jarray_to_fields(&mut env, &initial_fields)?;
      let mut initial_ootb_fields = static_metadata.static_log_fields();
      initial_ootb_fields.extend(ffi::jarray_to_fields(&mut env, &initial_ootb_fields_array)?);
      let metadata_provider = Arc::new(MetadataProvider::new_global(
        &env,
        timestamp_provider,
        custom_fields_provider,
      )?);

      let error_reporter = Arc::new(ErrorReporterHandle::new_global(&env, error_reporter)?);
      let error_reporter = MetadataErrorReporter::new(
        error_reporter,
        Arc::new(platform_shared::error::SessionProvider::new(active_session)),
        static_metadata.clone(),
      );

      let resource_utilization_target = Box::new(ResourceUtilizationTargetHandler::new_global(
        &env,
        resource_utilization_target,
      )?);

      let session_replay_target = Box::new(SessionReplayTargetHandler::new_global(
        &env,
        session_replay_target,
      )?);

      let events_listener_target = Box::new(EventsListenerTargetHandler::new_global(
        &env,
        events_listener_target,
      )?);

      // Errors emitted up until this point are not reported to bitdrift remote.
      // TODO(Augustyniak): Make it more obvious that as much work as possible should be done after
      // the error reporter is set up.
      UnexpectedErrorHandler::set_reporter(Arc::new(error_reporter));

      let crash_report_hook: Option<Arc<dyn CrashReportHook>> = if issue_report_callback.is_null() {
        None
      } else {
        Some(Arc::new(IssueCallbackConfigurationHandle::new_global(
          &env,
          issue_report_callback,
        )?))
      };

      #[cfg(target_os = "android")]
      let report_attribution = crate::crash_profiles::new_attribution(&device.id(), os_api_level);
      #[cfg(not(target_os = "android"))]
      let report_attribution = None;

      let executor = jni::Executor::new(Arc::new(env.get_java_vm()?));
      let initial_labels = if initial_labels.is_null() {
        bd_logger::InitialLabels::UseExisting
      } else {
        bd_logger::InitialLabels::Set(ffi::labels_from_java_map(&mut env, &initial_labels)?)
      };
      let logger = bd_logger::LoggerBuilder::new(bd_logger::InitParams {
        sdk_directory,
        api_key: unsafe { env.get_string_unchecked(&api_key) }?.into(),
        target_domain: unsafe { env.get_string_unchecked(&target_domain) }?.into(),
        session,
        metadata_provider,
        initial_ootb_fields,
        initial_custom_fields,
        resource_utilization_target,
        session_replay_target,
        events_listener_target,
        device,
        store,
        network: network_manager,
        static_metadata: static_metadata.clone(),
        start_in_sleep_mode: start_in_sleep_mode == JNI_TRUE,
      })
      .with_initial_labels(initial_labels)
      .with_internal_logger(true)
      .with_crash_report_hook(crash_report_hook)
      .with_report_attribution(report_attribution)
      .build()
      .map(|(logger, _, future, _)| {
        LoggerHolder::new_with_static_metadata(
          logger,
          async move {
            handle_unexpected(
              executor.with_attached(|env| {
                // When we first attach the runtime thread the JVM will rename the thread since
                // the jni crate won't let us pass a thread name through to the attach function.
                // To work around this we attach and then immediately rename the thread again.
                set_thread_name(env, "bd-tokio")
              }),
              "jni set thread name",
            );
            future.await
          }
          .boxed(),
          Some(static_metadata),
        )
      })?;

      Ok(logger.into_raw().into())
    },
    -1,
    "jni create logger",
  )
}

fn set_thread_name(env: &mut JNIEnv<'_>, name: &str) -> anyhow::Result<()> {
  let thread = env.call_static_method(
    "java/lang/Thread",
    "currentThread",
    "()Ljava/lang/Thread;",
    &[],
  )?;

  let name = env.new_string(name)?;
  env.call_method(
    thread.l()?,
    "setName",
    "(Ljava/lang/String;)V",
    &[JValueGen::Object(&name)],
  )?;

  Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_startLogger(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) {
  let logger = unsafe { LoggerId::from_raw(logger_id) };
  logger.start();
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_getSdkStatus(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) -> jobject {
  with_handle_unexpected_or(
    || {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      let status = logger.get_sdk_status();

      let initialization_state = status.initialization_state as i32;
      let last_handshake_time = date_to_unix_milliseconds(status.last_handshake_time);
      let last_config_delivery_time = date_to_unix_milliseconds(status.last_config_delivery_time);

      let sdk_status_class = SDK_STATUS_CLASS.get().ok_or(InvariantError::Invariant)?;
      let obj = unsafe {
        env.new_object_unchecked(
          &sdk_status_class.class,
          SDK_STATUS_CONSTRUCTOR
            .get()
            .ok_or(InvariantError::Invariant)?
            .method_id,
          &[
            jvalue {
              i: initialization_state,
            },
            jvalue {
              j: last_handshake_time,
            },
            jvalue {
              j: last_config_delivery_time,
            },
          ],
        )?
      };

      Ok(obj.as_raw())
    },
    JObject::null().as_raw(),
    "jni get_sdk_status",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_destroyLogger(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) {
  unsafe { LoggerHolder::destroy(logger_id) }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_startNewSession(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
  session_id: JString<'_>,
) {
  with_handle_unexpected(
    || {
      let session_id = (!session_id.is_null())
        .then(|| unsafe { env.get_string_unchecked(&session_id) })
        .transpose()?
        .map(|session_id| Arc::from(Cow::<str>::from(&session_id)));
      logger_id.start_new_session(session_id)
    },
    "jni start new session",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_getSessionId<'a>(
  env: JNIEnv<'a>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
) -> JString<'a> {
  with_handle_unexpected_or(
    || Ok(env.new_string(logger_id.session_id()?)?),
    JObject::null().into(),
    "jni get_session_id",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_getDeviceId<'a>(
  env: JNIEnv<'a>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
) -> JString<'a> {
  with_handle_unexpected_or(
    || Ok(env.new_string(logger_id.device_id())?),
    JObject::null().into(),
    "jni get_device_id",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_isTracingActive(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
) -> jboolean {
  logger_id.is_tracing_active().into()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_addLogField(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
  value: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { env.get_string_unchecked(&key) }?
        .to_string_lossy()
        .to_string();
      let value = unsafe { env.get_string_unchecked(&value) }?
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.add_log_field(key, value.into());

      Ok(())
    },
    "jni add log field",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_updateOotbLogField(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
  value: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { env.get_string_unchecked(&key) }?
        .to_string_lossy()
        .to_string();
      let value = unsafe { env.get_string_unchecked(&value) }?
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.update_ootb_log_field(key, value.into());

      Ok(())
    },
    "jni update OOTB log field",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_removeLogField(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { env.get_string_unchecked(&key) }?
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.remove_log_field(&key);

      Ok(())
    },
    "jni add log field",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_setLabel(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
  value: JString<'_>,
) -> jboolean {
  let accepted = (|| -> anyhow::Result<()> {
    let key = env.get_string(&key)?.into();
    let value = env.get_string(&value)?.into();
    unsafe { LoggerId::from_raw(logger_id) }.set_label(key, value)
  })()
  .is_ok();
  accepted.into()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_removeLabel(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
) -> jboolean {
  env
    .get_string(&key)
    .is_ok_and(|key| {
      let key: String = key.into();
      unsafe { LoggerId::from_raw(logger_id) }
        .remove_label(&key)
        .is_ok()
    })
    .into()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_replaceLabels(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  labels: JObject<'_>,
) -> jboolean {
  ffi::labels_from_java_map(&mut env, &labels)
    .is_ok_and(|labels| {
      unsafe { LoggerId::from_raw(logger_id) }
        .replace_labels(labels)
        .is_ok()
    })
    .into()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_setFeatureFlagExposure(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
  variant: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key = unsafe { env.get_string_unchecked(&key) }?
        .to_string_lossy()
        .to_string();
      let variant = if variant.is_null() {
        None
      } else {
        Some(
          unsafe { env.get_string_unchecked(&variant) }?
            .to_string_lossy()
            .to_string(),
        )
      };

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.set_feature_flag_exposure(key, variant);

      Ok(())
    },
    "jni set feature flag exposure",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_setEntityId(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  entity_id: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let entity_id = unsafe { env.get_string_unchecked(&entity_id) }?
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.register_opaque_entity_id(Some(&entity_id));

      Ok(())
    },
    "jni set entity id",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_clearEntityId(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.register_opaque_entity_id(None);

      Ok(())
    },
    "jni clear entity id",
  );
}

#[unsafe(no_mangle)]
// Java types are always signed, but log level/type are both unsigned.
#[allow(clippy::cast_sign_loss)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeLog(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  log_type: jint,
  log_level: jint,
  log: JString<'_>,
  field_keys: JObjectArray<'_>,
  field_values: JObjectArray<'_>,
  matching_field_keys: JObjectArray<'_>,
  matching_field_values: JObjectArray<'_>,
  use_previous_process_session_id: jboolean,
  override_occurred_at_unix_milliseconds: jlong,
) {
  // This should only fail if the JVM is in a bad state.
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = ffi::string_arrays_to_annotated_fields(
        &mut env,
        &field_keys,
        &field_values,
        LogFieldKind::Ootb,
      )?;
      let matching_fields = ffi::string_arrays_to_annotated_fields(
        &mut env,
        &matching_field_keys,
        &matching_field_values,
        LogFieldKind::Ootb,
      )?;

      let attributes_overrides = if use_previous_process_session_id != JNI_TRUE
        && override_occurred_at_unix_milliseconds <= 0
      {
        None
      } else if use_previous_process_session_id != JNI_TRUE
        && override_occurred_at_unix_milliseconds > 0
      {
        Some(LogAttributesOverrides::OccurredAt(
          unix_milliseconds_to_date(override_occurred_at_unix_milliseconds)?,
        ))
      } else {
        Some(LogAttributesOverrides::PreviousRunSessionID(
          unix_milliseconds_to_date(override_occurred_at_unix_milliseconds)?,
        ))
      };

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log(
        log_level as u32,
        LogType::from_i32(log_type).unwrap_or(LogType::NORMAL),
        unsafe { env.get_string_unchecked(&log) }?
          .to_string_lossy()
          .to_string()
          .into(),
        fields,
        matching_fields,
        attributes_overrides,
        &CaptureSession::default(),
      );

      Ok(())
    },
    "jni write log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_shutdown(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      // NOTE: This performs a blocking shutdown of the logger for use in test and eventual
      // public API. This needs additional testing before exposing in the public API.
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.shutdown(true);
      Ok(())
    },
    "shutdown",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeSessionReplayScreenLog(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  fields: JObjectArray<'_>,
  duration_s: jdouble,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = ffi::jarray_to_annotated_fields(&mut env, &fields, LogFieldKind::Ootb)?;

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_session_replay_screen(fields, Duration::seconds_f64(duration_s));

      Ok(())
    },
    "jni write replay screen log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_registerBuiltinCommand(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  command_type: jint,
  key: JString<'_>,
  artifact_type: JString<'_>,
  timeout_ms: jlong,
  dispatcher: JObject<'_>,
) -> jboolean {
  with_handle_unexpected_or(
    || -> anyhow::Result<jboolean> {
      anyhow::ensure!(timeout_ms >= 0, "negative command timeout");
      let key = unsafe { env.get_string_unchecked(&key) }?.into();
      let artifact_type_id = unsafe { env.get_string_unchecked(&artifact_type) }?.into();
      let handler = commands::JniCommandHandler::new(&env, dispatcher)?;
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.register_command(CommandRegistration::Builtin {
        command_type,
        key,
        artifact_type_id,
        // A zero timeout inherits the command executor's runtime-configured default.
        timeout: (timeout_ms > 0).then(|| Duration::milliseconds(timeout_ms)),
        handler: Arc::new(handler),
      })?;
      Ok(JNI_TRUE)
    },
    JNI_FALSE,
    "jni register built-in command",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_registerCommand(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
  dispatcher: JObject<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let key: String = unsafe { env.get_string_unchecked(&key) }?.into();
      let handler = commands::JniCommandHandler::new(&env, dispatcher)?;
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.register_command(CommandRegistration::Registered(key, Arc::new(handler)))
    },
    "jni register command",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_unregisterCommand(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  key: JString<'_>,
) -> jboolean {
  with_handle_unexpected_or(
    || -> anyhow::Result<jboolean> {
      let key: String = unsafe { env.get_string_unchecked(&key) }?.into();
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      Ok(logger.unregister_command(&key).into())
    },
    JNI_FALSE,
    "jni unregister command",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_completeCommand(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  invocation_id: jlong,
  error_code: JString<'_>,
  error_message: JString<'_>,
  fields: JObjectArray<'_>,
  attachment: JObject<'_>,
  attachment_path: JString<'_>,
  attachment_content_type: JString<'_>,
) -> jboolean {
  let invocation_id = invocation_id.cast_unsigned();
  let Some(sender) = commands::take_invocation(invocation_id) else {
    log::debug!("ignoring completion for unknown command invocation {invocation_id}");
    return JNI_FALSE;
  };
  with_handle_unexpected_or(
    || -> anyhow::Result<jboolean> {
      let result = command_completion_result(
        &mut env,
        &error_code,
        &error_message,
        &fields,
        &attachment,
        &attachment_path,
        &attachment_content_type,
      );
      let accepted =
        !error_code.is_null() || matches!(&result, bd_logger::CommandResult::Completed { .. });
      commands::complete_taken_invocation(invocation_id, sender, result);
      Ok(accepted.into())
    },
    JNI_FALSE,
    "jni complete command",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_completeBuiltinCommand(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  invocation_id: jlong,
  fields: JObjectArray<'_>,
  command_type: jint,
  names: JObjectArray<'_>,
  types: JIntArray<'_>,
  values: JObjectArray<'_>,
) -> jboolean {
  let invocation_id = invocation_id.cast_unsigned();
  let Some(sender) = commands::take_invocation(invocation_id) else {
    log::debug!("ignoring built-in attachment for unknown command {invocation_id}");
    return JNI_FALSE;
  };
  let converted = (|| -> anyhow::Result<_> {
    let arguments = commands::decode_argument_arrays(&mut env, &names, &types, &values)?;
    let fields = ffi::jarray_to_fields(&mut env, &fields)?;
    Ok(CommandResult::BuiltinAttachment {
      fields,
      command_type,
      arguments,
    })
  })();
  let accepted = converted.is_ok();
  let result = converted.unwrap_or_else(|error| {
    clear_pending_command_completion_exception(&mut env);
    commands::failed_result(CommandError::InvalidArguments(error.to_string()))
  });
  commands::complete_taken_invocation(invocation_id, sender, result);
  accepted.into()
}

fn command_completion_result(
  env: &mut JNIEnv<'_>,
  error_code: &JString<'_>,
  error_message: &JString<'_>,
  fields: &JObjectArray<'_>,
  attachment: &JObject<'_>,
  attachment_path: &JString<'_>,
  attachment_content_type: &JString<'_>,
) -> bd_logger::CommandResult {
  (|| -> anyhow::Result<bd_logger::CommandResult> {
    let fields = ffi::jarray_to_fields(env, fields)?;
    Ok(
      if error_code.is_null() {
        anyhow::ensure!(
          attachment.is_null() || attachment_path.is_null(),
          "multiple attachment sources"
        );
        let has_source = !attachment.is_null() || !attachment_path.is_null();
        anyhow::ensure!(
          has_source != attachment_content_type.is_null(),
          "attachment MIME/source mismatch"
        );
        let attachment = if has_source {
          let source = if attachment_path.is_null() {
            bd_artifact_upload::UploadSource::Bytes(
              env.convert_byte_array(<&JByteArray<'_>>::from(attachment))?,
            )
          } else {
            let path: String = unsafe { env.get_string_unchecked(attachment_path) }?.into();
            let path = PathBuf::from(path);
            anyhow::ensure!(
              path.is_absolute() && path.is_file(),
              "attachment is not an absolute file"
            );
            std::fs::File::open(&path)?;
            bd_artifact_upload::UploadSource::Path(path)
          };
          Some(commands::PlatformAttachment {
            source,
            content_type: unsafe { env.get_string_unchecked(attachment_content_type) }?.into(),
          })
        } else {
          None
        };
        commands::completed_result(fields, attachment)
      } else {
        let error_code: String = unsafe { env.get_string_unchecked(error_code) }?.into();
        let error_message = if error_message.is_null() {
          None
        } else {
          Some(unsafe { env.get_string_unchecked(error_message) }?.into())
        };
        bd_logger::CommandResult::Failed {
          error: platform_shared::command_error::from_command_error_wire(
            Some(&error_code),
            error_message,
          ),
          fields,
        }
      },
    )
  })()
  .unwrap_or_else(|error| failed_command_completion_result(env, &error))
}

fn failed_command_completion_result(
  env: &mut JNIEnv<'_>,
  error: &anyhow::Error,
) -> bd_logger::CommandResult {
  clear_pending_command_completion_exception(env);
  commands::failed_result(bd_logger::CommandError::HandlerFailed(format!(
    "failed to convert command completion: {error}"
  )))
}

fn clear_pending_command_completion_exception(env: &mut JNIEnv<'_>) {
  match crate::executor::check_exception(env) {
    Ok(Some(exception)) => {
      log::error!("cleared pending JNI exception while converting command completion: {exception}");
    },
    Ok(None) => {},
    Err(error) => {
      log::error!(
        "failed to report pending JNI exception while converting command completion: {error}"
      );
      match env.exception_check() {
        Ok(true) => {
          if let Err(clear_error) = env.exception_clear() {
            log::error!("failed to clear pending JNI exception: {clear_error}");
          }
        },
        Ok(false) => {},
        Err(check_error) => {
          log::error!("failed to check for a pending JNI exception: {check_error}");
        },
      }
    },
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeResourceUtilizationLog(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  fields: JObjectArray<'_>,
  duration_s: jdouble,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = ffi::jarray_to_annotated_fields(&mut env, &fields, LogFieldKind::Ootb)?;

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_resource_utilization(fields, Duration::seconds_f64(duration_s));

      Ok(())
    },
    "jni write resource utilization log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeSDKStartLog(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  fields: JObjectArray<'_>,
  duration_s: jdouble,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let fields = ffi::jarray_to_annotated_fields(&mut env, &fields, LogFieldKind::Ootb)?;

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_sdk_start(fields, Duration::seconds_f64(duration_s));

      Ok(())
    },
    "jni write resource utilization log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_shouldWriteAppUpdateLog(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  app_version: JString<'_>,
  app_version_code: jlong,
) -> bool {
  with_handle_unexpected_or(
    || {
      let app_version = unsafe { env.get_string_unchecked(&app_version)? }
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      Ok(logger.should_log_app_update(
        app_version,
        bd_logger::AppVersionExtra::AppVersionCode(app_version_code),
      ))
    },
    false,
    "swift should log app update",
  )
}

// Java types are always signed, but app_install_size_bytes is unsigned.
#[unsafe(no_mangle)]
#[allow(clippy::cast_sign_loss)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeAppUpdateLog(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  app_version: JString<'_>,
  app_version_code: jlong,
  app_install_size_bytes: jlong,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let app_version = unsafe { env.get_string_unchecked(&app_version)? }
        .to_string_lossy()
        .to_string();

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_app_update(
        app_version,
        bd_logger::AppVersionExtra::AppVersionCode(app_version_code),
        Some(app_install_size_bytes as u64),
        [].into(),
        Duration::seconds_f64(duration_s),
      );

      Ok(())
    },
    "jni write app update log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeAppLaunchTTILog(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  duration_s: f64,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_app_launch_tti(Duration::seconds_f64(duration_s));

      Ok(())
    },
    "jni write app launch TTI log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeScreenViewLog(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  screen_name: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let screen_name = unsafe { env.get_string_unchecked(&screen_name)? }
        .to_string_lossy()
        .to_string();
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.log_screen_view(screen_name);

      Ok(())
    },
    "jni write screen view log",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_flush(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  blocking: jboolean,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      let block = if blocking == JNI_TRUE {
        Block::Yes {
          timeout: std::time::Duration::from_millis(500),
          poll_callback: None,
        }
      } else {
        Block::No
      };
      logger.flush_state(block);

      Ok(())
    },
    "jni flush",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_debugDebug(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  message: JString<'_>,
) {
  if let Ok(message) = unsafe { env.get_string_unchecked(&message) } {
    log::debug!("jni log: {}", message.to_string_lossy());
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_debugError(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  message: JString<'_>,
) {
  if let Ok(message) = unsafe { env.get_string_unchecked(&message) } {
    log::error!("jni log: {}", message.to_string_lossy());
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_reportError(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  message: JString<'_>,
  stack_trace_provider: JObject<'_>,
) {
  if let Ok(message) = unsafe { env.get_string_unchecked(&message) } {
    handle_unexpected_error_with_details(
      anyhow!(message.to_string_lossy().to_string()),
      "jni reported",
      || {
        exception_stacktrace(&mut env, &stack_trace_provider).unwrap_or_else(|_| {
          if let Ok(msg) = crate::executor::check_exception(&mut env) {
            log::warn!("failed to extract stacktrace: {msg:?}");
          }
          None
        })
      },
    );
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_setSleepModeEnabled(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  enabled: jboolean,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.transition_sleep_mode(enabled == JNI_TRUE);

      Ok(())
    },
    "jni transition sleep mode",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_writeMemoryPressureLevel(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  level: jint,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let level = MemoryPressureLevel(i8::try_from(level).unwrap_or(0));

      let logger = unsafe { LoggerId::from_raw(logger_id) };
      logger.notify_memory_pressure(level);

      Ok(())
    },
    "jni notify memory pressure level",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_previousMemoryPressureLevel(
  _env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
) -> jint {
  with_handle_unexpected_or(
    || {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      Ok(logger.previous_memory_pressure_level().0.into())
    },
    0,
    "jni previous memory pressure level",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_processIssueReports(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  mut logger_id: LoggerId<'_>,
  session: JObject<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let current_processing_session_type = &REPORT_PROCESSING_SESSION_CURRENT
        .get()
        .ok_or(InvariantError::Invariant)?
        .class;

      let previous_processing_session_type = &REPORT_PROCESSING_SESSION_PREVIOUS_RUN
        .get()
        .ok_or(InvariantError::Invariant)?
        .class;

      let report_processing_session =
        if env.is_instance_of(&session, current_processing_session_type)? {
          bd_logger::ReportProcessingSession::Current
        } else if env.is_instance_of(&session, previous_processing_session_type)? {
          bd_logger::ReportProcessingSession::PreviousRun
        } else {
          bail!("invalid ReportProcessingSession type: expected Current or PreviousRun");
        };

      logger_id
        .deref_mut()
        .process_crash_reports(report_processing_session);
      Ok(())
    },
    "jni process issue reports",
  );
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_processAndPersistANR(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
  stream: JObject<'_>,
  timestamp: jlong,
  destination: JString<'_>,
  temp_directory: JString<'_>,
  attributes: JObject<'_>,
  running_state: JString<'_>,
  app_exit_description: JString<'_>,
  memory_pressure_level: jint,
  is_file_size_optimization_enabled: jboolean,
  process_id: jint,
  crash_profile_source: JByteArray<'_>,
) {
  let destination = match unsafe { env.get_string_unchecked(&destination) } {
    Ok(destination) => destination.to_string_lossy().to_string(),
    Err(e) => {
      let message = format!("jni persist ANR: failed to parse destination: {e}");
      throw_java_exception(&mut env, "java/lang/IllegalArgumentException", &message);
      return;
    },
  };

  let running_state_str = if running_state.is_null() {
    None
  } else {
    unsafe { env.get_string_unchecked(&running_state) }
      .ok()
      .map(|s| s.to_string_lossy().to_string())
  };

  let app_exit_description_str = if app_exit_description.is_null() {
    None
  } else {
    unsafe { env.get_string_unchecked(&app_exit_description) }
      .ok()
      .map(|s| s.to_string_lossy().to_string())
      .filter(|s| !s.is_empty())
  };
  let stream = if stream.is_null() {
    None
  } else {
    Some(&stream)
  };
  let crash_profile_source = if crash_profile_source.is_null() {
    None
  } else {
    env.convert_byte_array(&crash_profile_source).ok()
  };

  let result = logger_id
    .static_metadata()
    .ok_or_else(|| anyhow::anyhow!("missing static logger metadata"))
    .and_then(|metadata| {
      let mut context = report_processing::AndroidReportContext {
        env: &mut env,
        metadata,
        attributes: &attributes,
      };
      let report = report_processing::AnrReport {
        source_stream: stream,
        timestamp_millis: timestamp,
        destination: &destination,
        temp_directory: &temp_directory,
        running_state: running_state_str.as_deref(),
        app_exit_description: app_exit_description_str.as_deref(),
        memory_pressure_level,
        is_file_size_optimization_enabled: is_file_size_optimization_enabled == JNI_TRUE,
        process_id: u32::try_from(process_id).unwrap_or_default(),
        crash_profile_source: crash_profile_source.as_deref(),
      };
      report_processing::persist_anr(&mut context, &report)
    });

  match result {
    Ok(()) => {},
    Err(e) => {
      let message = format!("jni persist ANR: {e:#}");
      throw_java_exception(&mut env, "java/io/IOException", &message);
    },
  }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_CaptureJniLibrary_processAndPersistJavaScriptError(
  mut env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
  error_name: JString<'_>,
  error_message: JString<'_>,
  stack_trace: JString<'_>,
  is_fatal: jboolean,
  engine: JString<'_>,
  debugger_id: JString<'_>,
  timestamp: jlong,
  destination: JString<'_>,
  attributes: JObject<'_>,
  sdk_version: JString<'_>,
) {
  with_handle_unexpected(
    || -> anyhow::Result<()> {
      let error_name = unsafe { env.get_string_unchecked(&error_name) }
        .map_err(|e| anyhow::anyhow!("failed to parse error_name: {e}"))?
        .to_string_lossy()
        .to_string();
      let error_message = unsafe { env.get_string_unchecked(&error_message) }
        .map_err(|e| anyhow::anyhow!("failed to parse error_message: {e}"))?
        .to_string_lossy()
        .to_string();
      let stack_trace = unsafe { env.get_string_unchecked(&stack_trace) }
        .map_err(|e| anyhow::anyhow!("failed to parse stack_trace: {e}"))?
        .to_string_lossy()
        .to_string();
      let engine = unsafe { env.get_string_unchecked(&engine) }
        .map_err(|e| anyhow::anyhow!("failed to parse engine: {e}"))?
        .to_string_lossy()
        .to_string();
      let debugger_id = unsafe { env.get_string_unchecked(&debugger_id) }
        .map_err(|e| anyhow::anyhow!("failed to parse debugger_id: {e}"))?
        .to_string_lossy()
        .to_string();
      let destination = unsafe { env.get_string_unchecked(&destination) }
        .map_err(|e| anyhow::anyhow!("failed to parse destination: {e}"))?
        .to_string_lossy()
        .to_string();
      let sdk_version = unsafe { env.get_string_unchecked(&sdk_version) }
        .map_err(|e| anyhow::anyhow!("failed to parse sdk_version: {e}"))?
        .to_string_lossy()
        .to_string();

      let metadata = logger_id
        .static_metadata()
        .ok_or_else(|| anyhow::anyhow!("missing static logger metadata"))?;
      let mut context = report_processing::AndroidReportContext {
        env: &mut env,
        metadata,
        attributes: &attributes,
      };
      let report = report_processing::JavaScriptErrorReport {
        error_name: &error_name,
        error_message: &error_message,
        stack_trace: &stack_trace,
        is_fatal: is_fatal != 0,
        engine: &engine,
        debugger_id: &debugger_id,
        timestamp_millis: timestamp,
        destination: &destination,
        sdk_version: &sdk_version,
      };
      report_processing::persist_javascript_error(&mut context, &report)?;
      Ok(())
    },
    "jni persist JavaScript error",
  );
}

fn exception_stacktrace(
  env: &mut JNIEnv<'_>,
  stack_trace_provider: &JObject<'_>,
) -> anyhow::Result<Option<String>> {
  let stacktrace = &STACK_TRACE_PROVIDER_INVOKE
    .get()
    .ok_or(InvariantError::Invariant)?
    .call_method(env, stack_trace_provider, ReturnType::Object, &[])?
    .l()?
    .into();

  let stacktrace_str = unsafe { env.get_string_unchecked(stacktrace) }?;
  Ok(Some(stacktrace_str.to_string_lossy().to_string()))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_Jni_isRuntimeEnabled(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  feature: JString<'_>,
  default_value: jboolean,
) -> jboolean {
  with_handle_unexpected_or(
    || {
      // We default the feature to default_value to so that we don't require sending anything over
      // the wire in order to enable a feature (the default), leaving this as a kill switch in
      // case we need to override what the user configured.
      let logger = unsafe { LoggerId::from_raw(logger_id) };

      Ok(logger.runtime_snapshot().get_bool(
        unsafe { env.get_string_unchecked(&feature) }?.to_str()?,
        default_value == JNI_TRUE,
      ))
    },
    default_value == JNI_TRUE,
    "jni isFeatureEnabled",
  )
  .into()
}

#[unsafe(no_mangle)]
// Java/Kotlin types are always signed, but get_integer is unsigned.
#[allow(clippy::cast_sign_loss)]
pub extern "system" fn Java_io_bitdrift_capture_Jni_runtimeValue(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: jlong,
  variable_name: JString<'_>,
  default_value: jint,
) -> jint {
  with_handle_unexpected_or(
    || {
      let logger = unsafe { LoggerId::from_raw(logger_id) };
      let binding = unsafe { env.get_string_unchecked(&variable_name) }?;
      let variable_name = binding.to_str()?;
      let integer_value = logger
        .runtime_snapshot()
        .get_integer(variable_name, default_value as u32);

      Ok(jint::try_from(integer_value).unwrap_or(default_value))
    },
    default_value,
    "jni runtimeValue",
  )
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_io_bitdrift_capture_Jni_runtimeStringValue(
  env: JNIEnv<'_>,
  _class: JClass<'_>,
  logger_id: LoggerId<'_>,
  variable_name: JString<'_>,
  default_value: JString<'_>,
) -> jstring {
  with_handle_unexpected_or(
    || {
      let (logger, variable_name) =
        runtime_logger_and_variable_name(&env, logger_id, &variable_name)?;
      let default_value = unsafe { env.get_string_unchecked(&default_value) }?
        .to_str()?
        .to_string();
      let value = logger
        .runtime_snapshot()
        .get_string(&variable_name, default_value);
      Ok(env.new_string(value)?.into_raw())
    },
    JObject::null().into_raw(),
    "jni runtimeStringValue",
  )
}

fn runtime_logger_and_variable_name<'a>(
  env: &JNIEnv<'a>,
  logger_id: LoggerId<'a>,
  variable_name: &JString<'a>,
) -> anyhow::Result<(LoggerId<'a>, String)> {
  let variable_name = unsafe { env.get_string_unchecked(variable_name) }?
    .to_str()?
    .to_string();

  Ok((logger_id, variable_name))
}

fn unix_milliseconds_to_date(millis_since_utc_epoch: i64) -> anyhow::Result<OffsetDateTime> {
  let seconds = millis_since_utc_epoch / 1000;
  let nano = (millis_since_utc_epoch % 1000) * 10_i64.pow(6);

  Ok(time::OffsetDateTime::from_unix_timestamp(seconds)? + Duration::nanoseconds(nano))
}
