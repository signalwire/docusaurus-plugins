/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import path from 'path';

import { DEFAULT_PARSE_FRONT_MATTER } from '@docusaurus/utils';
import fs from 'fs-extra';

import { convertAdmonition, convertHtmlElement } from './html-elements';
import { expressionText, isKept, keep, writtenAttributes } from './jsx';
import { getSourceFormat, preprocessSource } from './parser';
import {
  isPhrasing,
  nestable,
  textNode,
  tidyPhrasing,
  toCellContent,
  toFlow,
  toPhrasing,
} from './phrasing';
import {
  bindLazily,
  evaluateExpressionNode,
  isEmptyExpression,
  isJsonFile,
  JSON_READER,
  NotStaticError,
  readEsm,
} from './static-eval';
import {
  appendReferencedDefinitions,
  isLlmsIgnore,
  isLlmsOnly,
  isOnlyMdx,
  markdownNodeText,
  projectLlmsChildren,
} from '../../visibility/ast';
import { originalParseFrontMatter } from '../../visibility/front-matter';
import { mayHaveTags, withTagElements } from '../../visibility/tags';

import type { FileUrlResolver } from './links';
import type { SourceFormat, SourceParser } from './parser';
import type { SourceSerializer } from './serializer';
import type { Bindings, JsonReader } from './static-eval';
import type {
  ComponentHandlerResult,
  Logger,
  MdastNode,
  MdastRoot,
  MdxJsxElement,
  SiteMarkdownConfig,
  SourceContext,
  SourceOptions,
} from '../../types';

/** Guards against partials or handlers that include themselves. */
const MAX_DEPTH = 100;

/** Already processed nodes travelling through an expression value. */
class RenderedNodes {
  readonly nodes: MdastNode[];

  constructor(nodes: MdastNode[]) {
    this.nodes = nodes;
  }
}

type ImportedFile = { readonly path: string } | { readonly problem: string };

/** Holds the content of one `<llms-only>` while it is processed. */
const LLMS_ONLY_NODE = 'llmsOnly';

/** Finished content of one `<llms-only>`, and whether it is part of a line. */
export interface LlmsOnlyNodes {
  readonly inline: boolean;
  readonly nodes: readonly MdastNode[];
}

/** What a piece of source can see: its file, imports, exports and props. */
interface Scope {
  readonly filePath: string | undefined;
  readonly content: string;
  readonly bindings: Bindings;
  readonly partials: Map<string, ImportedFile>;
  /** Raw HTML is ordinary Markdown here, not a sign of an unparsed page. */
  readonly allowHtml: boolean;
  /** Keep line breaks of expression values (inside `<pre>`). */
  readonly preformatted: boolean;
  readonly depth: number;
}

/** Page facts shared by every context object. */
export type SourcePage = Pick<
  SourceContext,
  | 'sourcePath'
  | 'routePath'
  | 'siteDir'
  | 'frontMatter'
  | 'content'
  | 'title'
  | 'description'
  | 'logger'
>;

export interface SourceDocumentOptions {
  readonly source: SourceOptions;
  readonly parser: SourceParser;
  readonly serializer: SourceSerializer;
  readonly markdownConfig: SiteMarkdownConfig | undefined;
  readonly admonitionKeywords: readonly string[];
  readonly resolveFileUrl: FileUrlResolver;
  readonly logger: Logger;
  /** Whether `<llms-only>` and `<llms-ignore>` have a meaning. */
  readonly visibilityTags: boolean;
}

function dedent(content: string): string {
  const lines = content.replace(/^[\t ]*\n/, '').split('\n');
  const indents = lines
    .filter((line) => line.trim() !== '')
    .map((line) => line.length - line.trimStart().length);
  const indent = Math.min(...indents);
  return Number.isFinite(indent) && indent > 0
    ? lines.map((line) => line.slice(indent)).join('\n')
    : lines.join('\n');
}

function containsMdx(node: MdastNode): boolean {
  return (
    !isKept(node) &&
    (node.type.startsWith('mdx') || (node.children ?? []).some(containsMdx))
  );
}

