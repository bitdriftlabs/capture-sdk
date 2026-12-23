// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

package io.bitdrift.capture

import io.bitdrift.capture.error.IErrorReporter
import io.bitdrift.capture.network.ICaptureNetwork
import io.bitdrift.capture.providers.Field
import io.bitdrift.capture.providers.session.SessionCallback
import io.bitdrift.capture.reports.IssueCallbackConfiguration

internal interface IBridge {
    fun createLogger(
        sdkDirectory: String,
        apiKey: String,
        targetDomain: String,
        initialSessionId: String?,
        inactivityTimeoutMilliseconds: Long,
        sessionCallback: SessionCallback?,
        timestampProvider: ITimestampProvider?,
        customFieldsProvider: ICustomFieldsProvider?,
        initialOotbFields: Array<Field>,
        resourceUtilizationTarget: IResourceUtilizationTarget,
        sessionReplayTarget: ISessionReplayTarget,
        eventsListenerTarget: IEventsListenerTarget,
        applicationId: String,
        applicationVersion: String,
        osVersion: String,
        manufacturer: String,
        model: String,
        appVersionCode: Long,
        osApiLevel: Int,
        architecture: String,
        network: ICaptureNetwork,
        preferences: IPreferences,
        errorReporter: IErrorReporter,
        startInSleepMode: Boolean,
        issueCallbackConfiguration: IssueCallbackConfiguration?,
        initialFields: Array<Field> = emptyArray(),
    ): Long

    fun writeLog(
        loggerId: Long,
        logType: Int,
        logLevel: Int,
        log: String,
        fieldKeys: Array<String>?,
        fieldValues: Array<String>?,
        matchingFieldKeys: Array<String>?,
        matchingFieldValues: Array<String>?,
        usePreviousProcessSessionId: Boolean,
        overrideOccurredAtUnixMilliseconds: Long,
    ) = CaptureJniLibrary.writeLog(
        loggerId,
        logType,
        logLevel,
        log,
        fieldKeys,
        fieldValues,
        matchingFieldKeys,
        matchingFieldValues,
        usePreviousProcessSessionId,
        overrideOccurredAtUnixMilliseconds,
    )
}
