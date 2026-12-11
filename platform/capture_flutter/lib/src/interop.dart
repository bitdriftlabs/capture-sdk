// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'dart:async';

import 'package:flutter/services.dart';

// Maintains long-lived connections to the platform layer to perform callback
// tasks, like session update callbacks and command invocation
class Interop {
  // communication channel which will send session and command update events
  final MethodChannel _channel;

  // Function invoked when a dart error occurs without other recourse
  final Future<void> Function(String message, Object thrown, StackTrace stack)
  _errorHandler;

  // callback to invoke when a new session is started
  void Function(String)? _newSessionCallback;

  // long-lived future for session ID changes
  // ignore: unused_field
  late final Future _newSessionUpdateLoop;

  Interop(this._channel, this._errorHandler, this._newSessionCallback) {
    _newSessionUpdateLoop = _listenForSessionUpdate();
  }

  // set callback invoked when a new session is started
  void setSessionUpdateCallback(Function(String)? callback) {
    _newSessionCallback = callback;
  }

  Future _listenForSessionUpdate() async {
    while (true) {
      final sessionID = await _channel.invokeMethod<String>(
        'awaitSessionUpdate',
      );
      if (sessionID == null) {
        // a null return value indicates engine detachment
        break;
      }

      try {
        _newSessionCallback?.call(sessionID);
      } catch (err, stack) {
        _errorHandler("onSessionIdChanged error", err, stack);
        break;
      }
    }
  }
}
