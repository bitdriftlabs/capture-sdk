// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use super::{Argument, BuiltinCommand, camel_case, kotlin_type};
use bd_proto::protos::logging::payload::data::Data_type;
use bd_proto::protos::workflow::workflow_command::device_command_argument_definition::Type;

pub(super) fn default_literal(argument: &Argument, kotlin: bool) -> Option<String> {
  let default = argument.default.as_ref()?;
  Some(match (default, argument.type_) {
    (Data_type::SintData(value), Type::INT64) if kotlin => {
      if *value == i64::MIN {
        "Long.MIN_VALUE".to_owned()
      } else {
        format!("{value}L")
      }
    },
    (Data_type::SintData(value), Type::INT64) => value.to_string(),
    (Data_type::BoolData(value), Type::BOOL) => value.to_string(),
    _ => panic!(
      "unsupported built-in attachment default for {}",
      argument.name
    ),
  })
}

pub(super) fn generate_kotlin(commands: &[BuiltinCommand]) {
  println!(
    "
/**
 * A deferred built-in operation. Creating a request does not execute it; return it using
 * `success(builtin = request)` to delegate execution and the final result to the SDK.
 * The built-in must be supported and installed on the device; disabling it at startup also
 * disables these requests. It need not be enabled for standalone use in the Commands Repository.
 * The parent fails if the built-in fails. Parent fields win on duplicate keys.
 */
class BuiltinCommandRequest internal constructor(
    internal val commandType: Int,
    internal val arguments: Map<String, CommandArgument> = emptyMap(),
) {{
    override fun equals(other: Any?): Boolean =
        other is BuiltinCommandRequest && commandType == other.commandType && arguments == \
     other.arguments

    override fun hashCode(): Int = 31 * commandType + arguments.hashCode()

    @ExperimentalBitdriftApi
    companion object {{"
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
  println!("    }}\n}}");
}

fn kotlin_factory(command: &BuiltinCommand, any_type: Type) {
  let name = camel_case(&command.name);
  let id = &command.name;
  // Android always captures the heap. Don't expose includeHeap, but pass its proto default.
  let fixed = |argument: &Argument| id == "MEMORY_DUMP" && argument.name == "include_heap";
  let effective_type = |argument: &Argument| match argument.type_ {
    Type::ANY => any_type,
    type_ => type_,
  };

  println!();
  if id == "DUMP_DEVICE_BUFFER" {
    println!("        /** Buffer dumps are only supported for direct commands, not workflows. */");
  }
  if command.arguments.is_empty() {
    println!(
      "        fun {name}(): BuiltinCommandRequest =\n            \
       BuiltinCommandRequest(BuiltinCommand.{id}.wireValue)"
    );
    return;
  }

  print!("        fun {name}(");
  if !command.arguments.iter().all(fixed) {
    println!();
    for argument in command.arguments.iter().filter(|argument| !fixed(argument)) {
      let name = camel_case(&argument.name);
      let type_ = kotlin_type(effective_type(argument));
      let default = default_literal(argument, true).map_or_else(
        || if argument.optional { "? = null" } else { "" }.to_owned(),
        |value| format!(" = {value}"),
      );
      println!("            {name}: {type_}{default},");
    }
    print!("        ");
  }
  println!(
    "): BuiltinCommandRequest =\n            BuiltinCommandRequest(\n                \
     BuiltinCommand.{id}.wireValue,\n                buildMap {{"
  );
  for argument in &command.arguments {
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
    if fixed(argument) {
      let default = default_literal(argument, true).expect("Android memory dump default");
      println!("                    put({key:?}, {})", value(&default));
    } else if argument.nullable_for_handler() {
      println!(
        "                    {name}?.let {{ put({key:?}, {}) }}",
        value("it")
      );
    } else {
      println!("                    put({key:?}, {})", value(&name));
    }
  }
  println!("                }},\n            )");
}

pub(super) fn generate_swift(commands: &[BuiltinCommand]) {
  println!(
    "
/// Typed requests to delegate execution and the final result to a built-in after the handler \
     returns.
/// The built-in must be supported and installed on the device; disabling it at startup also \
     disables
/// these requests. It need not be enabled for standalone use in the Commands Repository.
/// The parent fails if the built-in fails. Parent fields win on duplicate keys.
@_spi(ExperimentalAPI) public extension BuiltinCommandRequest {{"
  );
  for command in commands.iter().filter(|command| command.supported) {
    let name = camel_case(&command.name);
    println!();
    if command.name == "DUMP_DEVICE_BUFFER" {
      println!("    /// Buffer dumps are only supported for direct commands, not workflows.");
    }
    if command.arguments.is_empty() {
      println!(
        "    static func {name}() -> BuiltinCommandRequest {{\n        \
         BuiltinCommandRequest(command: .{name})\n    }}"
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
      let default = default_literal(argument, false).map_or_else(
        || if argument.optional { "? = nil" } else { "" }.to_owned(),
        |value| format!(" = {value}"),
      );
      parameters.push(format!("        {name}: {swift_type}{default}"));
      let assignment = if variant.is_empty() {
        format!("arguments[{key:?}] = {name}")
      } else {
        format!("arguments[{key:?}] = {variant}({name})")
      };
      if argument.nullable_for_handler() {
        assignments.push(format!(
          "        if let {name} {{\n            {assignment}\n        }}"
        ));
      } else {
        assignments.push(format!("        {assignment}"));
      }
    }
    println!("{}", parameters.join(",\n"));
    println!("    ) -> BuiltinCommandRequest {{\n        var arguments: CommandArguments = [:]");
    println!("{}", assignments.join("\n"));
    println!(
      "        return BuiltinCommandRequest(command: .{name}, arguments: arguments)\n    }}"
    );
  }
  println!("}}");
}
