/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { toString } from 'mdast-util-to-string';

import { isKept } from './jsx';
import {
  nestable,
  strongNode,
  textNode,
  tidyPhrasing,
  toCellContent,
  toFlow,
  toPhrasing,
} from './phrasing';
import { isMdxElement } from '../../visibility/ast';

import type { MdastNode, SourceContext } from '../../types';

/** Elements that only carry layout or styling: keep what is inside. */
const TRANSPARENT = new Set(
  (
    'abbr address article aside bdi bdo big center cite data dfn div fieldset ' +
    'figcaption figure font footer form header hgroup ins label legend main ' +
    'mark nav p picture q ruby search section small span sub sup time u'
  ).split(' ')
);

/** Elements without readable content. */
const REMOVED = new Set(
  (
    'area base button canvas col colgroup head input link map meta noscript ' +
    'object option param progress script select source style svg template ' +
    'textarea title track wbr'
  ).split(' ')
);

const EMBEDS: ReadonlyMap<string, string> = new Map([
  ['audio', 'Audio'],
  ['embed', 'Embedded content'],
  ['iframe', 'Embedded content'],
  ['video', 'Video'],
]);

function textAttribute(
  attributes: Record<string, unknown>,
  name: string
): string | undefined {
  const value = attributes[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Child elements with one of these names, looking through the paragraphs MDX
 * puts around consecutive one-line elements.
 */
function childElements(node: MdastNode, names: readonly string[]): MdastNode[] {
  return (node.children ?? []).flatMap((child) => {
    if (child.type === 'paragraph') {
      return childElements(child, names);
    }
    return isMdxElement(child as never) && names.includes(String(child.name))
      ? [child]
      : [];
  });
}

async function convertTable(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const rowsOf = (parent: MdastNode): MdastNode[] =>
    childElements(parent, ['thead', 'tbody', 'tfoot', 'tr']).flatMap((child) =>
      child.name === 'tr' ? [child] : rowsOf(child)
    );
  const rows: MdastNode[][] = [];
  for (const row of rowsOf(node)) {
    const cells: MdastNode[] = [];
    for (const cell of childElements(row, ['th', 'td'])) {
      cells.push({
        type: 'tableCell',
        children: toCellContent(await ctx.children(cell)),
      });
      const span = Number(ctx.attributes(cell).colSpan ?? 1);
      for (let extra = 1; extra < Math.min(span, 50); extra += 1) {
        cells.push({ type: 'tableCell', children: [] });
      }
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  const caption: MdastNode[] = [];
  for (const element of childElements(node, ['caption'])) {
    caption.push(...toFlow(await ctx.children(element)));
  }
  return rows.length === 0
    ? caption
    : [
        ...caption,
        {
          type: 'table',
          align: [],
          children: rows.map((children) => ({ type: 'tableRow', children })),
        },
      ];
}

async function convertList(
  node: MdastNode,
  ordered: boolean,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const children: MdastNode[] = [];
  for (const item of childElements(node, ['li'])) {
    children.push({
      type: 'listItem',
      spread: false,
      children: toFlow(await ctx.children(item)),
    });
  }
  const start = Number(ctx.attributes(node).start ?? 1);
  return children.length > 0
    ? [
        {
          type: 'list',
          ordered,
          start: ordered && Number.isInteger(start) ? start : null,
          spread: false,
          children,
        },
      ]
    : [];
}

/** Text for code, where a component that stays is part of the code. */
const codeText = (nodes: readonly MdastNode[], ctx: SourceContext): string =>
  nodes
    .map((node) =>
      isKept(node) ? ctx.toMarkdown(node) : toString(node as never)
    )
    .join('');

async function convertPre(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const [code] = childElements(node, ['code']);
  const className = String(
    ctx.attributes(code ?? node).className ??
      ctx.attributes(code ?? node).class ??
      ''
  );
  // Read expression values directly: `ctx.children` folds line breaks.
  const value = codeText(
    await ctx.children({ ...(code ?? node), preformatted: true }),
    ctx
  );
  return [
    {
      type: 'code',
      lang: /\blanguage-(?<lang>\S+)/.exec(className)?.groups?.lang ?? null,
      meta: null,
      value: value.replace(/^\n|\n$/g, ''),
    },
  ];
}

async function convertDetails(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const [summary] = childElements(node, ['summary']);
  const label = summary
    ? tidyPhrasing(toPhrasing(await ctx.children(summary)))
    : [];
  const body = await ctx.children(node);
  return [
    ...(label.length > 0
      ? [{ type: 'paragraph', children: [strongNode(label)] }]
      : []),
    ...toFlow(body),
  ];
}

/**
 * Convert an intrinsic HTML element written as JSX. Returns undefined for
 * names that are not HTML elements.
 */
export async function convertHtmlElement(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[] | undefined> {
  const name = String(node.name);
  const inlineChildren = async (): Promise<MdastNode[]> =>
    tidyPhrasing(toPhrasing(await ctx.children(node)), {
      trim: node.type === 'mdxJsxFlowElement',
    });
  const wrap = async (type: string): Promise<MdastNode[]> => {
    const children = await inlineChildren();
    return children.length > 0
      ? [{ type, children: nestable(type, children) }]
      : [];
  };

  if (TRANSPARENT.has(name)) {
    return ctx.children(node);
  }
  // A summary is rendered by its <details>.
  if (REMOVED.has(name) || name === 'summary') {
    return [];
  }
  const embed = EMBEDS.get(name);
  if (embed) {
    const attributes = ctx.attributes(node);
    const [source] = childElements(node, ['source']);
    const url =
      textAttribute(attributes, 'src') ??
      (source ? textAttribute(ctx.attributes(source), 'src') : undefined);
    const label =
      textAttribute(attributes, 'title') ??
      textAttribute(attributes, 'aria-label') ??
      embed;
    return url ? [{ type: 'link', url, children: [textNode(label)] }] : [];
  }
  const heading = /^h(?<depth>[1-6])$/.exec(name)?.groups?.depth;
  if (heading) {
    const children = await inlineChildren();
    return children.length > 0
      ? [{ type: 'heading', depth: Number(heading), children }]
      : [];
  }

  switch (name) {
    case 'a': {
      const url = textAttribute(ctx.attributes(node), 'href');
      const children = await inlineChildren();
      return url && children.length > 0
        ? [{ type: 'link', url, title: null, children }]
        : children;
    }
    case 'b':
    case 'strong':
      return wrap('strong');
    case 'i':
    case 'em':
    case 'var':
      return wrap('emphasis');
    case 'del':
    case 's':
    case 'strike':
      return wrap('delete');
    case 'code':
    case 'kbd':
    case 'samp':
    case 'tt': {
      const value = codeText(await inlineChildren(), ctx).trim();
      return value ? [{ type: 'inlineCode', value }] : [];
    }
    case 'br':
      return [{ type: 'break' }];
    case 'hr':
      return [{ type: 'thematicBreak' }];
    case 'blockquote':
      return [
        { type: 'blockquote', children: toFlow(await ctx.children(node)) },
      ];
    case 'ul':
    case 'menu':
      return convertList(node, false, ctx);
    case 'ol':
      return convertList(node, true, ctx);
    case 'li':
    case 'dd':
      return toFlow(await ctx.children(node));
    case 'dl':
      return ctx.children(node);
    case 'dt': {
      const children = await inlineChildren();
      return children.length > 0
        ? [{ type: 'paragraph', children: [strongNode(children)] }]
        : [];
    }
    case 'pre':
      return convertPre(node, ctx);
    case 'table':
      return convertTable(node, ctx);
    case 'details':
      return convertDetails(node, ctx);
    case 'img': {
      const attributes = ctx.attributes(node);
      const url = textAttribute(attributes, 'src');
      return url
        ? [
            {
              type: 'image',
              url,
              alt: textAttribute(attributes, 'alt') ?? '',
              title: textAttribute(attributes, 'title') ?? null,
            },
          ]
        : undefined;
    }
    default:
      return undefined;
  }
}

/** Render an admonition as a quote that opens with its kind and title. */
export async function convertAdmonition(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const attributes = ctx.attributes(node);
  const type = String(attributes.type ?? 'note');
  const kind = type.charAt(0).toUpperCase() + type.slice(1);
  const titleNodes = node.data?.admonitionTitle as MdastNode[] | undefined;
  const title =
    titleNodes ??
    (typeof attributes.title === 'string' && attributes.title.trim()
      ? [textNode(attributes.title.trim())]
      : []);
  const body = toFlow(await ctx.children(node));
  const [first, ...rest] = body;

  if (title.length > 0) {
    body.unshift({
      type: 'paragraph',
      children: [strongNode(tidyPhrasing([textNode(`${kind}: `), ...title]))],
    });
  } else if (first?.type === 'paragraph') {
    body.splice(
      0,
      body.length,
      {
        ...first,
        children: [
          strongNode([textNode(`${kind}:`)]),
          textNode(' '),
          ...(first.children ?? []),
        ],
      },
      ...rest
    );
  } else {
    body.unshift({
      type: 'paragraph',
      children: [strongNode([textNode(`${kind}:`)])],
    });
  }
  return [{ type: 'blockquote', children: body }];
}
