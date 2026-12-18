// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

#[cfg(test)]
#[path = "./main_test.rs"]
mod tests;

mod builtin_attachments;

use bd_client_common::report_layout::{
  CURRENT_SESSION_DIRECTORY,
  NEW_DIRECTORY,
  PREVIOUS_SESSION_DIRECTORY,
  REPORTS_DIRECTORY,
  STAGING_SUFFIX,
  WATCHER_DIRECTORY,
};
use bd_proto::protos::logging::payload::data::Data_type;
use bd_proto::protos::platform::platform::Platform;
use bd_proto::protos::workflow::workflow_command::WellKnownCommandType;
use bd_proto::protos::workflow::workflow_command::device_command_argument_definition::Type;
use bd_proto::protos::workflow::workflow_command::device_command_availability::PlatformSupport;
use bd_proto::protos::workflow::workflow_command::exts::well_known_command_options;
use protobuf::EnumFull;
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
struct Definition {
  r#enum: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct Schema {
  definitions: HashMap<String, Definition>,
}

fn generate_swift(types: &[String]) {
  let cases = types
    .iter()
    .enumerate()
    .map(|(i, t)| format!("      case {} = {}", t.to_lowercase(), i))
    .collect::<Vec<String>>()
    .join("\n\n");
  println!(
    "// THIS IS A GENERATED FILE.
// See bitdrift_public.fbs.logging.v1.LogType in https://github.com/bitdriftlabs/proto// \
     for the source enum.

extension Logger {{
    enum LogType: UInt32 {{
{cases}
    }}
}}",
  );
}

fn generate_kotlin(types: &[String]) {
  let cases = types
    .iter()
    .enumerate()
    .map(|(i, t)| format!("  {}({}),", t.to_uppercase(), i))
    .collect::<Vec<String>>()
    .join("\n");

  println!(
    "package io.bitdrift.capture
// THIS IS A GENERATED FILE.
// See bitdrift_public.fbs.logging.v1.LogType \
     in https://github.com/bitdriftlabs/proto// for the source enum.

enum class LogType(val value: Int) {{
{cases}
}}",
  );
}

fn camel_case(name: &str) -> String {
  name
    .split('_')
    .filter(|word| !word.is_empty())
    .enumerate()
    .map(|(index, word)| {
      let lowercase = word.to_ascii_lowercase();
      if index == 0 {
        lowercase
      } else {
        let (first, rest) = lowercase.split_at(1);
        format!("{}{rest}", first.to_ascii_uppercase())
      }
    })
    .collect()
}

/// The inputs to a handler are already defaulted, but callers may omit defaulted arguments.
#[derive(Debug, PartialEq)]
struct Argument {
  name: String,
  type_: Type,
  optional: bool,
  default: Option<Data_type>,
}

impl Argument {
  const fn nullable_for_handler(&self) -> bool {
    self.optional && self.default.is_none()
  }
}

fn kotlin_type(type_: Type) -> &'static str {
  match type_ {
    Type::STRING => "String",
    Type::BINARY => "ByteArray",
    Type::UINT64 => "ULong",
    Type::DOUBLE => "Double",
    Type::INT64 => "Long",
    Type::BOOL => "Boolean",
    Type::ANY => "CommandArgument",
    Type::TYPE_UNSPECIFIED => panic!("missing command argument type"),
  }
}

struct BuiltinCommand {
  name: String,
  value: i32,
  key: String,
  supported: bool,
  arguments: Vec<Argument>,
}

fn supports_platform(platforms: &[PlatformSupport], platform: Platform) -> bool {
  platforms.is_empty()
    || platforms
      .iter()
      .any(|support| support.platform.enum_value() == Ok(platform))
}

fn builtin_commands(platform: Platform) -> Vec<BuiltinCommand> {
  WellKnownCommandType::enum_descriptor()
    .values()
    .filter(|value| value.value() != 0)
    .map(|value| {
      let metadata = well_known_command_options
        .get(value.proto().options.as_ref().expect("command options"))
        .expect("well-known command metadata");
      let arguments = metadata
        .argument_definitions
        .iter()
        .filter(|argument| supports_platform(&argument.availability.supported_platforms, platform))
        .map(|argument| Argument {
          name: argument.name.clone(),
          type_: argument.type_.enum_value().expect("command argument type"),
          optional: argument.optional,
          default: argument.default_value.as_ref().map(|value| {
            value
              .data_type
              .clone()
              .expect("command argument default must have a value")
          }),
        })
        .collect();
      BuiltinCommand {
        name: value.name().to_string(),
        value: value.value(),
        key: metadata.key,
        supported: supports_platform(&metadata.availability.supported_platforms, platform),
        arguments,
      }
    })
    .collect()
}

