/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { LLMS_IGNORE_TAG, LLMS_ONLY_TAG } from '../constants';
import { isLlmsIgnore, isLlmsOnly, visitTree } from './ast';

import type { MdastNode, MdastRoot } from '../types';

const TAG = `${LLMS_ONLY_TAG}|${LLMS_IGNORE_TAG}`;

/** Cheap test for whether a text can use the tags at all. */
export function mayHaveTags(text: string): boolean {
  return /<\/?\s*llms-/i.test(text);
}

/** A problem with a tag, at an offset of the text that was parsed. */
export class TagError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.offset = offset;
  }
}

/** Offsets of a tag pair in the text that was parsed. */
interface TagOffsets {
  readonly start: number;
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly end: number;
}

const offsetOf = (node: MdastNode, side: 'start' | 'end'): number =>
  Number(node.position?.[side]?.offset ?? 0);

// ---------------------------------------------------------------------------
// CommonMark files: there the tags are raw HTML
// ---------------------------------------------------------------------------

interface HtmlTag {
  readonly name: string;
  readonly kind: 'open' | 'close' | 'void';
  readonly start: number;
  readonly end: number;
}

/** Nodes that hold blocks. HTML anywhere else is part of a line. */
const BLOCK_PARENTS = new Set([
  'root',
  'blockquote',
  'listItem',
  'footnoteDefinition',
  'containerDirective',
]);

/** Find the tags of an `html` node, skipping HTML comments. */
function htmlTags(node: MdastNode, text: string): HtmlTag[] {
  const start = offsetOf(node, 'start');
  const pattern = new RegExp(
    `<!--[\\s\\S]*?(?:-->|$)|<(?<slash>/?)(?<name>${TAG})(?<rest>(?:\\s[^>]*|/)?)>`,
    'gi'
  );
  return [...text.slice(start, offsetOf(node, 'end')).matchAll(pattern)]
    .filter((match) => match.groups?.name)
    .map((match) => {
      const { slash, name = '', rest = '' } = match.groups ?? {};
      const at = start + match.index;
      if (rest.replace(/\/$/, '').trim() !== '') {
        throw new TagError(`<${name}> takes no attributes`, at);
      }
      const opening = rest.endsWith('/') ? 'void' : 'open';
      return {
        name: name.toLowerCase(),
        kind: slash ? 'close' : opening,
        start: at,
        end: at + match[0].length,
      };
    });
}

/**
 * Turn the raw HTML tags of a CommonMark tree into the element nodes that MDX
 * gives for them, so everything after this sees one kind of tree.
 */
export function withTagElements(
  root: MdastRoot,
  text: string,
  parse: (_markdown: string) => MdastRoot
): MdastRoot {
  const element = (
    open: HtmlTag,
    close: HtmlTag,
    inline: boolean,
    children: MdastNode[]
  ): MdastNode => ({
    type: inline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement',
    name: open.name,
    attributes: [],
    children,
    tagOffsets: {
      start: open.start,
      contentStart: open.end,
      contentEnd: close.start,
      end: close.end,
    } satisfies TagOffsets,
  });

  const convert = (parent: MdastNode): MdastNode => {
    if (!parent.children) {
      return parent;
    }
    const inline = !BLOCK_PARENTS.has(parent.type);
    const levels: { open?: HtmlTag; nodes: MdastNode[] }[] = [{ nodes: [] }];
    const current = (): { open?: HtmlTag; nodes: MdastNode[] } =>
      levels[levels.length - 1] ?? { nodes: [] };

    for (const child of parent.children) {
      const tags = child.type === 'html' ? htmlTags(child, text) : [];
      if (tags.length === 0) {
        current().nodes.push(convert(child));
        continue;
      }
      // What is between the tags of one HTML block is Markdown once they go.
      let at = offsetOf(child, 'start');
      const pushText = (end: number): void => {
        const between = text.slice(at, end);
        if (between.trim() !== '') {
          current().nodes.push(
            ...(current().open
              ? parse(between).children
              : [{ type: 'html', value: between.trim() }])
          );
        }
      };
      for (const tag of tags) {
        pushText(tag.start);
        at = tag.end;
        if (tag.kind === 'open') {
          levels.push({ open: tag, nodes: [] });
        } else if (tag.kind === 'void') {
          current().nodes.push(
            element(tag, { ...tag, start: tag.end }, inline, [])
          );
        } else {
          const { open, nodes } = current();
          if (open?.name !== tag.name) {
            throw new TagError(
              open
                ? `expected </${open.name}> but found </${tag.name}>`
                : `</${tag.name}> closes nothing that was opened in the same block`,
              tag.start
            );
          }
          levels.pop();
          current().nodes.push(element(open, tag, inline, nodes));
        }
      }
      pushText(offsetOf(child, 'end'));
    }
    const { open, nodes } = current();
    if (open) {
      throw new TagError(
        `<${open.name}> is not closed in the block it was opened in`,
        open.start
      );
    }
    return { ...parent, children: nodes };
  };
  return convert(root) as MdastRoot;
}

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------

