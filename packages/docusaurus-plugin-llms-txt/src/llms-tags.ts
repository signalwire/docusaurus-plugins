/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import {
  admonitionTitleToDirectiveLabel,
  escapeMarkdownHeadingIds,
  toMessageRelativeFilePath,
  unwrapMdxCodeBlocks,
} from '@docusaurus/utils';
import remarkComment from '@slorber/remark-comment';
import remarkDirective from 'remark-directive';
import remarkGfm from 'remark-gfm';
import remarkMdx from 'remark-mdx';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { getErrorMessage } from './errors/index.js';
import { isElement } from './transformation/source/phrasing.js';

import type { MdastNode, MdastRoot } from './types/source.js';
import type { MarkdownConfig } from '@docusaurus/types';
import type { Pluggable, Processor } from 'unified';

/** Whose version of a file to make. */
type Reader = 'people' | 'agents';

type MarkdownHooks = Pick<MarkdownConfig, 'preprocessor' | 'parseFrontMatter'>;
type Preprocessor = NonNullable<MarkdownConfig['preprocessor']>;
type ParseFrontMatter = MarkdownConfig['parseFrontMatter'];

const TAG_NAMES = ['llms-only', 'llms-ignore'];
/** The tag that each reader does not get to see the content of. */
const HIDDEN_TAG: Record<Reader, string> = {
  people: 'llms-only',
  agents: 'llms-ignore',
};

const mayHaveTags = (text: string): boolean => /<\/?llms-/i.test(text);

/** A problem with a tag, at an offset of the parsed text. */
class TagError extends Error {
  constructor(
    message: string,
    readonly offset: number
  ) {
    super(message);
  }
}

interface Token {
  readonly start: number;
  readonly end: number;
}

/** An opening and a closing tag, which are the same for `<llms-only />`. */
interface TagPair {
  readonly name: string;
  readonly open: Token;
  readonly close: Token;
  /** Inside a line of text rather than a block of its own */
  readonly inline: boolean;
  /** In a heading or admonition title, whose text becomes an id or a prop */
  readonly inLabel: boolean;
}

const startOf = (node: MdastNode): number => node.position?.start?.offset ?? 0;
const endOf = (node: MdastNode): number => node.position?.end?.offset ?? 0;

function visit(
  node: MdastNode,
  visitor: (_node: MdastNode, _inLabel: boolean) => void,
  inLabel = false
): void {
  visitor(node, inLabel);
  const isLabel =
    inLabel || node.type === 'heading' || Boolean(node.data?.directiveLabel);
  node.children?.forEach((child) => visit(child, visitor, isLabel));
}

/* eslint-disable @typescript-eslint/no-explicit-any -- walks any ESTree node */
function visitEstree(value: any, visitor: (_node: any) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visitEstree(item, visitor));
  } else if (value !== null && typeof value === 'object') {
    if (typeof value.type === 'string') {
      visitor(value);
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'comments') {
        visitEstree(child, visitor);
      }
    }
  }
}

