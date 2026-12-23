// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

import { record } from '@rrweb/record';
import {
  EventType,
  IncrementalSource,
  NodeType,
  type eventWithTime,
  type styleSheetAddRule,
  type serializedNodeWithId,
} from '@rrweb/types';

import { sanitizeCss } from './replay-css.js';

export const mask = (value: string) => value.replace(/\S/g, '*');

export const REPLAY_BLOCK_SELECTOR =
  '[data-bitdrift-replay-block], [data-redacted], .rr-block, iframe, object, embed';

function isPrivate(node: Node | null): boolean {
  for (let current = node; current; ) {
    if (current instanceof Element && current.matches(REPLAY_BLOCK_SELECTOR))
      return true;
    current =
      current.parentNode ??
      (typeof ShadowRoot !== 'undefined' && current instanceof ShadowRoot
        ? current.host
        : null);
  }
  return false;
}

function isVisible(id: number): boolean {
  const node = record.mirror.getNode(id);
  return !!node && !isPrivate(node);
}

// Apply the same policy to initial DOM, inserted subtrees and later edits.
function layout(
  attributes: Record<string, unknown>,
  captureStyles: boolean,
  id: number,
) {
  const result: Record<string, string | null> = {};
  for (const key of [
    'width',
    'height',
    'colspan',
    'rowspan',
    'rr_width',
    'rr_height',
    'rr_scrollTop',
    'rr_scrollLeft',
  ]) {
    const value = attributes[key];
    if (value === null) result[key] = null;
    else if (
      value !== undefined &&
      /^-?\d+(\.\d+)?(px|%)?$/.test(String(value))
    )
      result[key] = String(value);
  }
  // Blocked nodes retain only their placeholder dimensions, never their classes.
  if (captureStyles && attributes.rr_width === undefined && isVisible(id)) {
    for (const key of ['class', 'id']) {
      const value = attributes[key];
      if (
        value === null ||
        (typeof value === 'string' && /^[\w\s:./-]+$/.test(value))
      )
        result[key] = value;
    }
    for (const key of ['style', '_cssText']) {
      let value = attributes[key];
      // rrweb may send a map of CSS property diffs. Serialize the current
      // declaration instead so all styles follow the same redaction policy.
      if (key === 'style' && value && typeof value === 'object') {
        const element = record.mirror.getNode(id);
        value =
          element instanceof Element ? element.getAttribute('style') : null;
      }
      if (value === null) result[key] = null;
      else if (typeof value === 'string') result[key] = sanitizeCss(value);
    }
  }
  return result;
}

function sanitizeText(value: string, id: number, captureStyles: boolean) {
  if (
    captureStyles &&
    isVisible(id) &&
    record.mirror.getNode(id)?.parentElement?.localName === 'style'
  )
    return sanitizeCss(value);
  return mask(value);
}

function sanitizeNode(
  node: serializedNodeWithId,
  captureStyles: boolean,
): serializedNodeWithId {
  switch (node.type) {
    case NodeType.Document:
      return {
        ...node,
        childNodes: node.childNodes.map((child) =>
          sanitizeNode(child, captureStyles),
        ),
      };
    case NodeType.Element:
      return {
        ...node,
        attributes: layout(node.attributes, captureStyles, node.id),
        childNodes: isVisible(node.id)
          ? node.childNodes.map((child) => sanitizeNode(child, captureStyles))
          : [],
      };
    case NodeType.DocumentType:
      return { ...node, publicId: '', systemId: '' };
    case NodeType.Text:
      return {
        ...node,
        textContent: sanitizeText(node.textContent, node.id, captureStyles),
      };
    default:
      return { ...node, textContent: '' };
  }
}

function sanitizeRule(rule: styleSheetAddRule) {
  return { ...rule, rule: sanitizeCss(rule.rule) };
}