export interface TagRegion extends TagOffsets {
  readonly tag: typeof LLMS_ONLY_TAG | typeof LLMS_IGNORE_TAG;
  readonly node: MdastNode;
  /** Inside a line of text rather than a block of its own. */
  readonly inline: boolean;
  /** In a place whose text Docusaurus reads: a heading, an admonition title */
  readonly inLabel: boolean;
  /** Tags inside this one. */
  readonly regions: readonly TagRegion[];
}

function tagOffsets(node: MdastNode, text: string): TagOffsets {
  if (node.tagOffsets) {
    return node.tagOffsets as TagOffsets;
  }
  const start = offsetOf(node, 'start');
  const end = offsetOf(node, 'end');
  const name = String(node.name);
  if ((node.attributes as unknown[] | undefined)?.length) {
    throw new TagError(`<${name}> takes no attributes`, start);
  }
  const contentStart = text.indexOf('>', start) + 1;
  return {
    start,
    contentStart,
    contentEnd: contentStart >= end ? end : text.lastIndexOf('<', end - 1),
    end,
  };
}

/** The tags of a tree in document order, nested as they are. */
export function findRegions(root: MdastNode, text: string): TagRegion[] {
  const find = (node: MdastNode, inLabel: boolean): TagRegion[] => {
    const isLabel =
      inLabel || node.type === 'heading' || Boolean(node.data?.directiveLabel);
    const nested = (node.children ?? []).flatMap((child) =>
      find(child, isLabel)
    );
    if (!isLlmsOnly(node) && !isLlmsIgnore(node)) {
      return nested;
    }
    return [
      {
        ...tagOffsets(node, text),
        tag: isLlmsOnly(node) ? LLMS_ONLY_TAG : LLMS_IGNORE_TAG,
        node,
        inline: node.type === 'mdxJsxTextElement',
        inLabel,
        regions: nested,
      },
    ];
  };
  return find(root, false);
}

// ---------------------------------------------------------------------------
// JavaScript in MDX
// ---------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/explicit-module-boundary-types -- walks any ESTree node */
export function visitEstree(value: any, visitor: (_node: any) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visitEstree(item, visitor));
  } else if (value !== null && typeof value === 'object') {
    if (typeof value.type === 'string') {
      visitor(value);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'loc' && key !== 'range' && key !== 'comments') {
        visitEstree(child, visitor);
      }
    }
  }
}

/** Every parsed piece of JavaScript of one node (not of its children). */
export function estreesOf(node: MdastNode): any[] {
  // Directives have their attributes in an object.
  const attributes: any[] = Array.isArray(node.attributes)
    ? node.attributes
    : [];
  return [
    node.data?.estree,
    ...attributes.flatMap((attribute) => [
      attribute?.data?.estree,
      attribute?.value?.data?.estree,
    ]),
  ].filter(Boolean);
}
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/explicit-module-boundary-types */

/** The tags are Markdown. In JSX code they would be plain unknown elements. */
export function assertNoTagsInCode(root: MdastNode): void {
  visitTree(root, (node) => {
    for (const estree of estreesOf(node)) {
      visitEstree(estree, (item) => {
        const name = item.type === 'JSXOpeningElement' && item.name?.name;
        if (name === LLMS_ONLY_TAG || name === LLMS_IGNORE_TAG) {
          throw new TagError(
            `<${name}> is used inside JavaScript. Use it around Markdown content, not in an expression, an attribute or an export`,
            Number(item.start ?? offsetOf(node, 'start'))
          );
        }
      });
    }
  });
}
