// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/**
 * Manages tab, document, and activity-session identity. Uses browser navigation
 * and ownership signals to decide when to reuse an ID, rotates idle sessions,
 * and records confirmed opener relationships and same-tab succession.
 */

import { resolveInstallationId } from './storage.js';

type NavigationLike = {
  currentEntry?: { key: string };
  entries(): Array<{ key: string }>;
};
type SavedSession = {
  sessionId: string;
  tabId: string;
  commandOwnerId?: string;
  lastActivityMs: number;
  historyKeys: string[];
  handoffDocumentId?: string;
  previousSessionId?: string;
  parentSessionId?: string;
};

function navigation(): NavigationLike | undefined {
  return (window as Window & { navigation?: NavigationLike }).navigation;
}

export class TabSession {
  readonly documentId = crypto.randomUUID();
  readonly tabId: string;
  readonly commandOwnerId: string;
  private parent?: string;
  private predecessor?: string;
  private current: string;
  private lastActivityMs: number;
  private readonly channel?: BroadcastChannel;
  private readonly key: string;
  private readonly onSessionChanged?: (
    current: string,
    previous?: string,
  ) => void;
  private readonly onMessage = (event: MessageEvent) => {
    if (
      event.origin !== window.location.origin ||
      event.data?.type !== 'bitdrift-parent-request'
    )
      return;
    (event.source as Window | null)?.postMessage(
      { type: 'bitdrift-parent-response', sessionId: this.current },
      event.origin,
    );
  };
  private readonly onPageHide = () => this.persist(true);
  private readonly onPageShow = (event: PageTransitionEvent) => {
    this.activity();
    if (event?.persisted) this.persist();
  };