export function createReplaySanitizer(captureStyles: boolean) {
  // Constructed stylesheets have no owner node. Remember the recorded adopters
  // before accepting later CSSOM changes addressed only by stylesheet ID.
  const styleOwners = new Map<number, Map<number, CSSStyleSheet | undefined>>();
  const hostStyles = new Map<number, Set<number>>();

  function adoptionRoot(node: Node | null): Document | ShadowRoot | null {
    if (
      node instanceof Document ||
      (typeof ShadowRoot !== 'undefined' && node instanceof ShadowRoot)
    )
      return node;
    return node instanceof Element ? node.shadowRoot : null;
  }

  function removeOwner(styleId: number, hostId: number) {
    const owners = styleOwners.get(styleId);
    owners?.delete(hostId);
    if (!owners?.size) styleOwners.delete(styleId);
    const styles = hostStyles.get(hostId);
    styles?.delete(styleId);
    if (!styles?.size) hostStyles.delete(hostId);
  }

  function visibleStyle(data: { id?: number; styleId?: number }): boolean {
    if (data.id !== undefined && data.id !== -1) return isVisible(data.id);
    const styleId = data.styleId;
    if (styleId === undefined) return false;
    const owners = styleOwners.get(styleId);
    if (!owners) return false;
    for (const [hostId, sheet] of owners) {
      const host = record.mirror.getNode(hostId);
      const sheets = adoptionRoot(host)?.adoptedStyleSheets;
      // rrweb omits empty adoption events. Check live membership when the
      // root is accessible, and keep recorded ownership for closed roots.
      if (!host?.isConnected || (sheet && sheets && !sheets.includes(sheet)))
        removeOwner(styleId, hostId);
    }
    return owners.size > 0 && [...owners.keys()].every(isVisible);
  }

  return function sanitize(event: eventWithTime): eventWithTime | undefined {
    switch (event.type) {
      case EventType.Meta:
        return { ...event, data: { ...event.data, href: 'about:blank' } };
      case EventType.FullSnapshot:
        styleOwners.clear();
        hostStyles.clear();
        return {
          ...event,
          data: {
            ...event.data,
            node: sanitizeNode(event.data.node, captureStyles),
          },
        };
      case EventType.DomContentLoaded:
      case EventType.Load:
        return event;
      case EventType.IncrementalSnapshot: {
        const data = event.data;
        switch (data.source) {
          case IncrementalSource.Mutation:
            return {
              ...event,
              data: {
                ...data,
                adds: data.adds
                  .filter((add) => isVisible(add.parentId))
                  .map((add) => ({
                    ...add,
                    node: sanitizeNode(add.node, captureStyles),
                  })),
                texts: data.texts
                  .filter((text) => isVisible(text.id))
                  .map((text) => ({
                    ...text,
                    value:
                      text.value &&
                      sanitizeText(text.value, text.id, captureStyles),
                  })),
                attributes: data.attributes
                  .filter((change) => isVisible(change.id))
                  .map((change) => ({
                    ...change,
                    attributes: layout(
                      change.attributes,
                      captureStyles,
                      change.id,
                    ),
                  })),
              },
            };
          case IncrementalSource.StyleSheetRule:
            if (!captureStyles || !visibleStyle(data)) return;
            return {
              ...event,
              data: {
                ...data,
                adds: data.adds?.map(sanitizeRule),
                replace: data.replace && sanitizeCss(data.replace),
                replaceSync: data.replaceSync && sanitizeCss(data.replaceSync),
              },
            };
          case IncrementalSource.StyleDeclaration:
            if (!captureStyles || !visibleStyle(data)) return;
            if (!data.set) return event;
            return {
              ...event,
              data: {
                ...data,
                set: {
                  ...data.set,
                  value: data.set.value && sanitizeCss(data.set.value),
                },
              },
            };
          case IncrementalSource.AdoptedStyleSheet:
            if (!captureStyles) return;
            for (const styleId of hostStyles.get(data.id) ?? [])
              removeOwner(styleId, data.id);
            const sheets = adoptionRoot(
              record.mirror.getNode(data.id),
            )?.adoptedStyleSheets;
            const styles = new Set(data.styleIds);
            if (styles.size) hostStyles.set(data.id, styles);
            data.styleIds.forEach((styleId, index) => {
              const owners =
                styleOwners.get(styleId) ??
                new Map<number, CSSStyleSheet | undefined>();
              owners.set(
                data.id,
                sheets?.length === data.styleIds.length
                  ? sheets[index]
                  : undefined,
              );
              styleOwners.set(styleId, owners);
            });
            if (!isVisible(data.id)) return;
            return {
              ...event,
              data: {
                ...data,
                styles: data.styles?.map((sheet) => ({
                  ...sheet,
                  rules: sheet.rules.map(sanitizeRule),
                })),
              },
            };
          case IncrementalSource.Input:
            if (!isVisible(data.id)) return;
            return { ...event, data: { ...data, text: mask(data.text) } };
          case IncrementalSource.MouseMove:
          case IncrementalSource.MouseInteraction:
          case IncrementalSource.TouchMove:
          case IncrementalSource.Drag:
          case IncrementalSource.Scroll:
          case IncrementalSource.ViewportResize:
          case IncrementalSource.MediaInteraction:
          case IncrementalSource.Selection:
            return event;
        }
      }
    }
    // Exclude fonts, plugins, arbitrary custom events and unknown sources.
  };
}
