/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { toMessageRelativeFilePath } from '@docusaurus/utils';

import {
  convertAdmonition,
  convertCodeBlock,
  convertDetails,
  convertHtmlElement,
  convertTabItem,
  convertTabs,
} from './html-elements.js';
import { expressionText, isKept, keep, writtenAttributes } from './jsx.js';
import {
  isPhrasing,
  nestable,
  textNode,
  tidyPhrasing,
  toCellContent,
  toFlow,
  toPhrasing,
} from './phrasing.js';
import {
  bindLazily,
  evaluateExpressionNode,
  isEmptyExpression,
  NotStaticError,
  readEsm,
  usesNames,
} from './static-eval.js';
import { hasLlmsTag, UnhandledTagError } from '../../llms-tags.js';

import type { MdxCompiler } from './mdx-compiler.js';
import type { ParsedMdx, SourceFile, SourceReader } from './reader.js';
import type { SourceSerializer } from './serializer.js';
import type { SiteCompilers } from './site-compilers.js';
import type { SiteFiles } from './site-files.js';
import type { Bindings } from './static-eval.js';
import type {
  ComponentHandler,
  ComponentHandlerResult,
  ComponentRule,
  MdastNode,
  MdastRoot,
  MdxJsxElement,
  SourceContext,
  UnknownComponentsPolicy,
} from '../../types/index.js';

/** Guards against partials or handlers that include themselves. */
const MAX_DEPTH = 100;

/** Already processed nodes travelling through an expression value. */
class RenderedNodes {
  readonly nodes: MdastNode[];

  constructor(nodes: MdastNode[]) {
    this.nodes = nodes;
  }
}

