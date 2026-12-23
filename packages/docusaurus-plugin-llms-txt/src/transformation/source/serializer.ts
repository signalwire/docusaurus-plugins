/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { defaultHandlers } from 'mdast-util-to-markdown';
import { toString } from 'mdast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { getMarkdownConfig } from '../../config';
import { defaultPluginRegistry } from '../plugins/plugin-registry';

import type { Logger, MdastNode, MdastRoot, PluginOptions } from '../../types';
import type { Handle, Info, State } from 'mdast-util-to-markdown';
import type { Processor } from 'unified';

/**
 * Stands for a backslash the serializer added in front of prose. A Unicode
 * noncharacter, so it cannot occur in real text.
 */
const ESCAPE = '\uFDD0';
const ESCAPES = /\uFDD0/g;

/** Above this many needed escapes, stop testing them one at a time. */
const MAX_INDIVIDUAL_CHECKS = 24;

/** A `#` heading is one line, so line breaks in it become spaces. */
function withoutLineBreaks(node: MdastNode): MdastNode {
  if (node.type === 'break') {
    return { type: 'text', value: ' ' };
  }
  if (node.type === 'text') {
    return { ...node, value: String(node.value).replace(/\s*\n\s*/g, ' ') };
  }
  return node.children
    ? { ...node, children: node.children.map(withoutLineBreaks) }
    : node;
}

const checker = unified().use(remarkParse).use(remarkGfm).freeze();

const asBackslashes = (value: string): string =>
  value.replace(ESCAPES, () => '\\');
const withoutEscapes = (value: string): string => value.replace(ESCAPES, '');

/** URL text that Markdown viewers turn into a link by themselves. */
function isLiteralAutolink(url: unknown, text: string): boolean {
  return (
    text !== '' &&
    (url === text || url === `mailto:${text}` || url === `http://${text}`)
  );
}

type Shape = string | [string, ...unknown[]];

/** Structure of a parsed tree, with literal autolinks seen as plain text. */
function shapeOf(node: MdastNode): Shape[] {
  if (node.type === 'text') {
    return [String(node.value)];
  }
  if (node.type === 'link') {
    const text = toString(node as never);
    if (isLiteralAutolink(node.url, text)) {
      return [text];
    }
  }
  const children: Shape[] = [];
  for (const shape of (node.children ?? []).flatMap(shapeOf)) {
    const previous = children.at(-1);
    if (typeof shape === 'string' && typeof previous === 'string') {
      children[children.length - 1] = previous + shape;
    } else {
      children.push(shape);
    }
  }
  const { type, children: _children, position: _position, ...rest } = node;
  return [[type, rest, children]];
}

/** Add {@link ESCAPE} where the serializer would add a backslash. */
function safeText(state: State, value: string, info: Info): string {
  const safe = state.safe(value, info);
  if (!safe.includes('\\')) {
    return safe;
  }
  let result = '';
  let at = 0;
  let index = 0;
  while (index < safe.length) {
    const character = safe.charAt(index);
    if (character === '\\' && value.charAt(at) !== '\\') {
      result += ESCAPE;
      index += 1;
    } else if (character === '\\' && safe.charAt(index + 1) === '\\') {
      result += `${ESCAPE}\\`;
      index += 2;
      at += 1;
    } else if (character === value.charAt(at)) {
      result += character;
      index += 1;
      at += 1;
    } else {
      // Not an escape but a character reference such as `&#x20;`.
      const reference = /^&#x[\dA-F]+;/.exec(safe.slice(index))?.[0];
      if (!reference) {
        return safe;
      }
      result += reference;
      index += reference.length;
      at += 1;
    }
  }
  return result;
}

/**
 * Drop every escape that changes nothing. A candidate is accepted only if it
 * parses to the same tree as the fully escaped text, so `snake_case` and
 * `[optional]` stay readable while `\<YOUR_ID>` keeps its backslash.
 */
