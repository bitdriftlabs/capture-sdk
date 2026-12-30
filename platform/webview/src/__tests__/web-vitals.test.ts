// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { INPMetric, MetricType, TTFBMetric } from 'web-vitals';
import { createMessageCollector } from './mocks';

vi.mock('web-vitals', () => ({
    onLCP: vi.fn(),
    onCLS: vi.fn(),
    onINP: vi.fn(),
    onFCP: vi.fn(),
    onTTFB: vi.fn(),
}));

describe('web-vitals', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('attaches a delayed INP to the page containing its entry', async () => {
        const collector = createMessageCollector();
        const now = vi.spyOn(performance, 'now').mockReturnValue(100);
        const { startPageView, getCurrentPageSpanId } = await import('./collectors');
        const { initWebVitals } = await import('./collectors');
        const { onINP } = await import('web-vitals');

        startPageView('https://example.com/first', 'initial');
        const firstPageSpanId = getCurrentPageSpanId();
        initWebVitals();
        now.mockReturnValue(300);
        startPageView('https://example.com/second', 'navigation');

        const reportINP = vi.mocked(onINP).mock.calls[0][0];
        const metric = {
            id: 'inp-first',
            name: 'INP',
            navigationType: 'navigate',
            entries: [{ startTime: 150, toJSON: () => ({ startTime: 150 }) }],
        } as unknown as INPMetric;
        reportINP(metric);

        expect(collector.getMessagesByType('webVital')[0].parentSpanId).toBe(firstPageSpanId);
        now.mockRestore();
    });

    it('drops delayed INP entries from before restart and attributes new metrics to the new page', async () => {
        const { startInstrumentation } = await import('../../../es/packages/web-instrumentation/src/index.js');
        const { onINP } = await import('web-vitals');
        const now = vi.spyOn(performance, 'now').mockReturnValue(100);
        const config = { capturePageViews: true, captureWebVitals: true };
        const firstSink = vi.fn();
        const first = startInstrumentation(config, firstSink);
        const firstPageSpanId = first.getPageSpanId();
        first.stop();

        now.mockReturnValue(300);
        const secondSink = vi.fn();
        const second = startInstrumentation(config, secondSink);
        try {
            const secondPageSpanId = second.getPageSpanId();
            expect(secondPageSpanId).not.toBe(firstPageSpanId);
            expect(onINP).toHaveBeenCalledTimes(1);
            const reportINP = vi.mocked(onINP).mock.calls[0][0];
            const reportMetric = (id: string, entryTimes: number[]) =>
                reportINP({
                    id,
                    name: 'INP',
                    navigationType: 'navigate',
                    entries: entryTimes.map((startTime) => ({ startTime, toJSON: () => ({ startTime }) })),
                } as unknown as INPMetric);

            reportMetric('before-restart', [150]);
            reportMetric('mixed', [350, 150]);
            reportMetric('entryless', []);
            reportMetric('after-restart', [350]);

            const metrics = secondSink.mock.calls.map(([event]) => event).filter((event) => event.type === 'webVital');
            expect(metrics.map(({ metric, parentSpanId }) => [metric.id, parentSpanId])).toEqual([
                ['after-restart', secondPageSpanId],
            ]);
        } finally {
            second.stop();
        }
    });

    it('keeps entryless final metrics on the page where monitoring began', async () => {
        const collector = createMessageCollector();
        const { startPageView, getCurrentPageSpanId } = await import('./collectors');
        const { initWebVitals } = await import('./collectors');
        const { onINP } = await import('web-vitals');

        startPageView('https://example.com/first', 'initial');
        const firstPageSpanId = getCurrentPageSpanId();
        initWebVitals();
        startPageView('https://example.com/second', 'navigation');

        vi.mocked(onINP).mock.calls[0][0]({
            id: 'inp-empty',
            name: 'INP',
            navigationType: 'navigate',
            entries: [],
        } as unknown as INPMetric);

        expect(collector.getMessagesByType('webVital')[0].parentSpanId).toBe(firstPageSpanId);
    });

    it('applies the query allow-list to Web Vitals page and entry URLs', async () => {
        const { startInstrumentation } = await import('../../../es/packages/web-instrumentation/src/index.js');
        const { onTTFB } = await import('web-vitals');
        const oldUrl = window.location.href;
        const query = '?page=1&token=private#fragment';
        history.replaceState(null, '', `/page${query}`);
        const name = `${window.location.origin}/page${query}`;
        const url = `${window.location.origin}/resource${query}`;
        const sink = vi.fn();
        const collectors = startInstrumentation({ captureWebVitals: true }, sink, { captureQueryParameters: ['page'] });

        try {
            vi.mocked(onTTFB).mock.calls[0][0]({
                name: 'TTFB',
                id: 'ttfb-query',
                entries: [{ name, entryType: 'navigation', toJSON: () => ({ name, url }) }],
            } as unknown as TTFBMetric);

            expect(sink).toHaveBeenCalledWith(
                expect.objectContaining({
                    type: 'webVital',
                    url: `${window.location.origin}/page?page=1`,
                    metric: expect.objectContaining({
                        entries: [
                            {
                                name: `${window.location.origin}/page?page=1#fragment`,
                                url: `${window.location.origin}/resource?page=1#fragment`,
                            },
                        ],
                    }),
                }),
            );
        } finally {
            collectors.stop();
            history.replaceState(null, '', oldUrl);
        }
    });

    describe('makeCloneableMetric', () => {
        it.each([
            { policy: undefined, retainedQuery: '' },
            { policy: ['page'], retainedQuery: '?page=1' },
            { policy: true, retainedQuery: '?page=1&token=private' },
        ] as const)('applies the query policy to nested navigation reasons ($policy)', async ({
            policy,
            retainedQuery,
        }) => {
            const { makeCloneableMetric } = await import('./collectors');
            const query = '?page=1&token=private';
            const frame = {
                url: `https://example.com/frame${query}#fragment`,
                src: `/frame${query}#fragment`,
                children: [{ url: null, src: `/nested${query}`, children: null }],
            };
            const reasons = {
                url: `https://example.com/page${query}`,
                src: null,
                reasons: [{ reason: 'masked' }],
                children: [Object.create({ toJSON: () => frame })],
            };
            const metric = {
                name: 'TTFB',
                entries: [
                    {
                        entryType: 'navigation',
                        toJSON: () => ({
                            notRestoredReasons: Object.create({ toJSON: () => reasons }),
                        }),
                    },
                ],
            } as unknown as TTFBMetric;

            const [entry] = makeCloneableMetric(metric, policy).entries;
            expect(JSON.parse(JSON.stringify(entry)).notRestoredReasons).toEqual({
                url: `https://example.com/page${retainedQuery}`,
                src: null,
                reasons: [{ reason: 'masked' }],
                children: [
                    {
                        url: `https://example.com/frame${retainedQuery}#fragment`,
                        src: `/frame${retainedQuery}#fragment`,
                        children: [{ url: null, src: `/nested${retainedQuery}`, children: null }],
                    },
                ],
            });
            expect(reasons.url).toBe(`https://example.com/page${query}`);
            expect(frame.src).toBe(`/frame${query}#fragment`);
        });

        it('should call toJSON on each performance entry', async () => {
            const { makeCloneableMetric } = await import('./collectors');

            const toJSON1 = vi.fn(() => ({ name: 'entry1', entryType: 'paint', startTime: 100, duration: 0 }));
            const toJSON2 = vi.fn(() => ({ name: 'entry2', entryType: 'paint', startTime: 200, duration: 0 }));

            const metric = {
                name: 'FCP',
                value: 100,
                rating: 'good',
                delta: 100,
                id: 'v4-123',
                navigationType: 'navigate',
                entries: [
                    { name: 'entry1', entryType: 'paint', startTime: 100, duration: 0, toJSON: toJSON1 },
                    { name: 'entry2', entryType: 'paint', startTime: 200, duration: 0, toJSON: toJSON2 },
                ],
            } as unknown as MetricType;

            const result = makeCloneableMetric(metric);

            expect(toJSON1).toHaveBeenCalledOnce();
            expect(toJSON2).toHaveBeenCalledOnce();
            expect(result.entries).toEqual([
                { name: 'entry1', entryType: 'paint', startTime: 100, duration: 0 },
                { name: 'entry2', entryType: 'paint', startTime: 200, duration: 0 },
            ]);
        });

        it('should preserve all non-entries metric fields', async () => {
            const { makeCloneableMetric } = await import('./collectors');

            const metric = {
                name: 'LCP',
                value: 2500,
                rating: 'needs-improvement',
                delta: 2500,
                id: 'v4-456',
                navigationType: 'reload',
                entries: [],
            } as unknown as MetricType;

            const result = makeCloneableMetric(metric);

            expect(result.name).toBe('LCP');
            expect(result.value).toBe(2500);
            expect(result.rating).toBe('needs-improvement');
            expect(result.delta).toBe(2500);
            expect(result.id).toBe('v4-456');
            expect(result.navigationType).toBe('reload');
            expect(result.entries).toEqual([]);
        });

        it('should strip non-enumerable properties from entries', async () => {
            const { makeCloneableMetric } = await import('./collectors');

            // Simulate a PerformanceEntry with non-enumerable properties (like real browser entries)
            const entry = Object.create(null);
            Object.defineProperty(entry, 'name', { value: 'test', enumerable: true });
            Object.defineProperty(entry, 'startTime', { value: 50, enumerable: true });
            Object.defineProperty(entry, '_internal', { value: 'hidden', enumerable: false });
            entry.toJSON = () => ({ name: 'test', startTime: 50 });

            const metric = {
                name: 'CLS',
                value: 0.1,
                rating: 'good',
                delta: 0.1,
                id: 'v4-789',
                navigationType: 'navigate',
                entries: [entry],
            } as unknown as MetricType;

            const result = makeCloneableMetric(metric);

            expect(result.entries[0]).toEqual({ name: 'test', startTime: 50 });
            expect((result.entries[0] as unknown as Record<string, unknown>)._internal).toBeUndefined();
        });

        it('should produce a result that is safely JSON-serializable', async () => {
            const { makeCloneableMetric } = await import('./collectors');

            // Create an entry with a circular reference that toJSON resolves
            const entry = { name: 'resource', startTime: 10, duration: 5 } as Record<string, unknown>;
            entry.self = entry; // circular

            const metric = {
                name: 'TTFB',
                value: 300,
                rating: 'good',
                delta: 300,
                id: 'v4-abc',
                navigationType: 'navigate',
                entries: [entry],
            } as unknown as MetricType;

            // Without toJSON, the circular entry makes the whole metric non-serializable
            expect(() => JSON.stringify(metric)).toThrow();

            // Now add toJSON to resolve the circular reference (as real PerformanceEntry does)
            (entry as { toJSON: () => Record<string, unknown> }).toJSON = () => ({
                name: 'resource',
                startTime: 10,
                duration: 5,
            });

            const result = makeCloneableMetric(metric);

            // Should serialize without throwing (circular ref was resolved by toJSON)
            expect(() => JSON.stringify(result)).not.toThrow();
            const parsed = JSON.parse(JSON.stringify(result));
            expect(parsed.entries[0].name).toBe('resource');
        });
    });
});
