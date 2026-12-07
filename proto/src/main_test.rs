// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use super::{Argument, builtin_commands, camel_case, kotlin_read};
use std::collections::BTreeMap;

#[test]
fn builtin_metadata_preserves_wire_ids_and_keys() {
  let commands = builtin_commands()
    .into_iter()
    .map(|(name, value, key, _)| (name, (value, key)))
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
  let arguments = builtin_commands()
    .into_iter()
    .map(|(name, _, _, arguments)| (name, arguments))
    .collect::<BTreeMap<_, _>>();
  let owned = |arguments: &[(&str, &'static str, bool)]| {
    arguments
      .iter()
      .map(|(name, kotlin_type, nullable)| Argument {
        name: (*name).to_owned(),
        kotlin_type,
        nullable: *nullable,
      })
      .collect::<Vec<_>>()
  };
  assert_eq!(arguments["TAKE_SCREENSHOT"], vec![]);
  assert_eq!(
    arguments["STACK_SAMPLING_TRACE"],
    owned(&[
      ("duration_ms", "Long", false),
      ("frequency_hz", "Long", false),
      ("buffer_size_kb", "Long", false),
    ])
  );
  assert_eq!(
    arguments["HEAP_PROFILE_TRACE"],
    owned(&[
      ("duration_ms", "Long", false),
      ("buffer_size_kb", "Long", false),
      ("sampling_interval_bytes", "Long", false),
      ("track_java_allocations", "Boolean", false),
    ])
  );
  assert_eq!(
    arguments["SYSTEM_TRACE"],
    owned(&[("duration_ms", "Long", false)])
  );
  assert_eq!(
    arguments["MEMORY_DUMP"],
    owned(&[("include_heap", "Boolean", false)])
  );
}

#[test]
fn optional_arguments_without_defaults_are_nullable() {
  let arguments = builtin_commands()
    .into_iter()
    .map(|(name, _, _, arguments)| (name, arguments))
    .collect::<BTreeMap<_, _>>();
  assert_eq!(
    arguments["FILE_DELETE"],
    vec![
      Argument {
        name: "path".to_owned(),
        kotlin_type: "String",
        nullable: false,
      },
      Argument {
        name: "recursive".to_owned(),
        kotlin_type: "Boolean",
        nullable: true,
      },
    ]
  );
}

#[test]
fn apple_only_arguments_are_skipped_and_any_maps_to_command_argument() {
  let arguments = builtin_commands()
    .into_iter()
    .map(|(name, _, _, arguments)| (name, arguments))
    .collect::<BTreeMap<_, _>>();
  assert_eq!(
    arguments["USER_SETTINGS_SET"],
    vec![
      Argument {
        name: "key".to_owned(),
        kotlin_type: "String",
        nullable: false,
      },
      Argument {
        name: "value".to_owned(),
        kotlin_type: "CommandArgument",
        nullable: false,
      },
      Argument {
        name: "file_name".to_owned(),
        kotlin_type: "String",
        nullable: true,
      },
    ]
  );
}

#[test]
fn kotlin_reads_match_nullability_and_type() {
  let read = |kotlin_type, nullable| {
    kotlin_read(&Argument {
      name: "x".to_owned(),
      kotlin_type,
      nullable,
    })
  };
  assert_eq!(read("Long", false), r#"scope.argument<Long>("x")"#);
  assert_eq!(read("Long", true), r#"scope.optionalArgument<Long>("x")"#);
  assert_eq!(read("CommandArgument", true), r#"scope.arguments["x"]"#);
  assert_eq!(
    read("CommandArgument", false),
    r#"scope.arguments["x"] ?: throw MissingCommandArgumentException("x")"#
  );
}
