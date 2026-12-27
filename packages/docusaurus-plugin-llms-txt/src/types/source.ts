/**
 * Copyright (c) SignalWire, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type { Logger } from './public.js';
import type { Plugin } from '@docusaurus/types';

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

/** Passed to component handlers, `renderPage` and `transformOutput`. */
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
  /**
   * Parse a Markdown/MDX string into processed block nodes, with the remark
   * plugins of the content plugin the page belongs to.
   */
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

/**
 * `'unwrap'` keeps only the children, `'remove'` drops the element and
 * `'keep'` leaves it in the Markdown as written.
 */
export type ComponentRule = ComponentHandler | 'keep' | 'unwrap' | 'remove';

/** What to do with a component without a rule. */
export type UnknownComponentsPolicy = 'keep' | 'unwrap' | 'remove' | 'throw';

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

/** A page whose Markdown was exported. */
export interface ExportedPage {
  /** Route path, including the site's `baseUrl` */
  readonly routePath: string;
  readonly title: string;
  readonly description: string;
  /**
   * Absolute path of the Markdown file; undefined with `enableFiles: false`
   */
  readonly markdownPath?: string;
}

type PostBuildProps = Parameters<NonNullable<Plugin['postBuild']>>[0];

/** Runs once per build, after every file of the plugin is written. */
export type AfterExport = (
  _props: PostBuildProps & {
    readonly pages: readonly ExportedPage[];
  }
) => void | Promise<void>;
