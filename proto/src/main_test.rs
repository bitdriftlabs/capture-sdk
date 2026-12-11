// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use super::builtin_attachments::default_literal;
use super::{Argument, Platform, Type, builtin_commands, camel_case, kotlin_read, kotlin_type};
use std::collections::BTreeMap;

#[test]
fn builtin_metadata_preserves_wire_ids_and_keys() {
  let commands = builtin_commands(Platform::ANDROID)
    .into_iter()
    .map(|command| (command.name, (command.value, command.key)))
    .collect::<BTreeMap<_, _>>();
  assert_eq!(commands.get("TYPE_UNSPECIFIED"), None);
  assert_eq!(
    commands["DUMP_DEVICE_BUFFER"],
    (1, "dump_device_buffer".to_owned())
  );
  assert_eq!(
    commands["TAKE_SCREENSHOT"],
    (2, "take_screenshot".to_owned())
  );
  assert_eq!(
    commands["STACK_SAMPLING_TRACE"],
    (3, "stack_sampling_trace".to_owned())
  );
  assert_eq!(
    commands["USER_SETTINGS_REMOVE"],
    (4, "user_settings_remove".to_owned())
  );
  assert_eq!(
    commands["HEAP_PROFILE_TRACE"],
    (13, "heap_profile_trace".to_owned())
  );
}

#[test]
fn command_names_use_camel_case() {
  for (name, expected) in [
    ("DUMP_DEVICE_BUFFER", "dumpDeviceBuffer"),
    ("TAKE_SCREENSHOT", "takeScreenshot"),
    ("STACK_SAMPLING_TRACE", "stackSamplingTrace"),
    ("HEAP_PROFILE_TRACE", "heapProfileTrace"),
    ("INT64_DATA", "int64Data"),
    ("TAKE__SCREENSHOT", "takeScreenshot"),
  ] {
    assert_eq!(camel_case(name), expected);
  }
}

#[test]
fn builtin_arguments_carry_their_proto_names_and_kotlin_types() {
  let arguments = builtin_commands(Platform::ANDROID)
    .into_iter()
    .map(|command| {
      let arguments = command
        .arguments
        .into_iter()
        .map(|argument| (argument.name, kotlin_type(argument.type_)))
        .collect::<Vec<_>>();
      (command.name, arguments)
    })
    .collect::<BTreeMap<_, _>>();
  let owned = |arguments: &[(&str, &'static str)]| {
    arguments
      .iter()
      .map(|(name, kotlin_type)| ((*name).to_owned(), *kotlin_type))
      .collect::<Vec<_>>()
  };
  assert_eq!(arguments["TAKE_SCREENSHOT"], vec![]);
  assert_eq!(
    arguments["STACK_SAMPLING_TRACE"],
    owned(&[
      ("duration_ms", "Long"),
      ("frequency_hz", "Long"),
      ("buffer_size_kb", "Long"),
    ])
  );
  assert_eq!(
    arguments["HEAP_PROFILE_TRACE"],
    owned(&[
      ("duration_ms", "Long"),
      ("buffer_size_kb", "Long"),
      ("sampling_interval_bytes", "Long"),
      ("track_java_allocations", "Boolean"),
    ])
  );
  assert_eq!(arguments["SYSTEM_TRACE"], owned(&[("duration_ms", "Long")]));
  assert_eq!(
    arguments["MEMORY_DUMP"],
    owned(&[("include_heap", "Boolean")])
  );
}

#[test]
fn attachment_callers_can_omit_defaults_but_handlers_receive_them() {
  let arguments = builtin_commands(Platform::ANDROID)
    .into_iter()
    .map(|command| (command.name, command.arguments))
    .collect::<BTreeMap<_, _>>();
  let [path, recursive] = arguments["FILE_DELETE"].as_slice() else {
    panic!("expected path and recursive arguments");
  };
  assert_eq!(path.name, "path");
  assert!(!path.nullable_for_handler());
  assert!(default_literal(path, true).is_none());
  assert_eq!(recursive.name, "recursive");
  assert!(recursive.nullable_for_handler());
  assert!(default_literal(recursive, true).is_none());

  let duration = &arguments["STACK_SAMPLING_TRACE"][0];
  assert_eq!(duration.name, "duration_ms");
  assert!(!duration.nullable_for_handler());
  assert_eq!(default_literal(duration, true).as_deref(), Some("3000L"));
  assert_eq!(default_literal(duration, false).as_deref(), Some("3000"));
  let include_heap = &arguments["MEMORY_DUMP"][0];
  assert_eq!(default_literal(include_heap, true).as_deref(), Some("true"));
  assert_eq!(
    default_literal(include_heap, false).as_deref(),
    Some("true")
  );
}

#[test]
fn metadata_keeps_wire_ids_for_every_command_but_marks_platform_support() {
  for (platform, settings_scope, supports_heap_profile) in [
    (Platform::ANDROID, "file_name", true),
    (Platform::APPLE, "suite_name", false),
  ] {
    let commands = builtin_commands(platform)
      .into_iter()
      .map(|command| (command.name.clone(), command))
      .collect::<BTreeMap<_, _>>();
    assert_eq!(commands["HEAP_PROFILE_TRACE"].value, 13);
    assert_eq!(
      commands["HEAP_PROFILE_TRACE"].supported,
      supports_heap_profile
    );
    let arguments = &commands["USER_SETTINGS_SET"].arguments;
    let names = arguments
      .iter()
      .map(|argument| argument.name.as_str())
      .collect::<Vec<_>>();
    assert_eq!(names, ["key", "value", settings_scope]);
    assert_eq!(arguments[1].type_, Type::ANY);
  }
}

#[test]
fn kotlin_reads_match_nullability_and_type() {
  let read = |type_, optional| {
    kotlin_read(&Argument {
      name: "x".to_owned(),
      type_,
      optional,
      default: None,
    })
  };
  assert_eq!(read(Type::INT64, false), r#"scope.argument<Long>("x")"#);
  assert_eq!(
    read(Type::INT64, true),
    r#"scope.optionalArgument<Long>("x")"#
  );
  assert_eq!(read(Type::ANY, true), r#"scope.arguments["x"]"#);
  assert_eq!(
    read(Type::ANY, false),
    r#"scope.arguments["x"] ?: throw MissingCommandArgumentException("x")"#
  );
}
