#!/usr/bin/env bash

set -euo pipefail

action="${1:?Expected the BuildBuddy action name}"
branch="${2:?Expected branch}"
commit="${3:?Expected commit SHA}"
: "${BUILDBUDDY_API_KEY:?Expected BuildBuddy API key}"
: "${GITHUB_REPOSITORY:?Expected GitHub repository}"

script_dir="$(dirname "${BASH_SOURCE[0]}")"
invocation="$("$script_dir/start_buildbuddy_workflow.sh" "$action" "$branch" "$commit")"
"$script_dir/wait_buildbuddy_workflow.sh" "$action" "$invocation" "$commit"