/// The Kotlin expression that reads [argument] from `scope`.
fn kotlin_read(argument: &Argument) -> String {
  let name = &argument.name;
  match (kotlin_type(argument.type_), argument.nullable_for_handler()) {
    ("CommandArgument", true) => format!("scope.arguments[{name:?}]"),
    ("CommandArgument", false) => {
      format!("scope.arguments[{name:?}] ?: throw MissingCommandArgumentException({name:?})")
    },
    (kotlin_type, true) => format!("scope.optionalArgument<{kotlin_type}>({name:?})"),
    (kotlin_type, false) => format!("scope.argument<{kotlin_type}>({name:?})"),
  }
}

/// A typed command: its public key, its wire id, and a parser whose return type is its own
/// arguments class, so a handler holding it reads arguments without a cast.
fn generate_kotlin_command(name: &str, value: i32, arguments: &[Argument]) {
  let class = if arguments.is_empty() {
    "NoArguments".to_string()
  } else {
    format!("{}Arguments", pascal_case(name))
  };
  println!(
    "\n    data object {name} : BuiltinCommand<{class}>(BuiltinCommandType.{name}, {value}) {{"
  );
  if arguments.is_empty() {
    println!("        override fun parse(scope: CommandScope) = NoArguments\n    }}");
    return;
  }
  println!("        override fun parse(scope: CommandScope) =\n            {class}(");
  for argument in arguments {
    println!(
      "                {} = {},",
      camel_case(&argument.name),
      kotlin_read(argument)
    );
  }
  println!("            )\n    }}");
}

fn generate_kotlin_arguments(name: &str, arguments: &[Argument]) {
  println!("\ninternal data class {}Arguments(", pascal_case(name));
  for argument in arguments {
    let nullable = if argument.nullable_for_handler() {
      "?"
    } else {
      ""
    };
    println!(
      "    val {}: {}{nullable},",
      camel_case(&argument.name),
      kotlin_type(argument.type_)
    );
  }
  println!(") : BuiltinCommandArguments");
}

fn pascal_case(name: &str) -> String {
  let camel = camel_case(name);
  let mut chars = camel.chars();
  let Some(first) = chars.next() else {
    return String::new();
  };
  first.to_ascii_uppercase().to_string() + chars.as_str()
}

fn print_license_header() {
  for line in [
    "// capture-sdk - bitdrift's client SDK",
    "// Copyright Bitdrift, Inc. All rights reserved.",
    "//",
    "// Use of this source code is governed by a source available license that can be found in the",
    "// LICENSE file or at:",
    "// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt",
    "",
  ] {
    println!("{line}");
  }
}

fn generate_report_layout(language: &str) {
  let watcher = format!("{REPORTS_DIRECTORY}/{WATCHER_DIRECTORY}");
  let constants = [
    (
      "NEW_DIRECTORY",
      format!("{REPORTS_DIRECTORY}/{NEW_DIRECTORY}"),
    ),
    (
      "CURRENT_SESSION_DIRECTORY",
      format!("{watcher}/{CURRENT_SESSION_DIRECTORY}"),
    ),
    (
      "PREVIOUS_SESSION_DIRECTORY",
      format!("{watcher}/{PREVIOUS_SESSION_DIRECTORY}"),
    ),
    ("WATCHER_DIRECTORY", watcher),
    ("STAGING_SUFFIX", STAGING_SUFFIX.to_owned()),
  ];

  print_license_header();
  println!("// Generated from bd_client_common::report_layout; do not edit.");
  match language {
    "swift" => {
      println!("enum ReportLayout {{");
      for (name, value) in constants {
        println!("    static let {} = {value:?}", camel_case(name));
      }
    },
    "kotlin" | "react-native-kotlin" => {
      let package = if language == "kotlin" {
        "io.bitdrift.capture.reports"
      } else {
        "com.bdreactnative"
      };
      println!("package {package}\n\ninternal object ReportLayout {{");
      for (name, value) in constants {
        println!("    const val {name} = {value:?}");
      }
    },
    _ => panic!("invalid language"),
  }
  println!("}}");
}

