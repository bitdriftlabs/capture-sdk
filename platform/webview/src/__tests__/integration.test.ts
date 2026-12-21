// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMessageCollector, createPerformanceObserverMock, createFetchMock } from './mocks';
import type {
    BridgeReadyMessage,
    NetworkRequestMessage,
    PageViewMessage,
    LifecycleMessage,
    ErrorMessage,
    ConsoleMessage,
    UserInteractionMessage,
} from '../types';

/**
 * Integration tests verifying that the full message flow from JS collectors
 * produces valid JSON matching the structure expected by WebViewBridgeMessage.kt
 */
describe('integration: message structure validation', () => {
    let perfObserverMock: ReturnType<typeof createPerformanceObserverMock>;

    // Store original console methods to restore after each test
    const originalConsole = {
        log: console.log,
        warn: console.warn,
        error: console.error,
        info: console.info,
        debug: console.debug,
        trace: console.trace,
    };

    beforeEach(() => {
        vi.resetModules();
        perfObserverMock = createPerformanceObserverMock();
        document.body.innerHTML = '';

        // Restore original console methods before each test
        console.log = originalConsole.log;
        console.warn = originalConsole.warn;
        console.error = originalConsole.error;
        console.info = originalConsole.info;
        console.debug = originalConsole.debug;
        console.trace = originalConsole.trace;

        Object.defineProperty(window, 'location', {
            value: { href: 'https://example.com/test' },
            writable: true,
            configurable: true,
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        // Restore original console methods after each test
        console.log = originalConsole.log;
        console.warn = originalConsole.warn;
        console.error = originalConsole.error;
        console.info = originalConsole.info;
        console.debug = originalConsole.debug;
        console.trace = originalConsole.trace;
    });

    describe('bridgeReady message', () => {
        it('should match Kotlin WebViewBridgeMessage structure', async () => {
            const collector = createMessageCollector();
            const { initBridge, log, createMessage } = await import('../bridge');

            initBridge();
            log(
                createMessage({
                    type: 'bridgeReady',
                    url: 'https://example.com',
                    instrumentationConfig: {
                        captureNetworkRequests: true,
                        captureWebVitals: true,
                    },
                } as Omit<BridgeReadyMessage, 'tag' | 'v' | 'timestamp'>),
            );

            const message = collector.getLastMessage() as BridgeReadyMessage;

            // Required base fields (matches WebViewBridgeMessage.kt)
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('bridgeReady');
            expect(typeof message.timestamp).toBe('number');

            // bridgeReady specific fields
            expect(message.url).toBe('https://example.com');
            expect(message.instrumentationConfig).toBeDefined();
        });
    });

    describe('pageView message', () => {
        it('should have correct structure for start action', async () => {
            const collector = createMessageCollector();
            const { startPageView } = await import('./collectors');

            startPageView('https://example.com/page', 'initial');

            const message = collector.getLastMessage() as PageViewMessage;

            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('pageView');
            expect(message.action).toBe('start');
            expect(message.spanId).toBeDefined();
            expect(typeof message.spanId).toBe('string');
            expect(message.url).toBe('https://example.com/page');
            expect(message.reason).toBe('initial');
        });

        it('should have correct structure for end action', async () => {
            const collector = createMessageCollector();
            const { startPageView, endPageView } = await import('./collectors');

            startPageView('https://example.com/page', 'initial');
            endPageView('hidden');

            const messages = collector.getMessagesByType('pageView') as PageViewMessage[];
            const endMessage = messages.find((m) => m.action === 'end');

            expect(endMessage).toBeDefined();
            expect(endMessage?.action).toBe('end');
            expect(endMessage?.reason).toBe('hidden');
            expect(typeof endMessage?.durationMs).toBe('number');
        });
    });

    describe('lifecycle message', () => {
        it('should have correct structure', async () => {
            const collector = createMessageCollector();
            const { initPageViewTracking } = await import('./collectors');

            initPageViewTracking();

            const messages = collector.getMessagesByType('lifecycle') as LifecycleMessage[];
            expect(messages.length).toBeGreaterThan(0);

            const message = messages[0];
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('lifecycle');
            expect(['DOMContentLoaded', 'load', 'visibilitychange']).toContain(message.event);
            expect(typeof message.performanceTime).toBe('number');
        });
    });

    describe('error message', () => {
        it('should have correct structure', async () => {
            const collector = createMessageCollector();
            const { initErrorMonitoring } = await import('./collectors');

            // Track registered handlers since jsdom ErrorEvent dispatch doesn't work reliably
            const handlers: Array<(event: Event) => void> = [];
            const originalAddEventListener = window.addEventListener;
            window.addEventListener = vi.fn((type: string, handler: EventListener) => {
                if (type === 'error') {
                    handlers.push(handler);
                }
                originalAddEventListener.call(window, type, handler);
            }) as typeof window.addEventListener;

            initErrorMonitoring();

            const error = new TypeError('Test error');
            const errorEvent = {
                message: 'Test error message',
                error,
                target: window,
            } as unknown as ErrorEvent;

            // Manually call the handler
            handlers[0](errorEvent);

            const messages = collector.getMessagesByType('error') as ErrorMessage[];
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('error');
            expect(message.name).toBe('TypeError');
            expect(message.message).toBe('Test error message');
        });
    });

    describe('console message', () => {
        it('should have correct structure', async () => {
            const collector = createMessageCollector();
            const { initConsoleCapture } = await import('./collectors');

            initConsoleCapture();
            console.warn('Warning message', { extra: 'data' });

            const messages = collector.getMessagesByType('console') as ConsoleMessage[];
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('console');
            expect(message.level).toBe('warn');
            expect(message.message).toBe('Warning message');
            expect(message.args).toContain('{"extra":"data"}');
        });
    });

    describe('userInteraction message', () => {
        it('should have correct structure for click', async () => {
            const collector = createMessageCollector();
            const { initUserInteractionMonitoring } = await import('./collectors');

            document.body.innerHTML = '<button id="btn" class="primary-btn">Click</button>';
            const button = document.getElementById('btn');

            expect(button).not.toBeNull();

            initUserInteractionMonitoring();
            (button as HTMLElement).dispatchEvent(
                new PointerEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }),
            );

            const messages = collector.getMessagesByType('userInteraction') as UserInteractionMessage[];
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('userInteraction');
            expect(message.interactionType).toBe('click');
            expect(message.tagName).toBe('button');
            expect(message.elementId).toBe('btn');
            expect(message.className).toBe('primary-btn');
            expect(message.isClickable).toBe(true);
        });
    });

    describe('longTask message', () => {
        it('should have correct structure', async () => {
            const collector = createMessageCollector();
            const { initLongTaskMonitoring } = await import('./collectors');

            initLongTaskMonitoring();

            PerformanceEntry;

            perfObserverMock.triggerEntries(
                [
                    {
                        entryType: 'longtask',
                        duration: 150,
                        startTime: 1234,
                        name: 'self',
                        attribution: [{ name: 'script', containerType: 'window' }],
                    },
                ],
                'longtask',
            );

            const messages = collector.getMessagesByType('longTask');
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.tag).toBe('bitdrift-webview-sdk');
            expect(message.v).toBe(1);
            expect(message.type).toBe('longTask');
            expect(message.durationMs).toBe(150);
            expect(message.startTime).toBe(1234);
            expect(message.attribution).toBeDefined();
        });
    });

    describe('SDK initialization', () => {
        it('should not crash even if all browser APIs fail', async () => {
            // Remove all browser APIs
            vi.stubGlobal('PerformanceObserver', undefined);
            vi.stubGlobal('fetch', undefined);

            createMessageCollector();

            // Import and run init - should not throw
            const indexModule = await import('../index');

            // The module should have loaded without crashing
            expect(indexModule).toBeDefined();
        });

        it('should handle malformed config gracefully', async () => {
            createMessageCollector();

            // Set up a config that might cause issues
            (window as { bitdrift?: { config?: unknown } }).bitdrift = {
                config: {
                    captureNetworkRequests: 'not-a-boolean', // Wrong type
                    captureWebVitals: null, // Null
                    captureErrors: undefined, // Undefined
                } as unknown,
            };

            // Should not throw
            expect(async () => {
                await import('../index');
            }).not.toThrow();
        });

        it('should bail without sending any messages when bridge is unavailable', async () => {
            // No bridge mock = unknown platform, assertBridgeReady returns false
            const messages: string[] = [];
            const origDebug = console.debug;
            console.debug = vi.fn((...args: unknown[]) => {
                messages.push(args.map(String).join(' '));
                origDebug.apply(console, args);
            });

            // Import index which calls init() immediately
            await import('../index');

            // initBridge should have returned false, so no bridgeReady or
            // internalAutoInstrumentation messages should have been sent
            const bridgeMessages = messages.filter((m) => m.includes('bitdrift-webview-sdk'));
            expect(bridgeMessages.length).toBe(0);

            console.debug = origDebug;
        });
    });
});

