#!/bin/bash

set -euo pipefail

nm="$1"
binary="$2"

# Check before symbol stripping. These generated descriptor roots pull in
# protobuf's reflection and validation schema, not just the message codecs.
"$nm" --defined-only --demangle --format=just-symbols "$binary" |
  awk -v binary="$binary" '
    /^protobuf::descriptor::file_descriptor/ || /^bd_proto::.*::file_descriptor/ {
      if (!found++) {
        print "Unexpected protobuf reflection in " binary ": " $0 > "/dev/stderr"
      }
    }
    END { exit (found != 0) }
  '