/** The parsed JavaScript of a node, without that of its children. */
function estreesOf(node: MdastNode): any[] {
  const attributes: any[] = isElement(node) ? node.attributes : [];
  return [
    node.data?.estree,
    ...attributes.flatMap((attribute) => [
      attribute.data?.estree,
      attribute.value?.data?.estree,
    ]),
  ].filter(Boolean);
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The tags of MDX, where they are elements. */
function findElements(root: MdastRoot, text: string): TagPair[] {
  const pairs: TagPair[] = [];
  visit(root, (node, inLabel) => {
    for (const estree of estreesOf(node)) {
      visitEstree(estree, (item) => {
        const name = item.type === 'JSXOpeningElement' && item.name.name;
        if (TAG_NAMES.includes(name)) {
          throw new TagError(
            `<${name}> is used inside JavaScript. Use it around Markdown content, not in an expression, an attribute or an export`,
            item.start
          );
        }
      });
    }
    if (!isElement(node)) {
      return;
    }
    const { attributes } = node;
    const name = String(node.name);
    const start = startOf(node);
    if (!TAG_NAMES.includes(name)) {
      const tagged = attributes.find(
        ({ value }) => typeof value === 'string' && mayHaveTags(value)
      );
      if (tagged) {
        throw new TagError(
          `the attribute ${tagged.name} of <${name}> has a tag in it. Use the tags around Markdown content`,
          start
        );
      }
      return;
    }
    if (attributes.length > 0) {
      throw new TagError(`<${name}> takes no attributes`, start);
    }
    const end = endOf(node);
    const open = { start, end: text.indexOf('>', start) + 1 };
    pairs.push({
      name,
      open,
      close:
        open.end >= end ? open : { start: text.lastIndexOf('<', end - 1), end },
      inline: node.type === 'mdxJsxTextElement',
      inLabel,
    });
  });
  return pairs;
}

const BLOCK_PARENTS = new Set([
  'root',
  'blockquote',
  'listItem',
  'footnoteDefinition',
  'containerDirective',
]);

/** The tags of CommonMark, where they are pieces of raw HTML. */
function findHtmlTags(root: MdastRoot, text: string): TagPair[] {
  const pairs: TagPair[] = [];
  visit(root, (parent, parentInLabel) => {
    const inLabel = parentInLabel || parent.type === 'heading';
    const inline = !BLOCK_PARENTS.has(parent.type);
    const opened: { name: string; open: Token }[] = [];
    for (const node of parent.children ?? []) {
      const matches =
        node.type === 'html'
          ? text
              .slice(startOf(node), endOf(node))
              .matchAll(
                /<!--[\s\S]*?(?:-->|$)|<(?<slash>\/?)(?<tag>llms-only|llms-ignore)(?<rest>(?:\s[^>]*|\/)?)>/gi
              )
          : [];
      for (const match of matches) {
        const { slash, tag, rest = '' } = match.groups ?? {};
        if (!tag) {
          continue;
        }
        const name = tag.toLowerCase();
        const start = startOf(node) + match.index;
        const token = { start, end: start + match[0].length };
        if (rest.replace(/\/$/, '').trim() !== '') {
          throw new TagError(`<${name}> takes no attributes`, start);
        }
        if (slash) {
          const last = opened.pop();
          if (last?.name !== name) {
            throw new TagError(
              last
                ? `expected </${last.name}> but found </${name}>`
                : `</${name}> closes nothing that was opened in the same block`,
              start
            );
          }
          pairs.push({ name, open: last.open, close: token, inline, inLabel });
        } else if (rest.endsWith('/')) {
          pairs.push({ name, open: token, close: token, inline, inLabel });
        } else {
          opened.push({ name, open: token });
        }
      }
    }
    const [unclosed] = opened;
    if (unclosed) {
      throw new TagError(
        `<${unclosed.name}> is not closed in the block it was opened in`,
        unclosed.open.start
      );
    }
  });
  return pairs.sort((left, right) => left.open.start - right.open.start);
}

type IsHidden = (_offset: number) => boolean;

/** Imports that only hidden content uses, which must not be bundled. */
function unusedImports(root: MdastRoot, isHidden: IsHidden): Token[] {
  const shown = new Set<string>();
  const hidden = new Set<string>();
  const imports: { token: Token; names: string[] }[] = [];
  const addNames = (estree: unknown, names: Set<string>): void =>
    visitEstree(estree, (item) => {
      if (item.type === 'Identifier' || item.type === 'JSXIdentifier') {
        names.add(item.name);
      }
    });
  visit(root, (node) => {
    if (node.type === 'mdxjsEsm') {
      for (const statement of node.data?.estree?.body ?? []) {
        if (statement.type === 'ImportDeclaration') {
          imports.push({
            token: { start: statement.start, end: statement.end },
            names: statement.specifiers.map(
              ({ local }: { local: { name: string } }) => local.name
            ),
          });
        } else {
          addNames(statement, shown);
        }
      }
      return;
    }
    const names = isHidden(startOf(node)) ? hidden : shown;
    if (isElement(node) && node.name) {
      names.add(node.name.replace(/\..*$/, ''));
    }
    estreesOf(node).forEach((estree) => addNames(estree, names));
  });
  return imports
    .filter(
      ({ names }) =>
        names.length > 0 &&
        names.every((name) => hidden.has(name) && !shown.has(name))
    )
    .map(({ token }) => token);
}

/** Link definitions in hidden content that visible content refers to. */
function neededDefinitions(
  root: MdastRoot,
  text: string,
  isHidden: IsHidden
): string[] {
  const defined = new Set<string>();
  const hidden = new Map<string, MdastNode>();
  const needed = new Set<string>();
  visit(root, (node) => {
    const kind = /^footnote/.test(node.type) ? 'footnote' : 'link';
    const key = `${kind} ${String(node.identifier).toLowerCase()}`;
    if (node.type === 'definition' || node.type === 'footnoteDefinition') {
      if (!isHidden(startOf(node))) {
        defined.add(key);
      } else if (!hidden.has(key)) {
        hidden.set(key, node);
      }
    } else if (/Reference$/.test(node.type) && !isHidden(startOf(node))) {
      needed.add(key);
    }
  });
  return [...hidden]
    .filter(([key]) => needed.has(key) && !defined.has(key))
    .map(([, node]) => {
      if (node.type === 'footnoteDefinition') {
        throw new TagError(
          `footnote [^${node.label}] is used where its definition is hidden. Define it outside the tag`,
          startOf(node)
        );
      }
      return text.slice(startOf(node), endOf(node));
    });
}

const FRONT_MATTER = /^---(?!-)[^\n]*\n(?:[\s\S]*?\n)?---[\t ]*(?=\r?\n|$)/;
/** `mdx: { format: md }` in front matter, on one line or two. */
const FRONT_MATTER_FORMAT =
  /^mdx:\s*(?:\{\s*)?format:\s*["']?(?<format>md|mdx|detect)\b/m;

function isCommonMark(
  filePath: string,
  frontMatter: string,
  format: MarkdownConfig['format'] = 'mdx'
): boolean {
  const used = FRONT_MATTER_FORMAT.exec(frontMatter)?.groups?.format ?? format;
  return (
    used === 'md' || (used === 'detect' && path.extname(filePath) === '.md')
  );
}

function createParser(
  markdown: Partial<MarkdownConfig>,
  remarkPlugins: readonly Pluggable[]
): (_text: string, _format: 'md' | 'mdx') => MdastRoot {
  const create = (format: 'md' | 'mdx'): Processor =>
    unified()
      .use(remarkParse)
      .use(format === 'mdx' ? [remarkMdx] : [])
      .use(
        format === 'mdx' && markdown.mdx1Compat?.comments !== false
          ? [remarkComment]
          : []
      )
      .use([remarkDirective, remarkGfm, ...remarkPlugins])
      .freeze() as unknown as Processor;
  const processors = { md: create('md'), mdx: create('mdx') };
  return (text, format) =>
    processors[format].parse(text) as unknown as MdastRoot;
}

type Parse = ReturnType<typeof createParser>;

/** A file with tags, parsed. All offsets are those of the file. */
interface TaggedFile {
  readonly text: string;
  readonly isCommonMark: boolean;
  readonly pairs: readonly TagPair[];
  /** What else to change once the content of some pairs is gone. */
  readonly leftovers: (_hidden: readonly TagPair[]) => {
    readonly imports: readonly Token[];
    readonly definitions: readonly string[];
  };
}

/** Read the tags of a file. Errors name the file, line and column. */
function readTags(
  { filePath, fileContent }: { filePath: string; fileContent: string },
  markdown: Partial<MarkdownConfig>,
  parse: Parse
): TaggedFile | undefined {
  if (!mayHaveTags(fileContent)) {
    return undefined;
  }
  const [frontMatter = ''] = FRONT_MATTER.exec(fileContent) ?? [];
  // Blank front matter keeps the offsets as they are in the file.
  const body =
    frontMatter.replace(/[^\n]/g, ' ') + fileContent.slice(frontMatter.length);
  // The string transforms of Docusaurus change how a file parses.
  const parsed = admonitionTitleToDirectiveLabel(
    escapeMarkdownHeadingIds(unwrapMdxCodeBlocks(body)),
    ['[\\w-]+']
  );

  /** Where the same occurrence of a part of `parsed` is in the file. */
  const locate = (offset: number, part: string): number => {
    let at = -1;
    let index = parsed.indexOf(part);
    while (index !== -1 && index <= offset) {
      at = body.indexOf(part, at + 1);
      index = parsed.indexOf(part, index + 1);
    }
    return at;
  };
  const inFile = ({ start, end }: Token): Token => {
    const at = locate(start, parsed.slice(start, end));
    return { start: at, end: at + end - start };
  };

  const describe = (error: unknown): Error => {
    const lines = parsed.split('\n');
    const reason = getErrorMessage(error);
    let line: number | undefined;
    let column = 1;
    if (error instanceof TagError) {
      const before = parsed.slice(0, error.offset).split('\n');
      line = before.length;
      column = (before.at(-1) ?? '').length + 1;
    } else {
      const { place } = error as {
        place?: { line?: number; column?: number; start?: MdastNode };
      };
      const point = place?.start ?? place;
      const written = /(?<line>\d+):(?<column>\d+)/.exec(reason)?.groups;
      line = Number(point?.line ?? written?.line) || undefined;
      column = Number(point?.column ?? written?.column) || 1;
    }
    let position = '';
    if (line !== undefined) {
      const start = lines.slice(0, line - 1).join('\n').length + 1;
      const at = locate(line === 1 ? 0 : start, lines[line - 1] ?? '');
      const fileLine = at === -1 ? line : body.slice(0, at).split('\n').length;
      position = `:${fileLine}:${column}`;
    }
    const message = reason.replace(/ ?\(\d+:\d+(?:-\d+:\d+)?\)/g, '');
    const hint =
      error instanceof TagError || reason.includes('llms-')
        ? ''
        : ' If a remark plugin gives this syntax a meaning, pass the plugin to withLlmsTags(markdown, { remarkPlugins: [...] }).';
    return new Error(
      `Cannot apply <llms-only> and <llms-ignore> in ${toMessageRelativeFilePath(filePath)}${position}: ${message.replace(/\.$/, '')}.${hint}`
    );
  };
  const orDescribe = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      throw describe(error);
    }
  };

  return orDescribe(() => {
    const commonMark = isCommonMark(filePath, frontMatter, markdown.format);
    const root = parse(parsed, commonMark ? 'md' : 'mdx');
    const pairs = (commonMark ? findHtmlTags : findElements)(root, parsed);
    if (pairs.length === 0) {
      return undefined;
    }
    const written = new Map(
      pairs.map((pair) => [
        { ...pair, open: inFile(pair.open), close: inFile(pair.close) },
        pair,
      ])
    );
    return {
      text: fileContent,
      isCommonMark: commonMark,
      pairs: [...written.keys()],
      leftovers: (hidden) =>
        orDescribe(() => {
          const regions = hidden.map((pair) => written.get(pair) ?? pair);
          const isHidden: IsHidden = (offset) =>
            regions.some(
              ({ open, close }) => offset >= open.start && offset < close.end
            );
          return {
            imports: unusedImports(root, isHidden).map(inFile),
            definitions: neededDefinitions(root, parsed, isHidden),
          };
        }),
    };
  });
}

/**
 * The file for one reader: the content of one tag goes, the other tag itself
 * goes. `isCompiled` is false for text that is only searched for a title or
 * an excerpt.
 */
function hideTags(
  file: TaggedFile,
  reader: Reader,
  isCompiled: boolean
): string {
  const { text } = file;
  const edits: { start: number; end: number; text: string }[] = [];
  const hidden: TagPair[] = [];

  const cut = (start: number, end: number, pair: TagPair): void => {
    // An empty expression renders nothing, but keeps what is around the tag
    // as far apart as the tag did.
    const replacement =
      isCompiled && !file.isCommonMark && !pair.inLabel ? '{/* */}' : '';
    let from = start;
    let to = end;
    if (replacement === '') {
      if (pair.inline && /(?:^|\n)[\t ]*$/.test(text.slice(0, start))) {
        // An empty line would end the paragraph the tag is in.
        to += /^[\t ]*\r?\n/.exec(text.slice(end))?.[0].length ?? 0;
      }
      if (/^[\t ]*(?:\]|\r?\n|$)/.test(text.slice(to)) && pair.inLabel) {
        // A space at the end would become a character of the heading's id.
        from -= /[\t ]*$/.exec(text.slice(0, start))?.[0].length ?? 0;
      }
      // One space is enough where a tag stood between two.
      if (
        /[\t ]/.test(text.charAt(to)) &&
        (from === 0 || /\s/.test(text.charAt(from - 1)))
      ) {
        to += 1;
      }
    }
    edits.push({ start: from, end: to, text: replacement });
  };

  for (const pair of file.pairs) {
    if (pair.open.start < (hidden.at(-1)?.close.end ?? 0)) {
      continue;
    }
    if (pair.name === HIDDEN_TAG[reader]) {
      hidden.push(pair);
      cut(pair.open.start, pair.close.end, pair);
    } else {
      cut(pair.open.start, pair.open.end, pair);
      if (pair.close.start > pair.open.start) {
        cut(pair.close.start, pair.close.end, pair);
      }
    }
  }
  const { imports, definitions } = file.leftovers(hidden);
  for (const { start, end } of imports) {
    const lineEnd = /^\r?\n/.exec(text.slice(end))?.[0].length ?? 0;
    edits.push({ start, end: end + lineEnd, text: '' });
  }

  let result = '';
  let at = 0;
  for (const edit of edits.sort((left, right) => left.start - right.start)) {
    result += text.slice(at, Math.max(at, edit.start)) + edit.text;
    at = Math.max(at, edit.end);
  }
  result += text.slice(at);
  return definitions.length > 0
    ? `${result.trimEnd()}\n\n${definitions.join('\n')}\n`
    : result;
}

