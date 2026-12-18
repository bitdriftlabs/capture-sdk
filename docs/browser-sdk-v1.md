# Capture Web v1 release plan

This plan records Web v1 scope by [SDK capability ID](sdk-coverage.md#capability-matrix). The SDK spec records platform support. The [Web capability evidence](../platform/es/tests/browser/capability-evidence.md) and [local verification notes](../platform/es/tests/browser/verification.md) record browser test results and gaps.

## Release gate

- Each **Required** capability must meet its acceptance check and have direct automated or manual verification.
- Resolve unverified Web v1 requirements before release. Record a durability or browser limitation as partial support in the spec when the capability contract allows that limitation.
- Include capability IDs in Web test names where practical and record verification under the same ID.

Deferred and inapplicable rows keep the original capability checks for reference. Required rows define the Web v1 gate.

## Capability scope and acceptance

| Capability | Web v1 scope | Acceptance check | Web verification |
| --- | --- | --- | --- |
| [INIT-01](sdk-coverage.md#init-01) | Required | Repeated start neither loses nor duplicates logs | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-01) |
| [INIT-02](sdk-coverage.md#init-02) | Required | Browser logs recorded before initialization retain their event time and order. | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-02) |
| [INIT-03](sdk-coverage.md#init-03) | Required | Options affect observed behavior | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-03) |
| [INIT-04](sdk-coverage.md#init-04) | Required | Pause, resume, and recover queued logs | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-04) |
| [INIT-05](sdk-coverage.md#init-05) | Required | Status/version reflect connection and SDK build | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-05) |
| [INIT-06](sdk-coverage.md#init-06) | Required | Public shutdown closes Web connection and prevents resume | [Evidence](../platform/es/tests/browser/capability-evidence.md#init-06) |
| [LOG-01](sdk-coverage.md#log-01) | Required | Each level and message queryable | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-01) |
| [LOG-02](sdk-coverage.md#log-02) | Required | Types/values survive upload | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-02) |
| [LOG-03](sdk-coverage.md#log-03) | Required | Override/removal obeys documented precedence | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-03) |
| [LOG-04](sdk-coverage.md#log-04) | Required | Provider changes appear on next log; failure does not drop the log | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-04) |
| [LOG-05](sdk-coverage.md#log-05) | Required | Metadata available in workflow targeting | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-05) |
| [LOG-06](sdk-coverage.md#log-06) | Required | Included/excluded logs follow active config | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-06) |
| [LOG-07](sdk-coverage.md#log-07) | Required | Transformed value is uploaded; original is not | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-07) |
| [LOG-08](sdk-coverage.md#log-08) | Required | Oversize input bounded and observable | [Evidence](../platform/es/tests/browser/capability-evidence.md#log-08) |
| [ID-01](sdk-coverage.md#id-01) | Required | Identity survives reload/restart where storage survives | [Evidence](../platform/es/tests/browser/capability-evidence.md#id-01) |
| [ID-02](sdk-coverage.md#id-02) | Required | Change reflected in handshake/query scope | [Evidence](../platform/es/tests/browser/capability-evidence.md#id-02) |
| [ID-03](sdk-coverage.md#id-03) | Required | Workflow can match exposure | [Evidence](../platform/es/tests/browser/capability-evidence.md#id-03) |
| [ID-04](sdk-coverage.md#id-04) | Deferred | A change to application state triggers one workflow transition | [Evidence](../platform/es/tests/browser/capability-evidence.md#id-04) |
| [ID-05](sdk-coverage.md#id-05) | Required | A server update changes a later log match, persists across proven reload, and clear removes it | [Evidence](../platform/es/tests/browser/capability-evidence.md#id-05) |
| [SESS-01](sdk-coverage.md#sess-01) | Required | URL resolves to the matching session | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-01) |
| [SESS-02](sdk-coverage.md#sess-02) | Required | Subsequent logs use new ID | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-02) |
| [SESS-03](sdk-coverage.md#sess-03) | Required | Logical-clock boundary rotates once | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-03) |
| [SESS-04](sdk-coverage.md#sess-04) | Required | Session stays fixed within proven tab continuity until explicit reset | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-04) |
| [SESS-05](sdk-coverage.md#sess-05) | Required | Callback identifies old/new session | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-05) |
| [SESS-06](sdk-coverage.md#sess-06) | Required | New tab differs; proven reload retains | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-06) |
| [SESS-07](sdk-coverage.md#sess-07) | Required | Parent only when proven, successor on rotation | [Evidence](../platform/es/tests/browser/capability-evidence.md#sess-07) |
| [BUF-01](sdk-coverage.md#buf-01) | Required | Offline log capturable after restart | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-01) |
| [BUF-02](sdk-coverage.md#buf-02) | Required | Buffer selection controls capture | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-02) |
| [BUF-03](sdk-coverage.md#buf-03) | Required | Captured history visible in session view | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-03) |
| [BUF-04](sdk-coverage.md#buf-04) | Required | Stops at count or session boundary | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-04) |
| [BUF-05](sdk-coverage.md#buf-05) | Required | Retry does not duplicate queryable logs | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-05) |
| [BUF-06](sdk-coverage.md#buf-06) | Required | Trigger in A includes committed B logs | [Evidence](../platform/es/tests/browser/capability-evidence.md#buf-06) |
| [WF-00](sdk-coverage.md#wf-00) | Required | Native-encoded configuration decodes; unsupported features reject | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-00) |
| [WF-01](sdk-coverage.md#wf-01) | Required | Config activates once, processes retained same-tab backlog, and survives reconnect | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-01) |
| [WF-02](sdk-coverage.md#wf-02) | Required | Rust/TS fixtures agree | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-02) |
| [WF-03](sdk-coverage.md#wf-03) | Required | Platform-specific regex syntax and actions agree with their engine | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-03) |
| [WF-04](sdk-coverage.md#wf-04) | Required | Feature flag transitions evaluate previous and new values correctly | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-04) |
| [WF-04A](sdk-coverage.md#wf-04a) | Required | Session transition occurs once and first-log fields/timestamp are available to actions and extractions | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-04a) |
| [WF-05](sdk-coverage.md#wf-05) | Required | Run counts and paths agree with Rust | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-05) |
| [WF-05A](sdk-coverage.md#wf-05a) | Required | Each transition fires only at its configured match count, including after recovery | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-05a) |
| [WF-06](sdk-coverage.md#wf-06) | Required | Logical-clock boundaries agree | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-06) |
| [WF-07](sdk-coverage.md#wf-07) | Required | Later action uses extracted value | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-07) |
| [WF-08](sdk-coverage.md#wf-08) | Required | Recursion bounded; output deduplicated | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-08) |
| [WF-09](sdk-coverage.md#wf-09) | Required | Reconfiguration follows Rust state rules | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-09) |
| [WF-10](sdk-coverage.md#wf-10) | Required | Restart neither drops nor duplicates effects | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-10) |
| [WF-11](sdk-coverage.md#wf-11) | Required | No silent partial evaluation | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-11) |
| [WF-12](sdk-coverage.md#wf-12) | Deferred | When implemented, a server debug control causes the browser SDK to upload bounded transition counts with stable IDs, and a retry yields one queryable effect | [Evidence](../platform/es/tests/browser/capability-evidence.md#wf-12) |
| [OUT-01](sdk-coverage.md#out-01) | Required | Count/histogram chart values reflect inputs and native duplicate-action rules | [Evidence](../platform/es/tests/browser/capability-evidence.md#out-01) |
| [OUT-02](sdk-coverage.md#out-02) | Required | Path/group values queryable | [Evidence](../platform/es/tests/browser/capability-evidence.md#out-02) |
| [OUT-03](sdk-coverage.md#out-03) | Required | Span/result and trace state queryable | [Evidence](../platform/es/tests/browser/capability-evidence.md#out-03) |
| [NET-01](sdk-coverage.md#net-01) | Required | Valid snapshot survives reload and ACK; invalid/storage-failed snapshot NACKs without mutation | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-01) |
| [NET-01A](sdk-coverage.md#net-01a) | Required | An applied key changes reconnection timing after an active socket disconnects, and a replacement snapshot resets the default | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-01a) |
| [NET-01B](sdk-coverage.md#net-01b) | Required | Requested buffer history uploads without intent negotiation and later matching logs stop at the configured count | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-01b) |
| [NET-02](sdk-coverage.md#net-02) | Required | Lost ACK does not double ingest | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-02) |
| [NET-03](sdk-coverage.md#net-03) | Required | Drop/delay honored; queue remains bounded | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-03) |
| [NET-04](sdk-coverage.md#net-04) | Required | Two tabs connect independently | [Evidence](../platform/es/tests/browser/capability-evidence.md#net-04) |
| [CMD-01](sdk-coverage.md#cmd-01) | Required | Exactly one result for accepted request | [Evidence](../platform/es/tests/browser/capability-evidence.md#cmd-01) |
| [CMD-02](sdk-coverage.md#cmd-02) | Required | Result/cancellation advances correct run | [Evidence](../platform/es/tests/browser/capability-evidence.md#cmd-02) |
| [CMD-03](sdk-coverage.md#cmd-03) | Deferred | Attachment retrievable if enabled | — |
| [CMD-04](sdk-coverage.md#cmd-04) | Not applicable | Web lacks native profiler APIs | [Evidence](../platform/es/tests/browser/capability-evidence.md#cmd-04) |
| [AUTO-01](sdk-coverage.md#auto-01) | Deferred | Event fields and ordering verified | — |
| [AUTO-02](sdk-coverage.md#auto-02) | Deferred | Timings and screen names queryable | — |
| [AUTO-03](sdk-coverage.md#auto-03) | Deferred | Requests/responses paired, sensitive fields excluded | — |
| [AUTO-04](sdk-coverage.md#auto-04) | Deferred | Method/status/duration queryable | — |
| [AUTO-05](sdk-coverage.md#auto-05) | Deferred | Custom field appears on matching event | — |
| [AUTO-06](sdk-coverage.md#auto-06) | Deferred | Downstream trace shares ID | — |
| [AUTO-07](sdk-coverage.md#auto-07) | Deferred | Tick emits one bounded resource event | — |
| [AUTO-10](sdk-coverage.md#auto-10) | Deferred | Available memory fields reflect measured process/device state | — |
| [AUTO-11](sdk-coverage.md#auto-11) | Deferred | Available battery fields reflect level and charging state | — |
| [AUTO-12](sdk-coverage.md#auto-12) | Deferred | Available disk fields reflect measured usage | — |
| [AUTO-13](sdk-coverage.md#auto-13) | Deferred | Power-save transition appears in subsequent snapshot | — |
| [AUTO-14](sdk-coverage.md#auto-14) | Not applicable | Android thread count matches process observation | — |
| [AUTO-15](sdk-coverage.md#auto-15) | Deferred | Frame/jank event correlates with a controlled slow frame | — |
| [AUTO-16](sdk-coverage.md#auto-16) | Deferred | A CPU load change yields a queryable signal | — |
| [AUTO-17](sdk-coverage.md#auto-17) | Deferred | Controlled pressure produces one attributable diagnostic | — |
| [AUTO-08](sdk-coverage.md#auto-08) | Deferred | Change event queryable | — |
| [AUTO-09](sdk-coverage.md#auto-09) | Deferred | Page attribution and URL fields correct | — |
| [ERR-01](sdk-coverage.md#err-01) | Not applicable | Fatal report queryable after next launch | — |
| [ERR-02](sdk-coverage.md#err-02) | Deferred | Explicit report queryable | [Evidence](../platform/es/tests/browser/capability-evidence.md#err-02) |
| [ERR-03](sdk-coverage.md#err-03) | Deferred | A controlled hang yields a report where the OS supports one | — |
| [ERR-06](sdk-coverage.md#err-06) | Deferred | Next initialization exposes the correct prior-run reason | — |
| [ERR-07](sdk-coverage.md#err-07) | Not applicable | Supported OS diagnostic contains its platform details | — |
| [ERR-04](sdk-coverage.md#err-04) | Deferred | Reports appear in Issues with stack and session attribution | [Evidence](../platform/es/tests/browser/capability-evidence.md#err-04) |
| [ERR-05](sdk-coverage.md#err-05) | Not applicable | Resolved frames shown where supported | — |
| [REPLAY-01](sdk-coverage.md#replay-01) | Deferred | Captured session has replay frames | [Evidence](../platform/es/tests/browser/capability-evidence.md#replay-01) |
| [REPLAY-02](sdk-coverage.md#replay-02) | Deferred | Sensitive content is absent in uploaded frame artifacts | [Evidence](../platform/es/tests/browser/capability-evidence.md#replay-02) |
| [REPLAY-03](sdk-coverage.md#replay-03) | Deferred | Screenshot artifact is attached to the correct command, with no sensitive regions | — |
| [REPLAY-04](sdk-coverage.md#replay-04) | Deferred | Framework surfaces appear in replay | [Evidence](../platform/es/tests/browser/capability-evidence.md#replay-04) |
| [DEV-01](sdk-coverage.md#dev-01) | Deferred | Code resolves to current identity | [Evidence](../platform/es/tests/browser/capability-evidence.md#dev-01) |
| [DEV-02](sdk-coverage.md#dev-02) | Required | Connection/storage/loss visible | [Evidence](../platform/es/tests/browser/capability-evidence.md#dev-02) |
| [DEV-03](sdk-coverage.md#dev-03) | Deferred | New matching logs from the targeted installation appear in the CLI | [Evidence](../platform/es/tests/browser/capability-evidence.md#dev-03) |
| [DIST-01](sdk-coverage.md#dist-01) | Required | Clean consumer install/build | [Evidence](../platform/es/tests/browser/capability-evidence.md#dist-01) |
| [DIST-02](sdk-coverage.md#dist-02) | Required | Published size and stress report | [Evidence](../platform/es/tests/browser/capability-evidence.md#dist-02) |
| [INT-01](sdk-coverage.md#int-01) | Required | Web app can be chosen, saved, reopened, and used to query its logs | [Evidence](../platform/es/tests/browser/capability-evidence.md#int-01) |
| [INT-02](sdk-coverage.md#int-02) | Required | Web-only target has no mobile automatic-event choices and accepts a generic matcher | [Evidence](../platform/es/tests/browser/capability-evidence.md#int-02) |
