/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { Logger, PluginInput } from './public';

/** What a route's Markdown is generated from. */
export type ContentSource = 'html' | 'source';

/**
 * Any mdast node, including MDX nodes and nodes added by remark plugins.
 * Every node type exported by `mdast` is assignable to it.
 */
export interface MdastNode {
  type: string;
  value?: unknown;
  children?: MdastNode[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- lets every mdast interface and custom node be assigned without a cast
  [key: string]: any;
}

/** Root of an mdast tree. */
export interface MdastRoot extends MdastNode {
  type: 'root';
  children: MdastNode[];
}

/**
 * An MDX JSX element as passed to a component handler. `children` and
 * `attributes` are raw: read them through `ctx.children(node)` and
 * `ctx.attributes(node)`.
 */
export interface MdxJsxElement extends MdastNode {
  /** Block element (`mdxJsxFlowElement`) or inline (`mdxJsxTextElement`) */
  type: 'mdxJsxFlowElement' | 'mdxJsxTextElement';
  /** Tag name as written, e.g. `Card` or `Tabs.Item`; null for `<>` */
  name: string | null;
  attributes: MdastNode[];
  children: MdastNode[];
}

/** Options for {@link SourceContext.parse}. */
export interface SourceParseOptions {
  /**
   * `'mdx'` (default) understands JSX and `{expressions}`; `'md'` is
   * CommonMark, where `{` and `<` are ordinary text or HTML.
   */
  readonly format?: 'mdx' | 'md';
}

/**
 * Passed to component handlers, `renderPage` and `transformOutput`.
 */
export interface SourceContext {
  /** Absolute path of the page's source; undefined if the route has none */
  readonly sourcePath: string | undefined;
  /** Route path, including the site's `baseUrl` */
  readonly routePath: string;
  /** Absolute path of the site directory */
  readonly siteDir: string;
  /** The page's front matter, `{}` when there is no Markdown source */
  readonly frontMatter: Readonly<Record<string, unknown>>;
  /** The page's Markdown/MDX without front matter, `''` when there is none */
  readonly content: string;
  /**
   * Front matter title, else the page's H1, else the file name. For a route
   * without a Markdown source, the title of the built HTML page.
   */
  readonly title: string;
  /**
   * Front matter description. For a route without a Markdown source, the
   * meta description of the built HTML page.
   */
  readonly description: string | undefined;
  readonly logger: Logger;
  /**
   * Attribute values of a JSX element, with static expressions evaluated. An
   * attribute whose value cannot be evaluated is present with the value
   * `undefined`.
   */
  attributes: (_node: MdastNode) => Record<string, unknown>;
  /**
   * The node's children with every component, expression and partial already
   * turned into plain Markdown nodes. Block nodes for a block element, inline
   * nodes for an inline one.
   */
  children: (_node: MdastNode) => Promise<MdastNode[]>;
  /** Parse a Markdown/MDX string into processed block nodes. */
  parse: (
    _markdown: string,
    _options?: SourceParseOptions
  ) => Promise<MdastNode[]>;
  /** Serialize nodes the way the page itself is serialized. */
  toMarkdown: (_nodes: MdastNode | readonly MdastNode[]) => string;
}

/**
 * Result of a component handler:
 * - nodes: used as they are
 * - string: Markdown (CommonMark + GFM), parsed by the plugin
 * - null: remove the element
 * - undefined: not handled, use the default for this element
 */
export type ComponentHandlerResult =
  MdastNode | MdastNode[] | string | null | undefined;

/** Turns one MDX JSX element into Markdown. */
export type ComponentHandler = (
  _node: MdxJsxElement,
  _ctx: SourceContext
) => ComponentHandlerResult | Promise<ComponentHandlerResult>;

/** `'unwrap'` keeps only the children, `'remove'` drops the element. */
export type ComponentRule = ComponentHandler | 'unwrap' | 'remove';

/** What to do with a component nothing handles. */
export type UnknownComponentsPolicy = 'keep' | 'fallback' | 'unwrap' | 'remove';

export type RenderPageResult = string | MdastRoot | undefined;

/** Renders a whole page. `undefined` means: process it normally. */
export type RenderPage = (
  _ctx: SourceContext
) => RenderPageResult | Promise<RenderPageResult>;

/** Last step per document. */
export type TransformOutput = (
  _markdown: string,
  _ctx: SourceContext
) => string | Promise<string>;

/**
 * Options for `contentSource: 'source'`. Ignored for HTML routes.
 */
export interface SourceOptions {
  /** How to render MDX JSX elements, by tag name */
  readonly components?: Readonly<Record<string, ComponentRule>>;
  /**
   * What to do with components without a rule, and with anything else that
   * cannot be resolved from source: non-static expressions, unresolved
   * partials, file links and local assets.
   * - `'keep'` (default): leave it in the Markdown as written. The content of
   *   a component is still processed
   * - `'fallback'`: use the built HTML for the whole page
   * - `'unwrap'`: keep the component's children, drop the rest
   * - `'remove'`: drop the component with its children
   */
  readonly unknownComponents?: UnknownComponentsPolicy;
  /** Take over a whole page before normal processing */
  readonly renderPage?: RenderPage;
  /**
   * Unified plugins run on the source tree, while JSX nodes and code block
   * metastrings are still present. Syntax extensions such as `remark-math`
   * also apply to parsing.
   */
  readonly remarkPlugins?: readonly PluginInput[];
  /** Last step per document */
  readonly transformOutput?: TransformOutput;
  /** Make every document start with `# Title` (default: true) */
  readonly titleHeading?: boolean;
  /**
   * Emit the front matter description under the title
   * (default: 'omit')
   */
  readonly description?: 'omit' | 'paragraph' | 'blockquote';
  /**
   * `'resolve'` (default) applies `relativePaths`/`enableFiles` to internal
   * links, as in HTML mode. `'preserve'` keeps URLs as authored; links to
   * `.md`/`.mdx` files still become the URL of the target page.
   */
  readonly links?: 'resolve' | 'preserve';
  /**
   * Import aliases for Markdown partials, relative to the site directory,
   * e.g. `{ '@snippets': '../snippets' }`. `@site` is built in. Partials can
   * only be read from the site directory and these directories.
   */
  readonly aliases?: Readonly<Record<string, string>>;
  /** Admonition keywords added to the Docusaurus defaults */
  readonly admonitionKeywords?: readonly string[];
  /**
   * Any string that changes when data read by your hooks changes, such as a
   * hash of an OpenAPI file. A new value regenerates every page.
   */
  readonly cacheKey?: string;
}

/** What to do when pages fall back from source to HTML. */
export type OnSourceFallback = 'ignore' | 'log' | 'warn' | 'throw';
