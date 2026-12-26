/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { defaultHandlers } from 'mdast-util-to-markdown';
import remarkMdx from 'remark-mdx';
import { unified } from 'unified';

import type { MdastNode } from '../../types/index.js';
import type { Handle } from 'mdast-util-to-markdown';
import type { Processor } from 'unified';

export type HandlerMap = Record<string, Handle | undefined>;
export interface ToMarkdownExtension {
  handlers?: HandlerMap;
  extensions?: ToMarkdownExtension[];
}
export interface ToMarkdownData {
  toMarkdownExtensions?: ToMarkdownExtension[];
}

/** Find the handler that wins for a node type. */
export function findHandler(
  extensions: readonly ToMarkdownExtension[],
  name: string
): Handle | undefined {
  for (const extension of [...extensions].reverse()) {
    const handler =
      extension.handlers?.[name] ??
      findHandler(extension.extensions ?? [], name);
    if (handler) {
      return handler;
    }
  }
  return undefined;
}

/** Whether this node is JSX or an expression that stays as written. */
export const isKept = (node: MdastNode): boolean =>
  node.data?.keptAsWritten === true;

/** Mark a node as finished: it stays JSX in the Markdown. */
export const keep = (node: MdastNode): MdastNode => ({
  ...node,
  data: { ...node.data, keptAsWritten: true },
});

const withoutSpace = (text: string): string => text.replace(/\s+/g, '');

/** An expression with the indentation it has in the file, if that is known. */
export function expressionText(node: MdastNode, content: string): string {
  const parsed = `{${String(node.value)}}`;
  const { start, end } = node.position ?? {};
  const written = content.slice(start?.offset, end?.offset);
  if (withoutSpace(written) !== withoutSpace(parsed)) {
    return parsed;
  }
  const indent = new RegExp(`\\n[\\t ]{0,${(start?.column ?? 1) - 1}}`, 'g');
  return written.replace(indent, '\n');
}

/** Give values of several lines back the indentation MDX removes. */
export function writtenAttributes(node: MdastNode): MdastNode[] {
  const indent = (value: unknown): unknown =>
    typeof value === 'string' ? value.replace(/\n(?=.)/g, '\n  ') : value;
  return ((node.attributes ?? []) as MdastNode[]).map((attribute) => {
    if (attribute.type === 'mdxJsxExpressionAttribute') {
      return { ...attribute, value: indent(attribute.value) };
    }
    const value = attribute.value as MdastNode | string | null | undefined;
    return value !== null && typeof value === 'object'
      ? { ...attribute, value: { ...value, value: indent(value.value) } }
      : attribute;
  });
}

/** Headings and table cells are one line, and `|` ends a cell. */
function fitting(handler: Handle): Handle {
  const fitted: Handle = (node, parent, state, info) => {
    const value = handler(node, parent, state, info);
    const inCell = state.stack.includes('tableCell');
    if (!inCell && !state.stack.includes('headingAtx')) {
      return value;
    }
    const line = value.replace(/\s*\n\s*/g, ' ');
    // \uFDD0 stands for a backslash, see the serializer.
    return inCell ? line.replace(/(?<![\\\uFDD0])\|/g, '\\|') : line;
  };
  return Object.assign(fitted, { peek: (): string => '<' });
}

/**
 * Serializer extension for JSX that stays in the Markdown. Only the handlers
 * of `remark-mdx`: the rest of it escapes `{` and `<` in all prose.
 */
export function remarkKeptJsx(this: Processor): void {
  const mdx = unified()
    .use(remarkMdx, { quoteSmart: true, printWidth: 80 })
    .freeze()
    .data() as ToMarkdownData;
  const element = findHandler(
    mdx.toMarkdownExtensions ?? [],
    'mdxJsxFlowElement'
  );
  if (!element) {
    throw new Error('remark-mdx has no serializer for JSX');
  }
  const handlers: HandlerMap = {
    mdxJsxFlowElement: fitting(element),
    mdxJsxTextElement: fitting(element),
    html: fitting(defaultHandlers.html),
  };
  const data = this.data() as ToMarkdownData;
  (data.toMarkdownExtensions ??= []).push({ handlers });
}
