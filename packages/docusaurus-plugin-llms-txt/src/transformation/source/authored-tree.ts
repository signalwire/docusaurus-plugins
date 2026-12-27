/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { defaultHandlers } from 'mdast-util-to-markdown';
import { toString } from 'mdast-util-to-string';

import { findHandler } from './jsx.js';
import { isElement, textNode } from './phrasing.js';

import type { ToMarkdownExtension } from './jsx.js';
import type { CompiledMdx } from './mdx-compiler.js';
import type { MdastNode, MdastRoot } from '../../types/index.js';

/** Node types the exporter handles without a serializer of the site. */
const KNOWN_TYPES = new Set([
  ...Object.keys(defaultHandlers),
  'comment',
  'delete',
  'footnoteDefinition',
  'footnoteReference',
  'mdxFlowExpression',
  'mdxJsxFlowElement',
  'mdxJsxTextElement',
  'mdxTextExpression',
  'mdxjsEsm',
  'table',
  'tableCell',
  'tableRow',
  'toml',
  'yaml',
]);

/** Parents of inline nodes. */
const LINE_PARENTS = new Set([
  'delete',
  'emphasis',
  'heading',
  'link',
  'linkReference',
  'paragraph',
  'strong',
  'tableCell',
]);

/** The JSX element a plugin asks for with `data.hName`. */
function elementOf(
  name: string,
  properties: Readonly<Record<string, unknown>>,
  children: MdastNode[],
  inline: boolean
): MdastNode {
  return {
    type: inline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement',
    name,
    attributes: Object.entries(properties)
      .map(([key, value]) => [
        key,
        Array.isArray(value) ? value.join(' ') : value,
      ])
      .filter(
        ([, value]) =>
          value === true || ['string', 'number'].includes(typeof value)
      )
      .map(([key, value]) => ({
        type: 'mdxJsxAttribute',
        name: key,
        value: value === true ? null : String(value),
      })),
    children,
  };
}

const unescapeHtml = (value: string): string =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

/** The file and URL suffix of `require('./logo.png').default + '#hash'`. */
function requiredFile(
  attribute: MdastNode | undefined
): { file: string; suffix: string } | undefined {
  const value = attribute?.value as MdastNode | undefined;
  const expression = value?.data?.estree?.body[0]?.expression;
  const [member, hash] =
    expression?.type === 'BinaryExpression'
      ? [expression.left, expression.right.value]
      : [expression, ''];
  const call = member?.type === 'MemberExpression' ? member.object : undefined;
  return call?.type === 'CallExpression' && call.callee.name === 'require'
    ? { file: String(call.arguments[0].value), suffix: String(hash) }
    : undefined;
}

/**
 * Docusaurus turns Markdown images and links to files into JSX that makes the
 * bundler pick up the file. Its nodes have no position, unlike written JSX.
 */
function assetNode(node: MdastNode): MdastNode | undefined {
  const attribute = (name: string): MdastNode | undefined =>
    (node.attributes as MdastNode[]).find((item) => item.name === name);
  const text = (name: string): string | null => {
    const value = attribute(name)?.value as unknown;
    return typeof value === 'string' ? unescapeHtml(value) : null;
  };
  const isImage = node.name === 'img';
  const required =
    isImage || node.name === 'a'
      ? requiredFile(attribute(isImage ? 'src' : 'href'))
      : undefined;
  return (
    required && {
      type: isImage ? 'image' : 'link',
      url: required.file,
      title: text('title'),
      ...(isImage
        ? { alt: text('alt') ?? '' }
        : { children: node.children ?? [] }),
      data: { requiredFile: required },
    }
  );
}

/**
 * Undo what Docusaurus's remark plugins change in a tree for the sake of
 * rendering it, so that component rules and the serializer see the page as it
 * was written. Admonitions become `<Admonition>` elements.
 */
export function authoredTree(
  { tree, text }: Pick<CompiledMdx, 'tree' | 'text'>,
  extensions: readonly unknown[]
): MdastRoot {
  const written = ({ position }: MdastNode): string =>
    position ? text.slice(position.start.offset, position.end.offset) : '';
  const isSerializable = (type: string): boolean =>
    KNOWN_TYPES.has(type) ||
    findHandler(extensions as ToMarkdownExtension[], type) !== undefined;

  function convertAll(parent: MdastNode): MdastNode[] {
    return (parent.children ?? []).flatMap((child) =>
      convert(child, LINE_PARENTS.has(parent.type))
    );
  }

  /** Directives that no plugin of the site gave a meaning. */
  const convertDirective = (node: MdastNode): MdastNode[] => {
    if (node.type === 'textDirective') {
      return [textNode(written(node))];
    }
    const line = (value: string): MdastNode => ({
      type: 'paragraph',
      children: [textNode(value)],
    });
    if (node.type === 'leafDirective') {
      return [line(written(node))];
    }
    const [opening = ''] = written(node).split('\n', 1);
    const label = node.children?.[0]?.data?.directiveLabel ? 1 : 0;
    return [
      line(opening.trim()),
      ...convertAll(node).slice(label),
      line(/^:+/.exec(opening)?.[0] ?? ':::'),
    ];
  };

  const convertAdmonition = (node: MdastNode): MdastNode => {
    const { title, ...properties } = node.data?.hProperties ?? {};
    const children = convertAll(node);
    const label =
      node.children?.[0]?.type === 'mdxAdmonitionTitle'
        ? children.shift()?.children
        : title && [textNode(String(title))];
    return {
      ...elementOf(
        'Admonition',
        {
          ...properties,
          title: label && toString({ type: 'root', children: label } as never),
        },
        children,
        false
      ),
      position: node.position,
      data: { admonitionTitle: label },
    };
  };

  function convert(node: MdastNode, inline: boolean): MdastNode[] {
    const { data = {} } = node;
    if (isElement(node)) {
      if (!node.position) {
        // The title is wrapped in a <header>.
        const [only] = node.children ?? [];
        if (node.name === 'header' && only?.type === 'heading') {
          return convert(only, inline);
        }
        const asset = assetNode(node);
        if (asset) {
          return [
            { ...asset, ...(asset.children && { children: convertAll(node) }) },
          ];
        }
      } else if (node.name === 'Details' || node.name === 'Head') {
        const name = /^<\s*(?<name>\w+)/.exec(written(node))?.groups?.name;
        return [
          { ...node, name: name ?? node.name, children: convertAll(node) },
        ];
      }
    }
    if (node.type === 'mermaidCodeBlock') {
      const { value } = data.hProperties;
      return [{ type: 'code', lang: 'mermaid', meta: null, value }];
    }
    if (data.hName === 'admonition') {
      return [convertAdmonition(node)];
    }
    const isDirective = node.type.endsWith('Directive');
    if (isDirective && !data.hName) {
      return convertDirective(node);
    }
    if (
      node.type === 'mdxAdmonitionTitle' ||
      (!isDirective && isSerializable(node.type))
    ) {
      const isCustom = !KNOWN_TYPES.has(node.type);
      return [
        {
          ...node,
          ...(node.children && { children: convertAll(node) }),
          ...(isCustom && inline && { data: { ...data, inline } }),
        },
      ];
    }
    if (data.hName) {
      const content = data.hChildren
        ? toString({ children: data.hChildren } as never)
        : node.value;
      return [
        elementOf(
          data.hName,
          data.hProperties ?? {},
          typeof content === 'string' ? [textNode(content)] : convertAll(node),
          inline
        ),
      ];
    }
    return typeof node.value === 'string'
      ? [textNode(node.value)]
      : convertAll(node);
  }

  return { ...tree, children: convertAll(tree) };
}