  private constructor(
    namespace: string,
    readonly installationId: string,
    saved: SavedSession | undefined,
    parentSessionId: string | undefined,
    private readonly timeoutMs: number | null,
    onSessionChanged?: (current: string, previous?: string) => void,
    initialSessionId?: string,
  ) {
    this.key = `bitdrift-session-${namespace}`;
    this.onSessionChanged = onSessionChanged;
    this.parent = saved?.parentSessionId ?? parentSessionId;
    this.tabId = saved?.tabId ?? crypto.randomUUID();
    this.commandOwnerId =
      saved?.commandOwnerId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        saved.commandOwnerId,
      )
        ? saved.commandOwnerId
        : crypto.randomUUID();
    this.current =
      saved?.sessionId ?? (initialSessionId || crypto.randomUUID());
    this.predecessor = saved?.previousSessionId;
    this.lastActivityMs = saved?.lastActivityMs ?? Date.now();
    if ('BroadcastChannel' in window) {
      this.channel = new BroadcastChannel(`bitdrift-session-${namespace}`);
      this.channel.onmessage = (event) => {
        if (
          event.data?.type === 'owner-check' &&
          event.data.tabId === this.tabId &&
          event.data.documentId !== this.documentId
        ) {
          this.channel?.postMessage({
            type: 'owner-present',
            tabId: this.tabId,
            documentId: this.documentId,
          });
        }
      };
    }
    window.addEventListener('message', this.onMessage);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);
    // A proven handoff represents navigation or reload activity. Reconcile an
    // already-expired session first, then start the new document's activity.
    this.activity();
    this.persist();
    if (!saved) onSessionChanged?.(this.current);
  }

  static async create(
    namespace: string,
    timeoutMs: number | null,
    onSessionChanged?: (current: string, previous?: string) => void,
    installation?: {
      namespaces: readonly [string, ...string[]];
      onDiagnostic?: (code: string, detail?: string) => void;
    },
    initialSessionId?: string,
  ): Promise<TabSession> {
    const key = `bitdrift-session-${namespace}`;
    let saved: SavedSession | undefined;
    try {
      const raw = sessionStorage.getItem(key);
      if (raw) saved = JSON.parse(raw) as SavedSession;
    } catch {
      /* A restricted origin starts a fresh session. */
    }

    // Session storage may be cloned into a child tab. A matching history key is
    // required, and a simultaneous owner vetoes reuse. This is deliberately
    // conservative when Navigation API is absent.
    const nav = navigation();
    const matchingHistory = Boolean(
      saved &&
      nav &&
      typeof saved.handoffDocumentId === 'string' &&
      saved.handoffDocumentId.length > 0 &&
      Array.isArray(saved.historyKeys) &&
      nav.entries().some((entry) => saved?.historyKeys.includes(entry.key)),
    );
    const occupied =
      matchingHistory && saved
        ? await TabSession.ownerPresent(namespace, saved.tabId)
        : false;
    if (saved && (!matchingHistory || occupied)) {
      const reason = occupied
        ? 'tab_owned'
        : !saved.handoffDocumentId
          ? 'missing_handoff'
          : !nav
            ? 'navigation_unavailable'
            : 'history_mismatch';
      installation?.onDiagnostic?.('session_restore_skipped', reason);
      saved = undefined;
    }
    const [parent, installationId] = await Promise.all([
      saved ? undefined : TabSession.requestParent(),
      resolveInstallationId(
        installation?.namespaces ?? [namespace],
        installation?.onDiagnostic,
      ),
    ]);
    return new TabSession(
      namespace,
      installationId,
      saved,
      parent,
      timeoutMs,
      onSessionChanged,
      initialSessionId,
    );
  }

  private static ownerPresent(
    namespace: string,
    tabId: string,
  ): Promise<boolean> {
    if (!('BroadcastChannel' in window)) return Promise.resolve(false);
    const channel = new BroadcastChannel(`bitdrift-session-${namespace}`);
    return new Promise((resolve) => {
      let occupied = false;
      const timer = window.setTimeout(() => {
        channel.close();
        resolve(occupied);
      }, 40);
      channel.onmessage = (event) => {
        if (
          event.data?.type === 'owner-present' &&
          event.data.tabId === tabId
        ) {
          occupied = true;
          window.clearTimeout(timer);
          channel.close();
          resolve(true);
        }
      };
      channel.postMessage({
        type: 'owner-check',
        tabId,
        documentId: crypto.randomUUID(),
      });
    });
  }

  private static requestParent(): Promise<string | undefined> {
    let opener: Window | null = null;
    try {
      opener = window.opener as Window | null;
    } catch {
      /* No accessible opener. */
    }
    if (!opener) return Promise.resolve(undefined);
    const parentWindow = opener;
    return new Promise((resolve) => {
      const receive = (event: MessageEvent) => {
        if (
          event.source !== parentWindow ||
          event.origin !== window.location.origin ||
          event.data?.type !== 'bitdrift-parent-response'
        )
          return;
        window.clearTimeout(timer);
        window.removeEventListener('message', receive);
        resolve(
          typeof event.data.sessionId === 'string'
            ? event.data.sessionId
            : undefined,
        );
      };
      const timer = window.setTimeout(() => {
        window.removeEventListener('message', receive);
        resolve(undefined);
      }, 40);
      window.addEventListener('message', receive);
      parentWindow.postMessage(
        { type: 'bitdrift-parent-request' },
        window.location.origin,
      );
    });
  }

  get sessionId(): string {
    this.rotateIfExpired();
    return this.current;
  }

  get previousSessionId(): string | undefined {
    return this.predecessor;
  }

  get parentSessionId(): string | undefined {
    return this.parent;
  }

  activity(nowMs = Date.now()): void {
    this.rotateIfExpired(nowMs);
    this.lastActivityMs = nowMs;
  }

  rotateIfExpired(nowMs = Date.now()): void {
    if (
      this.timeoutMs !== null &&
      nowMs - this.lastActivityMs >= this.timeoutMs
    )
      this.newSession(nowMs);
  }

  newSession(nowMs = Date.now(), requestedId?: string): string {
    const previous = this.current;
    this.current = requestedId || crypto.randomUUID();
    this.predecessor = previous;
    this.parent = undefined;
    this.lastActivityMs = nowMs;
    this.onSessionChanged?.(this.current, previous);
    return this.current;
  }

  private persist(handoff = false): void {
    try {
      const keys = new Set<string>();
      if (handoff) {
        const nav = navigation();
        const currentKey = nav?.currentEntry?.key;
        if (currentKey) keys.add(currentKey);
        for (const entry of nav?.entries().slice(-127) ?? [])
          keys.add(entry.key);
      }
      const value: SavedSession = {
        sessionId: this.current,
        tabId: this.tabId,
        commandOwnerId: this.commandOwnerId,
        lastActivityMs: this.lastActivityMs,
        historyKeys: [...keys],
        handoffDocumentId: handoff ? this.documentId : undefined,
        previousSessionId: this.predecessor,
        parentSessionId: this.parent,
      };
      sessionStorage.setItem(this.key, JSON.stringify(value));
    } catch {
      /* Best effort. */
    }
  }

  close(): void {
    window.removeEventListener('message', this.onMessage);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    this.channel?.close();
  }
}
