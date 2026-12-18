// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  DebugDataRequestSchema,
  DebugDataRequest_WorkflowDebugDataSchema,
  DebugDataRequest_WorkflowStateDebugDataSchema,
  DebugDataRequest_WorkflowTransitionDebugDataSchema,
  type DebugDataRequest,
  type DebugDataRequest_WorkflowTransitionDebugData as Transition,
} from './generated/bitdrift_public/protobuf/client/v1/api_pb.js';
import type { ServerStateChange } from './server-state.js';
import type { BrowserLog } from './types.js';
import { WorkflowEngine, type WorkflowDefinition } from './workflow.js';

import type { RegexEvaluation } from './browser-regex.js';

/** Runs the debugger's live graph without committing its workflow actions. */
export class WorkflowDebugger {
  private engine?: WorkflowEngine;
  private signature?: string;
  private needsBaseline = true;
  private timer?: ReturnType<typeof setInterval>;
  private readonly counts = new Map<
    string,
    Map<string, Map<number | 'timeout', Transition>>
  >();

  constructor(
    private readonly send: (debugData: DebugDataRequest) => boolean,
  ) {}

  start(
    definitions: WorkflowDefinition[],
    state: ReadonlyMap<string, string>,
  ): void {
    const signature = JSON.stringify(definitions);
    if (signature === this.signature) return;
    this.stop();
    if (!definitions.length) return;
    const engine = new WorkflowEngine(
      undefined,
      (workflowId, stateId, index, at) => {
        if (this.engine !== engine) return;
        let states = this.counts.get(workflowId);
        if (!states) this.counts.set(workflowId, (states = new Map()));
        let transitions = states.get(stateId);
        if (!transitions) states.set(stateId, (transitions = new Map()));
        const previous = transitions.get(index)?.transitionCount ?? 0n;
        transitions.set(
          index,
          create(DebugDataRequest_WorkflowTransitionDebugDataSchema, {
            transitionType:
              index === 'timeout'
                ? { case: 'timeoutTransition', value: true }
                : { case: 'transitionIndex', value: index },
            transitionCount: previous + 1n,
            lastTransitionTime: timestampFromMs(at),
          }),
        );
      },
    );
    engine.configure(definitions);
    for (const [key, value] of state) {
      const separator = key.indexOf(':');
      engine.setState(
        Number(key.slice(0, separator)),
        key.slice(separator + 1),
        value,
      );
    }
    this.engine = engine;
    this.signature = signature;
    this.publish();
    this.timer = setInterval(() => this.publish(), 1_000);
  }

  *evaluate(
    log: BrowserLog,
    nowMs: number,
    stateChange?: ServerStateChange,
  ): RegexEvaluation<void> {
    const engine = this.engine;
    if (!engine) return;
    if (stateChange)
      yield* engine.evaluateStateChange(
        stateChange.scope,
        stateChange.key,
        stateChange.value,
        log,
        nowMs,
      );
    else yield* engine.evaluateLog(log, nowMs);
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.engine = undefined;
    this.signature = undefined;
    this.needsBaseline = true;
    this.counts.clear();
  }

  private publish(): void {
    if (this.needsBaseline) {
      if (!this.send(create(DebugDataRequestSchema))) return;
      this.needsBaseline = false;
    }
    if (!this.counts.size) return;
    const workflowDebugData = Object.fromEntries(
      [...this.counts].map(([id, states]) => [
        id,
        create(DebugDataRequest_WorkflowDebugDataSchema, {
          states: Object.fromEntries(
            [...states].map(([state, transitions]) => [
              state,
              create(DebugDataRequest_WorkflowStateDebugDataSchema, {
                transitions: [...transitions.values()],
              }),
            ]),
          ),
        }),
      ]),
    );
    this.send(create(DebugDataRequestSchema, { workflowDebugData }));
  }
}
