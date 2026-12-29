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
  type attributeMutation,
  type eventWithTime,
  type styleSheetAddRule,
  type serializedNodeWithId,
} from '@rrweb/types';

import { sanitizeCss } from './replay-css.js';
import { safeCall } from './safe-call.js';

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

const mediaTags = new Set(['video', 'img', 'canvas']);

// Stripped sources lose their intrinsic size, and canvas bitmap dimensions
// can differ from the displayed size. CSS pixels exclude transforms, which
// replay applies separately.
function mediaSize(element: Element) {
  const css = getComputedStyle(element);
  const canvas = element.localName === 'canvas';
  const box: ResizeObserverBoxOptions =
    canvas || css.boxSizing === 'border-box' ? 'border-box' : 'content-box';
  // Hidden canvases can report auto dimensions. A redacted selector won't
  // hide the placeholder on its own.
  if (canvas && css.display === 'none')
    return { width: '0px', height: '0px', box, canvasDisplay: 'none' };
  let { width, height } = css;
  const pixels = /^\d+(?:\.\d+)?px$/;
  if (!pixels.test(width) || !pixels.test(height)) return;
  // Canvas placeholders must occupy the same outer box even when the page's
  // border and padding rules are omitted or their selectors are redacted.
  if (canvas && css.boxSizing !== 'border-box') {
    const sum = (...values: string[]) =>
      values.reduce((total, value) => total + (parseFloat(value) || 0), 0) +
      'px';
    width = sum(
      width,
      css.paddingLeft,
      css.paddingRight,
      css.borderLeftWidth,
      css.borderRightWidth,
    );
    height = sum(
      height,
      css.paddingTop,
      css.paddingBottom,
      css.borderTopWidth,
      css.borderBottomWidth,
    );
  }
  return {
    width,
    height,
    box,
    canvasDisplay: canvas ? css.display : undefined,
  };
}

function sanitizeRule(rule: styleSheetAddRule) {
  return { ...rule, rule: sanitizeCss(rule.rule) };
}

