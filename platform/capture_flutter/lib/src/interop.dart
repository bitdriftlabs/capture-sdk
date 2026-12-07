// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'dart:async';

import 'package:flutter/services.dart';

class Interop {
  Function(String)? _newSessionCallback;
  final MethodChannel _channel;
  Future? _newSessionUpdateLoop;

  Interop(this._channel, this._newSessionCallback) {
    _newSessionUpdateLoop = _listenForSessionUpdate();
  }

  void setCallback(Function(String)? newSessionCallback) {
    _newSessionCallback = newSessionCallback;
  }

  Future _listenForSessionUpdate() async {
    final sessionID = await _channel.invokeMethod<String>('awaitSessionUpdate');
    if (sessionID != null) {
      _newSessionCallback?.call(sessionID);
    }

    unawaited(_newSessionUpdateLoop);
    if (sessionID != null) { // terminate if detached
      _newSessionUpdateLoop = _listenForSessionUpdate();
    }
  }
}