/**
 * MDX renders the elements of a paragraph without text of its own as blocks,
 * so mark them as such before plugins and handlers see them.
 */
function markFlowElements(node: MdastNode): MdastNode {
  if (!node.children) {
    return node;
  }
  const isFlow =
    node.type === 'paragraph' && !node.data?.isPartOfLine && isOnlyMdx(node);
  return {
    ...node,
    children: node.children.map((child) => {
      const next = markFlowElements(child);
      return isFlow && next.type === 'mdxJsxTextElement'
        ? { ...next, type: 'mdxJsxFlowElement' }
        : next;
    }),
  };
}

/** Drop a trailing `{#custom-id}`, left as text by the heading id syntax. */
function withoutHeadingId(children: MdastNode[]): MdastNode[] {
  const last = children.at(-1);
  if (last?.type !== 'text') {
    return children;
  }
  return tidyPhrasing([
    ...children.slice(0, -1),
    textNode(String(last.value).replace(/\s*\{#[^\s{}]+\}\s*$/, '')),
  ]);
}

function describeExpression(node: MdastNode): string {
  const value = String(node.value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.length > 40 ? `${value.slice(0, 40)}...` : value;
}

/** Replace `[text][id]` by a plain link, so files cannot clash over ids. */
function inlineReferences(root: MdastRoot): MdastRoot {
  const definitions = new Map<string, MdastNode>();
  const collect = (node: MdastNode): void => {
    const id = String(node.identifier).toLowerCase();
    if (node.type === 'definition' && !definitions.has(id)) {
      definitions.set(id, node);
    }
    node.children?.forEach(collect);
  };
  collect(root);
  if (definitions.size === 0) {
    return root;
  }
  const replace = (node: MdastNode): MdastNode[] => {
    if (node.type === 'definition') {
      return [];
    }
    const next = node.children
      ? { ...node, children: node.children.flatMap(replace) }
      : node;
    if (node.type !== 'linkReference' && node.type !== 'imageReference') {
      return [next];
    }
    const target = definitions.get(String(node.identifier).toLowerCase());
    if (!target) {
      return [next];
    }
    const { url, title } = target;
    return node.type === 'linkReference'
      ? [{ type: 'link', url, title, children: next.children ?? [] }]
      : [{ type: 'image', url, title, alt: node.alt ?? '' }];
  };
  return { ...root, children: root.children.flatMap(replace) };
}

/** Give footnotes labels that no other file of the document uses. */
function renameFootnotes(node: MdastNode, used: Set<string>): MdastNode {
  const renamed = new Map<string, string>();
  const collect = (current: MdastNode): void => {
    const id = String(current.identifier).toLowerCase();
    if (current.type === 'footnoteDefinition' && !renamed.has(id)) {
      const base = String(current.label ?? current.identifier);
      let label = base;
      for (let count = 2; used.has(label.toLowerCase()); count += 1) {
        label = `${base}-${count}`;
      }
      used.add(label.toLowerCase());
      renamed.set(id, label);
    }
    current.children?.forEach(collect);
  };
  collect(node);
  const rename = (current: MdastNode): MdastNode => {
    const next = current.children
      ? { ...current, children: current.children.map(rename) }
      : current;
    const label = /^footnote(?:Definition|Reference)$/.test(current.type)
      ? renamed.get(String(current.identifier).toLowerCase())
      : undefined;
    return label === undefined
      ? next
      : { ...next, label, identifier: label.toLowerCase() };
  };
  return renamed.size > 0 ? rename(node) : node;
}

/** Reject what a handler written in plain JavaScript may return by mistake. */
function assertNode(value: unknown): asserts value is MdastNode {
  if (typeof (value as MdastNode | null)?.type !== 'string') {
    throw new Error(
      `a handler must return mdast nodes, a string, null or undefined, not ${
        value === null || typeof value !== 'object'
          ? String(value)
          : 'an object without a type'
      }`
    );
  }
}

/**
 * Turns the MDX of one page into plain mdast. Problems that need the built
 * page are collected in `problems` rather than thrown, so one run reports
 * them all.
 */
export class SourceDocument {
  readonly problems = new Set<string>();
  /** Absolute paths of the partials, JSON files and assets the page uses. */
  readonly dependencies = new Set<string>();
  private readonly pageScope: Scope;

  constructor(
    private readonly page: SourcePage,
    private readonly options: SourceDocumentOptions,
    /** Labels in use; shared by the documents that end up in one file. */
    private readonly footnoteLabels = new Set<string>()
  ) {
    this.pageScope = {
      filePath: page.sourcePath,
      content: page.content,
      bindings: new Map<string, () => unknown>([
        ['frontMatter', (): unknown => page.frontMatter],
        [JSON_READER, (): JsonReader => this.jsonReader(page.sourcePath)],
      ]),
      partials: new Map(),
      allowHtml: false,
      preformatted: false,
      depth: 0,
    };
  }

  /** Context for `renderPage` and `transformOutput`. */
  get context(): SourceContext {
    return this.contextFor(this.pageScope);
  }

  /** Process the page body, parsed with the given format. */
  async processPage(format: SourceFormat): Promise<MdastNode[]> {
    const tree = await this.parseTree(
      this.page.content,
      format,
      this.pageScope.filePath
    );
    this.readImports(tree, this.pageScope);
    return toFlow(await this.processAll(tree.children, this.pageScope));
  }

  /**
   * Process only what the page's `<llms-only>` tags hold, for a page whose
   * other content comes from built HTML.
   */
  async processLlmsOnly(format: SourceFormat): Promise<{
    readonly content: readonly LlmsOnlyNodes[];
    readonly footnotes: readonly MdastNode[];
  }> {
    const parsed = this.parseTags(this.page.content, format);
    const tags: MdastNode[] = [];
    const collect = (node: MdastNode): void => {
      if (isLlmsOnly(node)) {
        const inline = node.type === 'mdxJsxTextElement';
        const children = projectLlmsChildren(node.children ?? []);
        tags.push({
          type: LLMS_ONLY_NODE,
          inline,
          children: inline
            ? [{ type: 'paragraph', children, data: { isPartOfLine: true } }]
            : children,
        });
      } else if (!isLlmsIgnore(node)) {
        node.children?.forEach(collect);
      }
    };
    parsed.children.forEach(collect);

    const root: MdastRoot = {
      type: 'root',
      children: [
        ...parsed.children.filter((node) => node.type === 'mdxjsEsm'),
        ...tags,
      ],
    };
    appendReferencedDefinitions(root, {
      ...parsed,
      children: projectLlmsChildren(parsed.children),
    });
    const tree = inlineReferences(
      await this.finishTree(root, format, this.pageScope.filePath)
    );
    this.readImports(tree, this.pageScope);
    const nodes = await this.processAll(tree.children, this.pageScope);
    return {
      content: nodes
        .filter((node) => node.type === LLMS_ONLY_NODE)
        .map((node) => {
          const children = toFlow(node.children ?? []);
          const [only] = children;
          return node.inline &&
            children.length === 1 &&
            only?.type === 'paragraph'
            ? { inline: true, nodes: only.children ?? [] }
            : { inline: false, nodes: children };
        }),
      footnotes: nodes.filter((node) => node.type === 'footnoteDefinition'),
    };
  }

  /** Process what `renderPage` returned. */
  async processRendered(result: string | MdastRoot): Promise<MdastNode[]> {
    return typeof result === 'string'
      ? this.parse(result, 'md', this.pageScope)
      : toFlow(await this.processAll(result.children, this.pageScope));
  }

  private unsupported(problem: string): void {
    this.problems.add(problem);
    this.options.logger.debug(`${this.page.routePath}: ${problem}`);
  }

  private async parseTree(
    content: string,
    format: SourceFormat,
    filePath: string | undefined
  ): Promise<MdastRoot> {
    const parsed = this.parseTags(content, format);
    return this.finishTree(
      this.options.visibilityTags
        ? { ...parsed, children: projectLlmsChildren(parsed.children) }
        : parsed,
      format,
      filePath
    );
  }

  /** Parse with the visibility tags of either format as elements. */
  private parseTags(content: string, format: SourceFormat): MdastRoot {
    const { parser, visibilityTags } = this.options;
    const parsed = parser.parse(content, format);
    return visibilityTags && format === 'md' && mayHaveTags(content)
      ? withTagElements(parsed, content, (text) => parser.parse(text, 'md'))
      : parsed;
  }

  private async finishTree(
    root: MdastRoot,
    format: SourceFormat,
    filePath: string | undefined
  ): Promise<MdastRoot> {
    const tree = await this.options.parser.run(
      markFlowElements(root) as MdastRoot,
      format,
      filePath
    );
    return renameFootnotes(tree, this.footnoteLabels) as MdastRoot;
  }

  private async parse(
    content: string,
    format: SourceFormat,
    scope: Scope
  ): Promise<MdastNode[]> {
    const text = dedent(content);
    const tree = inlineReferences(
      await this.parseTree(text, format, scope.filePath)
    );
    const inner: Scope = {
      ...scope,
      content: text,
      bindings: new Map(scope.bindings),
      partials: new Map(scope.partials),
      allowHtml: scope.allowHtml || format === 'md',
      preformatted: false,
    };
    this.readImports(tree, inner);
    return toFlow(await this.processAll(tree.children, inner));
  }

  private readImports(tree: MdastRoot, scope: Scope): void {
    for (const node of tree.children) {
      if (node.type === 'mdxjsEsm') {
        for (const { local, source } of readEsm(node, scope.bindings)) {
          if (/\.mdx?$/i.test(source)) {
            scope.partials.set(
              local,
              this.resolveImport('partial', source, scope.filePath)
            );
          } else if (isJsonFile(source)) {
            scope.bindings.set(local, () =>
              this.jsonReader(scope.filePath)(source)
            );
          }
        }
      }
    }
  }

  /** Read the JSON files that one file imports or requires. */
  private jsonReader(importer: string | undefined): JsonReader {
    return (source) => {
      const fail = (problem: string): never => {
        this.unsupported(problem);
        throw new NotStaticError(problem);
      };
      const file = this.resolveImport('JSON file', source, importer);
      if ('problem' in file) {
        return fail(file.problem);
      }
      this.dependencies.add(file.path);
      try {
        // Rules read attributes synchronously.
        return fs.readJsonSync(file.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
        return fail(
          `JSON file not found: ${path.relative(this.page.siteDir, file.path)}`
        );
      }
    };
  }

  private resolveImport(
    kind: 'partial' | 'JSON file',
    source: string,
    importer: string | undefined
  ): ImportedFile {
    const { siteDir } = this.page;
    const aliases = Object.entries({
      '@site': '.',
      ...this.options.source.aliases,
    })
      .map(([name, target]) => ({ name, dir: path.resolve(siteDir, target) }))
      .sort((left, right) => right.name.length - left.name.length);

    let resolved: string | undefined;
    if (/^\.{1,2}\//.test(source)) {
      resolved = importer && path.resolve(path.dirname(importer), source);
    } else {
      const alias = aliases.find(({ name }) =>
        source.startsWith(`${name.replace(/\/$/, '')}/`)
      );
      resolved =
        alias &&
        path.resolve(
          alias.dir,
          source.slice(alias.name.replace(/\/$/, '').length + 1)
        );
    }
    if (!resolved) {
      return { problem: `unresolved ${kind} "${source}"` };
    }
    const file = resolved;
    const allowed = aliases.some(({ dir }) => {
      const relative = path.relative(dir, file);
      return !relative.startsWith('..') && !path.isAbsolute(relative);
    });
    return allowed
      ? { path: file }
      : {
          problem: `${kind} "${source}" is outside the site directory and the configured aliases`,
        };
  }

  private async includePartial(
    node: MdastNode,
    partial: ImportedFile,
    scope: Scope
  ): Promise<MdastNode[]> {
    if ('problem' in partial) {
      return this.unresolvedPartial(node, partial.problem, scope);
    }
    const { markdownConfig, admonitionKeywords } = this.options;
    const filePath = partial.path;
    if (!(await fs.pathExists(filePath))) {
      return this.unresolvedPartial(
        node,
        `partial not found: ${path.relative(this.page.siteDir, filePath)}`,
        scope
      );
    }
    this.dependencies.add(filePath);
    const { frontMatter, content: body } = await originalParseFrontMatter(
      markdownConfig
    )({
      filePath,
      fileContent: await fs.readFile(filePath, 'utf8'),
      defaultParseFrontMatter: DEFAULT_PARSE_FRONT_MATTER,
    });
    const content = preprocessSource(
      body,
      filePath,
      markdownConfig,
      admonitionKeywords
    );
    const props = {
      ...this.attributesOf(node, scope),
      children: new RenderedNodes(await this.childrenOf(node, scope)),
    };
    const inner: Scope = {
      filePath,
      content,
      bindings: new Map<string, () => unknown>([
        ['frontMatter', (): unknown => frontMatter],
        ['props', (): unknown => props],
        [JSON_READER, (): JsonReader => this.jsonReader(filePath)],
      ]),
      partials: new Map(),
      allowHtml: false,
      preformatted: false,
      depth: scope.depth + 1,
    };
    const tree = inlineReferences(
      await this.parseTree(
        content,
        getSourceFormat(filePath, frontMatter, markdownConfig?.format),
        filePath
      )
    );
    this.readImports(tree, inner);
    return toFlow(await this.processAll(tree.children, inner));
  }

  private unresolvedPartial(
    node: MdastNode,
    problem: string,
    scope: Scope
  ): Promise<MdastNode[]> {
    this.unsupported(problem);
    return this.keepsUnknown
      ? this.keepElement(node, scope)
      : Promise.resolve([]);
  }

  private contextFor(scope: Scope): SourceContext {
    const inner: Scope = { ...scope, depth: scope.depth + 1 };
    return {
      ...this.page,
      attributes: (node) => this.attributesOf(node, inner),
      children: (node) => this.childrenOf(node, inner),
      parse: (markdown, options) =>
        this.parse(markdown, options?.format ?? 'mdx', inner),
      toMarkdown: (nodes) =>
        this.options.serializer
          .stringify({
            type: 'root',
            children: toFlow(
              Array.isArray(nodes) ? nodes : [nodes as MdastNode]
            ).flatMap((node) =>
              node.type === 'root' ? (node.children ?? []) : [node]
            ),
          })
          .trimEnd(),
    };
  }

  private attributesOf(node: MdastNode, scope: Scope): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    const set = (name: string, value: unknown): void => {
      Object.defineProperty(result, name, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    };
    const evaluateOrSkip = (name: string, expression: MdastNode): unknown => {
      try {
        return evaluateExpressionNode(expression, scope.bindings);
      } catch (error) {
        if (!(error instanceof NotStaticError)) {
          throw error;
        }
        this.options.logger.debug(
          `${this.page.routePath}: attribute ${name} of <${String(node.name)}> is not static (${error.message})`
        );
        return undefined;
      }
    };
    for (const attribute of (node.attributes ?? []) as MdastNode[]) {
      if (attribute.type === 'mdxJsxExpressionAttribute') {
        const spread = attribute.data?.estree?.body[0]?.expression;
        const argument = spread?.properties?.[0]?.argument;
        if (argument) {
          const bindings: Bindings = new Map(scope.bindings);
          bindLazily(bindings, '', argument);
          try {
            for (const [name, value] of Object.entries(
              Object(bindings.get('')?.())
            )) {
              set(name, value);
            }
          } catch (error) {
            if (!(error instanceof NotStaticError)) {
              throw error;
            }
          }
        }
      } else {
        const { name, value } = attribute;
        if (value !== null && typeof value === 'object') {
          set(name, evaluateOrSkip(name, value as MdastNode));
        } else {
          set(name, value ?? true);
        }
      }
    }
    return result;
  }

  private async childrenOf(
    node: MdastNode,
    scope: Scope
  ): Promise<MdastNode[]> {
    if (node.preformatted) {
      return this.processAll(node.children ?? [], {
        ...scope,
        preformatted: true,
      });
    }
    const children = await this.processAll(node.children ?? [], scope);
    return isPhrasing(node) || node.type === 'paragraph'
      ? tidyPhrasing(children, { trim: false })
      : toFlow(children);
  }

  private async processAll(
    nodes: readonly MdastNode[],
    scope: Scope,
    isInParagraph = false
  ): Promise<MdastNode[]> {
    if (scope.depth > MAX_DEPTH) {
      throw new Error(
        'components are nested too deeply; does a partial or handler include itself?'
      );
    }
    const result: MdastNode[] = [];
    for (const node of nodes) {
      const processed = await this.processNode(node, scope);
      // A block of its own stays one, also when it becomes a link or text.
      const isBlock =
        !isInParagraph &&
        !scope.preformatted &&
        (node.type === 'mdxJsxFlowElement' ||
          node.type === 'mdxFlowExpression');
      result.push(...(isBlock ? toFlow(processed) : processed));
    }
    return result;
  }

  private async inlineChildren(
    node: MdastNode,
    scope: Scope
  ): Promise<MdastNode[]> {
    return toPhrasing(await this.processAll(node.children ?? [], scope));
  }

  private async processNode(
    node: MdastNode,
    scope: Scope
  ): Promise<MdastNode[]> {
    if (isKept(node)) {
      return [node];
    }
    switch (node.type) {
      case 'root':
        return this.processAll(node.children ?? [], scope);
      case 'mdxjsEsm':
      case 'comment':
      case 'yaml':
      case 'toml':
        return [];
      case 'html':
        return this.processHtml(node, scope);
      case 'mdxFlowExpression':
      case 'mdxTextExpression':
        return this.processExpression(node, scope);
      case 'mdxJsxFlowElement':
      case 'mdxJsxTextElement':
        return this.processElement(node as MdxJsxElement, scope);
      case 'containerDirective':
        return this.processDirective(node, scope);
      case 'paragraph': {
        const [only, ...split] = toFlow(
          await this.processAll(node.children ?? [], scope, true)
        );
        if (!only) {
          return [];
        }
        return only.type === 'paragraph' && split.length === 0
          ? [{ ...node, children: only.children ?? [] }]
          : [only, ...split];
      }
      case 'heading': {
        const children = withoutHeadingId(
          tidyPhrasing(await this.inlineChildren(node, scope))
        );
        return children.length > 0 ? [{ ...node, children }] : [];
      }
      case 'tableCell':
        return [
          {
            ...node,
            children: toCellContent(
              await this.processAll(node.children ?? [], scope)
            ),
          },
        ];
      case 'code':
        return [
          {
            ...node,
            // The metastring is for the renderer; `js{1,3}` is `js`.
            lang: String(node.lang ?? '').replace(/\{.*$/, '') || null,
            meta: null,
          },
        ];
      case 'link':
      case 'linkReference':
      case 'emphasis':
      case 'strong':
      case 'delete': {
        const children = tidyPhrasing(await this.inlineChildren(node, scope), {
          trim: false,
        });
        if (children.length === 0 && node.type !== 'link') {
          return [];
        }
        return [
          this.withResolvedUrl(
            { ...node, children: nestable(node.type, children) },
            scope
          ),
        ];
      }
      case 'image':
      case 'definition':
        return [this.withResolvedUrl(node, scope)];
      default: {
        if (!node.children) {
          return [node];
        }
        const children = await this.processAll(node.children, scope);
        return [
          {
            ...node,
            children: ['blockquote', 'listItem', 'footnoteDefinition'].includes(
              node.type
            )
              ? toFlow(children)
              : children,
          },
        ];
      }
    }
  }

  /** Resolve links to files next to the file they were written in. */
  private withResolvedUrl(node: MdastNode, scope: Scope): MdastNode {
    if (typeof node.url !== 'string') {
      return node;
    }
    const resolved = this.options.resolveFileUrl(
      node.url,
      scope.filePath,
      node.type === 'image' ? 'image' : 'link'
    );
    if ('problem' in resolved) {
      this.unsupported(resolved.problem);
      return this.keepsUnknown ? keep(node) : node;
    }
    if ('inlinedImage' in resolved) {
      this.dependencies.add(resolved.inlinedImage);
      return textNode(String(node.alt ?? ''));
    }
    if (resolved.file) {
      this.dependencies.add(resolved.file);
    }
    return resolved.url === node.url ? node : { ...node, url: resolved.url };
  }

  private processHtml(node: MdastNode, scope: Scope): MdastNode[] {
    const value = String(node.value)
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();
    if (value === '') {
      return [];
    }
    if (/^<br\s*\/?>$/i.test(value)) {
      return [{ type: 'break' }];
    }
    const tag = /^<\/?(?<name>[a-z][\w-]*)/i.exec(value)?.groups?.name;
    if (!scope.allowHtml) {
      this.unsupported(`raw HTML in a CommonMark file (<${tag ?? '!'}>)`);
    }
    // A single tag inside a line is a node of its own, e.g. `a <b>c</b>`.
    const inline = !value.includes('\n') && /^<[^<>]*>$/.test(value);
    return [{ type: 'html', value, data: { inline } }];
  }

  private renderValue(value: unknown, scope: Scope): MdastNode[] {
    if (value === undefined || value === null || typeof value === 'boolean') {
      return [];
    }
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value);
      return text === ''
        ? []
        : [
            textNode(
              scope.preformatted ? text : text.replace(/\s*\n\s*/g, ' ')
            ),
          ];
    }
    if (value instanceof RenderedNodes) {
      return value.nodes;
    }
    if (Array.isArray(value)) {
      return value.flatMap((item) => this.renderValue(item, scope));
    }
    throw new NotStaticError('object');
  }

  private processExpression(node: MdastNode, scope: Scope): MdastNode[] {
    if (isEmptyExpression(node)) {
      return [];
    }
    try {
      return this.renderValue(
        evaluateExpressionNode(node, scope.bindings),
        scope
      );
    } catch (error) {
      if (!(error instanceof NotStaticError)) {
        throw error;
      }
      this.unsupported(`expression {${describeExpression(node)}}`);
      // As `html` it is written out unescaped, also as part of code.
      return this.keepsUnknown
        ? [
            keep({
              type: 'html',
              value: expressionText(node, scope.content),
              data: { inline: node.type === 'mdxTextExpression' },
            }),
          ]
        : [];
    }
  }

  private async processDirective(
    node: MdastNode,
    scope: Scope
  ): Promise<MdastNode[]> {
    const children = [...(node.children ?? [])];
    const label = children[0]?.data?.directiveLabel
      ? children.shift()
      : undefined;
    if (this.options.admonitionKeywords.includes(String(node.name))) {
      const attribute = (name: string, value: unknown): MdastNode => ({
        type: 'mdxJsxAttribute',
        name,
        value,
      });
      const titleText = label
        ? markdownNodeText(label)
        : node.attributes?.title;
      return this.processElement(
        {
          type: 'mdxJsxFlowElement',
          name: 'Admonition',
          attributes: [
            attribute('type', node.name),
            ...(titleText ? [attribute('title', titleText)] : []),
          ],
          children,
          data: label
            ? { admonitionTitle: await this.inlineChildren(label, scope) }
            : {},
        },
        scope
      );
    }

    // Not an admonition: keep the author's fences as text.
    const start = node.position?.start?.offset;
    const opening =
      typeof start === 'number' && scope.content.startsWith(':::', start)
        ? (scope.content.slice(start).split('\n', 1)[0] ?? '').trim()
        : `:::${String(node.name)}`;
    const line = (value: string): MdastNode => ({
      type: 'paragraph',
      children: [textNode(value)],
    });
    return [
      line(opening),
      ...toFlow(await this.processAll(children, scope)),
      line(/^:+/.exec(opening)?.[0] ?? ':::'),
    ];
  }

  private async processElement(
    node: MdxJsxElement,
    scope: Scope
  ): Promise<MdastNode[]> {
    const { visibilityTags } = this.options;
    if (node.name === null || (visibilityTags && isLlmsOnly(node))) {
      return this.childrenOf(node, scope);
    }
    if (visibilityTags && isLlmsIgnore(node)) {
      return [];
    }
    const { name } = node;
    const inner: Scope = { ...scope, depth: scope.depth + 1 };
    const { components = {} } = this.options.source;
    const rule = Object.prototype.hasOwnProperty.call(components, name)
      ? components[name]
      : undefined;
    if (rule === 'remove') {
      return [];
    }
    if (rule === 'unwrap') {
      return this.childrenOf(node, inner);
    }
    if (rule) {
      let result: ComponentHandlerResult;
      try {
        result = await rule(node, this.contextFor(scope));
        if (typeof result !== 'string') {
          (Array.isArray(result) ? result : [result ?? textNode('')]).forEach(
            assertNode
          );
        }
      } catch (error) {
        throw new Error(
          `component <${name}>: ${error instanceof Error ? error.message : String(error)}`
        );
      }
      if (result !== undefined) {
        return this.acceptHandlerResult(node, result, inner);
      }
    }

    const partial = scope.partials.get(name);
    if (partial) {
      return this.includePartial(node, partial, scope);
    }
    if (name === 'Admonition') {
      return convertAdmonition(node, this.contextFor(scope));
    }
    if (name === 'Head') {
      return [];
    }
    if (name === 'Fragment' || name === 'React.Fragment') {
      return this.childrenOf(node, inner);
    }
    const converted = await convertHtmlElement(node, this.contextFor(scope));
    if (converted) {
      return converted;
    }

    return this.unknownElement(node, inner);
  }

  /** Whether JSX that nothing handles stays in the Markdown. */
  private get keepsUnknown(): boolean {
    return (this.options.source.unknownComponents ?? 'keep') === 'keep';
  }

  private unknownElement(node: MdastNode, scope: Scope): Promise<MdastNode[]> {
    this.unsupported(`component <${String(node.name)}>`);
    if (this.keepsUnknown) {
      return this.keepElement(node, scope);
    }
    return this.options.source.unknownComponents === 'remove'
      ? Promise.resolve([])
      : this.childrenOf(node, scope);
  }

  /** Keep the tag as the author wrote it, with its content processed. */
  private async keepElement(
    node: MdastNode,
    scope: Scope
  ): Promise<MdastNode[]> {
    const children = await this.processAll(node.children ?? [], scope);
    const inline =
      node.type === 'mdxJsxTextElement' ||
      // Written on one line: `<Badge>new</Badge>`.
      (children.length > 0 && children.every(isPhrasing));
    return [
      keep({
        ...node,
        type: inline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement',
        attributes: writtenAttributes(node),
        children: inline
          ? tidyPhrasing(toPhrasing(children), { trim: false })
          : toFlow(children),
      }),
    ];
  }

  private async acceptHandlerResult(
    node: MdxJsxElement,
    result: Exclude<ComponentHandlerResult, undefined>,
    scope: Scope
  ): Promise<MdastNode[]> {
    if (result === null) {
      return [];
    }
    const inline = node.type === 'mdxJsxTextElement';
    if (typeof result === 'string') {
      const nodes = await this.parse(result, 'md', scope);
      const [only] = nodes;
      return inline && nodes.length === 1 && only?.type === 'paragraph'
        ? (only.children ?? [])
        : nodes;
    }
    const nodes = Array.isArray(result) ? result : [result];
    const processed: MdastNode[] = [];
    for (const item of nodes) {
      if (item === node) {
        // Returned untouched: the same as "not handled".
        processed.push(...(await this.unknownElement(node, scope)));
      } else if (containsMdx(item) || item.type === 'root') {
        processed.push(...(await this.processNode(item, scope)));
      } else {
        processed.push(item);
      }
    }
    return processed;
  }
}