export function createReplaySanitizer(
  captureStyles: boolean,
  emit: (event: eventWithTime) => void,
) {
  const canvasAncestors = new WeakSet<Element>();
  const mediaSizes = new WeakMap<Element, ReturnType<typeof mediaSize>>();
  const observer =
    typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => safeCall(() => resized(entries)))
      : undefined;

  function measure(element: Element, snapshot = false) {
    const previous = mediaSizes.get(element);
    const size = safeCall(() => mediaSize(element));
    mediaSizes.set(element, size);
    // A padding change can resize the border box without resizing the content.
    if (snapshot || size?.box !== previous?.box)
      observer?.observe(element, { box: size?.box ?? 'content-box' });
    return size;
  }

  // Image loads, video metadata and responsive layout can resize media without DOM mutations.
  function resized(entries: ResizeObserverEntry[]) {
    const attributes: attributeMutation[] = [];
    for (const { target } of entries) {
      const id = record.mirror.getId(target);
      if (!target.isConnected || record.mirror.getNode(id) !== target) {
        observer?.unobserve(target);
        continue;
      }
      if (isPrivate(target)) continue;
      const previous = mediaSizes.get(target);
      const size = measure(target);
      if (
        !size ||
        (size.width === previous?.width &&
          size.height === previous.height &&
          size.canvasDisplay === previous.canvasDisplay)
      )
        continue;
      // Reuse the normal mutation sanitizer, including for inline CSS.
      attributes.push({
        id,
        attributes: { style: target.getAttribute('style') },
      });
    }
    if (attributes.length)
      emit({
        type: EventType.IncrementalSnapshot,
        timestamp: Date.now(),
        data: {
          source: IncrementalSource.Mutation,
          adds: [],
          removes: [],
          texts: [],
          attributes,
        },
      });
  }

  function sanitizeAttributes(
    id: number,
    attributes: Record<string, unknown>,
    tagName?: string,
  ) {
    const result = layout(attributes, captureStyles, id);
    const snapshot = tagName !== undefined;
    if (snapshot && !mediaTags.has(tagName)) return result;
    const selectorChanged = 'class' in attributes || 'id' in attributes;
    const remeasure = snapshot || selectorChanged || 'style' in attributes;
    if (captureStyles && !remeasure) return result;
    const element = record.mirror.getNode(id);
    if (!(element instanceof HTMLElement)) return result;
    if (snapshot) {
      if (attributes.rr_width !== undefined || isPrivate(element))
        return result;
      if (tagName === 'canvas') {
        for (
          let parent = element.parentElement;
          parent;
          parent = parent.parentElement
        )
          canvasAncestors.add(parent);
      }
    } else if (!mediaSizes.has(element)) return result;
    // Class and ID changes can switch display modes without a resize. Rebuild
    // the entire inline declaration so obsolete replay overrides disappear.
    if (
      captureStyles &&
      !snapshot &&
      selectorChanged &&
      !('style' in attributes)
    ) {
      const style = element.getAttribute('style');
      result.style = style === null ? null : sanitizeCss(style);
    }
    const size = remeasure
      ? measure(element, snapshot)
      : mediaSizes.get(element);
    if (!size) return result;
    // An inline canvas renders as fallback text in rrweb's script-free
    // iframe. Preserve its flow even when a selector is redacted.
    const display =
      size.canvasDisplay === 'inline' ? 'inline-block' : size.canvasDisplay;
    if (!captureStyles) {
      result.width = size.width.slice(0, -2);
      result.height = size.height.slice(0, -2);
      // Canvas attributes alone don't size fallback content in the sandbox.
      // Generate only geometry, never copy page CSS when styles are disabled.
      if (size.canvasDisplay !== undefined) {
        const flow =
          display === 'block' || display === 'none' ? display : 'inline-block';
        result.style = `display:${flow};width:${size.width};height:${size.height}`;
      }
    } else {
      // The measured size already includes flex layout. Use it as the basis
      // without growing or shrinking the media a second time in replay.
      result.style =
        (result.style ? result.style + ';' : '') +
        `width:${size.width}!important;height:${size.height}!important;flex:none!important`;
      if (size.canvasDisplay !== undefined) {
        result.style += ';box-sizing:border-box!important';
        if (
          display === 'block' ||
          display === 'inline-block' ||
          display === 'none'
        )
          result.style += `;display:${display}!important`;
      }
    }
    return result;
  }

  function sanitizeChanges(changes: attributeMutation[]) {
    if (!changes.length) return [];
    const updates: attributeMutation[] = [];
    const descendants = new Set<HTMLCanvasElement>();
    for (const change of changes) {
      const element = record.mirror.getNode(change.id);
      if (!(element instanceof Element) || isPrivate(element)) continue;
      updates.push({
        ...change,
        attributes: sanitizeAttributes(change.id, change.attributes),
      });
      // A parent selector can switch display modes without resizing the
      // canvas. Only search subtrees known to contain recorded canvases.
      if (canvasAncestors.has(element))
        for (const canvas of element.querySelectorAll('canvas'))
          descendants.add(canvas);
    }
    for (const canvas of descendants) {
      if (!mediaSizes.has(canvas) || !canvas.isConnected || isPrivate(canvas))
        continue;
      const id = record.mirror.getId(canvas);
      if (record.mirror.getNode(id) !== canvas) continue;
      const before = mediaSizes.get(canvas);
      const attributes = sanitizeAttributes(id, {
        style: canvas.getAttribute('style'),
      });
      const after = mediaSizes.get(canvas);
      if (
        before?.canvasDisplay !== after?.canvasDisplay ||
        before?.width !== after?.width ||
        before?.height !== after?.height
      )
        updates.push({ id, attributes });
    }
    return updates;
  }

  function sanitizeNode(node: serializedNodeWithId): serializedNodeWithId {
    switch (node.type) {
      case NodeType.Document:
        return {
          ...node,
          childNodes: node.childNodes.map(sanitizeNode),
        };
      case NodeType.Element:
        return {
          ...node,
          attributes: sanitizeAttributes(
            node.id,
            node.attributes,
            node.tagName,
          ),
          childNodes: isVisible(node.id)
            ? node.childNodes.map(sanitizeNode)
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

  function sanitize(event: eventWithTime): eventWithTime | undefined {
    switch (event.type) {
      case EventType.Meta:
        return { ...event, data: { ...event.data, href: 'about:blank' } };
      case EventType.FullSnapshot:
        observer?.disconnect();
        styleOwners.clear();
        hostStyles.clear();
        return {
          ...event,
          data: {
            ...event.data,
            node: sanitizeNode(event.data.node),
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
                    node: sanitizeNode(add.node),
                  })),
                texts: data.texts
                  .filter((text) => isVisible(text.id))
                  .map((text) => ({
                    ...text,
                    value:
                      text.value &&
                      sanitizeText(text.value, text.id, captureStyles),
                  })),
                attributes: sanitizeChanges(data.attributes),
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
  }

  return { sanitize, disconnect: () => observer?.disconnect() };
}
