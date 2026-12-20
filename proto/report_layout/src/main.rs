// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use bd_client_common::report_layout::{
  CURRENT_SESSION_DIRECTORY,
  NEW_DIRECTORY,
  PREVIOUS_SESSION_DIRECTORY,
  REPORTS_DIRECTORY,
  STAGING_SUFFIX,
  WATCHER_DIRECTORY,
};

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

fn main() {
  let language = std::env::args().nth(1).expect("missing language");
  generate_report_layout(&language);
}
