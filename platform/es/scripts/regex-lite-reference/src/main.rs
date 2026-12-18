// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

use regex_lite::Regex;
use serde_json::json;

fn main() {
  // Keep these inputs independent of the TypeScript implementation. Update
  // this Rust oracle and regenerate the fixture when expanding Web regex syntax.
  let cases = [
    ("substring", "abc", "before abc after"),
    ("substring-miss", "abc", "before abd after"),
    ("anchored", "^abc$", "abc"),
    ("end-before-newline", "^abc$", "abc\n"),
    ("multiline", "(?m)^abc$", "none\nabc\nmore"),
    ("dot-newline", "a.c", "a\nc"),
    ("dot-newline-only", ".", "\n"),
    ("dot-unicode", ".", "💩"),
    ("dot-all", "(?s)a.c", "a\nc"),
    ("alternation", "ab|cd", "xxcdyy"),
    ("bounded-repeat", "ab{2,4}c", "abbbc"),
    ("bounded-repeat-miss", "ab{2,4}c", "abc"),
    ("group-repeat", "(?:ab)+c", "abababc"),
    ("class-range", "[a-z][0-9]+", "x123"),
    ("negated-class-unicode", "[^a-z]+", "💩"),
    ("ascii-digit", r"\d+", "β4"),
    ("non-digit-unicode", r"\D+", "β"),
    ("ascii-word-unicode-miss", r"\w+", "β"),
    ("ascii-case-fold", "(?i)foo", "FOO"),
    ("word-boundary", r"\bfoo\b", "a foo b"),
    ("word-boundary-miss", r"\bfoo\b", "a food b"),
    ("empty-pattern", "", "anything"),
    ("nested-repeat", "(a+)+$", "aaaa"),
    ("nested-repeat-miss", "(a+)+$", "aaaab"),
    ("hex-ascii", r"\x41+", "AAA"),
    ("hex-unicode", r"\x{1F4A9}", "💩"),
    ("hex-class", r"[\x41-\x43]+", "ABC"),
    ("posix-alpha", "[[:alpha:]]+", "abc"),
    ("posix-alpha-unicode-miss", "[[:alpha:]]+", "β"),
    ("posix-digit", "[[:digit:]]+", "123"),
    ("posix-negated-digit", "[[:^digit:]]+", "abc"),
    ("posix-space", "[[:space:]]+", " \t"),
    ("posix-xdigit", "[[:xdigit:]]+", "aF9"),
    ("scoped-case", "(?i:foo)bar", "FOObar"),
    ("scoped-case-miss", "(?i:foo)bar", "FOOBAR"),
    ("named-group-match", r"(?P<user>u\d+)", "uid=u42"),
    ("angle-named-group-match", r"(?<user>u\d+)", "uid=u42"),
    ("inline-case", "foo(?i)bar", "fooBAR"),
    ("inline-case-reset", "(?i)foo(?-i)bar", "FOObar"),
    ("inline-case-reset-miss", "(?i)foo(?-i)bar", "FOOBAR"),
  ];
  // Saved-field extraction uses exactly one group. These cases exercise
  // leftmost-first selection and greedy repetition with the native regex dialect.
  let capture_cases = [
    ("message-user", r"uid=(u\d+)", "before uid=u123 after"),
    ("field-user", r"^id-(\d+)$", "id-123"),
    ("field-miss", r"^id-(\d+)$", "u123"),
    ("greedy", r"(a+)", "aaa"),
    ("lazy-plus", r"(a+?)", "aaa"),
    ("lazy-bounded", r"(a{1,3}?)", "aaa"),
    ("lazy-prefix", r"a(.*?)b", "a12b34b"),
    ("first-alternative", r"(a|ab)", "ab"),
    ("longer-first-alternative", r"(ab|a)", "ab"),
    ("noncapturing-prefix", r"(?:uid=)(u\d+)", "uid=u42"),
    ("optional-group-absent", r"(a)?b", "b"),
    ("optional-group-present", r"(a)?b", "ab"),
    ("last-repeat", r"(a)+", "aaa"),
    ("search-leftmost", r"(ab+)", "xabb abbb"),
    ("scoped-case", r"(?i:uid=)(u\d+)", "UID=u42"),
    ("named-group-capture", r"uid=(?P<user>u\d+)", "uid=u42"),
    ("angle-named-group-capture", r"uid=(?<user>u\d+)", "uid=u42"),
  ];
  let replace_cases = [
    ("literal-many", "id-[0-9]+", "id-123/id-456", "<id>"),
    ("one-capture", "id-([0-9]+)", "id-123/id-456", "value:${1}"),
    (
      "multi-capture",
      r"^(.*)(id-[0-9]+)(.*)$",
      "/id-123/end",
      "${1}<id>${3}",
    ),
    ("nested-capture", "(a(b))", "ab", "${1}:${2}"),
    ("missing-captures", "id-[0-9]+", "id-123", "${1}<id>${3}"),
    ("greedy-capture", "(a+)", "aa b aaa", "$1!"),
    ("lazy-plus", "(a+?)", "aaa", "${1}!"),
    ("lazy-bounded", "(a{1,3}?)", "aaa", "${1}!"),
    ("lazy-prefix", "a(.*?)b", "a12b34b", "${1}!"),
    ("first-alternative", "(a|ab)", "ab ab", "${1}!"),
    ("longer-alternative", "(ab|a)", "ab ab", "${1}!"),
    ("optional-absent", "(a)?b", "b ab", "${1}!"),
    ("repeated-capture", "(a)+", "aaa", "${1}!"),
    ("full-and-dollar", "private", "private", "$0 $$"),
    ("start-anchor", "^", "hello", "prefix:"),
    ("empty-pattern", "", "ab", "-"),
    ("unicode", "(💩)+", "x💩💩y", "${1}!"),
    ("scoped-case", r"(?i:uid=)(u\d+)", "UID=u42", "user:${1}"),
    (
      "named-group-substitution",
      r"uid=(?P<user>u\d+)",
      "uid=u42",
      "user:${user}",
    ),
    (
      "bare-named-group-substitution",
      r"uid=(?P<user>u\d+)",
      "uid=u42",
      "user:$user",
    ),
    (
      "two-named-groups",
      r"(?P<first>a)(?<second>b)",
      "ab",
      "${second}${first}",
    ),
    (
      "ninth-capture",
      "(a)(b)(c)(d)(e)(f)(g)(h)(i)",
      "abcdefghi",
      "${9}${1}",
    ),
    (
      "tenth-capture-braced",
      "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)",
      "abcdefghij",
      "${10}:${9}",
    ),
    (
      "tenth-capture-bare",
      "(a)(b)(c)(d)(e)(f)(g)(h)(i)(j)",
      "abcdefghij",
      "$10:$9",
    ),
    (
      "missing-later-capture",
      "(a)(b)(c)(d)(e)(f)(g)(h)(i)",
      "abcdefghi",
      "${12}:${9}",
    ),
  ];
  let output = json!({
      "source": "regex-lite 0.1.9",
      "cases": cases.iter().map(|(id, pattern, candidate)| {
          json!({
              "id": id,
              "pattern": pattern,
              "candidate": candidate,
              "matches": Regex::new(pattern).unwrap().is_match(candidate),
          })
      }).collect::<Vec<_>>(),
      "captureCases": capture_cases.iter().map(|(id, pattern, candidate)| {
          let regex = Regex::new(pattern).unwrap();
          json!({
              "id": id,
              "pattern": pattern,
              "candidate": candidate,
              "capture": regex.captures(candidate)
                  .and_then(|captures| captures.get(1).map(|group| group.as_str())),
          })
      }).collect::<Vec<_>>(),
      "replaceCases": replace_cases.iter().map(|(id, pattern, candidate, substitution)| {
          json!({
              "id": id,
              "pattern": pattern,
              "candidate": candidate,
              "substitution": substitution,
              "replaced": Regex::new(pattern).unwrap().replace_all(candidate, *substitution),
          })
      }).collect::<Vec<_>>(),
  });
  println!("{}", serde_json::to_string_pretty(&output).unwrap());
}