/** What a piece of source can see: its file, imports, exports and props. */
interface Scope {
  readonly filePath: string;
  readonly compiler: MdxCompiler;
  readonly text: string;
  readonly bindings: Bindings;
  /** Absolute paths by component name; undefined if a path is unknown. */
  readonly partials: Map<string, string | undefined>;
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

/** What all documents of a build share. */
export interface DocumentOptions {
  readonly components: Readonly<Record<string, ComponentRule>>;
  readonly unknownComponents: UnknownComponentsPolicy;
  readonly reader: SourceReader;
  readonly compilers: SiteCompilers;
  readonly files: SiteFiles;
  readonly serializer: SourceSerializer;
}

type BuiltInRule = (
  _node: MdastNode,
  _ctx: SourceContext
) => Promise<MdastNode[]>;

/** Rules for components of the theme, and the attribute with their label. */
const BUILT_IN_RULES: ReadonlyMap<string, [BuiltInRule, string?]> = new Map([
  ['Admonition', [convertAdmonition, 'title']],
  ['CodeBlock', [convertCodeBlock, 'title']],
  ['Details', [convertDetails, 'summary']],
  ['TabItem', [convertTabItem, 'label']],
  ['Tabs', [convertTabs]],
]);

/** The `title="..."` of a code block's metastring. */
const FENCE_TITLE = /(?<!\S)title=(?<quote>["']).*?\k<quote>/;

/** Longer data of a component would drown the text around it. */
const MAX_ATTRIBUTE_LENGTH = 2000;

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

/** Turns the MDX of one page into plain mdast. */
export class SourceDocument {
  /** Components and expressions that have no Markdown form. */
  readonly unhandled = new Set<string>();
  /** Labels in use: partials can define the same ones. */
  private readonly footnoteLabels = new Set<string>();
  private readonly pageScope: Scope;

  constructor(
    private readonly page: SourcePage,
    private readonly options: DocumentOptions,
    compiler: MdxCompiler,
    private readonly source?: SourceFile
  ) {
    const filePath = source && page.sourcePath;
    this.pageScope = {
      // Text of hooks needs a file to be relative to.
      filePath: filePath ?? `${page.siteDir}/index.mdx`,
      compiler,
      text: source?.text ?? '',
      bindings: this.bindingsFor(page.frontMatter),
      partials: new Map(),
      preformatted: false,
      depth: 0,
    };
  }

  /** Context for `renderPage` and `transformOutput`. */
  get context(): SourceContext {
    return this.contextFor(this.pageScope);
  }

  /** Process the page's source, or what `renderPage` returned instead. */
  async process(rendered?: string | MdastRoot): Promise<MdastNode[]> {
    if (typeof rendered === 'string') {
      return this.parse(rendered, 'md', this.pageScope);
    }
    let tree = rendered;
    if (!tree) {
      tree = renameFootnotes(
        this.source?.tree ?? { type: 'root', children: [] },
        this.footnoteLabels
      ) as MdastRoot;
      this.readImports(tree, this.pageScope);
    }
    return toFlow(await this.processAll(tree.children, this.pageScope));
  }

  private bindingsFor(frontMatter: unknown): Bindings {
    return new Map([['frontMatter', (): unknown => frontMatter]]);
  }

  /** Process a parsed file or text with names of its own. */
  private async processParsed(
    { tree, text }: ParsedMdx,
    scope: Scope
  ): Promise<MdastNode[]> {
    const root = inlineReferences(
      renameFootnotes(tree, this.footnoteLabels) as MdastRoot
    );
    const inner: Scope = { ...scope, text, preformatted: false };
    this.readImports(root, inner);
    return toFlow(await this.processAll(root.children, inner));
  }

  private async parse(
    markdown: string,
    format: 'md' | 'mdx',
    scope: Scope
  ): Promise<MdastNode[]> {
    const { filePath, compiler } = scope;
    return this.processParsed(
      await this.options.reader.parse(
        dedent(markdown),
        format,
        filePath,
        compiler
      ),
      {
        ...scope,
        bindings: new Map(scope.bindings),
        partials: new Map(scope.partials),
      }
    );
  }

  private readImports(tree: MdastRoot, scope: Scope): void {
    const { files } = this.options;
    const { bindings, partials, filePath } = scope;
    const load = (request: string): unknown => files.require(request, filePath);
    if (!bindings.has('require')) {
      bindings.set('require', () => load);
    }
    for (const node of tree.children) {
      if (node.type !== 'mdxjsEsm') {
        continue;
      }
      for (const { local, imported, source } of readEsm(node, bindings)) {
        if (/\.mdx?$/i.test(source) && !source.includes('!')) {
          if (imported === 'default') {
            partials.set(local, files.resolve(source, filePath));
          }
        } else if (source === '@docusaurus/useBaseUrl') {
          bindings.set(local, () => files.withBaseUrl);
        } else {
          bindings.set(local, () => {
            const loaded = load(source) as Record<string, unknown>;
            // All of a JSON file is its default export.
            return imported === 'default' && /\.json$/i.test(source)
              ? (loaded.default ?? loaded)
              : loaded[imported];
          });
        }
      }
    }
  }

  private async includePartial(
    node: MdastNode,
    filePath: string,
    scope: Scope
  ): Promise<MdastNode[]> {
    const { compilers, reader } = this.options;
    const file = await reader.readPartial(filePath);
    const props = {
      ...this.attributesOf(node, scope),
      children: new RenderedNodes(await this.childrenOf(node, scope)),
    };
    const bindings = this.bindingsFor(file.frontMatter);
    bindings.set('props', () => props);
    return this.processParsed(file, {
      ...scope,
      filePath,
      compiler: compilers.forFile(filePath),
      bindings,
      partials: new Map(),
      depth: scope.depth + 1,
    });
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
        this.page.logger.debug(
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
    let line: MdastNode[] = [];
    let end: { line: number; column: number } | undefined;
    for (const node of nodes) {
      const processed = await this.processNode(node, scope);
      const isBlock =
        !isInParagraph &&
        !scope.preformatted &&
        (node.type === 'mdxJsxFlowElement' ||
          node.type === 'mdxFlowExpression');
      const start = node.position?.start;
      // A block of its own stays one, also when it becomes a link or text. But
      // MDX makes separate blocks of a line that only has JSX, `<A /> <B />`.
      if (isBlock && end && start?.line === end.line) {
        line.push(...(start.column > end.column ? [textNode(' ')] : []));
      } else {
        result.push(...toFlow(line));
        line = [];
      }
      end = isBlock ? node.position?.end : undefined;
      (isBlock ? line : result).push(...processed);
    }
    result.push(...toFlow(line));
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
        const children = tidyPhrasing(await this.inlineChildren(node, scope));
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
            // The rest is for the renderer, also in `js{1,3}`.
            lang: String(node.lang ?? '').replace(/\{.*$/, '') || null,
            meta: FENCE_TITLE.exec(String(node.meta ?? ''))?.[0] ?? null,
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
        return this.withFileUrl(
          { ...node, children: nestable(node.type, children) },
          scope
        );
      }
      case 'image':
        return this.withFileUrl(node, scope);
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

  /** Give a Markdown image or link to a file the URL of the built file. */
  private withFileUrl(node: MdastNode, scope: Scope): MdastNode[] {
    const required = node.data?.requiredFile;
    if (!required) {
      return [node];
    }
    const { default: url } = this.options.files.require(
      required.file,
      scope.filePath
    ) as { default: string };
    if (url) {
      return [{ ...node, url: `${url}${required.suffix}` }];
    }
    return node.type === 'image'
      ? [textNode(String(node.alt))]
      : (node.children ?? []);
  }

  private processHtml(node: MdastNode, scope: Scope): MdastNode[] {
    const value = String(node.value)
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();
    if (value === '') {
      return [];
    }
    this.assertNoLlmsTag(value, scope);
    if (/^<br\s*\/?>$/i.test(value)) {
      return [{ type: 'break' }];
    }
    // A single tag inside a line is a node of its own, e.g. `a <b>c</b>`.
    const inline = !value.includes('\n') && /^<[^<>]*>$/.test(value);
    return [{ type: 'html', value, data: { inline } }];
  }

  /** Whoever applies the tags leaves none, so nobody does. */
  private assertNoLlmsTag(html: string, scope: Scope): void {
    if (hasLlmsTag(html)) {
      throw new UnhandledTagError(toMessageRelativeFilePath(scope.filePath));
    }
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
      this.unhandled.add(`{${describeExpression(node)}}`);
      // As `html` it is written out unescaped, also as part of code.
      return this.keepsUnknown
        ? [
            keep({
              type: 'html',
              value: expressionText(node, scope.text),
              data: { inline: node.type === 'mdxTextExpression' },
            }),
          ]
        : [];
    }
  }

  private async processElement(
    node: MdxJsxElement,
    scope: Scope
  ): Promise<MdastNode[]> {
    const { name } = node;
    if (name === null) {
      return this.childrenOf(node, scope);
    }
    this.assertNoLlmsTag(`<${name}`, scope);
    const inner: Scope = { ...scope, depth: scope.depth + 1 };
    const { components } = this.options;
    const rule = Object.prototype.hasOwnProperty.call(components, name)
      ? components[name]
      : undefined;
    switch (rule) {
      case 'keep':
        return this.keepElement(node, inner);
      case 'remove':
        return [];
      case 'unwrap':
        return this.childrenOf(node, inner);
      case undefined:
        break;
      default: {
        const result = await this.runRule(rule, node, scope);
        if (result !== undefined) {
          return this.acceptHandlerResult(node, result, inner);
        }
      }
    }

    if (scope.partials.has(name)) {
      const file = scope.partials.get(name);
      return file
        ? this.includePartial(node, file, scope)
        : this.unknownElement(node, inner);
    }
    if (name === 'Head') {
      return [];
    }
    if (name === 'Fragment' || name === 'React.Fragment') {
      return this.childrenOf(node, inner);
    }
    const ctx = this.contextFor(scope);
    const [convertBuiltIn, label = ''] = BUILT_IN_RULES.get(name) ?? [];
    const attributes = ctx.attributes(node);
    // A label made of JSX would be lost.
    const isReadable =
      !(label in attributes) || attributes[label] !== undefined;
    return (
      (isReadable && (await convertBuiltIn?.(node, ctx))) ||
      (await convertHtmlElement(node, ctx)) ||
      this.unknownElement(node, inner)
    );
  }

  private async runRule(
    rule: ComponentHandler,
    node: MdxJsxElement,
    scope: Scope
  ): Promise<ComponentHandlerResult> {
    try {
      const result = await rule(node, this.contextFor(scope));
      if (typeof result !== 'string') {
        (Array.isArray(result) ? result : [result ?? textNode('')]).forEach(
          assertNode
        );
      }
      return result;
    } catch (error) {
      if (error instanceof UnhandledTagError) {
        throw error;
      }
      throw new Error(
        `component <${node.name}>: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /** Whether JSX that nothing handles stays in the Markdown. */
  private get keepsUnknown(): boolean {
    return ['keep', 'throw'].includes(this.options.unknownComponents);
  }

  private unknownElement(node: MdastNode, scope: Scope): Promise<MdastNode[]> {
    if (this.keepsUnknown) {
      this.unhandled.add(`<${node.name}>`);
      return this.keepElement(node, scope);
    }
    return this.options.unknownComponents === 'remove'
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
        attributes: writtenAttributes(node).map((attribute) =>
          this.withValue(attribute, scope)
        ),
        children: inline
          ? tidyPhrasing(toPhrasing(children), { trim: false })
          : toFlow(children),
      }),
    ];
  }

  /** Names mean nothing outside the file, so write what they stand for. */
  private withValue(attribute: MdastNode, scope: Scope): MdastNode {
    const expression = attribute.value as MdastNode | string | null | undefined;
    if (
      typeof expression !== 'object' ||
      !expression ||
      !usesNames(expression)
    ) {
      return attribute;
    }
    let value: unknown;
    try {
      value = evaluateExpressionNode(expression, scope.bindings);
    } catch (error) {
      if (!(error instanceof NotStaticError)) {
        throw error;
      }
    }
    if (typeof value === 'string') {
      return { ...attribute, value };
    }
    const json =
      value instanceof RenderedNodes ? undefined : JSON.stringify(value);
    return json === undefined || json.length > MAX_ATTRIBUTE_LENGTH
      ? attribute
      : { ...attribute, value: { ...expression, value: json } };
  }

  private async acceptHandlerResult(
    node: MdxJsxElement,
    result: Exclude<ComponentHandlerResult, undefined>,
    scope: Scope
  ): Promise<MdastNode[]> {
    if (result === null) {
      return [];
    }
    if (typeof result === 'string') {
      const nodes = await this.parse(result, 'md', scope);
      const [only] = nodes;
      return node.type === 'mdxJsxTextElement' &&
        nodes.length === 1 &&
        only?.type === 'paragraph'
        ? (only.children ?? [])
        : nodes;
    }
    const processed: MdastNode[] = [];
    for (const item of Array.isArray(result) ? result : [result]) {
      if (item === node) {
        processed.push(...(await this.keepElement(node, scope)));
      } else if (containsMdx(item) || item.type === 'root') {
        processed.push(...(await this.processNode(item, scope)));
      } else {
        processed.push(item);
      }
    }
    return processed;
  }
}
