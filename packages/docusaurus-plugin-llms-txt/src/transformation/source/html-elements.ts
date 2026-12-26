/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { toString } from 'mdast-util-to-string';

import { isKept } from './jsx.js';
import {
  isElement,
  nestable,
  strongNode,
  textNode,
  tidyPhrasing,
  toCellContent,
  toFlow,
  toPhrasing,
} from './phrasing.js';

import type { MdastNode, SourceContext } from '../../types/index.js';

/** Elements that only carry layout or styling: keep what is inside. */
const TRANSPARENT = new Set(
  (
    'abbr address article aside bdi bdo big center cite data dfn div fieldset ' +
    'figcaption figure font footer form header hgroup ins label legend main ' +
    'mark nav p picture q ruby search section small span time u'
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
    return isElement(child) && names.includes(String(child.name))
      ? [child]
      : [];
  });
}

/** The limit for `colspan` in HTML is 1000, which no table here needs. */
const MAX_COLUMN_SPAN = 50;

async function convertTable(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const rowsOf = (parent: MdastNode): MdastNode[] =>
    childElements(parent, ['thead', 'tbody', 'tfoot', 'tr']).flatMap((child) =>
      child.name === 'tr' ? [child] : rowsOf(child)
    );
  const rows: MdastNode[][] = [];
  /** Rows below that a cell above reaches into, by column. */
  const spans: number[] = [];
  for (const row of rowsOf(node)) {
    const cells: MdastNode[] = [];
    const fillSpans = (): void => {
      while ((spans[cells.length] ?? 0) > 0) {
        spans[cells.length] = (spans[cells.length] ?? 0) - 1;
        cells.push({ type: 'tableCell', children: [] });
      }
    };
    for (const cell of childElements(row, ['th', 'td'])) {
      fillSpans();
      const { colSpan, rowSpan } = ctx.attributes(cell);
      const width = Math.min(Number(colSpan ?? 1), MAX_COLUMN_SPAN);
      const children = toCellContent(await ctx.children(cell));
      for (let column = 0; column < width; column += 1) {
        spans[cells.length] = Number(rowSpan ?? 1) - 1;
        cells.push({
          type: 'tableCell',
          children: column === 0 ? children : [],
        });
      }
    }
    fillSpans();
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

/** Read the text of a code element, with the line breaks of expressions. */
async function codeNode(
  node: MdastNode,
  attributes: Record<string, unknown>,
  ctx: SourceContext
): Promise<MdastNode> {
  const className = String(attributes.className ?? attributes.class ?? '');
  const value = codeText(
    await ctx.children({ ...node, preformatted: true }),
    ctx
  );
  return {
    type: 'code',
    lang: /\blanguage-(?<lang>\S+)/.exec(className)?.groups?.lang ?? null,
    meta: null,
    value: value.replace(/^\n|\n$/g, ''),
  };
}

async function convertPre(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const code = childElements(node, ['code'])[0] ?? node;
  return [await codeNode(code, ctx.attributes(code), ctx)];
}

/** `<CodeBlock language="js" title="a.js">` of the Docusaurus theme. */
export async function convertCodeBlock(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const attributes = ctx.attributes(node);
  const title = textAttribute(attributes, 'title');
  const code = await codeNode(node, attributes, ctx);
  return [
    {
      ...code,
      lang: textAttribute(attributes, 'language') ?? code.lang,
      meta: title ? `title="${title.replace(/"/g, "'")}"` : null,
    },
  ];
}

/** Content under a line in bold. */
const labelled = (
  label: MdastNode[],
  content: readonly MdastNode[]
): MdastNode[] => [
  ...(label.length > 0
    ? [{ type: 'paragraph', children: [strongNode(label)] }]
    : []),
  ...toFlow(content),
];

/** `<details>`, and `<Details summary="...">` of the Docusaurus theme. */
export async function convertDetails(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const [element] = childElements(node, ['summary']);
  const summary = textAttribute(ctx.attributes(node), 'summary') ?? '';
  const label = element ? await ctx.children(element) : [textNode(summary)];
  return labelled(tidyPhrasing(toPhrasing(label)), await ctx.children(node));
}

/** `<Tabs>` can hold the labels of its `<TabItem>`s. */
export function convertTabs(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const { values } = ctx.attributes(node);
  const labels = new Map(
    (Array.isArray(values) ? values : []).map(
      ({ value, label }: { value?: unknown; label?: unknown }) => [value, label]
    )
  );
  const withLabel = (child: MdastNode): MdastNode => {
    if (child.type === 'paragraph') {
      return { ...child, children: (child.children ?? []).map(withLabel) };
    }
    const label =
      isElement(child) && child.name === 'TabItem'
        ? labels.get(ctx.attributes(child).value)
        : undefined;
    return typeof label === 'string'
      ? {
          ...child,
          attributes: [
            { type: 'mdxJsxAttribute', name: 'label', value: label },
            ...child.attributes,
          ],
        }
      : child;
  };
  return ctx.children({
    ...node,
    children: (node.children ?? []).map(withLabel),
  });
}

export async function convertTabItem(
  node: MdastNode,
  ctx: SourceContext
): Promise<MdastNode[]> {
  const attributes = ctx.attributes(node);
  const label =
    textAttribute(attributes, 'label') ?? textAttribute(attributes, 'value');
  return labelled(label ? [textNode(label)] : [], await ctx.children(node));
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
    case 'sub':
    case 'sup': {
      // Without the tag, 10 to the 6th would become 106.
      const tag = (value: string): MdastNode => ({
        type: 'html',
        value,
        data: { inline: true },
      });
      const children = await inlineChildren();
      return children.length > 0
        ? [tag(`<${name}>`), ...children, tag(`</${name}>`)]
        : [];
    }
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
      const alt = textAttribute(attributes, 'alt') ?? '';
      const title = textAttribute(attributes, 'title') ?? null;
      const url = attributes.src;
      if (url === '') {
        return [textNode(alt)];
      }
      return typeof url === 'string'
        ? [{ type: 'image', url, alt, title }]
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