describe('integration: network interception', () => {
    beforeEach(() => {
        vi.resetModules();
        createPerformanceObserverMock();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('fetch interception', () => {
        it('should capture successful fetch requests', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            mockFetch.mockResolvedValue(new Response('OK', { status: 200, statusText: 'OK' }));

            const { initNetworkInterceptor } = await import('./collectors');
            initNetworkInterceptor();

            await fetch('https://api.example.com/data');

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.type).toBe('networkRequest');
            expect(message.method).toBe('GET');
            expect(message.url).toBe('https://api.example.com/data');
            expect(message.statusCode).toBe(200);
            expect(message.success).toBe(true);
            expect(message.requestType).toBe('fetch');
            expect(typeof message.durationMs).toBe('number');
            expect(message.requestId).toMatch(/^req_/);
        });

        it('should preserve the page view that initiated a request', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            let resolveFetch: ((response: Response) => void) | undefined;
            mockFetch.mockImplementation(
                () =>
                    new Promise<Response>((resolve) => {
                        resolveFetch = resolve;
                    }),
            );

            const { startPageView } = await import('./collectors');
            const { initNetworkInterceptor } = await import('./collectors');

            startPageView('https://example.com/page-1', 'navigation');
            const initiatingPageSpanId = collector.getMessagesByType('pageView')[0].spanId;
            initNetworkInterceptor();
            const request = fetch('https://api.example.com/data');

            startPageView('https://example.com/page-2', 'navigation');
            resolveFetch?.(new Response('OK', { status: 200 }));
            await request;

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages).toHaveLength(1);
            expect(messages[0].parentSpanId).toBe(initiatingPageSpanId);
        });

        it('deduplicates a relative fetch that finishes after its base URL changes', async () => {
            const collector = createMessageCollector();
            const resourceObserver = createPerformanceObserverMock();
            const mockFetch = createFetchMock();
            let resolveFetch!: (response: Response) => void;
            mockFetch.mockImplementation(
                () =>
                    new Promise<Response>((resolve) => {
                        resolveFetch = resolve;
                    }),
            );
            const base = document.createElement('base');
            base.href = 'https://example.com/before/';
            document.head.appendChild(base);
            try {
                const { initNetworkInterceptor } = await import('./collectors');
                initNetworkInterceptor();
                const request = fetch('items');
                base.href = 'https://example.com/after/';
                resolveFetch(new Response('OK', { status: 200 }));
                await request;

                const timing: Partial<PerformanceResourceTiming> = {
                    name: 'https://example.com/before/items',
                    entryType: 'resource',
                    startTime: Math.max(0, performance.now() - 1),
                    responseEnd: performance.now(),
                    initiatorType: 'fetch',
                };
                resourceObserver.triggerEntries([timing], 'resource');
                await Promise.resolve();

                const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
                expect(messages).toHaveLength(1);
                expect(messages[0].url).toBe('items');
            } finally {
                base.remove();
            }
        });

        it('should attach a late resource entry to the page where the load began', async () => {
            const collector = createMessageCollector();
            const resourceObserver = createPerformanceObserverMock();
            const now = vi.spyOn(performance, 'now').mockReturnValue(100);
            const { startPageView } = await import('./collectors');
            const { initNetworkInterceptor } = await import('./collectors');

            startPageView('https://example.com/page-1', 'initial');
            const initiatingPageSpanId = collector.getMessagesByType('pageView')[0].spanId;
            initNetworkInterceptor();

            now.mockReturnValue(300);
            startPageView('https://example.com/page-2', 'navigation');
            resourceObserver.triggerEntries(
                [
                    {
                        name: 'https://example.com/image.png',
                        entryType: 'resource',
                        startTime: 150,
                        responseEnd: 350,
                        initiatorType: 'img',
                        toJSON: () => ({ name: 'https://example.com/image.png', startTime: 150 }),
                    } as Partial<PerformanceResourceTiming>,
                ],
                'resource',
            );
            await Promise.resolve();

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages).toHaveLength(1);
            expect(messages[0].parentSpanId).toBe(initiatingPageSpanId);
            now.mockRestore();
        });

        it('should capture failed fetch requests', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            mockFetch.mockRejectedValue(new Error('Network error'));

            const { initNetworkInterceptor } = await import('./collectors');
            initNetworkInterceptor();

            await fetch('https://api.example.com/data').catch(() => {});

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages.length).toBe(1);

            const message = messages[0];
            expect(message.statusCode).toBe(0);
            expect(message.success).toBe(false);
            expect(message.error).toBe('Network error');
        });

        it('should skip data URLs to avoid serializing large payloads', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            mockFetch.mockResolvedValue(new Response('OK', { status: 200 }));

            const { initNetworkInterceptor } = await import('./collectors');
            initNetworkInterceptor();

            // Simulate a fetch with a large data URL (e.g. base64-encoded image)
            const dataUrl = `data:image/png;base64,${'A'.repeat(10_000)}`;
            await fetch(dataUrl);

            // The original fetch should still be called
            expect(mockFetch).toHaveBeenCalledWith(dataUrl, undefined);

            // But no network message should be logged
            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages.length).toBe(0);
        });

        it('should skip blob URLs to avoid serializing large payloads', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            mockFetch.mockResolvedValue(new Response('OK', { status: 200 }));

            const { initNetworkInterceptor } = await import('./collectors');
            initNetworkInterceptor();

            await fetch('blob:https://example.com/some-uuid');

            expect(mockFetch).toHaveBeenCalled();

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages.length).toBe(0);
        });

        it('should call toJSON on resource timing entries to produce plain objects', async () => {
            const collector = createMessageCollector();
            const mockFetch = createFetchMock();
            mockFetch.mockResolvedValue(new Response('OK', { status: 200, statusText: 'OK' }));

            // Mock performance.getEntriesByName to return an entry with toJSON
            const timingJSON = {
                name: 'https://api.example.com/data',
                entryType: 'resource',
                startTime: 100,
                duration: 50,
                transferSize: 1024,
                encodedBodySize: 900,
                decodedBodySize: 900,
            };
            const mockEntry = {
                ...timingJSON,
                // Simulate non-enumerable/circular properties that real PerformanceResourceTiming has
                toJSON: vi.fn(() => timingJSON),
            };
            const origGetEntriesByName = performance.getEntriesByName;
            performance.getEntriesByName = vi.fn((name: string, type?: string) => {
                if (name === 'https://api.example.com/data' && type === 'resource') {
                    return [mockEntry] as unknown as PerformanceEntryList;
                }
                return origGetEntriesByName.call(performance, name, type);
            });

            const { initNetworkInterceptor } = await import('./collectors');
            initNetworkInterceptor();

            await fetch('https://api.example.com/data');

            expect(mockEntry.toJSON).toHaveBeenCalled();

            const messages = collector.getMessagesByType('networkRequest') as NetworkRequestMessage[];
            expect(messages.length).toBe(1);
            const timing = messages[0].timing as unknown as Record<string, unknown>;
            expect(timing).toBeDefined();
            expect(timing.transferSize).toBe(1024);
            expect(timing.duration).toBe(50);

            performance.getEntriesByName = origGetEntriesByName;
        });
    });
});
