// capture-sdk - bitdrift's client SDK
// Copyright Bitdrift, Inc. All rights reserved.
//
// Use of this source code is governed by a source available license that can be found in the
// LICENSE file or at:
// https://polyformproject.org/wp-content/uploads/2020/06/PolyForm-Shield-1.0.0.txt

/** Browser version of the archived capture-es Electron wireframe recorder. */
enum ViewType {
  Label = 0,
  Button = 1,
  Input = 2,
  Image = 3,
  View = 4,
  Transparent = 10,
  WebView = 12,
}

type Rectangle = [ViewType, number, number, number, number];

const MAX_RECTANGLES = 800;
const MAX_VISITED_ELEMENTS = 2_000;

function viewType(element: Element, style: CSSStyleDeclaration): ViewType {
  const tag = element.tagName.toLowerCase();
  const role = element.getAttribute('role');
  if (
    role === 'heading' ||
    role === 'label' ||
    role === 'paragraph' ||
    /^(span|p|h[1-6]|label)$/.test(tag)
  )
    return ViewType.Label;
  if (role === 'image' || role === 'img' || /^(img|svg|picture)$/.test(tag))
    return ViewType.Image;
  if (role === 'button' || role === 'link' || /^(button|a)$/.test(tag))
    return ViewType.Button;
  if (/^(input|textarea|select)$/.test(tag)) return ViewType.Input;
  if (tag === 'iframe') return ViewType.WebView;
  const alpha = /,\s*([\d.]+)\)$/.exec(style.backgroundColor);
  if (
    style.backgroundColor.startsWith('rgba(') &&
    alpha &&
    Number(alpha[1]) > 0 &&
    Number(alpha[1]) < 1
  )
    return ViewType.Transparent;
  return ViewType.View;
}

interface ReplayNode {
  zIndex: number;
  rectangle?: Rectangle;
  children: ReplayNode[];
}

/** Captures rectangles and coarse element types from the part of the DOM reached in this slice. */
export function captureReplayFrame(
  target: Window,
  budgetMs: number,
): Uint8Array | undefined {
  const deadline = performance.now() + budgetMs;
  const hasTime = () => performance.now() < deadline;
  const { body } = target.document;
  const width = Math.min(32_767, Math.floor(target.innerWidth));
  const height = Math.min(32_767, Math.floor(target.innerHeight));
  if (!body || width < 1 || height < 1) return undefined;
  const root: ReplayNode = { zIndex: 0, children: [] };
  const stack: Array<{
    parent: ReplayNode;
    siblings: ArrayLike<Element>;
    index: number;
  }> = [{ parent: root, siblings: [body], index: 0 }];
  let visited = 0;
  let measured = 0;
  while (
    stack.length &&
    hasTime() &&
    visited < MAX_VISITED_ELEMENTS &&
    measured < MAX_RECTANGLES
  ) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.siblings.length) {
      stack.pop();
      continue;
    }
    const element = frame.siblings[frame.index++];
    visited++;
    if (
      element.getAttribute('aria-hidden') === 'true' ||
      element.hasAttribute('data-bitdrift-replay-block')
    )
      continue;
    const style = target.getComputedStyle(element);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    )
      continue;
    if (!hasTime()) break;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, Math.round(rect.left));
    const top = Math.max(0, Math.round(rect.top));
    const right = Math.min(width, Math.round(rect.right));
    const bottom = Math.min(height, Math.round(rect.bottom));
    const node: ReplayNode = {
      zIndex: Number.parseInt(style.zIndex, 10) || 0,
      children: [],
    };
    if (right > left && bottom > top) {
      node.rectangle = [
        viewType(element, style),
        left,
        top,
        right - left,
        bottom - top,
      ];
      measured++;
    }
    frame.parent.children.push(node);
    const tag = element.tagName.toLowerCase();
    if (tag !== 'svg' && tag !== 'iframe' && element.children.length)
      stack.push({ parent: node, siblings: element.children, index: 0 });
  }
  if (!measured) return undefined;

  const rectangles = new Map<string, Rectangle>();
  const paintOrder = [root];
  while (paintOrder.length) {
    const node = paintOrder.pop()!;
    if (node.rectangle) {
      const [type, x, y, w, h] = node.rectangle;
      const bounds = `${x}~${y}~${w}~${h}`;
      if (type !== ViewType.View)
        rectangles.delete(`${ViewType.View}~${bounds}`);
      rectangles.set(`${type}~${bounds}`, node.rectangle);
    }
    // Sort only siblings whose geometry was visited. Read each child's style once.
    node.children.sort((left, right) => left.zIndex - right.zIndex);
    for (let index = node.children.length - 1; index >= 0; index--)
      paintOrder.push(node.children[index]);
  }

  const frame = new Uint8Array((rectangles.size + 1) * 9);
  const view = new DataView(frame.buffer);
  let offset = 0;
  for (const [type, x, y, w, h] of [
    [ViewType.View, 0, 0, width, height] satisfies Rectangle,
    ...rectangles.values(),
  ]) {
    view.setUint8(offset, type | 0xf0);
    view.setInt16(offset + 1, x);
    view.setInt16(offset + 3, y);
    view.setInt16(offset + 5, w);
    view.setInt16(offset + 7, h);
    offset += 9;
  }
  return frame;
}

/** Pass this factory to sdk.registerReplayRecorder after opting in to replay. */
export function startWireframeReplay() {
  return {
    captureFrame: (budgetMs: number) => captureReplayFrame(window, budgetMs),
    stop() {
      // The SDK owns the timer. This recorder holds no resources between frames.
    },
  };
}
