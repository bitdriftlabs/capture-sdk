import 'package:bitdrift_capture/bitdrift_capture.dart';
import 'package:flutter/material.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await Capture.start(apiKey: const String.fromEnvironment('BITDRIFT_API_KEY'));
  runApp(
    MaterialApp(
      home: Scaffold(
        body: Center(
          child: ElevatedButton(
            onPressed: () => Capture.logInfo('Button tapped'),
            child: const Text('Log an event'),
          ),
        ),
      ),
    ),
  );
}
