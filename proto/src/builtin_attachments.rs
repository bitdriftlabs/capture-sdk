// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use super::{Argument, BuiltinCommand, camel_case, kotlin_type};
use bd_proto::protos::workflow::workflow_command::device_command_argument_definition::Type;

pub(super) fn generate_kotlin(commands: &[BuiltinCommand]) {
  println!(
    "
/**
 * Typed factories for built-in attachments. The SDK runs the command only if its attachment is
 * returned in a successful custom command result. Omitted arguments use the built-in's defaults.
 */
@ExperimentalBitdriftApi
object BuiltinCommandAttachments {{"
  );
  for command in commands.iter().filter(|command| command.supported) {
    match command.name.as_str() {
      "USER_SETTINGS_SET" => {
        // SharedPreferences does not accept the binary and unsigned variants of CommandArgument.
        for type_ in [Type::STRING, Type::BOOL, Type::INT64, Type::DOUBLE] {
          kotlin_factory(command, type_);
        }
      },
      _ => kotlin_factory(command, Type::ANY),
    }
  }
  println!("}}");
}

fn kotlin_factory(command: &BuiltinCommand, any_type: Type) {
  let name = camel_case(&command.name);
  let id = &command.name;
  // Android always captures the heap. The catalog defaults include_heap to true.
  let arguments = command
    .arguments
    .iter()
    .filter(|argument| id != "MEMORY_DUMP" || argument.name != "include_heap")
    .collect::<Vec<_>>();
  let effective_type = |argument: &Argument| match argument.type_ {
    Type::ANY => any_type,
    type_ => type_,
  };

  println!();
  if id == "DUMP_DEVICE_BUFFER" {
    println!("    /** Buffer dumps are only supported for direct commands, not workflows. */");
  }
  if arguments.is_empty() {
    println!(
      "    fun {name}(): CommandAttachment =\n        \
       CommandAttachment.builtInCommand(BuiltinCommandType.{id})"
    );
    return;
  }

  println!("    fun {name}(");
  for argument in &arguments {
    let name = camel_case(&argument.name);
    let type_ = kotlin_type(effective_type(argument));
    let default = if argument.omittable() { "? = null" } else { "" };
    println!("        {name}: {type_}{default},");
  }
  println!(
    "    ): CommandAttachment =\n        CommandAttachment.builtInCommand(\n            \
     BuiltinCommandType.{id},\n            buildMap {{"
  );
  for argument in arguments {
    let name = camel_case(&argument.name);
    let key = &argument.name;
    let value = |variable: &str| match effective_type(argument) {
      Type::STRING => format!("CommandArgument.Text({variable})"),
      Type::BINARY => format!("CommandArgument.Binary({variable})"),
      Type::UINT64 => format!("CommandArgument.UInt64({variable})"),
      Type::DOUBLE => format!("CommandArgument.Float64({variable})"),
      Type::INT64 => format!("CommandArgument.Int64({variable})"),
      Type::BOOL => format!("CommandArgument.Bool({variable})"),
      Type::ANY => variable.to_owned(),
      Type::TYPE_UNSPECIFIED => panic!("missing type for argument {key}"),
    };
    if argument.omittable() {
      println!(
        "                {name}?.let {{ put({key:?}, {}) }}",
        value("it")
      );
    } else {
      println!("                put({key:?}, {})", value(&name));
    }
  }
  println!("            }},\n        )");
}

pub(super) fn generate_swift(commands: &[BuiltinCommand]) {
  println!(
    "
/// Typed factories for built-in attachments. The SDK runs the command only if its attachment is
/// returned in a successful custom command result. Omitted arguments use the built-in's defaults.
@_spi(ExperimentalAPI) public extension CommandAttachment {{"
  );
  for command in commands.iter().filter(|command| command.supported) {
    let name = camel_case(&command.name);
    println!();
    if command.name == "DUMP_DEVICE_BUFFER" {
      println!("    /// Buffer dumps are only supported for direct commands, not workflows.");
    }
    if command.arguments.is_empty() {
      println!(
        "    static func {name}() -> CommandAttachment {{\n        builtInCommand(.{name})\n    }}"
      );
      continue;
    }

    println!("    static func {name}(");
    let mut parameters = Vec::new();
    let mut assignments = Vec::new();
    for argument in &command.arguments {
      let key = &argument.name;
      let name = camel_case(key);
      let (swift_type, variant) = match argument.type_ {
        Type::STRING => ("String", ".string"),
        Type::BINARY => ("Data", ".binary"),
        Type::UINT64 => ("UInt64", ".uint64"),
        Type::DOUBLE => ("Double", ".double"),
        Type::INT64 => ("Int64", ".int64"),
        Type::BOOL => ("Bool", ".bool"),
        Type::ANY => ("CommandArgument", ""),
        Type::TYPE_UNSPECIFIED => panic!("missing type for argument {key}"),
      };
      let default = if argument.omittable() { "? = nil" } else { "" };
      parameters.push(format!("        {name}: {swift_type}{default}"));
      let assignment = if variant.is_empty() {
        format!("arguments[{key:?}] = {name}")
      } else {
        format!("arguments[{key:?}] = {variant}({name})")
      };
      if argument.omittable() {
        assignments.push(format!(
          "        if let {name} {{\n            {assignment}\n        }}"
        ));
      } else {
        assignments.push(format!("        {assignment}"));
      }
    }
    println!("{}", parameters.join(",\n"));
    println!("    ) -> CommandAttachment {{\n        var arguments: CommandArguments = [:]");
    println!("{}", assignments.join("\n"));
    println!("        return builtInCommand(.{name}, arguments: arguments)\n    }}");
  }
  println!("}}");
}
