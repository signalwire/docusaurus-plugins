/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { toString } from 'mdast-util-to-string';

import type { MdastNode, MdxJsxElement } from '../../types/index.js';

const PHRASING_TYPES = new Set([
  'break',
  'delete',
  'emphasis',
  'footnoteReference',
  'image',
  'imageReference',
  'inlineCode',
  'inlineMath',
  'link',
  'linkReference',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'strong',
  'text',
  'textDirective',
]);

/** `data.inline` marks HTML like `</sub>` and nodes of the site's plugins. */
export const isPhrasing = (node: MdastNode): boolean =>
  PHRASING_TYPES.has(node.type) || node.data?.inline === true;

/** Whether this is a JSX element, `<Component>` or `<div>`. */
export const isElement = (node: MdastNode): node is MdxJsxElement =>
  node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement';

export const textNode = (value: string): MdastNode => ({ type: 'text', value });

/** Copy a tree that is shared, for steps that edit nodes. */
export const cloneNode = <T extends MdastNode>(node: T): T => ({
  ...node,
  ...(node.children && { children: node.children.map(cloneNode) }),
});

/** The text of a node on one line. */
export const nodeText = (node: MdastNode): string =>
  toString(node as never)
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Content for an inline node of the given type. Markdown cannot nest a mark in
 * itself: `<b>` in `**bold**` would become `****`.
 */
export function nestable(
  type: string,
  children: readonly MdastNode[]
): MdastNode[] {
  return children.flatMap((child) => {
    if (!child.children) {
      return [child];
    }
    const nested = nestable(type, child.children);
    return child.type === type ? nested : [{ ...child, children: nested }];
  });
}

export const strongNode = (children: MdastNode[]): MdastNode => ({
  type: 'strong',
  children: nestable('strong', children),
});

const isBlankText = (node: MdastNode | undefined): boolean =>
  node?.type === 'text' && String(node.value).trim() === '';

/**
 * Clean up a line of inline nodes after parts of it were replaced: join
 * neighbouring text, drop the double space a removed node leaves, and trim
 * the ends.
 */
export function tidyPhrasing(
  nodes: readonly MdastNode[],
  options: { trim?: boolean } = {}
): MdastNode[] {
  const result: MdastNode[] = [];
  for (const node of nodes) {
    const previous = result.at(-1);
    if (node.type === 'text' && previous?.type === 'text') {
      const before = String(previous.value);
      const value = String(node.value);
      let joined = before + value;
      if (/^[\t ]*\n/.test(value)) {
        joined = `${before.trimEnd()}\n${value.trimStart()}`;
      } else if (/\s$/.test(before)) {
        joined = before + value.replace(/^[\t ]+/, '');
      }
      result[result.length - 1] = textNode(joined);
    } else if (node.type === 'break' && previous?.type === 'text') {
      const value = String(previous.value).trimEnd();
      if (value === '') {
        result.pop();
      } else {
        result[result.length - 1] = { ...previous, value };
      }
      result.push(node);
    } else if (node.type === 'text' && previous?.type === 'break') {
      const value = String(node.value).trimStart();
      if (value !== '') {
        result.push({ ...node, value });
      }
    } else if (node.type !== 'text' || node.value !== '') {
      result.push(node);
    }
  }
  if (options.trim === false) {
    return result;
  }
  while (isBlankText(result[0]) || result[0]?.type === 'break') {
    result.shift();
  }
  while (isBlankText(result.at(-1)) || result.at(-1)?.type === 'break') {
    result.pop();
  }
  const first = result[0];
  if (first?.type === 'text') {
    result[0] = { ...first, value: String(first.value).trimStart() };
  }
  const last = result.at(-1);
  if (last?.type === 'text') {
    result[result.length - 1] = {
      ...last,
      value: String(last.value).trimEnd(),
    };
  }
  return result;
}

/** Two line breaks in a row, as in `<br/><br/>`, separate paragraphs. */
function splitAtDoubleBreaks(nodes: readonly MdastNode[]): MdastNode[][] {
  const lines: MdastNode[][] = [[]];
  nodes.forEach((node, index) => {
    if (node.type === 'break' && nodes[index + 1]?.type === 'break') {
      lines.push([]);
    } else if (node.type !== 'break' || nodes[index - 1]?.type !== 'break') {
      lines.at(-1)?.push(node);
    }
  });
  return lines.filter((line) => line.length > 0);
}

/** Block content: runs of inline nodes become paragraphs. */
export function toFlow(nodes: readonly MdastNode[]): MdastNode[] {
  const result: MdastNode[] = [];
  let line: MdastNode[] = [];
  const flush = (): void => {
    for (const children of splitAtDoubleBreaks(tidyPhrasing(line))) {
      result.push({ type: 'paragraph', children });
    }
    line = [];
  };
  for (const node of nodes) {
    if (isPhrasing(node)) {
      line.push(node);
    } else {
      flush();
      result.push(node);
    }
  }
  flush();
  return result;
}

/**
 * Inline content, for places that cannot hold blocks (headings, table cells,
 * link text). Blocks are flattened and joined with the separator.
 */
export function toPhrasing(
  nodes: readonly MdastNode[],
  separator: () => MdastNode = (): MdastNode => textNode(' ')
): MdastNode[] {
  const result: MdastNode[] = [];
  const block = (children: MdastNode[]): void => {
    if (children.length === 0) {
      return;
    }
    if (result.length > 0) {
      result.push(separator());
    }
    result.push(...children);
  };
  let inline = true;
  for (const node of nodes) {
    if (isPhrasing(node)) {
      if (!inline && !isBlankText(node)) {
        result.push(separator());
      }
      inline = inline || !isBlankText(node);
      if (inline) {
        result.push(node);
      }
      continue;
    }
    inline = false;
    switch (node.type) {
      case 'code':
        block([
          {
            type: 'inlineCode',
            value: String(node.value).replace(/\s*\n\s*/g, ' '),
          },
        ]);
        break;
      case 'list':
        (node.children ?? []).forEach((item, index) => {
          const marker = node.ordered
            ? `${Number(node.start ?? 1) + index}. `
            : '- ';
          block([
            textNode(marker),
            ...toPhrasing(item.children ?? [], separator),
          ]);
        });
        break;
      case 'mdxJsxFlowElement':
        block([
          {
            ...node,
            type: 'mdxJsxTextElement',
            children: toPhrasing(node.children ?? [], separator),
          },
        ]);
        break;
      case 'thematicBreak':
      case 'definition':
        break;
      case 'html':
        block([node]);
        break;
      default:
        block(
          node.children
            ? toPhrasing(node.children, separator)
            : [textNode(toString(node as never))]
        );
    }
  }
  return result;
}

/** Table cells hold one line, so line breaks become `<br />`. */
export function toCellContent(nodes: readonly MdastNode[]): MdastNode[] {
  const lineBreak = (): MdastNode => ({
    type: 'html',
    value: '<br />',
    data: { inline: true },
  });
  return tidyPhrasing(toPhrasing(tidyPhrasing(nodes), lineBreak)).map((node) =>
    node.type === 'break' ? lineBreak() : node
  );
}