function dropNeedlessEscapes(
  value: string,
  wrap: (_value: string) => string
): string {
  if (!value.includes(ESCAPE)) {
    return value;
  }
  const signature = (candidate: string): string =>
    JSON.stringify(
      shapeOf(checker.parse(wrap(candidate)) as unknown as MdastNode)
    );
  const expected = signature(asBackslashes(value));
  const bare = withoutEscapes(value);
  if (signature(bare) === expected) {
    return bare;
  }

  const parts = value.split(ESCAPE);
  if (parts.length - 1 > MAX_INDIVIDUAL_CHECKS) {
    // Underscores between word characters never start or end emphasis.
    const partly = value.replace(/\b\uFDD0(?=_\w)/g, '');
    const candidate = asBackslashes(partly);
    return signature(candidate) === expected ? candidate : asBackslashes(value);
  }
  const [first = '', ...rest] = parts;
  const kept = rest.map(() => true);
  const join = (keep: readonly boolean[]): string =>
    rest.reduce(
      (result, part, index) => result + (keep[index] ? '\\' : '') + part,
      first
    );
  for (let index = 0; index < rest.length; index += 1) {
    kept[index] = false;
    if (signature(join(kept)) !== expected) {
      kept[index] = true;
    }
  }
  // Escape both ends or neither: `\*literal\*`, not `*literal\*`.
  const paired = rest.map((part, index) => {
    const mark = part.charAt(0);
    const before = index === 0 ? first : rest[index - 1];
    const isInsideWord = /\w$/.test(before ?? '') && /^_\w/.test(part);
    return (
      kept[index] ||
      ('*_~`'.includes(mark) &&
        !isInsideWord &&
        rest.some((other, at) => kept[at] && other.startsWith(mark)))
    );
  });
  const symmetric = join(paired);
  return signature(symmetric) === expected ? symmetric : join(kept);
}

type HandlerMap = Record<string, Handle | undefined>;
interface ToMarkdownExtension {
  handlers?: HandlerMap;
  extensions?: ToMarkdownExtension[];
}

