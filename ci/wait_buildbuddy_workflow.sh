#!/usr/bin/env bash

set -euo pipefail

action="${1:?Expected the BuildBuddy action name}"
invocation="${2:?Expected the BuildBuddy invocation ID}"
commit="${3:?Expected commit SHA}"
: "${BUILDBUDDY_API_KEY:?Expected BuildBuddy API key}"

# shellcheck source=ci/buildbuddy_api.sh
source "$(dirname "${BASH_SOURCE[0]}")/buildbuddy_api.sh"

request="$(jq -nc --arg id "$invocation" '{selector:{invocation_id:$id},include_artifacts:true}')"
start_seconds=$SECONDS
deadline=$((start_seconds + 70 * 60))
while (( SECONDS < deadline )); do
  if result="$(buildbuddy_api GetInvocation --max-time 20 --data "$request")"; then
    state="$(jq -r '.invocation[0].invocationStatus // empty' <<< "$result")"
    case "$state" in
      COMPLETE_INVOCATION_STATUS)
        if jq -e --arg commit "$commit" '.invocation[0] | .success == true and .commitSha == $commit' <<< "$result" > /dev/null; then
          jq -e '.invocation[0].artifacts | length > 0' <<< "$result" > /dev/null && {
            printf '%s\n' "$invocation"
            exit 0
          }
        else
          echo "$action failed or built a different commit. Invocation $invocation." >&2
          exit 1
        fi
        ;;
      DISCONNECTED_INVOCATION_STATUS)
        echo "$action disconnected. Invocation $invocation." >&2
        exit 1
        ;;
    esac
  fi
  if (( SECONDS - start_seconds < 180 )); then
    sleep 5
  else
    sleep 15
  fi
done

echo "Timed out waiting for artifacts from $action. Invocation $invocation." >&2
"$(dirname "${BASH_SOURCE[0]}")/cancel_buildbuddy_workflow.sh" "$invocation" || true
exit 1
