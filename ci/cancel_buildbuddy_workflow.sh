#!/usr/bin/env bash

# Cancels a BuildBuddy workflow invocation and the Bazel builds it started. GitHub cancels a
# superseded CI run, but a workflow that ExecuteWorkflow started asynchronously keeps running on
# BuildBuddy, holding executors (notably the shared macOS one) for a commit nobody needs.

set -euo pipefail

invocation="${1:?Expected the BuildBuddy workflow invocation ID}"
: "${BUILDBUDDY_API_KEY:?Expected BuildBuddy API key}"

# The public API (api/v1) has no cancel method; the web app's CancelExecutions RPC accepts the
# same API key.
request="$(jq -nc --arg id "$invocation" '{invocation_id: $id}')"
printf 'header = "x-buildbuddy-api-key: %s"\n' "$BUILDBUDDY_API_KEY" |
  curl --config - --fail-with-body --silent --show-error --max-time 30 --retry 2 \
    --header 'Content-Type: application/json' --data "$request" \
    https://app.buildbuddy.io/rpc/BuildBuddyService/CancelExecutions > /dev/null
echo "Canceled BuildBuddy invocation $invocation." >&2