function findHandler(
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

/** A label without escapes, case and spacing, to look it up by. */
const labelKey = (label: string): string =>
  label
    .replace(/[\\\uFDD0]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** `[label]: x` line per definition of the document. */
function definitionLines(root: MdastNode): Map<string, string> {
  const lines = new Map<string, string>();
  const visitNode = (node: MdastNode): void => {
    if (node.type === 'definition' || node.type === 'footnoteDefinition') {
      const mark = node.type === 'definition' ? '' : '^';
      const label = `${mark}${String(node.label ?? node.identifier)}`;
      lines.set(labelKey(label), `[${label}]: x`);
    }
    node.children?.forEach(visitNode);
  };
  visitNode(root);
  return lines;
}

/** Definitions of the document being serialized (serializing is sync). */
let currentDefinitions: ReadonlyMap<string, string> = new Map();

/**
 * Append the definitions a text may refer to, so that a check sees its
 * references resolve. Only those: a changelog can have thousands.
 */
function withDefinitions(value: string): string {
  if (currentDefinitions.size === 0) {
    return value;
  }
  const lines = new Set<string>();
  for (const [label] of value.matchAll(/(?<=\[)[^[\]]+(?=\])/g)) {
    const line = currentDefinitions.get(labelKey(label));
    if (line) {
      lines.add(line);
    }
  }
  return [value, ...lines].join('\n\n');
}

/**
 * Serializer extension for prose that reads as if written by hand: only the
 * escapes that matter, and bare URLs left bare.
 */
function remarkReadableMarkdown(
  this: Processor,
  extensions: readonly unknown[] = []
): void {
  const data = this.data() as {
    toMarkdownExtensions?: ToMarkdownExtension[];
  };
  data.toMarkdownExtensions ??= [];
  const list = data.toMarkdownExtensions;
  list.push(...(extensions as ToMarkdownExtension[]));
  const tableHandler = findHandler(list, 'table');

  const paragraph: Handle = (node, parent, state, info) => {
    const value = defaultHandlers.paragraph(node, parent, state, info);
    const inListItem = parent?.type === 'listItem';
    return dropNeedlessEscapes(value, (candidate) =>
      withDefinitions(`${inListItem ? '- ' : ''}${candidate}`)
    );
  };
  const heading: Handle = (node, parent, state, info) =>
    dropNeedlessEscapes(
      defaultHandlers.heading(
        withoutLineBreaks(node) as never,
        parent,
        state,
        info
      ),
      withDefinitions
    );
  const text: Handle = (node, _parent, state, info) =>
    safeText(state, String(node.value), info);
  /** The visible URL if the link was written as a bare URL, else undefined */
  const bareUrl = (node: MdastNode): string | undefined => {
    const label = toString(node as never);
    const length =
      (node.position?.end?.offset ?? 0) - (node.position?.start?.offset ?? 0);
    return isLiteralAutolink(node.url, label) && length === label.length
      ? label
      : undefined;
  };
  /** The same state, marking the escapes of URLs and image descriptions. */
  const marking = (state: State): State => ({
    ...state,
    safe: (value, config) => safeText(state, value ?? '', config as Info),
  });
  const link: Handle = (node, parent, state, info) =>
    bareUrl(node) ?? defaultHandlers.link(node, parent, marking(state), info);
  const image: Handle = (node, parent, state, info) =>
    defaultHandlers.image(node, parent, marking(state), info);
  const defaultPeek = (defaultHandlers.link as unknown as { peek: Handle })
    .peek;
  const peek: Handle = (node, parent, state, info) =>
    bareUrl(node)?.charAt(0) ?? defaultPeek(node, parent, state, info);
  Object.assign(link, { peek });
  const verbatim: Handle = (node) => String(node.value);

  const handlers: HandlerMap = {
    paragraph,
    heading,
    text,
    link,
    image,
    llmsVerbatim: verbatim,
  };
  if (tableHandler) {
    // Settle escapes per cell before the table pads its columns.
    handlers.table = (node, parent, state, info) => {
      const exitTable = state.enter('table');
      const rows = (node.children as MdastNode[]).map((row) => {
        const exitRow = state.enter('tableRow');
        const cells = (row.children ?? []).map((cell) => {
          const exitCell = state.enter('tableCell');
          const exitPhrasing = state.enter('phrasing');
          const value = state.containerPhrasing(cell as never, {
            ...info,
            before: '|',
            after: '|',
          });
          exitPhrasing();
          exitCell();
          return {
            ...cell,
            children: [
              {
                type: 'llmsVerbatim',
                value: dropNeedlessEscapes(value, (candidate) =>
                  withDefinitions(`| ${candidate} |\n| - |`)
                ),
              },
            ],
          };
        });
        exitRow();
        return { ...row, children: cells };
      });
      exitTable();
      return tableHandler({ ...node, children: rows }, parent, state, info);
    };
  }
  list.push({ handlers });
}

export interface SourceSerializer {
  /** Run `markdown.remarkPlugins` and friends on a finished document. */
  runPlugins: (_root: MdastRoot, _filePath?: string) => Promise<MdastRoot>;
  stringify: (_root: MdastRoot) => string;
}

/**
 * Create the serializer for source-generated Markdown. The user's
 * `remarkStringify` and `remarkGfm` options win over the defaults here.
 */
export function createSourceSerializer(
  config: PluginOptions,
  logger: Logger,
  extensions: readonly unknown[] = []
): SourceSerializer {
  const markdown = getMarkdownConfig(config);
  const processor = unified();
  defaultPluginRegistry.applyRemarkPlugins(processor, {
    remarkGfm: markdown.remarkGfm,
    beforeDefaultRemarkPlugins: markdown.beforeDefaultRemarkPlugins,
    remarkPlugins: markdown.remarkPlugins,
    logger,
  });
  processor.use(remarkReadableMarkdown as never, extensions as never);
  defaultPluginRegistry.applyStringifyPlugins(processor, {
    remarkStringify: { bullet: '-', rule: '-', ...markdown.remarkStringify },
  });
  processor.freeze();

  return {
    runPlugins: async (root, filePath) =>
      (await processor.run(root as never, {
        path: filePath,
      })) as unknown as MdastRoot,
    stringify: (root) => {
      const previous = currentDefinitions;
      currentDefinitions = definitionLines(root);
      try {
        return asBackslashes(String(processor.stringify(root as never)));
      } finally {
        currentDefinitions = previous;
      }
    },
  };
}