/** Holds the version for agents of a hook made by {@link withLlmsTags}. */
const FOR_AGENTS = Symbol.for('docusaurus-plugin-llms-txt.forAgents');

const forAgents = <T>(hook: T): T =>
  (hook as { [FOR_AGENTS]?: T } | undefined)?.[FOR_AGENTS] ?? hook;

/**
 * Give `<llms-only>` and `<llms-ignore>` a meaning in the Markdown and MDX
 * files of a site. Wrap the `markdown` option of `docusaurus.config` in it:
 *
 * ```js
 * markdown: withLlmsTags({ mermaid: true }),
 * ```
 *
 * Content of `<llms-only>` is only in the Markdown exports, content of
 * `<llms-ignore>` is only on the site.
 *
 * @param markdown - The `markdown` option of the site
 * @param options - `remarkPlugins`: plugins that add syntax to files with
 * tags, such as `remark-math`. They are only used to find the tags.
 */
export function withLlmsTags<T extends Partial<MarkdownConfig>>(
  markdown: T = {} as T,
  options: { readonly remarkPlugins?: readonly Pluggable[] } = {}
): Omit<T, keyof MarkdownHooks> & Required<MarkdownHooks> {
  const parse = createParser(markdown, options.remarkPlugins ?? []);
  const hooksFor = (reader: Reader): Required<MarkdownHooks> => {
    const apply = (
      file: { filePath: string; fileContent: string },
      isCompiled: boolean
    ): string => {
      const tagged = readTags(file, markdown, parse);
      return tagged ? hideTags(tagged, reader, isCompiled) : file.fileContent;
    };
    const preprocessor: Preprocessor = (args) => {
      const fileContent = apply(args, true);
      return markdown.preprocessor
        ? markdown.preprocessor({ ...args, fileContent })
        : fileContent;
    };
    const parseFrontMatter: ParseFrontMatter = async (params) =>
      (markdown.parseFrontMatter ?? params.defaultParseFrontMatter)({
        ...params,
        fileContent: apply(params, false),
      });
    return { preprocessor, parseFrontMatter };
  };
  const people = hooksFor('people');
  const agents = hooksFor('agents');
  return {
    ...markdown,
    preprocessor: Object.assign(people.preprocessor, {
      [FOR_AGENTS]: agents.preprocessor,
    }),
    parseFrontMatter: Object.assign(people.parseFrontMatter, {
      [FOR_AGENTS]: agents.parseFrontMatter,
    }),
  };
}

