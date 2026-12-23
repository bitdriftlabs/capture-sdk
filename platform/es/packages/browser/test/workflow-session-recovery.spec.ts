// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import 'fake-indexeddb/auto';
import { create } from '@bufbuild/protobuf';
import { initialize, WorkflowProto as W } from '../src/index.js';

function browserGlobals(): { pagehide(): void } {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const listeners = new Map<string, Set<() => void>>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage(local),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage(session),
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener: (name: string, listener: () => void) => {
        const callbacks = listeners.get(name) ?? new Set<() => void>();
        callbacks.add(listener);
        listeners.set(name, callbacks);
      },
      removeEventListener: (name: string, listener: () => void) => {
        listeners.get(name)?.delete(listener);
      },
      location: { origin: 'https://example.test' },
      opener: null,
      navigation: {
        currentEntry: { key: 'same-history-entry' },
        entries: () => [{ key: 'same-history-entry' }],
      },
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
    configurable: true,
  });
  return {
    pagehide: () => {
      for (const listener of listeners.get('pagehide') ?? []) listener();
    },
  };
}

function configuration(): W.WorkflowsConfiguration {
  const counter = create(W.Workflow_ActionSchema, {
    actionType: {
      case: 'actionEmitMetric',
      value: create(W.Workflow_Action_ActionEmitMetricSchema, {
        id: 'session-start',
        metricType: {
          case: 'counter',
          value: create(W.Workflow_Action_ActionEmitMetric_CounterSchema),
        },
        valueExtractorType: { case: 'fixed', value: 1 },
      }),
    },
  });
  return create(W.WorkflowsConfigurationSchema, {
    workflows: [
      create(W.WorkflowSchema, {
        id: 'session-start-recovery',
        execution: create(W.Workflow_ExecutionSchema, {
          executionType: {
            case: 'executionExclusive',
            value: create(W.Workflow_Execution_ExecutionExclusiveSchema),
          },
        }),
        states: [
          create(W.Workflow_StateSchema, {
            id: 'start',
            transitions: [
              create(W.Workflow_TransitionSchema, {
                targetStateId: 'ready',
                rule: create(W.Workflow_RuleSchema, {
                  ruleType: { case: 'onNewSession', value: true },
                }),
                actions: [counter],
              }),
            ],
          }),
          create(W.Workflow_StateSchema, { id: 'ready' }),
        ],
      }),
    ],
  });
}

it('WF-04A persists the on-new-session boundary across a proven reload', async () => {
  const browser = browserGlobals();
  const options = {
    appId: `session-workflow-${crypto.randomUUID()}`,
    endpoint: 'https://example.test',
    webSocketUrl: null,
    apiKey: 'test-key',
  };
  const first = await initialize(options);
  await first.configureWorkflows(configuration());
  await first.log('info', 'first-session-log');
  const originalSession = first.sessionId;
  const originalTab = first.tabId;
  const firstMetric = await first.claimMetric();
  expect(firstMetric).toMatchObject({
    name: 'session-start',
    value: 1,
    sessionId: originalSession,
  });
  await first.acknowledgeMetric(firstMetric!.id);
  await first.log('info', 'second-session-log');
  expect(await first.claimMetric()).toBeUndefined();

  browser.pagehide();
  await first.shutdown();
  const resumed = await initialize(options);
  expect(resumed.tabId).toBe(originalTab);
  expect(resumed.sessionId).toBe(originalSession);
  await resumed.log('info', 'after-reload');
  expect(await resumed.claimMetric()).toBeUndefined();

  const nextSession = resumed.startNewSession();
  expect(nextSession).not.toBe(originalSession);
  await resumed.log('info', 'next-session-log');
  expect(await resumed.claimMetric()).toMatchObject({
    name: 'session-start',
    value: 1,
    sessionId: nextSession,
  });
  await resumed.shutdown();
});