fn generate_builtin_commands(language: &str) {
  let platform = match language {
    "kotlin" => Platform::ANDROID,
    "swift" => Platform::APPLE,
    _ => panic!("invalid language"),
  };
  let commands = builtin_commands(platform);
  // The Kotlin output is checked in for Gradle, so it carries the repository license header.
  print_license_header();
  println!("// Generated from workflow_command.proto; do not edit.");
  match language {
    "kotlin" => {
      println!(
        "package io.bitdrift.capture.commands\n\nimport \
         io.bitdrift.capture.experimental.ExperimentalBitdriftApi\n"
      );
      println!(
        "/**
 * The public name of a well-known Capture command, used to opt out of it with
 * [io.bitdrift.capture.Configuration.disabledBuiltinCommands]. Not every command is registered by
 * every platform. A plain set of constants rather than an enum: the backend adds commands, and
 * apps should not match on them exhaustively.
 */
class BuiltinCommandType private constructor(
    val key: String,
) {{
    override fun toString(): String = key

    companion object {{"
      );
      for (index, BuiltinCommand { name, key, .. }) in commands.iter().enumerate() {
        let separator = if index == 0 { "" } else { "\n" };
        println!("{separator}        @JvmField\n        val {name} = BuiltinCommandType({key:?})");
      }
      println!(
        "
        /**
         * Every command this SDK version knows, in wire order, for example to disable them all.
         * Declared after the constants, which are initialized first.
         */
        @JvmField
        val entries: List<BuiltinCommandType> =
            listOf("
      );
      for BuiltinCommand { name, .. } in &commands {
        println!("                {name},");
      }
      println!(
        "            )
    }}
}}

/**
 * The SDK's typed handle on a built-in. Each object pairs the public [type] with the [wireValue]
 * the core dispatches on, and [parse] returns that command's own arguments class, so a handler
 * reads typed arguments without a cast. A missing or mistyped argument fails the invocation with
 * `invalid_arguments`.
 */
@Suppress(\"ClassName\", \"ktlint:standard:class-naming\")
internal sealed class BuiltinCommand<out A : BuiltinCommandArguments>(
    val type: BuiltinCommandType,
    val wireValue: Int,
) {{
    abstract fun parse(scope: CommandScope): A"
      );
      for BuiltinCommand {
        name,
        value,
        arguments,
        ..
      } in &commands
      {
        generate_kotlin_command(name, *value, arguments);
      }
      println!(
        "}}

/**
 * The arguments of a built-in, generated from its proto definition. Open, so a consumer handles
 * only the arguments it serves and a new command never breaks an unrelated one.
 */
internal interface BuiltinCommandArguments

/** The arguments of a command that declares none. */
internal data object NoArguments : BuiltinCommandArguments"
      );
      for BuiltinCommand {
        name, arguments, ..
      } in &commands
      {
        if !arguments.is_empty() {
          generate_kotlin_arguments(name, arguments);
        }
      }
      builtin_attachments::generate_kotlin(&commands);
    },
    "swift" => {
      println!("import Foundation\n");
      println!(
        "/// A well-known Capture command. Not every command is registered by every platform.
@objc(CAPBuiltinCommandType)
public enum BuiltinCommandType: Int32, CaseIterable, Sendable {{"
      );
      for BuiltinCommand { name, value, .. } in &commands {
        println!("    case {} = {value}", camel_case(name));
      }
      println!("\n    var key: String {{\n        switch self {{");
      for BuiltinCommand { name, key, .. } in &commands {
        println!("        case .{}: {key:?}", camel_case(name));
      }
      println!("        }}\n    }}\n}}");
      builtin_attachments::generate_swift(&commands);
    },
    _ => panic!("invalid language"),
  }
}

// Expected usage: ./main descriptor.json|builtin|report-layout kotlin|swift|react-native-kotlin
fn main() {
  static LOG_TYPE_FQN: &str = "bitdrift_public_fbs_logging_v1_LogType";
  let descriptor_json_file = std::env::args().nth(1).expect("invalid usage");
  let language = std::env::args().nth(2).expect("invalid usage");
  if descriptor_json_file == "builtin" {
    generate_builtin_commands(&language);
    return;
  }
  if descriptor_json_file == "report-layout" {
    generate_report_layout(&language);
    return;
  }
  let data = std::fs::read(descriptor_json_file).expect("failed to read descriptor file");

  let schema: Schema = serde_json::from_slice(&data).unwrap();

  let log_type_def = schema
    .definitions
    .get(LOG_TYPE_FQN)
    .expect("did not find definition for {LOG_TYPE_FQN}");

  let enum_cases = log_type_def.r#enum.as_ref().unwrap();
  match language.as_str() {
    "kotlin" => generate_kotlin(enum_cases),
    "swift" => generate_swift(enum_cases),
    _ => panic!("invalid usage"),
  }
}