/** The site's Markdown configuration, with the tags applied for agents. */
export const markdownForAgents = (
  markdown: MarkdownConfig
): MarkdownConfig => ({
  ...markdown,
  preprocessor: forAgents(markdown.preprocessor),
  parseFrontMatter: forAgents(markdown.parseFrontMatter),
});

export const usesLlmsTags = (markdown: MarkdownConfig): boolean =>
  forAgents(markdown.preprocessor) !== markdown.preprocessor;

/** Tags that nothing handles, so people would see content meant for agents. */
export class UnhandledTagError extends Error {
  constructor(place: string) {
    super(
      `${place} uses <llms-only> or <llms-ignore>, which mean nothing to Docusaurus. Wrap the markdown option of docusaurus.config in withLlmsTags():
  import { withLlmsTags } from '@signalwire/docusaurus-plugin-llms-txt';
  markdown: withLlmsTags({ /* your markdown options */ }),`
    );
  }
}

/** Fail for a file with tags on a site that does not use the helper. */
export function assertNoTags(
  file: { filePath: string; fileContent: string },
  markdown: MarkdownConfig
): void {
  if (!mayHaveTags(file.fileContent)) {
    return;
  }
  let tagged: TaggedFile | undefined;
  try {
    tagged = readTags(file, markdown, createParser(markdown, []));
  } catch {
    // Docusaurus reports the syntax error, or its plugins know the syntax. In
    // the second case the export finds the tag.
  }
  if (tagged) {
    throw new UnhandledTagError(toMessageRelativeFilePath(file.filePath));
  }
}

/** Whether HTML has one of the tags. */
export const hasLlmsTag = (html: string): boolean =>
  /<\/?llms-(?:only|ignore)\b/i.test(html);
