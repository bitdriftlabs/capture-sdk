/// Operation mode of the logger. Sleep mode reduces SDK activity to a minimum.
enum SleepMode { enabled, disabled }

/// Information about how the previous app run ended.
class PreviousRunInfo {
  /// Whether the previous run ended in a fatal termination.
  final bool hasFatallyTerminated;

  /// Platform specific termination reason, when available.
  final String? terminationReason;

  const PreviousRunInfo({
    required this.hasFatallyTerminated,
    this.terminationReason,
  });

  factory PreviousRunInfo.fromMap(Map<String, dynamic> map) => PreviousRunInfo(
    hasFatallyTerminated: map['hasFatallyTerminated'] as bool? ?? false,
    terminationReason: map['terminationReason'] as String?,
  );

  @override
  String toString() =>
      'PreviousRunInfo(hasFatallyTerminated: $hasFatallyTerminated, '
      'terminationReason: $terminationReason)';
}

/// Session management strategy configuration options
class SessionConfiguration {
  /// Session ID to use when the SDK is first initialized
  final String? initialSessionId;

  /// Number of seconds of inactivity before a new session should be started
  final int? inactivityTimeout;

  /// Function invoked when the session ID rotates
  final Function(String)? onSessionIdChanged;

  const SessionConfiguration({this.initialSessionId, this.inactivityTimeout, this.onSessionIdChanged});

  const SessionConfiguration.empty() : initialSessionId = null, inactivityTimeout = null, onSessionIdChanged = null;
}
