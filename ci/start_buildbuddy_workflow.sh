#!/usr/bin/env bash

set -euo pipefail

action="${1:?Expected the BuildBuddy action name}"
branch="${2:?Expected branch}"
commit="${3:?Expected commit SHA}"
: "${BUILDBUDDY_API_KEY:?Expected BuildBuddy API key}"
: "${GITHUB_REPOSITORY:?Expected GitHub repository}"

# shellcheck source=ci/buildbuddy_api.sh
source "$(dirname "${BASH_SOURCE[0]}")/buildbuddy_api.sh"

request="$(jq -nc --arg repo "https://github.com/$GITHUB_REPOSITORY" --arg branch "$branch" \
  --arg commit "$commit" --arg action "$action" '
    {repo_url: $repo, branch: $branch, commit_sha: $commit, action_names: [$action], async: true}
  ')"
# A retry of ExecuteWorkflow could start a second build if the response was lost.
invocation="$(buildbuddy_api ExecuteWorkflow --data "$request" | jq -er --arg action "$action" '
  .actionStatuses[] | select(.actionName == $action) |
  if (.status.code // 0) != 0 then error(.status.message)
  else .invocationId | select(length > 0) end
')"
echo "Started $action at https://bitdrift.buildbuddy.io/invocation/$invocation" >&2
# Record the invocation for the job's cancellation step, which runs after GitHub kills this one.
if [[ -n "${BUILDBUDDY_INVOCATION_FILE:-}" ]]; then
  printf '%s\n' "$invocation" > "$BUILDBUDDY_INVOCATION_FILE"
fi
printf '%s\n' "$invocation"
