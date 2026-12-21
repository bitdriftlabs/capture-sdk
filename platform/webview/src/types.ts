// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import type * as Shared from '../../es/packages/web-instrumentation/src/types.js';

export type Serializable =
    | string
    | number
    | boolean
    | bigint
    | null
    | undefined
    | Serializable[]
    | { [key: string]: Serializable };
export type SerializableLogFields = { [key: string]: Serializable };

type WebViewInstrumentationConfig = Exclude<Exclude<typeof window.bitdrift, undefined>['config'], undefined>;

/**
 * Message types sent from JS to native bridge
 */
export type MessageType =
    | 'customLog'
    | 'bridgeReady'
    | 'webVital'
    | 'networkRequest'
    | 'navigation'
    | 'pageView'
    | 'lifecycle'
    | 'error'
    | 'longTask'
    | 'resourceError'
    | 'console'
    | 'promiseRejection'
    | 'userInteraction'
    | 'internalAutoInstrumentation';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'trace' | 'critical';

/**
 * Base interface for all bridge messages
 */
export interface BridgeMessage {
    tag: 'bitdrift-webview-sdk';
    /** Protocol version for forward compatibility */
    v: 1;
    /** Message type discriminator */
    type: MessageType;
    /** Timestamp when the event occurred (ms since epoch) */
    timestamp: number;
    /** Page view span that was active when this event was emitted. */
    parentSpanId?: string;
}

export interface InternalAutoInstrumentationMessage extends BridgeMessage {
    type: 'internalAutoInstrumentation';
    event: keyof WebViewInstrumentationConfig;
}

export interface CustomLogMessage extends BridgeMessage {
    type: 'customLog';
    level: LogLevel;
    message: string;
    fields?: SerializableLogFields;
}

/**
 * Sent immediately when the bridge is initialized
 */
export interface BridgeReadyMessage extends BridgeMessage {
    type: 'bridgeReady';
    /** URL of the page being loaded */
    url: string;
    instrumentationConfig: WebViewInstrumentationConfig | undefined;
}

type WithEnvelope<T extends Shared.InstrumentationEvent> = T & Omit<BridgeMessage, 'type'>;

export type WebVitalMessage = WithEnvelope<Shared.WebVitalMessage>;
export type NetworkRequestMessage = WithEnvelope<Shared.NetworkRequestMessage>;
export type NavigationMessage = WithEnvelope<Shared.NavigationMessage>;
export type PageViewMessage = WithEnvelope<Shared.PageViewMessage>;
export type LifecycleMessage = WithEnvelope<Shared.LifecycleMessage>;
export type ErrorMessage = WithEnvelope<Shared.ErrorMessage>;
export type LongTaskMessage = WithEnvelope<Shared.LongTaskMessage>;
export type ResourceErrorMessage = WithEnvelope<Shared.ResourceErrorMessage>;
export type ConsoleMessage = WithEnvelope<Shared.ConsoleMessage>;
export type PromiseRejectionMessage = WithEnvelope<Shared.PromiseRejectionMessage>;
export type UserInteractionMessage = WithEnvelope<Shared.UserInteractionMessage>;

/**
 * Union type of all possible messages
 */
export type AnyBridgeMessage =
    | CustomLogMessage
    | BridgeReadyMessage
    | WebVitalMessage
    | NetworkRequestMessage
    | NavigationMessage
    | PageViewMessage
    | LifecycleMessage
    | ErrorMessage
    | LongTaskMessage
    | ResourceErrorMessage
    | ConsoleMessage
    | PromiseRejectionMessage
    | UserInteractionMessage
    | InternalAutoInstrumentationMessage;

export type AnyBridgeMessageMap = {
    [K in AnyBridgeMessage as K['type']]: K;
};
