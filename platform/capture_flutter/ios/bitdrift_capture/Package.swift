// swift-tools-version: 5.9
// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import PackageDescription

let package = Package(
    name: "bitdrift_capture",
    platforms: [
        .iOS(.v15)
    ],
    products: [
        .library(name: "bitdrift-capture", targets: ["bitdrift_capture"])
    ],
    dependencies: [
        .package(name: "FlutterFramework", path: "../FlutterFramework"),
        .package(url: "https://github.com/bitdriftlabs/capture-ios.git", from: "0.53.0"),
    ],
    targets: [
        .target(
            name: "bitdrift_capture",
            dependencies: [
                .product(name: "FlutterFramework", package: "FlutterFramework"),
                .product(name: "Capture", package: "capture-ios"),
            ]
        ),
    ]
)
